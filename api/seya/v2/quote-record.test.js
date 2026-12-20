const assert = require("node:assert/strict");
const test = require("node:test");
const {
  negotiationShouldRecord,
  quoteFactsForTurn,
  quoteMemoryFromSheet,
  recordNegotiatedQuote,
} = require("./quote-record");

function mockDb(previous) {
  const rows = previous ? [{ note: JSON.stringify(previous) }] : [];
  return {
    rows,
    from() {
      const query = {
        select() {
          return query;
        },
        eq() {
          return query;
        },
        order() {
          return query;
        },
        limit() {
          return query;
        },
        maybeSingle: async () => ({ data: rows.at(-1) || null, error: null }),
        insert: async (row) => {
          rows.push(row);
          return { error: null };
        },
      };
      return query;
    },
  };
}

test("le devis enregistré reprend le soin, le net et les mensualités", () => {
  const sheet = {
    care: "Soin visage",
    amount: 196,
    payment: "En 3 fois.",
    comment: "Budget serré",
    advantages: [{ kind: "discount", percent: 5, label: "Remise 5 %" }],
  };
  const memory = quoteMemoryFromSheet(sheet);
  assert.equal(memory.care, "Soin visage");
  assert.equal(memory.amount, 196);
  assert.equal(memory.advantages[0].percent, 5);
  const facts = quoteFactsForTurn(sheet);
  assert.match(facts, /Soin visage/);
  assert.match(facts, /Montant net : 186.2/);
  assert.match(facts, /Remise 5 %/);
  assert.match(facts, /3 mensualités/);
});

test("une négociation accordée s'enregistre sans écraser le suivi déjà noté", async () => {
  const previous = {
    care: "Soin visage",
    amount: 196,
    payment: "Comptant",
    seyaFollow: true,
    sentCount: 1,
    followups: [{ afterDays: 3, date: "2026-12-23" }],
    nextDueOn: "2026-12-23",
    details: "Note interne",
  };
  const db = mockDb(previous);
  const commercial = {
    reason: "remise",
    advantage: { kind: "discount", percent: 5, label: "Remise 5 %" },
    quote: {
      care: "Soin visage",
      amount: 196,
      payment: "En 3 fois.",
      advantages: [{ kind: "discount", percent: 5, label: "Remise 5 %" }],
    },
  };
  assert.equal(negotiationShouldRecord(commercial), true);
  assert.equal(negotiationShouldRecord({ reason: "valoriser", quote: commercial.quote }), false);
  const saved = await recordNegotiatedQuote(db, {
    centerId: "center-test",
    leadId: "lead-test",
    quote: commercial.quote,
    commercial,
  });
  assert.equal(saved.recorded, true);
  assert.equal(saved.sheet.net, 186.2);
  assert.equal(saved.sheet.installments.count, 3);
  assert.equal(saved.sheet.seyaFollow, true);
  assert.equal(saved.sheet.sentCount, 1);
  assert.equal(saved.sheet.details, "Note interne");
  assert.equal(db.rows.length, 2);
});
