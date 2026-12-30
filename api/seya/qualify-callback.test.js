const test = require("node:test");
const assert = require("node:assert/strict");

delete process.env.OPENAI_API_KEY;

const { generateSeyaReply } = require("./ai");
const { startConversation } = require("./agent");
const { callbackAccepted, callbackReply, recordCallbackRequest } = require("./callback-handoff");
const {
  CALLBACK_OFFER,
  deadEndReply,
  refusedCallback,
  shouldProposeCallback,
} = require("./callback-qualify");
const { guardReply } = require("./v2/guard");
const { decideTurn } = require("./v2/decide");
const { emptyMemory } = require("./v2/memory");
const { policyFromCenter } = require("./v2/policy");
const { instructionsFor } = require("./v2/prompt");
const { scriptedComplete } = require("./v2/scripted-model");

const NOW = new Date("2026-10-15T10:00:00");
const hours = [1, 2, 3, 4, 5, 6, 0].map((weekday) => ({
  weekday,
  startTime: "09:00",
  endTime: "19:00",
  closed: weekday === 0,
}));

const CALLBACK = {
  name: "Centre Préqualif",
  seya: {
    seyaMission: "qualify_callback",
    bookAppointment: false,
    handoffToHuman: true,
    treatmentBriefs: [
      { name: "Soin minceur", brief: "Bilan minceur offert.", pricing: { bilan: "offert" } },
      { name: "Soin visage", brief: "Diagnostic offert.", pricing: { bilan: "offert" } },
    ],
  },
};

const BOOK = {
  name: "Centre Réservation",
  seya: {
    seyaMission: "book",
    bookAppointment: true,
    handoffToHuman: true,
    treatmentBriefs: [
      { name: "Soin minceur", brief: "Bilan minceur offert.", pricing: { bilan: "offert" } },
    ],
  },
};

function lastSeya(conversation) {
  return [...(conversation.messages || [])].reverse().find((item) => item.author === "seya")?.text || "";
}

function open(place, treatment) {
  return startConversation(
    { leadId: `lead-${place.name}`, centerId: place.name, firstName: "Léa", phone: "0611223344", treatment },
    place.name,
    place.seya,
  );
}

async function say(place, conversation, text) {
  const result = await generateSeyaReply({
    conversation,
    text,
    seya: place.seya,
    appointments: [],
    hours,
    centerName: place.name,
    centerAddress: "1 rue de la Paix, 74000 Annecy",
    centerId: place.name,
    now: NOW,
  });
  return { conversation: result.conversation, said: lastSeya(result.conversation), result };
}

function callbackPolicy() {
  return policyFromCenter({
    id: "center-prequalif",
    name: "Centre Préqualif",
    settings: { seya: { ...CALLBACK.seya, engine: "v2" } },
  });
}

