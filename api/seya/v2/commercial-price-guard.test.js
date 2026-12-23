const assert = require("node:assert/strict");
const test = require("node:test");
const { applyLeadReply } = require("../agent");
const { advanceProspectTurn } = require("../prospect-turn");
const { secureCommercialReply: secureReply } = require("../commercial-guard");
const { commercialGuard, secureCommercialReply } = require("../commercial-guard");
const { decideTurn } = require("./decide");
const { emptyMemory } = require("./memory");
const { policyFromCenter } = require("./policy");
const { askedZones, asksPrice, selectPriceLines, speakPrices } = require("./price-talk");
const { scriptedComplete } = require("./scripted-model");
const { TEAM_QUESTION_REPLY } = require("../center-knowledge");

function saintJustLike() {
  return policyFromCenter({
    id: "center-saint-just-fictif",
    name: "JFG Clinic Saint-Just-Chaleyssin",
    city: "Saint-Just-Chaleyssin",
    settings: {
      public: {
        services: [
          { name: "Hydrafacial", price: 90, duration: 45, visible: true },
          { name: "Épilation Laser", price: 120, duration: 30, visible: true },
          { name: "Cryolipolyse", price: 150, duration: 60, visible: true },
        ],
      },
      seya: {
        engine: "v2",
        seyaMission: "qualify_callback",
        priceDisclosure: { mode: "packages_on_request" },
        treatmentBriefs: [
          {
            name: "Épilation Laser",
            brief: "Le bilan pilaire est offert. Pas de tarif fixe à la séance.",
            pricing: { bilan: "offert", sessionPolicy: "after_bilan" },
          },
        ],
      },
    },
  });
}

function otherCenter() {
  return policyFromCenter({
    id: "center-autre-fictif",
    name: "Institut Horizon",
    settings: {
      public: {
        services: [{ name: "Hydrafacial", price: 79, duration: 45, visible: true }],
      },
      seya: {
        seyaMission: "qualify_callback",
        priceDisclosure: { mode: "packages_on_request" },
        treatmentBriefs: [
          {
            name: "Épilation laser",
            brief: "Demi-jambes : 80 €\nAisselles : 40 €\nLe forfait comprend 8 séances.",
            pricing: { bilan: "offert", package: "forfait selon zone" },
          },
        ],
      },
    },
  });
}

const ZONE_MESSAGE = "Bonjour Seya\nJe souhaite faire les demies jambes\nEt en fonction des tarifs éventuellement les aisselles";
const FOLLOW_UP = "Pour les demies jambes ?\nPrix pour une séance ?\nCb faut il estimer le nb de séances nécessaires ?";

test("en fonction des tarifs n'est pas une demande de montant générique", () => {
  assert.equal(asksPrice(ZONE_MESSAGE), false);
  assert.equal(asksPrice(FOLLOW_UP), true);
  assert.deepEqual(askedZones(ZONE_MESSAGE), ["demi-jambes", "aisselles"]);
});

test("un tarif générique d'épilation laser n'est jamais le tarif d'une zone", () => {
  const policy = saintJustLike();
  const selected = selectPriceLines({
    policy,
    offer: "Épilation Laser",
    text: ZONE_MESSAGE,
  });
  assert.equal(selected.lines.some((line) => /120/.test(line)), false);
  const spoken = speakPrices(["Épilation Laser : 120 €"]);
  assert.equal(spoken.includes("120"), true);
  const guarded = commercialGuard({
    reply: "Le tarif du épilation laser est de 120 €.",
    policy,
    offer: "Épilation Laser",
    text: ZONE_MESSAGE,
    selectedLines: selected.lines,
  });
  assert.equal(guarded.ok, false);
});

test("après les zones, Seya reprend l'offre sans inventer de tarif", () => {
  const policy = saintJustLike();
  const steered = advanceProspectTurn({
    text: ZONE_MESSAGE,
    previousSeya: "Quelle zone souhaitez-vous traiter ?",
    policy,
    offer: "bilan + test offert",
    draft: "Dites-moi ce que vous souhaitez éclaircir.",
    firstName: "Camille",
  });
  assert.equal(String(steered.reply || "").includes("120"), false);
  assert.match(String(steered.reply || ""), /demi-jambes|aisselles/i);
  assert.match(String(steered.reply || ""), /bilan \+ test offert/i);
  assert.match(String(steered.reply || ""), /objectif/i);
});

test("sans tarif de zone, Seya oriente vers l'experte", () => {
  const policy = saintJustLike();
  const steered = advanceProspectTurn({
    text: FOLLOW_UP,
    previousSeya: "Quelle zone souhaitez-vous traiter ?",
    policy,
    offer: "Épilation Laser",
    history: [{ author: "lead", text: ZONE_MESSAGE }],
    draft: "Le tarif du épilation laser est de 120 €.",
    firstName: "Camille",
  });
  assert.equal(String(steered.reply || "").includes("120"), false);
  assert.match(String(steered.reply || TEAM_QUESTION_REPLY), /experte/i);
});

