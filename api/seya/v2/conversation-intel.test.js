const assert = require("node:assert/strict");
const test = require("node:test");
const { decideTurn } = require("./decide");
const { tryLiveV2Reply } = require("./live-reply");
const { policyFromCenter } = require("./policy");
const { instructionsFor, turnInput } = require("./prompt");
const { scriptedComplete } = require("./scripted-model");
const { createToolbelt } = require("./tools");
const { guardReply } = require("./guard");

const NOW = new Date("2026-12-16T10:00:00.000Z");

function hours() {
  return [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday,
    startTime: "09:00",
    endTime: "19:00",
    closed: weekday === 0,
  }));
}

function center(mission, extra = {}) {
  return {
    id: `intel-${mission}`,
    name: "Institut fictif",
    settings: {
      agenda: { hours: hours() },
      public: {
        services: [{ name: "Soin visage", price: 49, duration: 45, visible: true }],
      },
      seya: {
        engine: "v2",
        seyaMission: mission,
        priceDisclosure: { mode: "all_relevant" },
        treatmentBriefs: [{ name: "Soin visage", brief: "Diagnostic offert.", pricing: {} }],
        modules: extra.quotes
          ? { grants: { quotes: true, negotiation: true }, manual: { quotes: true, negotiation: true } }
          : {},
        negotiation: extra.quotes
          ? {
              enabled: true,
              commercialEnabled: true,
              maxDiscountPercent: 10,
              freeSessions: 1,
              paymentOptions: "En 3 fois.",
            }
          : { enabled: false },
      },
    },
  };
}

test("un message de l'équipe n'est pas présenté comme une phrase de Seya", () => {
  const input = turnInput({
    policy: { centerName: "Institut fictif" },
    memory: {},
    text: "oui",
    history: [
      { author: "lead", text: "C'est pour le visage." },
      { author: "centre", text: "Souhaitez-vous un rappel cette semaine ?" },
    ],
    offer: "Soin visage",
    crm: { status: "À rappeler", comment: "Cliente déjà venue en 2024." },
  });
  assert.match(input, /Équipe : Souhaitez-vous un rappel cette semaine/);
  assert.doesNotMatch(input, /Seya : Souhaitez-vous un rappel/);
  assert.match(input, /Question précédente à laquelle cette réponse courte se rattache/);
  assert.match(input, /Statut CRM actuel : À rappeler/);
  assert.match(input, /Commentaire CRM : Cliente déjà venue en 2024/);
});

test("la préqualification ne pousse pas un rendez-vous", () => {
  const text = instructionsFor(policyFromCenter(center("qualify_callback")));
  assert.match(text, /experte/);
  assert.match(text, /aucun créneau/);
  assert.match(text, /Tu ne pousses pas un rendez-vous/);
  assert.equal(text.includes("search_slots"), false);
});

test("une objection de prix n'abandonne pas la conversation", async () => {
  const policy = policyFromCenter(center("book", { quotes: true }));
  const result = await decideTurn({
    policy,
    memory: { quote: { care: "Soin visage", amount: 196, advantages: [], source: "sheet" }, quoteFollowUp: true },
    text: "C'est trop cher pour moi.",
    history: [{ author: "seya", text: "Le soin visage est à 49 € la séance." }],
    offer: "Soin visage",
    quote: "Soin ou cure : Soin visage\nMontant du devis : 196 €",
    agenda: { appointments: [] },
    now: NOW,
    complete: scriptedComplete,
    simulator: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.commercial.reason, "remise");
  assert.equal(result.commercial.advantage.percent, 5);
  assert.equal(result.commercial.net, 186.2);
  assert.match(result.reply, /186,2/);
  assert.ok((result.memory.objections || []).includes("prix"));
});

test("le garde-fou accepte le montant net calculé par le serveur", () => {
  const belt = createToolbelt({
    policy: policyFromCenter(center("book", { quotes: true })),
    memory: { quote: { care: "Soin visage", amount: 196, advantages: [], source: "sheet" }, quoteFollowUp: true },
    agenda: { appointments: [] },
    now: NOW,
    text: "C'est trop cher.",
  });
  belt.execute("read_facts", { offer: "Soin visage" });
  const plan = belt.execute("negotiate", { kind: "discount", percent: 10 });
  const allowed = guardReply({
    reply: `Le montant net est de ${String(plan.net).replace(".", ",")} €.`,
    policy: { canBook: true },
    facts: [
      "Soin visage : 49 €",
      `Montant du devis : ${plan.quote.amount} €`,
      `Montant net : ${plan.net} €`,
    ],
    slots: [],
    action: "reply",
    stopped: false,
    health: {},
    advantages: plan.quote.advantages,
  });
  assert.equal(plan.net, 186.2);
  assert.equal(allowed.ok, true);
});

test("une situation de santé est transmise, et le plan CRM suit le message", async () => {
  const replied = await tryLiveV2Reply({
    center: center("qualify_callback"),
    seya: center("qualify_callback").settings.seya,
    conversation: { messages: [], qualification: { need: "Soin visage" } },
    text: "Je suis enceinte, est-ce possible ?",
    appointments: [],
    now: NOW,
    complete: scriptedComplete,
    crm: { status: "Nouveau", comment: "Premier contact." },
  });
  assert.equal(replied.via, "v2");
  assert.equal(replied.action, "handoff");
  assert.equal(replied.conversation.v2Memory.handoff, true);
  assert.equal(replied.shouldBook, null);

  const thinking = await decideTurn({
    policy: policyFromCenter(center("qualify_callback")),
    memory: {},
    text: "Je vais réfléchir",
    history: [],
    offer: "Soin visage",
    agenda: { appointments: [] },
    now: NOW,
    complete: scriptedComplete,
    simulator: true,
    crm: { status: "Nouveau" },
  });
  assert.equal(thinking.crm.applied, true);
  assert.equal(thinking.crm.status, "En réflexion");
});
