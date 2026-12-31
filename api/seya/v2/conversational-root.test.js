const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { bookingIntent } = require("./booking");
const { tryLiveV2Reply } = require("./live-reply");
const { decideTurn } = require("./decide");
const { policyFromCenter } = require("./policy");
const { scriptedComplete } = require("./scripted-model");
const { createToolbelt } = require("./tools");
const { guardReply } = require("./guard");
const { rememberConversation } = require("./remember");
const { emptyMemory } = require("./memory");
const { advanceProspectTurn, applySteeredTurn } = require("../prospect-turn");
const { acceptsOfferedSlot, isConfirmingOfferedTime } = require("../conversation");

const NOW = new Date("2026-12-23T10:00:00.000Z");
const SLOT = { id: "2026-12-24|14:00", date: "2026-12-24", time: "14:00", label: "jeu. 24/12 à 14h00" };
const LATER = { id: "2026-12-24|16:00", date: "2026-12-24", time: "16:00", label: "jeu. 24/12 à 16h00" };

function hours() {
  return [1, 2, 3, 4, 5].map((weekday) => ({
    weekday,
    startTime: "09:00",
    endTime: "19:00",
    closed: false,
  }));
}

function bookCenter() {
  return {
    id: "salon-fictif",
    name: "Centre fictif Salon",
    settings: {
      agenda: { hours: hours() },
      public: { services: [{ name: "Épilation laser", price: 49, duration: 45, visible: true }] },
      seya: {
        engine: "v2",
        seyaMission: "book",
        bookAppointment: true,
        modules: { grants: { booking: true }, manual: { booking: true } },
      },
    },
  };
}

function qualifyCenter() {
  return {
    id: "vedas-fictif",
    name: "Centre fictif Védas",
    settings: {
      agenda: { hours: hours() },
      public: { services: [{ name: "Épilation Laser", duration: 45, visible: true }] },
      seya: {
        engine: "v2",
        seyaMission: "qualify_callback",
        treatmentBriefs: [{ name: "Épilation Laser", brief: "Bilan pilaire offert.", pricing: { bilan: "offert" } }],
      },
    },
  };
}

function offered(slots = [SLOT]) {
  return {
    messages: [{ author: "seya", text: `Je peux vous proposer ${slots.map((slot) => slot.label).join(" ou ")}. Ce créneau vous convient ?` }],
    proposedSlots: slots,
    qualification: { need: "Épilation laser" },
    treatment: "Épilation laser",
  };
}

