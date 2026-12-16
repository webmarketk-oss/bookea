import assert from "node:assert/strict";
import test from "node:test";
import {
  commercialComparisonFrom,
  commercialDelta,
  commercialMonthPeriod,
} from "./seya-commercial-stats.ts";

test("le mois en cours se compare à la même longueur du mois précédent", () => {
  const period = commercialMonthPeriod(new Date("2026-12-16T11:00:00.000Z"));
  assert.equal(period.currentLabel, "1–16 décembre");
  assert.equal(period.previousLabel, "1–16 novembre");
  const march = commercialMonthPeriod(new Date("2026-03-31T10:00:00.000Z"));
  assert.equal(march.currentLabel, "1–31 mars");
  assert.equal(march.previousLabel, "1–28 février");
});

test("la réponse SQL distingue le signé attribuable du signé accompagné", () => {
  const comparison = commercialComparisonFrom(
    {
      current: {
        quotesFollowed: 4,
        quotesConverted: 2,
        conversionRate: 50,
        signedAttributable: 800,
        signedAccompanied: 200,
        collectedAttributable: 300,
        collectedAccompanied: 50,
        discounts: 40,
        freeSessions: 1,
        recoveredAppointments: 2,
        reactivatedProspects: 3,
      },
      previous: { quotesFollowed: 1, signedAttributable: 100 },
    },
    new Date("2026-12-16T11:00:00.000Z"),
  );
  assert.equal(comparison.ready, true);
  assert.equal(comparison.current.signedAttributable, 800);
  assert.equal(comparison.current.signedAccompanied, 200);
  assert.equal(comparison.previous.quotesFollowed, 1);
  assert.equal(commercialDelta(4, 1), "+3");
  assert.equal(commercialDelta(100, 180), "-80");
});
