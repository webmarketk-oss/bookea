const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolbelt } = require("./tools");
const { policyFromCenter } = require("./policy");
const { planRelance } = require("./relance-plan");
const { tryLiveV2Reply } = require("./live-reply");
const { shouldSkipRelance } = require("../relance");
const { decideCommercial } = require("./negotiation");
const { scriptedComplete } = require("./scripted-model");

const NOW = new Date("2026-12-16T09:00:00.000Z");

function hours() {
  return [1, 2, 3, 4, 5].map((weekday) => ({
    weekday,
    startTime: "09:00",
    endTime: "19:00",
    closed: false,
  }));
}

function agendaCenter(name, list, appointments) {
  return {
    id: name,
    name,
    settings: {
      agenda: { hours: list },
      public: {
        services: [{ name: "Soin visage", price: 89, duration: 45, visible: true }],
      },
      seya: {
        engine: "v2",
        seyaMission: "book",
        relanceEnabled: true,
        relances: [{ afterDays: 1, message: "Bonjour {prenom}, {centre} vous garde {offre}." }],
      },
    },
    appointments,
  };
}

function propose(center, appointments) {
  const policy = policyFromCenter(center);
  const belt = createToolbelt({
    policy,
    memory: {},
    agenda: { appointments },
    now: NOW,
    text: "Plutôt jeudi après 18h",
  });
  return belt.execute("search_slots", {
    offer: "Soin visage",
    weekdays: [4],
    afterHour: 18,
    dayPart: "evening",
  }).slots.map((slot) => slot.id);
}

test("deux agendas identiques proposent les mêmes créneaux", () => {
  const taken = [
    { date: "2026-12-17", start: "18:00", status: "confirmed", duration: 45 },
    { date: "2026-12-17", start: "10:00", status: "confirmed", duration: 45 },
  ];
  const first = agendaCenter("Institut Aurore", hours(), taken);
  const second = agendaCenter(
    "Maison Lierre",
    [...hours()].reverse().concat([{ weekday: 4, startTime: "09:00", endTime: "19:00", closed: false }]),
    [...taken].reverse(),
  );
  const left = propose(first, taken);
  const right = propose(second, second.appointments);
  assert.deepEqual(left, right);
  assert.deepEqual(left, propose(first, taken));
  assert.ok(left.length >= 1);
  assert.ok(
    left.every((id) => {
      const [date, time] = id.split("|");
      return new Date(`${date}T12:00:00Z`).getUTCDay() === 4 && time >= "18:00";
    }),
  );
  assert.equal(left.includes("2026-12-17|18:00"), false);
  assert.equal(left.includes("2026-12-17|10:00"), false);
});

test("un créneau hors ouverture ou déjà pris n'est pas proposé", () => {
  const closedSunday = hours().concat([{ weekday: 0, startTime: "10:00", endTime: "17:00", closed: true }]);
  const ids = propose(agendaCenter("Atelier Brume", closedSunday, []), []);
  assert.ok(ids.every((id) => !id.startsWith("2026-12-20|")));
  const sunday = createToolbelt({
    policy: policyFromCenter(agendaCenter("Atelier Brume", closedSunday, [])),
    memory: {},
    agenda: { appointments: [] },
    now: NOW,
    text: "dimanche",
  }).execute("search_slots", { offer: "Soin visage", weekdays: [0] });
  assert.equal(sunday.requestedUnavailable, true);
  assert.ok(sunday.slots.length > 0);
  assert.ok(sunday.slots.every((slot) => !String(slot.date).startsWith("2026-12-20")));
  const busy = propose(
    agendaCenter("Atelier Brume", closedSunday, [
      { date: "2026-12-17", start: "18:30", status: "confirmed", duration: 60 },
    ]),
    [{ date: "2026-12-17", start: "18:30", status: "confirmed", duration: 60 }],
  );
  assert.equal(busy.includes("2026-12-17|18:30"), false);
});

