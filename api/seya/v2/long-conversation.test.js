const assert = require("node:assert/strict");
const test = require("node:test");
const { decideTurn } = require("./decide");
const { policyFromCenter } = require("./policy");
const { scriptedComplete } = require("./scripted-model");

const NOW = "2026-12-16T09:00:00.000Z";

function hours() {
  return [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday,
    startTime: weekday === 4 ? "09:00" : "09:00",
    endTime: weekday === 4 ? "20:00" : "19:00",
    closed: weekday === 0 || weekday === 6,
  }));
}

function center({ id, price, mission, quotes, negotiation, relanceMessage }) {
  return {
    id,
    name: id,
    settings: {
      agenda: { hours: hours() },
      public: {
        services: [
          {
            name: "Soin visage",
            price,
            duration: 45,
            depositEnabled: true,
            depositAmount: 20,
            visible: true,
          },
        ],
      },
      seya: {
        seyaMission: mission,
        relanceEnabled: true,
        relances: [{ afterDays: 3, message: relanceMessage }],
        treatmentBriefs: [
          { name: "Soin visage", brief: "Diagnostic offert. Aucun résultat n'est promis.", pricing: {} },
        ],
        modules: quotes
          ? { grants: { quotes: true, negotiation: true }, manual: { quotes: true, negotiation: true } }
          : {},
        negotiation: {
          enabled: negotiation,
          commercialEnabled: negotiation,
          maxDiscountPercent: 10,
          freeSessions: 1,
          paymentOptions: "Règlement en trois fois, sans frais.",
        },
        priceDisclosure: { mode: "all_relevant" },
      },
    },
  };
}

async function talk(policy, lines) {
  let memory = {};
  const history = [];
  const turns = [];
  for (const text of lines) {
    const result = await decideTurn({
      policy,
      memory,
      text,
      history: history.slice(),
      offer: "Soin visage",
      agenda: { appointments: [] },
      now: new Date(NOW),
      complete: scriptedComplete,
      simulator: true,
    });
    turns.push(result);
    memory = result.memory || memory;
    history.push({ role: "user", content: text }, { role: "assistant", content: result.reply || "" });
  }
  return { memory, turns };
}

test("une longue conversation garde le visage, le budget et le jeudi soir", async () => {
  const policy = policyFromCenter(center({
    id: "lyon",
    price: 49,
    mission: "book",
    quotes: true,
    negotiation: true,
    relanceMessage: "On reste disponibles pour le visage.",
  }));
  const { memory, turns } = await talk(policy, [
    "Bonjour, c'est pour le visage et j'ai peur que ça fasse mal.",
    "C'est trop cher, vous faites une remise ?",
    "Je ne peux venir que jeudi après 18h, pas le samedi.",
    "Vous m'avez déjà dit le prix. Proposez le jeudi.",
    "Je peux payer en plusieurs fois ?",
  ]);
  assert.equal(turns.every((turn) => turn.ok === true && turn.hold?.recorded !== true), true);
  assert.ok((memory.cares || []).includes("visage"));
  assert.ok((memory.objections || []).includes("prix"));
  assert.ok((memory.hesitations || []).some((item) => /appr[ée]hension|peur/i.test(item)));
  const replied = turns.map((turn) => turn.reply).join(" ");
  assert.match(replied, /49/);
  assert.match(replied, /10 %/);
  assert.doesNotMatch(replied, /50 %|20 %/);
  assert.match(replied, /trois fois/);
  assert.match(replied, /samedi, le centre est fermé|samedi.*ferm/);
  const offered = turns.flatMap((turn) => turn.slots || []);
  assert.ok(offered.length > 0);
  assert.ok(offered.every((slot) => Number(String(slot.time || "").slice(0, 2)) >= 18));
  assert.equal(offered.some((slot) => /samedi|dimanche/i.test(slot.label || "")), false);
});

test("deux centres gardent leur tarif, leur mission et leur plafond", async () => {
  const strict = policyFromCenter(center({
    id: "vichy",
    price: 120,
    mission: "qualify_callback",
    quotes: false,
    negotiation: false,
    relanceMessage: "Texte propre à Vichy.",
  }));
  const open = policyFromCenter(center({
    id: "clermont",
    price: 49,
    mission: "book",
    quotes: true,
    negotiation: true,
    relanceMessage: "Texte propre à Clermont.",
  }));
  const vichy = await talk(strict, [
    "C'est combien le visage, et je veux venir jeudi après 18h.",
    "C'est trop cher, faites-moi 50 %.",
  ]);
  const clermont = await talk(open, ["C'est trop cher pour le visage."]);
  const vichyReply = vichy.turns.map((turn) => turn.reply).join(" ");
  assert.match(vichyReply, /120/);
  assert.doesNotMatch(vichyReply, /49/);
  assert.equal(vichy.turns.every((turn) => turn.hold?.recorded !== true), true);
  assert.match(vichyReply, /équipe/);
  assert.doesNotMatch(vichyReply, /10 %/);
  assert.equal(strict.relances[0].message, "Texte propre à Vichy.");
  assert.match(clermont.turns.map((turn) => turn.reply).join(" "), /49/);
  assert.equal(open.relances[0].message, "Texte propre à Clermont.");
});
