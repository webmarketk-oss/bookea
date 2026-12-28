const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { decideTurn } = require("./decide");
const { emptyMemory } = require("./memory");
const { policyFromCenter } = require("./policy");
const { selectPriceLines, speakPrices } = require("./price-talk");
const { scriptedComplete } = require("./scripted-model");
const { createToolbelt } = require("./tools");

function center(mode, instructions = "") {
  return {
    id: "price-center",
    name: "Centre Tarif",
    slug: "centre-tarif",
    settings: {
      agenda: { hours: [] },
      public: {
        services: [{ name: "Soin minceur", price: 180, duration: 60, visible: true }],
      },
      seya: {
        seyaMission: "qualify_callback",
        priceDisclosure: { mode, instructions },
        treatmentBriefs: [
          {
            name: "Soin minceur",
            brief: "Commencer par le bilan.",
            pricing: { bilan: "offert", discovery: "offert", session: "90 €", package: "890 €" },
          },
        ],
      },
    },
  };
}

function plan(mode, offer, text, instructions) {
  return selectPriceLines({ policy: policyFromCenter(center(mode, instructions)), offer, text });
}

async function reply(mode, offer, text) {
  const result = await decideTurn({
    policy: policyFromCenter(center(mode)),
    memory: emptyMemory(),
    text,
    history: [],
    offer,
    agenda: { appointments: [] },
    now: new Date("2026-12-16T09:00:00.000Z"),
    model: "scripted-preview",
    complete: scriptedComplete,
    simulator: true,
  });
  return result;
}

describe("communication des tarifs", () => {
  it("annonce d'abord le bilan de l'offre, pas la cure", () => {
    const selected = plan("packages_on_request", "Bilan minceur offert", "C'est combien ?");
    assert.equal(selected.lines.includes("Bilan : offert"), true);
    assert.equal(selected.lines.some((line) => line.includes("890")), false);
    assert.equal(selected.lines.some((line) => line.includes("180")), false);
  });

  it("donne la cure quand elle est demandée, même en mode découverte", () => {
    const selected = plan("discovery_first", "Bilan minceur offert", "Combien coûte la cure complète ?");
    assert.equal(selected.lines.some((line) => line.includes("890")), true);
    assert.equal(selected.lines.some((line) => line.includes("offert")), false);
  });

  it("communique le tarif enregistré du soin dès qu'un prix est demandé", () => {
    const selected = plan("all_relevant", "Soin minceur", "C'est combien ?");
    assert.equal(selected.lines.some((line) => line.includes("90")), true);
    const cure = plan("all_relevant", "Soin minceur", "Combien coûte la cure ?");
    assert.equal(cure.lines.some((line) => line.includes("890")), true);
    const hidden = plan("packages_on_request", "Soin minceur", "Bonjour, je voudrais un renseignement.");
    assert.equal(hidden.lines.some((line) => line.includes("890")), false);
    const startingOnly = selectPriceLines({
      policy: policyFromCenter({
        id: "starting-only",
        name: "Centre Départ",
        settings: {
          seya: {
            seyaMission: "qualify_callback",
            priceDisclosure: { mode: "packages_on_request" },
            treatmentBriefs: [{ name: "Soin minceur", pricing: { bilan: "offert", package: "à partir de 500 euros" } }],
          },
        },
      }),
      offer: "Soin minceur",
      text: "C'est combien ?",
    });
    assert.equal(startingOnly.lines.some((line) => line.includes("500")), true);
  });

  it("suit une consigne du centre, sans cacher une cure demandée", () => {
    const open = plan("center_instructions", "Bilan minceur offert", "C'est combien ?", "Annonce tous les tarifs dès la première question.");
    assert.equal(open.lines.some((line) => line.includes("890")), false);
    const closed = plan("center_instructions", "Bilan minceur offert", "Et le forfait, c'est combien ?", "Ne parle que du bilan.");
    assert.equal(closed.lines.some((line) => line.includes("890")), true);
  });

  it("reste courte et ne pousse pas un créneau sur une mission de rappel", async () => {
    const result = await reply("packages_on_request", "Bilan minceur offert", "C'est combien ?");
    assert.equal(result.ok, true);
    assert.match(result.reply, /offert/i);
    assert.equal(/890|180|90/.test(result.reply), false);
    assert.equal(result.reply.split("?").length - 1 <= 1, true);
    assert.equal(/créneau/i.test(result.reply), false);
    assert.equal(speakPrices(["Bilan : offert"]), "Le bilan est offert et sans engagement.");
  });

  it("refuse une cure qui n'est pas dans les tarifs autorisés pour ce tour", () => {
    const policy = policyFromCenter(center("discovery_first"));
    const belt = createToolbelt({
      policy,
      memory: emptyMemory(),
      agenda: { appointments: [] },
      now: new Date("2026-12-16T09:00:00.000Z"),
      simulator: true,
      text: "C'est combien ?",
    });
    belt.setOffer("Bilan minceur offert");
    belt.execute("read_facts", { offer: "Cure" });
    const refused = belt.execute("commit", { action: "reply", reply: "La cure est à 890 €." });
    assert.equal(refused.accepted, false);
  });

  it("annonce chaque soin nommé, et garde le parcours si aucun soin n'est nommé", () => {
    const policy = policyFromCenter({
      id: "price-center",
      name: "Centre Tarif",
      settings: {
        public: {
          services: [
            { name: "Soin visage", price: 49, duration: 45, visible: true },
            { name: "Soin minceur", price: 180, duration: 60, visible: true },
          ],
        },
        seya: { seyaMission: "qualify_callback", priceDisclosure: { mode: "packages_on_request" } },
      },
    });
    const both = selectPriceLines({
      policy,
      offer: "Soin minceur",
      text: "C'est combien le soin visage et le soin minceur ?",
    });
    assert.equal(both.lines.some((line) => line.includes("49")), true);
    assert.equal(both.lines.some((line) => line.includes("180")), true);
    const journey = selectPriceLines({ policy, offer: "Soin minceur", text: "C'est combien ?" });
    assert.equal(journey.lines.some((line) => line.includes("180")), true);
    assert.equal(journey.lines.some((line) => line.includes("49")), false);
  });
});