test("les droits du centre gouvernent les créneaux, le CRM, la relance et la négociation", async () => {
  const open = policyFromCenter(agendaCenter("Institut Aurore", hours(), []));
  assert.equal(open.canBook, true);
  const suspended = policyFromCenter({
    name: "Institut Aurore",
    settings: {
      agenda: { hours: hours() },
      seya: { seyaMission: "book", modules: { manual: { booking: false } } },
    },
  });
  assert.equal(suspended.canBook, false);
  const blocked = createToolbelt({
    policy: suspended,
    memory: {},
    agenda: { appointments: [] },
    now: NOW,
    text: "jeudi",
  }).execute("search_slots", { offer: "Soin visage", weekdays: [4] });
  assert.deepEqual(blocked.slots, []);

  const quiet = policyFromCenter({
    name: "Institut Aurore",
    settings: {
      seya: {
        seyaMission: "welcome_relance",
        relanceEnabled: false,
        relances: [{ afterDays: 2, message: "Texte du centre {centre}" }],
      },
    },
  });
  assert.equal(planRelance({ policy: quiet, now: NOW, round: 1 }).send, false);
  const armed = policyFromCenter({
    name: "Institut Aurore",
    settings: {
      seya: {
        seyaMission: "welcome_relance",
        relanceEnabled: true,
        relances: [{ afterDays: 2, message: "Bonjour, {centre} reste disponible." }],
      },
    },
  });
  const followUp = planRelance({ policy: armed, now: NOW, round: 1, conversation: { firstName: "Camille" } });
  assert.equal(followUp.send, true);
  assert.equal(followUp.source, "center_text");
  assert.match(followUp.text, /Institut Aurore/);
  const booking = policyFromCenter({
    name: "Institut Aurore",
    settings: {
      seya: {
        seyaMission: "welcome_relance_book",
        relanceEnabled: true,
        relances: [
          {
            afterDays: 1,
            message: "Bonjour, une opératrice vous rappellera.",
          },
        ],
      },
    },
  });
  const contradicted = planRelance({
    policy: booking,
    now: NOW,
    round: 1,
    conversation: { firstName: "Sam", crmStatus: "Nouveau" },
  });
  assert.equal(contradicted.source, "context");
  assert.equal(contradicted.text, undefined);
  const quoted = planRelance({
    policy: booking,
    now: NOW,
    round: 1,
    conversation: { firstName: "Sam", crmStatus: "Devis" },
  });
  assert.equal(quoted.send, false);
  assert.equal(quoted.reason, "crm_hold");

  const commercial = decideCommercial({
    negotiation: { commercialGranted: false, enabled: true, maxDiscountPercent: 15 },
    quote: { date: "2026-12-01" },
    text: "C'est trop cher, vous faites 15 % ?",
    proposal: { kind: "discount", percent: 15 },
    now: NOW,
    quoteFollowUp: true,
  });
  assert.equal(commercial.advantage, null);
  assert.equal(commercial.reason, "plafond");

  const belt = createToolbelt({
    policy: open,
    memory: {},
    agenda: { appointments: [] },
    now: NOW,
    text: "Je prends jeudi",
  });
  const crm = belt.execute("sync_crm", { status: "RDV confirmé" });
  assert.equal(crm.recorded, false);
  assert.notEqual(crm.status, "RDV confirmé");

  const replied = await tryLiveV2Reply({
    center: agendaCenter("Institut Aurore", hours(), []),
    conversation: { messages: [], offer: "Soin visage", treatment: "Soin visage" },
    text: "Plutôt jeudi après 18h",
    appointments: [{ date: "2026-12-17", start: "18:00", status: "confirmed", duration: 45 }],
    now: NOW,
    complete: scriptedComplete,
  });
  assert.equal(replied.shouldBook, null);
  assert.equal(replied.via, "v2");
  assert.deepEqual(
    replied.conversation.proposedSlots.map((slot) => slot.id),
    ["2026-12-24|18:00"],
  );
  assert.match(replied.conversation.messages.at(-1).text, /jeu\. 24\/12 à 18h00/);
  assert.equal(
    shouldSkipRelance({ ...replied.conversation, v2Memory: { stopped: true } }),
    true,
  );
});