test("la mission préqualification vise l'accord de rappel, sans questionnaire rigide", () => {
  const text = instructionsFor({ centerName: "Centre", mission: "qualify_callback", canBook: false });
  const book = instructionsFor({ centerName: "Centre", mission: "book", canBook: true });
  assert.match(text, /accord explicite pour un rappel/);
  assert.match(text, /Souhaitez-vous que notre experte vous rappelle afin d'échanger/);
  assert.match(text, /Je note votre message/);
  assert.match(text, /Merci pour ces précisions/);
  assert.match(text, /recueilles ses disponibilités/);
  assert.match(text, /Tu ne suis jamais un questionnaire fixe/);
  assert.match(text, /Nommer seulement une zone ne suffit pas/);
  assert.match(book, /Mission réservation/);
  assert.doesNotMatch(book, /accord explicite pour un rappel/);
  assert.doesNotMatch(book, /recueilles ses disponibilités/);
});

test("le rappel n'est pas proposé trop tôt, puis l'est une fois le besoin compris", async () => {
  assert.equal(shouldProposeCallback({
    mission: "qualify_callback",
    text: "Bonjour",
    history: [],
  }), false);
  let turn = await say(CALLBACK, open(CALLBACK, "Soin minceur"), "Bonjour");
  assert.doesNotMatch(turn.said, /notre experte vous rappelle afin/);
  turn = await say(CALLBACK, turn.conversation, "Je voudrais perdre du ventre");
  assert.match(turn.said, /notre experte vous rappelle afin/);
  assert.match(turn.said, /solutions adaptées à vos attentes/);
  assert.doesNotMatch(turn.said, /Je note votre message|Merci pour ces précisions|créneau/i);
});

test("après une question de tarif, une conversation qualifiée propose le rappel", async () => {
  let turn = await say(CALLBACK, open(CALLBACK, "Soin minceur"), "Je voudrais perdre du ventre");
  turn = await say(CALLBACK, turn.conversation, "C'est combien le bilan ?");
  assert.match(turn.said, /offert/i);
  assert.match(turn.said, /rappel/);
  assert.doesNotMatch(turn.said, /^Merci pour ces précisions|^Je note votre message/i);
});

test("un refus de rappel n'est pas relancé", async () => {
  let turn = await say(CALLBACK, open(CALLBACK, "Soin minceur"), "Je voudrais perdre du ventre");
  turn = await say(CALLBACK, turn.conversation, "Non pas pour l'instant");
  assert.equal(refusedCallback("Non pas pour l'instant"), true);
  assert.doesNotMatch(turn.said, /notre experte vous rappelle afin|transmise/);
  assert.equal(Boolean(turn.conversation.teamNotes?.handedOffAt), false);
});

test("l'accord de rappel recueille les disponibilités, met à jour le CRM, sans créneau", async () => {
  let turn = await say(CALLBACK, open(CALLBACK, "Soin visage"), "J'ai des rides et un relâchement");
  assert.match(turn.said, /notre experte vous rappelle afin/);
  turn = await say(CALLBACK, turn.conversation, "Oui");
  assert.equal(callbackAccepted("Oui", CALLBACK_OFFER), true);
  assert.match(turn.said, /disponibilités/);
  assert.equal(turn.conversation.status, "À recontacter");
  assert.equal(turn.conversation.prospectCrm, "À relancer");
  assert.equal((turn.conversation.proposedSlots || []).length, 0);
  const recorded = recordCallbackRequest(turn.conversation, {
    text: "Oui",
    previousSeya: CALLBACK_OFFER,
  });
  assert.equal(recorded.recorded, true);
  turn = await say(CALLBACK, turn.conversation, "Mardi après-midi");
  assert.match(turn.said, /mardi/i);
  assert.doesNotMatch(turn.said, /créneau|rendez-vous est confirmé/i);
  assert.equal(turn.result.shouldBook, null);
});

test("le garde-fou refuse une fin sèche et un rappel trop tôt en préqualification", () => {
  const policy = { mission: "qualify_callback", canBook: false };
  assert.equal(deadEndReply("Merci pour ces précisions"), true);
  assert.equal(guardReply({
    reply: "Merci pour ces précisions",
    policy,
    facts: [],
    slots: [],
    action: "reply",
    prospectText: "Je voudrais perdre du ventre",
    history: [{ author: "lead", text: "Je voudrais perdre du ventre" }],
  }).ok, false);
  assert.equal(guardReply({
    reply: CALLBACK_OFFER,
    policy,
    facts: [],
    slots: [],
    action: "reply",
    prospectText: "Bonjour",
    history: [],
  }).ok, false);
  assert.equal(guardReply({
    reply: CALLBACK_OFFER,
    policy,
    facts: [],
    slots: [],
    action: "reply",
    prospectText: "Je voudrais perdre du ventre",
    history: [],
  }).ok, false);
  assert.equal(guardReply({
    reply: CALLBACK_OFFER,
    policy,
    facts: [],
    slots: [],
    action: "reply",
    prospectText: "Surtout le bas du ventre, depuis un an",
    history: [{ author: "lead", text: "Je voudrais perdre du ventre" }],
  }).ok, true);
});

test("V2 préqualification : besoin compris → rappel, accord → disponibilités", async () => {
  const policy = callbackPolicy();
  const first = await decideTurn({
    policy,
    memory: emptyMemory(),
    text: "Je voudrais perdre du ventre",
    history: [],
    offer: "Soin minceur",
    agenda: { appointments: [] },
    now: new Date("2026-12-20T09:00:00.000Z"),
    complete: scriptedComplete,
    simulator: true,
  });
  assert.doesNotMatch(first.reply, /notre experte vous rappelle afin/);
  assert.doesNotMatch(first.reply, /Je note votre message|Merci pour ces précisions/);
  const deepened = await decideTurn({
    policy,
    memory: first.memory,
    text: "Surtout le bas du ventre, depuis un an",
    history: [
      { author: "lead", text: "Je voudrais perdre du ventre" },
      { author: "seya", text: first.reply },
    ],
    offer: "Soin minceur",
    agenda: { appointments: [] },
    now: new Date("2026-12-20T09:03:00.000Z"),
    complete: scriptedComplete,
    simulator: true,
  });
  assert.match(deepened.reply, /notre experte vous rappelle afin/);
  const accepted = await decideTurn({
    policy,
    memory: deepened.memory,
    text: "Oui",
    history: [
      { author: "lead", text: "Je voudrais perdre du ventre" },
      { author: "seya", text: first.reply },
      { author: "lead", text: "Surtout le bas du ventre, depuis un an" },
      { author: "seya", text: deepened.reply },
    ],
    offer: "Soin minceur",
    agenda: { appointments: [] },
    now: new Date("2026-12-20T09:05:00.000Z"),
    complete: scriptedComplete,
    simulator: true,
  });
  assert.match(accepted.reply, /disponibilités/);
  assert.equal(accepted.hold, null);
});

test("la mission réservation continue de proposer un créneau, pas le rappel de préqualification", async () => {
  const turn = await say(BOOK, open(BOOK, "Soin minceur"), "Je voudrais perdre du ventre");
  assert.match(turn.said, /Quand seriez-vous disponible/);
  assert.doesNotMatch(turn.said, /notre experte vous rappelle afin/);
  assert.equal(callbackReply({ firstName: "Léa", phone: "0611" }, true), callbackReply({ firstName: "Léa", phone: "0611" }, true, { collectAvailability: false }));
});
