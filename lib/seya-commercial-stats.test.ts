import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  collectedCash,
  commercialComparisonFrom,
  commercialDelta,
  commercialMonthPeriod,
  isConfirmedPayment,
  isRecordedSale,
  saleIsAttributableToSeya,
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

test("un rendez-vous ne devient une vente qu'avec une facture, et l'encaissé suit l'argent reçu", () => {
  assert.equal(isRecordedSale({ type: "finale", status: "sent" }), true);
  assert.equal(isRecordedSale({ type: "finale", status: "draft" }), false);
  assert.equal(isRecordedSale({ type: "devis", status: "sent" }), false);
  assert.equal(isRecordedSale({ type: "acompte", status: "paid" }), false);
  assert.equal(isConfirmedPayment({ type: "acompte", status: "pending_payment" }, "2026-12-16T10:00:00.000Z"), true);
  assert.equal(isConfirmedPayment({ type: "finale", status: "sent" }, "2026-12-16T10:00:00.000Z"), true);
  assert.equal(isConfirmedPayment({ type: "finale", status: "paid" }, null), false);
  assert.equal(isConfirmedPayment({ type: "devis", status: "sent" }, "2026-12-16T10:00:00.000Z"), false);
  assert.equal(saleIsAttributableToSeya("seya"), true);
  assert.equal(saleIsAttributableToSeya("crm"), false);
  assert.equal(saleIsAttributableToSeya(null), false);
  assert.equal(
    saleIsAttributableToSeya({ appointmentOrigin: "secretariat", quoteFollowedBySeya: true }),
    true,
  );
  assert.equal(
    saleIsAttributableToSeya({ appointmentOrigin: "crm", negotiatedBySeya: true }),
    true,
  );
  assert.equal(saleIsAttributableToSeya({ appointmentOrigin: "secretariat" }), false);
  const finale = { id: "f1", type: "finale", status: "pending_payment", total: 300, clientId: "c1" };
  const collected = collectedCash([
    { invoice: { id: "a1", type: "acompte", status: "paid", total: 50, clientId: "c1" }, payment: { amount: 50, paidAt: "2026-12-02T10:00:00.000Z", externalReference: "dep-1" } },
    { invoice: finale, payment: { amount: 50, paidAt: "2026-12-02T10:00:00.000Z", externalReference: "dep-1" } },
    { invoice: finale, payment: { amount: 80, paidAt: "2026-12-10T10:00:00.000Z" } },
    { invoice: finale, payment: { amount: 70, paidAt: "2026-12-20T10:00:00.000Z" } },
    { invoice: { id: "av1", type: "avoir", status: "sent", total: 20, clientId: "c1" }, payment: null },
  ]);
  assert.equal(collected, 180);
  assert.equal(
    collectedCash([
      { invoice: { id: "a2", type: "acompte", status: "paid", total: 40, clientId: "c3" }, payment: { amount: 40, paidAt: "2026-12-01T09:00:00.000Z" } },
      { invoice: { id: "f3", type: "finale", status: "pending_payment", total: 200, clientId: "c3" }, payment: { amount: 40, paidAt: "2026-12-01T09:05:00.000Z" } },
      { invoice: { id: "f3", type: "finale", status: "pending_payment", total: 200, clientId: "c3" }, payment: { amount: 60, paidAt: "2026-12-15T09:00:00.000Z" } },
    ]),
    100,
  );
  assert.equal(
    collectedCash([
      { invoice: { id: "f2", type: "finale", status: "paid", total: 100, clientId: "c2" }, payment: { amount: 100, paidAt: "2026-12-04" } },
      { invoice: { id: "f2", type: "finale", status: "paid", total: 100, clientId: "c2" }, payment: { amount: -30, paidAt: "2026-12-18" } },
    ]),
    70,
  );
  const installment = { id: "f4", type: "finale", status: "pending_payment", total: 300, clientId: "c4" };
  assert.equal(
    collectedCash([
      { invoice: installment, payment: { amount: 100, paidAt: "2026-12-01", externalReference: "ech-1" } },
      { invoice: installment, payment: { amount: 100, paidAt: "2026-12-01", externalReference: "ech-1" } },
      { invoice: installment, payment: { amount: 100, paidAt: "2026-12-08", externalReference: "ech-2" } },
      { invoice: installment, payment: { amount: 100, paidAt: "2026-12-15", externalReference: "ech-3" } },
      { invoice: { id: "av4", type: "avoir", status: "sent", total: 40, clientId: "c4" }, payment: null },
    ]),
    260,
  );
  const sql = readFileSync(new URL("../supabase/migrations/0018_seya_commercial_stats.sql", import.meta.url), "utf8");
  assert.equal(sql.includes("reactivated"), false);
  assert.equal(sql.includes("i.status not in ('draft', 'cancelled')"), true);
  assert.equal(sql.includes("i.status = 'paid'"), false);
  assert.equal(sql.includes("closed_by_seya"), true);
  assert.equal(sql.includes("external_reference"), true);
});