test("la conversation Saint-Just rejouée n'annonce plus 120 €", async () => {
  const policy = saintJustLike();
  const first = await decideTurn({
    policy,
    memory: emptyMemory(),
    text: ZONE_MESSAGE,
    history: [],
    offer: "bilan + test offert",
    agenda: { appointments: [] },
    now: new Date("2026-12-21T19:00:00.000Z"),
    complete: scriptedComplete,
    simulator: true,
  });
  const firstSafe = secureCommercialReply({
    reply: first.reply,
    policy,
    offer: "bilan + test offert",
    text: ZONE_MESSAGE,
  });
  assert.equal(String(firstSafe).includes("120"), false);
  const second = await decideTurn({
    policy,
    memory: first.memory,
    text: FOLLOW_UP,
    history: [
      { author: "lead", text: ZONE_MESSAGE },
      { author: "seya", text: firstSafe },
    ],
    offer: "Épilation Laser",
    agenda: { appointments: [] },
    now: new Date("2026-12-21T19:01:00.000Z"),
    complete: scriptedComplete,
    simulator: true,
  });
  const secondSafe = secureCommercialReply({
    reply: second.reply,
    policy,
    offer: "Épilation Laser",
    text: FOLLOW_UP,
    history: [{ text: ZONE_MESSAGE }],
  });
  assert.equal(String(second.reply).includes("120"), false);
  assert.equal(String(secondSafe).includes("120"), false);
  assert.doesNotMatch(String(second.reply), /montant net/i);
});

test("un tarif de zone enregistré peut être annoncé, pas le tarif générique", () => {
  const policy = otherCenter();
  const selected = selectPriceLines({
    policy,
    offer: "Épilation laser",
    text: "Quel est le prix pour les demi-jambes ?",
  });
  assert.equal(selected.lines.some((line) => /80/.test(line)), true);
  assert.equal(selected.lines.some((line) => /120/.test(line)), false);
});

test("un soin non laser garde son tarif exact", () => {
  const policy = saintJustLike();
  const selected = selectPriceLines({
    policy,
    offer: "Hydrafacial",
    text: "C'est combien l'Hydrafacial ?",
  });
  assert.equal(selected.lines.some((line) => /90/.test(line)), true);
  const cryo = selectPriceLines({
    policy,
    offer: "Cryolipolyse",
    text: "C'est combien la Cryolipolyse ?",
  });
  assert.equal(cryo.lines.some((line) => /150/.test(line)), true);
  assert.equal(cryo.lines.some((line) => /120/.test(line)), false);
  const other = selectPriceLines({
    policy: otherCenter(),
    offer: "Hydrafacial",
    text: "C'est combien ?",
  });
  assert.equal(other.lines.some((line) => /79/.test(line)), true);
  assert.equal(other.lines.some((line) => /90/.test(line)), false);
});

test("le contrôle refuse un montant juste collé à la mauvaise zone", () => {
  const policy = otherCenter();
  const selected = selectPriceLines({
    policy,
    offer: "Épilation laser",
    text: "Quel est le prix pour les demi-jambes ?",
  });
  assert.equal(commercialGuard({
    reply: "Pour les aisselles, c'est 80 €.",
    policy,
    offer: "Épilation laser",
    text: "Quel est le prix pour les demi-jambes ?",
    selectedLines: selected.lines,
  }).ok, false);
  assert.equal(commercialGuard({
    reply: "Les demi-jambes sont à 80 €.",
    policy,
    offer: "Épilation laser",
    text: "Quel est le prix pour les demi-jambes ?",
    selectedLines: selected.lines,
  }).ok, true);
});

test("un acompte enregistré reste autorisé", () => {
  const policy = policyFromCenter({
    id: "center-acompte",
    name: "Institut Acompte",
    settings: {
      public: {
        services: [{ name: "Hydrafacial", price: 90, duration: 45, visible: true, depositEnabled: true, depositAmount: 30 }],
      },
      seya: { seyaMission: "qualify_callback" },
    },
  });
  assert.equal(commercialGuard({
    reply: "L'acompte est de 30 €.",
    policy,
    offer: "Hydrafacial",
    text: "Il faut un acompte ?",
    selectedLines: [],
  }).ok, true);
});

