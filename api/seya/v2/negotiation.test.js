const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { decideCommercial, grantedPercent, installmentPlan, netAmount, normalizeNegotiation } = require("./negotiation");
const { guardReply } = require("./guard");

const NOW = new Date("2026-03-02T10:00:00.000Z");
const service = { name: "Soin visage", price: 49 };

function rules(extra = {}) {
  return normalizeNegotiation({
    enabled: true,
    maxDiscountPercent: 10,
    freeSessions: 1,
    perks: [{ id: "bilan", label: "Bilan offert" }],
    stackAdvantages: false,
    paymentOptions: "En 3 fois.",
    firstSession: "La première séance se réserve avec un acompte.",
    followups: [{ afterDays: 3, message: "Votre devis reste valable." }],
    ...extra,
  });
}

function decide(text, proposal, quote, negotiation, extra = {}) {
  return decideCommercial({
    negotiation: negotiation || rules(),
    quote,
    text,
    proposal,
    now: NOW,
    origin: "seya",
    service,
    quoteFollowUp: extra.quoteFollowUp === true,
  });
}

describe("négociation commerciale", () => {
  it("plafonne la remise même si l'on en demande davantage", () => {
    const classic = decide("C'est trop cher, faites-moi 50 %.", { kind: "discount", percent: 50, sessionsCount: 4 });
    assert.equal(classic.reason, "hors_relance_devis");
    assert.equal(classic.advantage, null);
    const plan = decide("C'est trop cher, faites-moi 50 %.", { kind: "discount", percent: 50, sessionsCount: 4 }, null, null, { quoteFollowUp: true });
    assert.equal(plan.wrote, false);
    assert.equal(plan.recorded, false);
    assert.equal(plan.advantage.percent, 5);
    assert.equal(plan.quote.amount, 196);
    assert.equal(plan.quote.sessions, 4);
    assert.equal(plan.quote.care, "Soin visage");
    assert.equal(plan.net, 186.2);
    assert.equal(plan.advantage.origin, "seya");
    assert.equal(plan.advantage.amount, 9.8);
    assert.equal(plan.followups[0].afterDays, 3);
    const again = decide("Encore 50 %.", { kind: "discount", percent: 50 }, plan.quote, null, { quoteFollowUp: true });
    assert.equal(again.reason, "non_cumulable");
    assert.equal(grantedPercent(again.quote), 5);
  });

  it("ne propose pas de remise sur une simple question de tarif", () => {
    const plan = decide("C'est combien ?", { kind: "discount", percent: 10 });
    assert.equal(plan.reason, "valoriser");
    assert.equal(plan.advantage, null);
    assert.equal(plan.quote.advantages.length, 0);
  });

  it("propose le paiement avant une concession, et refuse une séance au-delà du plafond", () => {
    const payment = decide("Je peux payer en plusieurs fois ?");
    assert.equal(payment.reason, "paiement");
    assert.equal(payment.quote.payment, "En 3 fois.");
    assert.equal(payment.advantage, null);
    const blocked = decide("Offrez-moi une séance offerte.", { kind: "sessions", sessions: 3 }, null, rules({ freeSessions: 0 }));
    assert.equal(blocked.reason, "plafond");
    assert.equal(blocked.quote.advantages.length, 0);
  });

  it("refuse un avantage hors liste et une remise quand le suivi est éteint", () => {
    const perk = decide("Ajoutez un cadeau mystère.", { kind: "perk", perkId: "cadeau" });
    assert.equal(perk.reason, "avantage_interdit");
    const off = decide("C'est trop cher.", { percent: 10 }, null, rules({ enabled: false }));
    assert.equal(off.reason, "disabled");
    assert.equal(off.quote.advantages.length, 0);
  });

  it("calcule le net et les mensualités côté serveur, y compris en toutes lettres", () => {
    const plan = decide("Je peux payer en plusieurs fois ?", null, { amount: 196, advantages: [], source: "sheet" });
    assert.equal(plan.reason, "paiement");
    assert.equal(plan.quote.amount, 196);
    assert.equal(plan.net, 196);
    assert.equal(plan.installments.count, 3);
    assert.deepEqual(plan.installments.amounts, [65.34, 65.33, 65.33]);
    assert.match(plan.installments.label, /3 mensualités/);
    const words = installmentPlan(196, "Règlement en trois fois, sans frais.");
    assert.equal(words.count, 3);
    assert.equal(netAmount({ amount: 196, advantages: [{ kind: "discount", percent: 5 }] }), 186.2);
  });

  it("une objection de prix continue même quand le plafond de remise est atteint", () => {
    const first = decide("C'est trop cher.", { kind: "discount", percent: 10 }, { amount: 196, advantages: [], source: "sheet" }, null, { quoteFollowUp: true });
    const capped = decide("Toujours trop cher.", { kind: "discount", percent: 10 }, first.quote, rules({ stackAdvantages: true, maxDiscountPercent: 5 }), { quoteFollowUp: true });
    assert.equal(capped.reason, "plafond");
    assert.match(capped.replyHint, /En 3 fois/);
    assert.equal(capped.installments.count, 3);
    assert.equal(capped.advantage, null);
  });

  it("le garde-fou refuse une remise absente de la décision", () => {
    const plan = decide("C'est trop cher.", { percent: 10 }, null, null, { quoteFollowUp: true });
    const allowed = guardReply({
      reply: plan.replyHint,
      policy: { canBook: true },
      facts: ["Soin visage : 49 €"],
      slots: [],
      action: "reply",
      stopped: false,
      health: {},
      advantages: plan.quote.advantages,
    });
    assert.equal(allowed.ok, true);
    const refused = guardReply({
      reply: "Je vous fais 30 % et une séance offerte.",
      policy: { canBook: true },
      facts: ["Soin visage : 49 €"],
      slots: [],
      action: "reply",
      stopped: false,
      health: {},
      advantages: plan.quote.advantages,
    });
    assert.equal(refused.ok, false);
  });
});
