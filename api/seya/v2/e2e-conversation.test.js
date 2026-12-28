const assert = require("node:assert/strict");
const test = require("node:test");
const { applyAgentSettings } = require("../agent-settings");
const { isSeyaWelcomeOff } = require("../store");
const { shouldSkipRelance } = require("../relance");
const { decideTurn } = require("./decide");
const { tryLiveV2Reply } = require("./live-reply");
const { policyFromCenter } = require("./policy");
const { scriptedComplete } = require("./scripted-model");

const NOW = new Date("2026-12-16T10:00:00.000Z");
const CENTER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function hours() {
  return [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday,
    startTime: "09:00",
    endTime: weekday === 4 ? "20:00" : "19:00",
    closed: weekday === 0 || weekday === 6,
  }));
}

function liveCenter(mission, extra = {}) {
  return {
    id: `e2e-${mission}`,
    name: "Centre fictif E2E",
    settings: {
      agenda: { hours: hours() },
      public: {
        services: [{ name: "Soin visage", price: extra.price || 49, duration: 45, visible: true }],
      },
      seya: {
        engine: "v2",
        seyaMission: mission,
        whatsappAgentEnabled: true,
        autoMessageOnNewLead: extra.autoMessageOnNewLead,
        bookAppointment: extra.bookAppointment,
        priceDisclosure: { mode: "all_relevant" },
        treatmentBriefs: [{ name: "Soin visage", brief: "Diagnostic offert. Aucun résultat n'est promis.", pricing: {} }],
        modules: extra.quotes
          ? { grants: { quotes: true, negotiation: true, booking: true }, manual: { quotes: true, negotiation: true, booking: true } }
          : { grants: { booking: extra.booking === true }, manual: { booking: extra.booking === true } },
        negotiation: extra.quotes
          ? {
              enabled: true,
              commercialEnabled: true,
              maxDiscountPercent: 10,
              freeSessions: 1,
              paymentOptions: "Règlement en trois fois, sans frais.",
            }
          : { enabled: false },
      },
    },
  };
}

async function converse(center, lines, extras = {}) {
  let conversation = { messages: [], qualification: { need: "Soin visage" }, v2Memory: extras.memory || {} };
  const turns = [];
  for (const text of lines) {
    const replied = await tryLiveV2Reply({
      center,
      seya: center.settings.seya,
      conversation,
      text,
      appointments: extras.appointments || [],
      now: NOW,
      complete: scriptedComplete,
      quote: extras.quote || "",
      quoteSheet: extras.quoteSheet || null,
      crm: extras.crm || { status: "Nouveau" },
    });
    turns.push(replied);
    conversation = replied.conversation;
  }
  return { conversation, turns };
}

test("un nouveau centre en préqualification s'active sans automatisation de rendez-vous", () => {
  const current = {
    sms: { remaining: 8 },
    seyaQuota: { conversationLimit: 150 },
    seya: {
      engine: "v2",
      whatsappAgentEnabled: true,
      autoMessageOnNewLead: false,
      bookAppointment: false,
      offerMaps: [{ match: "visage", template: "seya_visage" }],
    },
  };
  const saved = applyAgentSettings(
    current,
    { settings: { seyaMission: "qualify_callback" }, changedKeys: ["seyaMission"] },
    { id: CENTER, name: "Centre fictif E2E" },
  );
  assert.equal(saved.seya.seyaMission, "qualify_callback");
  assert.equal(saved.seya.bookAppointment, false);
  assert.equal(isSeyaWelcomeOff(saved.seya, "Centre fictif E2E", saved), false);
  assert.equal(saved.seyaQuota.conversationLimit, 150);
  assert.equal(saved.sms.remaining, 8);
});

test("préqualification : une réponse courte, une objection et un rappel restent sans créneau", async () => {
  const center = liveCenter("qualify_callback");
  const { conversation, turns } = await converse(center, [
    "Bonjour, c'est pour le visage.",
    "oui",
    "C'est trop cher.",
    "Je peux venir jeudi ?",
  ], { crm: { status: "Nouveau", comment: "Prospect Facebook." } });
  assert.equal(turns.every((turn) => turn.via === "v2" && turn.shouldBook == null), true);
  assert.equal(turns.at(-1).action, "handoff");
  assert.ok((conversation.v2Memory.cares || []).includes("visage"));
  assert.ok((conversation.v2Memory.objections || []).includes("prix"));
  const replies = turns.map((turn) => turn.conversation.messages.at(-1).text).join(" ");
  assert.doesNotMatch(replies, /\d{1,2}h\d{2}/);
  assert.match(replies, /équipe|experte|rappelle/i);
});

test("prise de rendez-vous : un vrai créneau est proposé, sans samedi fermé", async () => {
  const center = liveCenter("welcome_relance_book", { booking: true, quotes: true });
  const result = await decideTurn({
    policy: policyFromCenter(center),
    memory: {},
    text: "Je peux venir jeudi après 18h, pas le samedi.",
    history: [{ author: "centre", text: "Quel jour vous arrange ?" }],
    offer: "Soin visage",
    agenda: { appointments: [] },
    now: NOW,
    complete: scriptedComplete,
    simulator: true,
    crm: { status: "Demande de renseignement" },
  });
  assert.equal(result.ok, true);
  assert.ok((result.slots || []).length > 0);
  assert.ok(result.slots.every((slot) => Number(String(slot.time || "").slice(0, 2)) >= 18));
  assert.equal(result.slots.some((slot) => /samedi/i.test(slot.label || "")), false);
  assert.equal(result.hold?.recorded === true, false);
});

test("devis : la négociation reprend le montant, accorde la remise autorisée et calcule les mensualités", async () => {
  const center = liveCenter("book", { booking: true, quotes: true, price: 49 });
  const { turns } = await converse(
    center,
    ["C'est trop cher, vous faites une remise ?", "Je peux payer en plusieurs fois ?"],
    {
      quote: "Soin ou cure : Soin visage\nMontant du devis : 196 €\nObjections : Budget serré",
      quoteSheet: { care: "Soin visage", amount: 196, sessions: 4, payment: "Comptant", comment: "Budget serré", seyaFollow: true, sentCount: 1 },
      crm: { status: "Devis", comment: "Devis remis hier." },
    },
  );
  assert.equal(turns[0].commercial.reason, "remise");
  assert.equal(turns[0].commercial.quote.amount, 196);
  assert.equal(turns[0].commercial.net, 186.2);
  assert.equal(turns[1].commercial.reason, "paiement");
  assert.equal(turns[1].commercial.installments.count, 3);
  assert.match(turns[1].conversation.messages.at(-1).text, /trois fois|3 mensualités/);
});

test("une relance automatique s'arrête si le prospect a demandé l'arrêt, pas seulement une réflexion", () => {
  assert.equal(shouldSkipRelance({ crmStatus: "En réflexion", messages: [{ author: "seya", text: "Bonjour" }] }), false);
  assert.equal(shouldSkipRelance({ status: "Pas intéressé", messages: [] }), true);
  assert.equal(shouldSkipRelance({ v2Memory: { stopped: true }, messages: [] }), true);
  assert.equal(
    shouldSkipRelance({
      crmStatus: "Nouveau",
      messages: [
        { author: "seya", text: "Bonjour" },
        { author: "centre", text: "Je reprends le dossier." },
      ],
    }),
    true,
  );
});