function backupCenter(name) {
  const file = path.join(__dirname, "../../../backups/centers-settings-2026-12-18T11-48Z.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  const centers = Array.isArray(data?.centers) ? data.centers : data;
  const found = (centers || []).find((item) => item?.name === name);
  assert.equal(Boolean(found), true);
  return found;
}

test("une acceptation naturelle réserve le dernier créneau proposé, sans second créneau", () => {
  const center = bookCenter();
  const policy = policyFromCenter(center);
  const conversation = offered([SLOT, LATER]);
  const ambiguous = ["oui", "Oui ça me va", "c'est bon pour moi", "c'est bon", "je prends", "ok pour moi", "ça me convient"];
  for (const text of ambiguous) {
    assert.equal(acceptsOfferedSlot(text), true, text);
    assert.equal(isConfirmingOfferedTime(text, conversation), true, text);
    const intent = bookingIntent({
      policy,
      text,
      conversation,
      appointments: [],
      seya: center.settings.seya,
    });
    assert.equal(intent.book, false, text);
    assert.equal(intent.reason, "ambiguous", text);
  }
  const first = bookingIntent({
    policy,
    text: "le premier me convient",
    conversation,
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(first.book, true);
  assert.equal(first.shouldBook.time, "14:00");
  const spokenFirst = bookingIntent({
    policy,
    text: "Je prends le premier créneau",
    conversation,
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(spokenFirst.book, true);
  assert.equal(spokenFirst.shouldBook.time, "14:00");
  const lastPresentedOnly = {
    messages: [{ author: "seya", text: "Je peux vous proposer jeu. 24/12 à 16h00. Ce créneau vous convient ?" }],
    proposedSlots: [SLOT, LATER],
    qualification: { need: "Épilation laser" },
    treatment: "Épilation laser",
  };
  const firstOfPresented = bookingIntent({
    policy,
    text: "le premier créneau",
    conversation: lastPresentedOnly,
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(firstOfPresented.book, true);
  assert.equal(firstOfPresented.shouldBook.time, "16:00");
  const thatOne = bookingIntent({
    policy,
    text: "celui-là",
    conversation: lastPresentedOnly,
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(thatOne.book, true);
  assert.equal(thatOne.shouldBook.time, "16:00");
  const lastOfPresented = bookingIntent({
    policy,
    text: "le dernier",
    conversation: offered([SLOT, LATER]),
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(lastOfPresented.book, true);
  assert.equal(lastOfPresented.shouldBook.time, "16:00");
  const single = bookingIntent({
    policy,
    text: "Oui ça me va",
    conversation: offered([SLOT]),
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(single.book, true);
  assert.equal(single.shouldBook.time, "14:00");
  const clock = bookingIntent({
    policy,
    text: "16h",
    conversation,
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(clock.book, true);
  assert.equal(clock.shouldBook.time, "16:00");
  const question = bookingIntent({
    policy,
    text: "Vous avez plus tard ?",
    conversation,
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(question.book, false);
  const already = bookingIntent({
    policy,
    text: "c'est bon pour moi",
    conversation: { ...conversation, bookedSlot: { date: "2026-12-24", time: "14:00" }, proposedSlots: [] },
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(already.book, false);
  assert.equal(already.reason, "presence");
});

test("plusieurs créneaux et un oui ambigu demandent lequel, sans réserver", async () => {
  const center = bookCenter();
  const conversation = offered([SLOT, LATER]);
  const unclear = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation,
    text: "Oui ça me va",
    appointments: [],
    now: NOW,
    complete: scriptedComplete,
  });
  assert.equal(unclear.shouldBook, null);
  assert.match(unclear.conversation.messages.at(-1).text, /lequel|quel créneau|quel horaire/i);
  const chosen = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation,
    text: "le premier me convient",
    appointments: [],
    now: NOW,
    complete: scriptedComplete,
  });
  assert.equal(chosen.shouldBook?.time, "14:00");
});

test("hold_slot et le garde acceptent le créneau déjà proposé au tour précédent", () => {
  const policy = policyFromCenter(bookCenter());
  const belt = createToolbelt({
    policy,
    memory: emptyMemory(),
    agenda: { appointments: [] },
    now: NOW,
    previousSlots: [SLOT],
  });
  belt.setOffer("Épilation laser");
  const held = belt.execute("hold_slot", { slotId: SLOT.id });
  assert.equal(held.ok, true);
  const ambiguousBelt = createToolbelt({
    policy,
    memory: emptyMemory(),
    agenda: { appointments: [] },
    now: NOW,
    previousSlots: [SLOT, LATER],
    text: "oui",
    history: [{ author: "seya", text: `Je peux vous proposer ${SLOT.label} ou ${LATER.label}.` }],
  });
  ambiguousBelt.setOffer("Épilation laser");
  const refused = ambiguousBelt.execute("hold_slot", { slotId: LATER.id });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "ambiguous");
  const guarded = guardReply({
    reply: "Je retiens jeu. 24/12 à 14h00.",
    policy,
    facts: [],
    slots: belt.slotsOffered(),
    action: "book",
  });
  assert.equal(guarded.ok, true);
});

test("la préqualification garde les trois zones et l'antécédent laser", () => {
  const remembered = rememberConversation({
    memory: emptyMemory(),
    history: [
      { author: "seya", text: "Souhaitez-vous traiter les aisselles, le maillot et les demi-jambes ?" },
      { author: "lead", text: "oui" },
      { author: "seya", text: "Avez-vous déjà réalisé une épilation laser ?" },
    ],
    text: "oui",
  });
  assert.equal(remembered.zones.includes("aisselles"), true);
  assert.equal(remembered.zones.includes("maillot"), true);
  assert.equal(remembered.zones.includes("demi-jambes"), true);
  assert.equal(remembered.factsTold.some((item) => /déjà réalisé une épilation laser/i.test(item)), true);

  const steered = advanceProspectTurn({
    text: "oui",
    previousSeya: "Souhaitez-vous traiter les aisselles, le maillot et les demi-jambes ?",
    policy: policyFromCenter(qualifyCenter()),
    offer: "Épilation Laser",
    draft: "Très bien, je note les trois zones. Avez-vous déjà réalisé une épilation laser ?",
    history: [
      { author: "seya", text: "Souhaitez-vous traiter les aisselles, le maillot et les demi-jambes ?" },
      { author: "lead", text: "oui" },
    ],
    keepModelReply: true,
  });
  assert.equal(steered.reply, null);
  assert.match(String(steered.facts.zone), /aisselles/);
  assert.match(String(steered.facts.zone), /maillot/);
  assert.match(String(steered.facts.zone), /demi-jambes/);

  const laser = advanceProspectTurn({
    text: "oui",
    previousSeya: "Avez-vous déjà réalisé une épilation laser ?",
    policy: policyFromCenter(qualifyCenter()),
    offer: "Épilation Laser",
    draft: "Merci. Une experte pourra vous rappeler pour faire le point.",
    facts: steered.facts,
    history: [
      { author: "seya", text: "Souhaitez-vous traiter les aisselles, le maillot et les demi-jambes ?" },
      { author: "lead", text: "oui" },
      { author: "seya", text: "Avez-vous déjà réalisé une épilation laser ?" },
      { author: "lead", text: "oui" },
    ],
    keepModelReply: true,
  });
  assert.equal(laser.reply, null);
  assert.equal(laser.facts.priorLaser, "yes");
  const conversation = { messages: [{ author: "seya", text: "Merci. Une experte pourra vous rappeler pour faire le point." }], v2Memory: emptyMemory() };
  const kept = applySteeredTurn(conversation, "Merci. Une experte pourra vous rappeler pour faire le point.", laser);
  assert.match(kept, /experte/);
  assert.doesNotMatch(kept, /Quelle zone|Quel est votre objectif/);
  assert.equal(conversation.v2Memory.factsTold.some((item) => /laser/i.test(item)), true);
});

test("une réponse V2 n'est plus remplacée par le questionnaire de zone", () => {
  const steered = advanceProspectTurn({
    text: "Les aisselles, le maillot et les demi-jambes",
    previousSeya: "Quelles zones souhaitez-vous traiter ?",
    policy: policyFromCenter(qualifyCenter()),
    offer: "Épilation Laser",
    draft: "Je note les trois zones. Avez-vous déjà réalisé une épilation laser ?",
    keepModelReply: true,
  });
  assert.equal(steered.reply, null);
});

test("rejeu fictif Salon : l'acceptation du créneau prépare une seule réservation", async () => {
  const stored = backupCenter("DEPIL TECH (SALON DE PROVENCE)");
  const center = {
    ...stored,
    name: "Centre fictif Salon",
    settings: {
      ...stored.settings,
      seya: { ...(stored.settings?.seya || {}), engine: "v2" },
    },
  };
  const first = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation: { messages: [], qualification: { need: "Épilation laser" }, treatment: "Épilation laser" },
    text: "Je voudrais un rendez-vous",
    appointments: [],
    now: NOW,
    complete: scriptedComplete,
  });
  assert.equal(first.via, "v2");
  assert.equal((first.conversation.proposedSlots || []).length > 0, true);
  const accepted = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation: first.conversation,
    text: "Oui ça me va",
    appointments: [],
    now: NOW,
    complete: scriptedComplete,
  });
  assert.equal(Boolean(accepted.shouldBook?.time), true);
  assert.match(accepted.conversation.messages.at(-1).text, /vérifie le créneau/);
  assert.doesNotMatch(accepted.conversation.messages.at(-1).text, /Je peux vous proposer/);
  const again = bookingIntent({
    policy: policyFromCenter(center),
    text: "Oui ça me va",
    conversation: { ...accepted.conversation, bookedSlot: accepted.shouldBook, proposedSlots: [] },
    appointments: [{ date: accepted.shouldBook.date, start: accepted.shouldBook.time, status: "confirmed", duration: 45 }],
    seya: center.settings.seya,
  });
  assert.equal(again.book, false);
});

test("rejeu fictif Saint-Jean : les trois zones et le laser déjà fait restent acquis", async () => {
  const stored = backupCenter("JFG Clinic Saint Jean-de-Védas");
  const center = {
    ...stored,
    name: "Centre fictif Védas",
    settings: {
      ...stored.settings,
      seya: {
        ...(stored.settings?.seya || {}),
        engine: "v2",
        seyaMission: stored.settings?.seya?.seyaMission || "qualify_callback",
      },
    },
  };
  const policy = policyFromCenter(center);
  assert.equal(policy.canBook, false);
  const first = await decideTurn({
    policy,
    memory: emptyMemory(),
    text: "oui",
    history: [{ author: "seya", text: "Souhaitez-vous traiter les aisselles, le maillot et les demi-jambes ?" }],
    offer: "Épilation Laser",
    agenda: { appointments: [] },
    now: NOW,
    complete: scriptedComplete,
    simulator: true,
  });
  assert.equal(first.ok, true);
  assert.equal(first.memory.zones.includes("aisselles"), true);
  assert.equal((first.slots || []).length, 0);
  const second = await decideTurn({
    policy,
    memory: first.memory,
    text: "oui",
    history: [
      { author: "seya", text: "Souhaitez-vous traiter les aisselles, le maillot et les demi-jambes ?" },
      { author: "lead", text: "oui" },
      { author: "seya", text: first.reply },
      { author: "seya", text: "Avez-vous déjà réalisé une épilation laser ?" },
    ],
    offer: "Épilation Laser",
    agenda: { appointments: [] },
    now: NOW,
    complete: scriptedComplete,
    simulator: true,
  });
  assert.equal(second.memory.factsTold.some((item) => /déjà réalisé une épilation laser/i.test(item)), true);
  const steered = advanceProspectTurn({
    text: "oui",
    previousSeya: "Avez-vous déjà réalisé une épilation laser ?",
    center,
    draft: second.reply,
    history: [
      { author: "lead", text: "oui" },
      { author: "seya", text: "Avez-vous déjà réalisé une épilation laser ?" },
      { author: "lead", text: "oui" },
    ],
    keepModelReply: true,
  });
  assert.equal(steered.reply, null);
  assert.doesNotMatch(String(second.reply || ""), /Quelle zone souhaitez-vous travailler en priorité/);
});

test("une information dite avant 64 messages reste en mémoire", async () => {
  const history = [
    { author: "seya", text: "Souhaitez-vous traiter les aisselles, le maillot et les demi-jambes ?" },
    { author: "lead", text: "oui" },
    { author: "seya", text: "Avez-vous déjà réalisé une épilation laser ?" },
    { author: "lead", text: "oui" },
  ];
  for (let index = 0; index < 70; index += 1) {
    history.push({ author: index % 2 ? "lead" : "seya", text: `Message de suivi ${index}` });
  }
  const remembered = rememberConversation({
    memory: emptyMemory(),
    history,
    text: "Et pour le bilan ?",
  });
  assert.equal(remembered.zones.includes("aisselles"), true);
  assert.equal(remembered.factsTold.some((item) => /déjà réalisé une épilation laser/i.test(item)), true);

  const decided = await decideTurn({
    policy: policyFromCenter(qualifyCenter()),
    memory: emptyMemory(),
    text: "Et pour le bilan ?",
    history: history.slice(-64),
    fullHistory: history,
    offer: "Épilation Laser",
    agenda: { appointments: [] },
    now: NOW,
    complete: scriptedComplete,
    simulator: true,
  });
  assert.equal(decided.memory.zones.includes("maillot"), true);
  assert.equal(decided.memory.factsTold.some((item) => /laser/i.test(item)), true);
});

test("les autres missions gardent leur règle : rappel sans créneau, réservation avec créneau réel", async () => {
  const qualify = await tryLiveV2Reply({
    center: qualifyCenter(),
    seya: qualifyCenter().settings.seya,
    conversation: { messages: [], qualification: { need: "Épilation Laser" } },
    text: "Je veux un rendez-vous jeudi",
    appointments: [],
    now: NOW,
    complete: scriptedComplete,
  });
  assert.equal(qualify.shouldBook, null);
  assert.doesNotMatch(qualify.conversation.messages.at(-1).text, /\d{1,2}h\d{2}/);

  const welcome = {
    ...qualifyCenter(),
    settings: {
      ...qualifyCenter().settings,
      seya: { ...qualifyCenter().settings.seya, seyaMission: "welcome_relance" },
    },
  };
  const relance = await tryLiveV2Reply({
    center: welcome,
    seya: welcome.settings.seya,
    conversation: { messages: [], qualification: { need: "Épilation Laser" } },
    text: "Pouvez-vous me rappeler ?",
    appointments: [],
    now: NOW,
    complete: scriptedComplete,
  });
  assert.equal(relance.shouldBook, null);
  assert.match(relance.conversation.messages.at(-1).text, /recontact|rappel|équipe|experte/i);
});

test("une réponse V2 déjà pertinente n'est pas remplacée par une phrase d'adresse toute faite", () => {
  const draft = "Le centre vous accueille au 12 rue des Tilleuls, à Lyon. Je peux aussi vous indiquer les horaires.";
  const steered = advanceProspectTurn({
    text: "Vous êtes où exactement ?",
    previousSeya: "Souhaitez-vous un rappel ?",
    policy: policyFromCenter({
      id: "centre-adresse",
      name: "Centre adresse",
      address_line1: "12 rue des Tilleuls",
      postal_code: "69001",
      city: "Lyon",
      settings: { seya: { seyaMission: "qualify_callback", engine: "v2" } },
    }),
    draft,
    keepModelReply: true,
  });
  assert.equal(steered.reply, null);
});
