const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { describe, it } = require("node:test");
const { LOYALTY, FORMULAS } = require("./catalog");
const { decideConfirmation } = require("./confirmation");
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
      const discovery = /bilan|découverte|decouverte|essai/i.test(item.offer);
      const joined = selected.lines.join(" ");
      if (!explicit && discovery) {
        assert.equal(joined.includes("890") || joined.includes("1200"), false, `${item.mode} ${item.offer} ${item.text}`);
      }
      if (!discovery && /combien|tarif|prix|coûte|coute/i.test(item.text)) {
        assert.equal(selected.lines.length > 0, true, `${item.mode} ${item.offer} ${item.text}`);
      }
      if (!explicit && !discovery && selected.lines.some((line) => /Cure :/.test(line) && /890|1200/.test(line))) {
        const onlyStarting = selected.lines.every((line) => /a partir|à partir|selon /i.test(line) || !/890|1200/.test(line));
        assert.equal(onlyStarting, true, `${item.mode} ${item.offer} ${item.text}`);
      }
      if (explicit) {
        assert.equal(selected.explicitPackage, true);
        assert.equal(selected.lines.length > 0, true);
      }
      assert.equal((selected.nextQuestion.match(/\?/g) || []).length <= 1, true);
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
        quoteFollowUp: true,
      });
      const percent = plan.advantage?.percent || 0;
      assert.equal(percent <= maxDiscount, true);
      if (maxDiscount === 0) {
        assert.equal(percent, 0);
      }
      const classic = decideCommercial({
        negotiation: {
          enabled: true,
          commercialEnabled: true,
          commercialGranted: true,
          quotesGranted: true,
          maxDiscountPercent: maxDiscount,
        },
        text: "C'est trop cher, faites-moi 50 %.",
        proposal: { kind: "discount", percent: 50 },
        now: new Date("2026-12-16T10:00:00.000Z"),
        origin: "seya",
        service: { name: "Soin minceur", price: 180 },
      });
      assert.equal(classic.advantage, null);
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
    assert.equal(/regarde un créneau/i.test(result.reply), false);
    assert.equal(result.reply.split("?").length - 1 <= 1, true);
  });

  it("laisse la fidélisation hors des formules", () => {
    assert.equal(LOYALTY.comingSoon, true);
    assert.equal(LOYALTY.price, undefined);
    assert.equal(FORMULAS.some((item) => (item.modules || []).includes("loyalty")), false);
  });

  it("distingue une séance d'essai d'un soin découverte", () => {
    const policy = center("packages_on_request", 10);
    const essai = selectPriceLines({
      policy,
      offer: "Séance d'essai laser",
      text: "C'est combien ?",
    });
    assert.equal(essai.discoveryOffer, false);
    assert.equal(essai.lines.some((line) => line.startsWith("Cure :")), false);
    assert.equal(/890|1200/.test(essai.lines.join(" ")), false);

    const decouverte = selectPriceLines({
      policy,
      offer: "Soin découverte",
      text: "C'est combien ?",
    });
    assert.equal(decouverte.discoveryOffer, true);
    assert.equal(/890|1200|490/.test(decouverte.lines.join(" ")), false);
  });

  it("annonce le règlement enregistré par le centre", () => {
    const recorded = decideCommercial({
      negotiation: {
        enabled: true,
        commercialEnabled: true,
        commercialGranted: true,
        quotesGranted: true,
        paymentOptions: "Règlement en 4 fois.",
      },
      text: "Je peux payer en plusieurs fois ?",
      now: new Date("2026-12-16T10:00:00.000Z"),
      origin: "seya",
      service: { name: "Soin minceur", price: 180 },
    });
    assert.equal(recorded.reason, "paiement");
    assert.equal(recorded.replyHint, "Règlement en 4 fois.");
    assert.equal(recorded.advantage, null);

    const missing = decideCommercial({
      negotiation: {
        enabled: true,
        commercialEnabled: true,
        commercialGranted: true,
        quotesGranted: true,
      },
      text: "Un paiement en plusieurs fois est possible ?",
      now: new Date("2026-12-16T10:00:00.000Z"),
      origin: "seya",
      service: { name: "Soin minceur", price: 180 },
    });
    assert.equal(
      missing.replyHint,
      "Je n’ai pas de facilité de paiement renseignée pour ce centre.",
    );
    assert.doesNotMatch(missing.replyHint, /plusieurs fois|trois fois|4 fois/i);
    assert.equal(/trois fois/i.test(missing.replyHint), false);
  });

  it("n'emprunte ni la remise ni les tarifs d'un autre centre", () => {
    const closed = decideCommercial({
      negotiation: {
        enabled: true,
        commercialGranted: false,
        maxDiscountPercent: 10,
        quotesGranted: true,
      },
      text: "C'est trop cher, faites-moi 50 %.",
      proposal: { kind: "discount", percent: 50 },
      now: new Date("2026-12-16T10:00:00.000Z"),
      origin: "seya",
      service: { name: "Soin minceur", price: 180 },
      quoteFollowUp: true,
    });
    assert.equal(closed.advantage, null);
    assert.match(closed.replyHint, /aucune remise/);

    const neighbor = policyFromCenter({
      id: "centre-voisin",
      name: "Centre voisin",
      settings: {
        public: {
          services: [{ name: "Cure laser", price: 490, duration: 45, visible: true }],
        },
        seya: {
          priceDisclosure: { mode: "all_relevant" },
          treatmentBriefs: [
            { name: "Cure laser", pricing: { session: "79 €", package: "490 €" } },
          ],
        },
      },
    });
    const here = selectPriceLines({
      policy: center("packages_on_request", 10),
      offer: "Cure laser",
      text: "Combien coûte la cure ?",
    });
    const there = selectPriceLines({
      policy: neighbor,
      offer: "Cure laser",
      text: "Combien coûte la cure ?",
    });
    assert.equal(here.lines.some((line) => line.includes("490")), true);
    assert.equal(/890|1200/.test(here.lines.join(" ")), false);
    assert.equal(/890|1200/.test(there.lines.join(" ")), false);
    assert.equal(there.lines.some((line) => line.includes("490")), true);
  });

  it("laisse le rendez-vous en place quand le client ne répond pas", () => {
    const silence = decideConfirmation({
      granted: true,
      unanswered: true,
      confirmation: { enabled: true, cancelIfUnanswered: false, instructions: "Confirmer avec le prénom." },
      appointment: {
        id: "rdv-1",
        at: "2026-12-20T10:00:00.000Z",
        status: "scheduled",
        price: 490,
      },
      now: new Date("2026-12-16T10:00:00.000Z"),
    });
    assert.equal(silence.reason, "silence");
    assert.equal(silence.cancelled, false);
    assert.equal(silence.sent, false);
    assert.equal(silence.wrote, false);
    assert.equal(silence.recorded, false);
    assert.equal(silence.appointment.status, "scheduled");
    assert.equal(silence.appointment.recorded, false);
  });

  it("parcourt la grille tarifaire sans appel réseau", async () => {
    const original = global.fetch;
    let calls = 0;
    global.fetch = async () => {
      calls += 1;
      throw new Error("réseau interdit");
    };
    try {
      const started = performance.now();
      for (const item of cases()) {
        selectPriceLines({
          policy: center(item.mode, item.maxDiscount),
          offer: item.offer,
          text: item.text,
        });
      }
      for (const offer of ["Bilan minceur offert", "Soin découverte", "Séance d'essai laser", "Cure laser"]) {
        const result = await decideTurn({
          policy: center("packages_on_request", 10),
          memory: emptyMemory(),
          text: "C'est combien ?",
          history: [],
          offer,
          agenda: { appointments: [] },
          now: new Date("2026-12-16T09:00:00.000Z"),
          model: "scripted-preview",
          complete: scriptedComplete,
          simulator: true,
        });
        assert.equal(result.ok, true);
        assert.equal(result.reply.split("?").length - 1 <= 1, true);
        assert.equal(/regarde un créneau/i.test(result.reply), false);
      }
      assert.equal(calls, 0);
      assert.equal(performance.now() - started < 3000, true);
    } finally {
      global.fetch = original;
    }
  });
});
