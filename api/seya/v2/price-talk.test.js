const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { decideTurn } = require("./decide");
const { emptyMemory } = require("./memory");
const { policyFromCenter } = require("./policy");
const { offerForConversation, offerForTurn, selectPriceLines, speakPrices } = require("./price-talk");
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
    assert.equal(speakPrices(["Bilan : offert"]), "Le bilan est offert.");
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

  it("retrouve le tarif d'une offre globale sans la découper, y compris depuis le libellé", () => {
    const policy = policyFromCenter({
      id: "offer-center",
      name: "Centre Offre",
      settings: {
        seya: {
          seyaMission: "book",
          priceDisclosure: { mode: "packages_on_request" },
          offerMaps: [
            { match: "visage", label: "Bilan + soin découverte à 80€" },
            { match: "cryothérapie", label: "3 séances corps entier à 87€" },
          ],
          treatmentBriefs: [
            {
              name: "Soin visage",
              brief: "Le diagnostic et le soin découverte forment une seule offre.",
              pricing: { bilan: "80€", discovery: "80€", sessionPolicy: "after_bilan" },
            },
            {
              name: "Cryo",
              brief: "Séance découverte à 79€.",
              pricing: { bilan: "79€", discovery: "79€", sessionPolicy: "after_bilan" },
            },
            {
              name: "Cryothérapie",
              brief: "3 séances à 87€. Une séance à l'unité à 29€.",
              pricing: { bilan: "29€", discovery: "29€", session: "29€", sessionPolicy: "after_bilan" },
            },
          ],
        },
      },
    });
    const visage = selectPriceLines({ policy, offer: "Bilan + soin découverte à 80€", text: "C'est combien le bilan et le soin découverte ?" });
    assert.equal(visage.lines.length, 1);
    assert.equal(visage.lines[0].includes("80"), true);
    assert.equal(visage.lines.some((line) => /bilan/i.test(line) && /découverte|decouverte/i.test(line)), false);
    const pack = selectPriceLines({ policy, offer: "3 séances corps entier à 87€", text: "C'est 87 € les trois séances ?" });
    assert.equal(pack.lines.some((line) => line.includes("87")), true);
    assert.equal(pack.lines.some((line) => line.includes("79")), false);
    const unit = selectPriceLines({ policy, offer: "3 séances corps entier à 87€", text: "Combien coûte une séance à l'unité ?" });
    assert.equal(unit.lines.some((line) => line.includes("29")), true);
    assert.equal(unit.lines.some((line) => line.includes("87")), false);
  });

  it("reprend l'axe nommé dans le dernier message et ne découpe pas une offre globale", () => {
    const policy = policyFromCenter({
      id: "switch-center",
      name: "Centre Axes",
      settings: {
        seya: {
          seyaMission: "book",
          priceDisclosure: { mode: "packages_on_request" },
          offerMaps: [
            { match: "Laser", label: "bilan laser + séance aisselles, maillot et demi-jambes à 99€" },
            { match: "visage", label: "Bilan + soin découverte à 80€" },
          ],
          treatmentBriefs: [
            {
              name: "Laser",
              brief: "Bilan et séance à 99€ pour l'ensemble.",
              pricing: { bilan: "99€", discovery: "99€", sessionPolicy: "after_bilan" },
            },
            {
              name: "Soin visage",
              brief: "Diagnostic et soin découverte à 80€.",
              pricing: { bilan: "80€", discovery: "80€", sessionPolicy: "after_bilan" },
            },
          ],
        },
      },
    });
    assert.equal(offerForTurn(policy, "Laser", "Et le soin visage, c'est le même prix ?"), "Soin visage");
    const switched = selectPriceLines({
      policy,
      offer: "bilan laser + séance aisselles, maillot et demi-jambes à 99€",
      text: "Et le soin visage, c'est le même prix ?",
      history: [{ author: "lead", text: "Quel est le tarif du laser aisselles ?" }],
    });
    assert.equal(switched.lines.some((line) => line.includes("80")), true);
    assert.equal(switched.lines.some((line) => line.includes("99")), false);
    const bundled = selectPriceLines({
      policy,
      offer: "bilan laser + séance aisselles, maillot et demi-jambes à 99€",
      text: "Et le tarif de cette offre laser ?",
      history: [{ author: "lead", text: "Les aisselles et le maillot." }],
    });
    assert.equal(bundled.lines.length, 1);
    assert.equal(bundled.lines[0].includes("99"), true);
    assert.equal(bundled.lines.filter((line) => line.includes("99")).length, 1);
  });

  it("garde la campagne Minceur et ignore une cryothérapie refusée", () => {
    const policy = policyFromCenter({
      id: "bouscat-axes",
      name: "Centre Axes",
      settings: {
        public: {
          services: [
            { name: "bilan + une séance découverte minceur", duration: 90, visible: true },
            { name: "bilan minceur complet + séance découverte cryo à 79€", duration: 90, visible: true },
            { name: "3 Séance cryothérapie corps entier à 87€", duration: 30, visible: true },
          ],
        },
        seya: {
          seyaMission: "book",
          offerMaps: [
            { match: "Minceur", label: "pour un bilan et une séance découverte minceur" },
            { match: "Soin minceur", label: "bilan minceur complet + séance découverte cryo à 79€" },
            { match: "cryothérapie", label: "3 Séance cryothérapie corps entier à 87€" },
          ],
          treatmentBriefs: [
            { name: "Soin minceur", title: "Bilan minceur", brief: "Bilan minceur." },
            { name: "Cryo", title: "Bilan cryo", brief: "Cryolipolyse." },
            { name: "Cryothérapie", title: "Cryothérapie", brief: "Corps entier." },
          ],
        },
      },
    });
    assert.equal(
      offerForConversation(policy, "pour un bilan et une séance découverte minceur", "Bonjour, je voudrais un bilan minceur pour le ventre.", []),
      "pour un bilan et une séance découverte minceur",
    );
    assert.equal(
      offerForConversation(policy, "Cryo", "Bonjour, je voudrais la cryo pour le ventre, pas la cryothérapie corps entier.", []),
      "Cryo",
    );
  });
});
