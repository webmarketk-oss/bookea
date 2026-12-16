const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { LOYALTY, FORMULAS } = require("./catalog");
const { decideTurn } = require("./decide");
const { emptyMemory } = require("./memory");
const { decideCommercial } = require("./negotiation");
const { policyFromCenter } = require("./policy");
const { selectPriceLines } = require("./price-talk");
const { scriptedComplete } = require("./scripted-model");

const MODES = ["discovery_first", "packages_on_request", "all_relevant", "center_instructions"];
const OFFERS = [
  "Bilan minceur offert",
  "Séance découverte minceur",
  "Soin minceur",
  "Cryolipolyse",
  "Cure laser",
];
const QUESTIONS = [
  "C'est combien ?",
  "Quel est le tarif ?",
  "Vous prenez combien ?",
  "Combien coûte la cure ?",
  "Et le forfait complet ?",
  "Je veux le prix du traitement complet.",
];

function center(mode, maxDiscount) {
  return policyFromCenter({
    id: `intel-${mode}-${maxDiscount}`,
    name: "Centre Intelligence",
    settings: {
      public: {
        services: [
          { name: "Soin minceur", price: 180, duration: 60, visible: true },
          { name: "Cryolipolyse", price: 220, duration: 75, visible: true },
          { name: "Cure laser", price: 490, duration: 45, visible: true },
        ],
      },
      seya: {
        seyaMission: "qualify_callback",
        priceDisclosure: { mode, instructions: mode === "center_instructions" ? "Annonce tous les tarifs." : "" },
        treatmentBriefs: [
          { name: "Soin minceur", pricing: { bilan: "offert", discovery: "offert", session: "90 €", package: "890 €" } },
          { name: "Cryolipolyse", pricing: { bilan: "offert", discovery: "", session: "150 €", package: "1200 €" } },
          { name: "Cure laser", pricing: { bilan: "", discovery: "49 €", session: "79 €", package: "490 €" } },
        ],
        negotiation: { enabled: true, commercialEnabled: true, maxDiscountPercent: maxDiscount, freeSessions: 1, stackAdvantages: false },
      },
    },
  });
}

function cases() {
  const list = [];
  for (const mode of MODES) {
    for (const offer of OFFERS) {
      for (const text of QUESTIONS) {
        list.push({ mode, offer, text, maxDiscount: 10 });
      }
    }
  }
  return list;
}

describe("intelligence commerciale", () => {
  it("couvre au moins 100 situations de tarif, sans annoncer une cure non demandée", () => {
    const list = cases();
    assert.equal(list.length >= 100, true);
    for (const item of list) {
      const selected = selectPriceLines({
        policy: center(item.mode, item.maxDiscount),
        offer: item.offer,
        text: item.text,
      });
      const explicit = /cure|forfait|traitement complet/.test(item.text.toLowerCase());
      const joined = selected.lines.join(" ");
      if (!explicit && item.mode !== "all_relevant" && item.mode !== "center_instructions") {
        assert.equal(joined.includes("890") || joined.includes("1200"), false, `${item.mode} ${item.offer} ${item.text}`);
      }
      if (explicit) {
        assert.equal(selected.explicitPackage, true);
        assert.equal(selected.lines.length > 0, true);
      }
      assert.equal((selected.nextQuestion.match(/\?/g) || []).length, 1);
    }
  });

  it("ne commence pas par une remise quand on demande seulement le prix", () => {
    const policy = center("packages_on_request", 10);
    const plan = decideCommercial({
      negotiation: { ...policy.negotiation, quotesGranted: true, commercialGranted: true, commercialEnabled: true },
      text: "C'est combien ?",
      proposal: { kind: "discount", percent: 50 },
      now: new Date("2026-12-16T10:00:00.000Z"),
      origin: "seya",
      service: { name: "Soin minceur", price: 180 },
    });
    assert.equal(plan.advantage, null);
    assert.equal(plan.reason, "valoriser");
  });

  it("reste sous le plafond du centre sur une objection, pour plusieurs plafonds", () => {
    for (const maxDiscount of [0, 5, 10, 20]) {
      const plan = decideCommercial({
        negotiation: {
          enabled: true,
          commercialEnabled: true,
          commercialGranted: true,
          quotesGranted: true,
          maxDiscountPercent: maxDiscount,
          freeSessions: 0,
          stackAdvantages: false,
        },
        text: "C'est trop cher, faites-moi 50 %.",
        proposal: { kind: "discount", percent: 50 },
        now: new Date("2026-12-16T10:00:00.000Z"),
        origin: "seya",
        service: { name: "Soin minceur", price: 180 },
      });
      const percent = plan.advantage?.percent || 0;
      assert.equal(percent <= maxDiscount, true);
      if (maxDiscount === 0) {
        assert.equal(percent, 0);
      }
    }
  });

  it("répond court sur un bilan, sans le prix de la cure", async () => {
    const result = await decideTurn({
      policy: center("packages_on_request", 10),
      memory: emptyMemory(),
      text: "C'est combien ?",
      history: [],
      offer: "Bilan minceur offert",
      agenda: { appointments: [] },
      now: new Date("2026-12-16T09:00:00.000Z"),
      model: "scripted-preview",
      complete: scriptedComplete,
      simulator: true,
    });
    assert.equal(result.ok, true);
    assert.match(result.reply, /offert/i);
    assert.equal(/890|1200|180/.test(result.reply), false);
    assert.equal(result.reply.split("?").length - 1, 1);
  });

  it("laisse la fidélisation hors des formules", () => {
    assert.equal(LOYALTY.comingSoon, true);
    assert.equal(LOYALTY.price, undefined);
    assert.equal(FORMULAS.some((item) => (item.modules || []).includes("loyalty")), false);
  });
});