test("sans zone, un tarif laser enregistré peut être dit seulement s'il n'est pas réservé après bilan", () => {
  const open = policyFromCenter({
    id: "center-laser-ouvert",
    name: "Institut Laser",
    settings: {
      public: { services: [{ name: "Épilation Laser", price: 120, duration: 30, visible: true }] },
      seya: { seyaMission: "qualify_callback", priceDisclosure: { mode: "packages_on_request" } },
    },
  });
  assert.equal(selectPriceLines({
    policy: open,
    offer: "Épilation Laser",
    text: "C'est combien l'épilation laser ?",
  }).lines.some((line) => /120/.test(line)), true);
  assert.equal(selectPriceLines({
    policy: saintJustLike(),
    offer: "Épilation Laser",
    text: "C'est combien l'épilation laser ?",
  }).lines.some((line) => /120/.test(line)), false);
});

test("le contrôle refuse remise, séances inventées et promesse", () => {
  const policy = saintJustLike();
  assert.equal(commercialGuard({
    reply: "Je peux vous faire 20 % de remise.",
    policy,
    offer: "Hydrafacial",
    text: "C'est trop cher",
    selectedLines: [],
  }).ok, false);
  assert.equal(commercialGuard({
    reply: "Il faut compter 6 séances.",
    policy,
    offer: "Épilation Laser",
    text: FOLLOW_UP,
    selectedLines: [],
  }).ok, false);
  assert.equal(commercialGuard({
    reply: "Le résultat est garanti.",
    policy,
    offer: "Épilation Laser",
    text: "Ça marche ?",
    selectedLines: [],
  }).ok, false);
});

test("le parcours V1 puis contrôle avant envoi n'annonce pas 120 € pour les demi-jambes", () => {
  const policy = saintJustLike();
  const seya = {
    engine: "v1",
    seyaMission: "qualify_callback",
    priceDisclosure: { mode: "packages_on_request" },
    treatmentBriefs: [
      {
        name: "Épilation Laser",
        brief: "Le bilan pilaire est offert. Pas de tarif fixe à la séance.",
        pricing: { bilan: "offert", sessionPolicy: "after_bilan" },
      },
    ],
  };
  const conversation = {
    messages: [{ author: "seya", text: "Quelle zone souhaitez-vous traiter en épilation laser ?" }],
    qualification: { need: "bilan + test offert" },
    treatment: "Épilation Laser",
    status: "En cours",
  };
  const first = applyLeadReply(conversation, ZONE_MESSAGE, seya, [], { centerName: policy.centerName });
  const firstReply = [...(first.conversation.messages || [])].reverse().find((item) => item.author === "seya")?.text || "";
  const steered = advanceProspectTurn({
    text: ZONE_MESSAGE,
    previousSeya: "Quelle zone souhaitez-vous traiter en épilation laser ?",
    policy,
    offer: "bilan + test offert",
    draft: firstReply,
    firstName: "Camille",
  });
  const safe = secureReply({
    reply: steered.reply || firstReply,
    policy,
    offer: "bilan + test offert",
    text: ZONE_MESSAGE,
  });
  assert.equal(String(safe).includes("120"), false);
  const follow = applyLeadReply(first.conversation, FOLLOW_UP, seya, [], { centerName: policy.centerName });
  const followReply = [...(follow.conversation.messages || [])].reverse().find((item) => item.author === "seya")?.text || "";
  const followSteered = advanceProspectTurn({
    text: FOLLOW_UP,
    previousSeya: safe,
    policy,
    offer: "Épilation Laser",
    history: first.conversation.messages,
    draft: followReply,
    firstName: "Camille",
  });
  const followSafe = secureReply({
    reply: followSteered.reply || followReply,
    policy,
    offer: "Épilation Laser",
    text: FOLLOW_UP,
    history: first.conversation.messages,
  });
  assert.equal(String(followSafe).includes("120"), false);
});

test("une zone citée seulement par Seya n'élargit pas le tarif demandé", () => {
  const policy = otherCenter();
  const selected = selectPriceLines({
    policy,
    offer: "Épilation laser",
    text: "Quel est le prix pour les demi-jambes ?",
    context: "Je souhaite les demi-jambes",
  });
  assert.equal(selected.lines.some((line) => /80/.test(line)), true);
  assert.equal(commercialGuard({
    reply: "Les jambes entières sont à 80 €.",
    policy,
    offer: "Épilation laser",
    text: "Quel est le prix pour les demi-jambes ?",
    history: [
      { author: "lead", text: "Je souhaite les demi-jambes" },
      { author: "seya", text: "Nous faisons aussi les jambes entières et le maillot." },
    ],
    selectedLines: selected.lines,
  }).ok, false);
});

test("un montant déjà annoncé par Seya n'autorise pas à le répéter", () => {
  const policy = saintJustLike();
  const verdict = commercialGuard({
    reply: "Comme indiqué, c'est 120 €.",
    policy,
    offer: "Épilation Laser",
    text: FOLLOW_UP,
    history: [{ author: "seya", text: "Le tarif du épilation laser est de 120 €." }],
    selectedLines: [],
  });
  assert.equal(verdict.ok, false);
});
