import assert from "node:assert/strict";
import test from "node:test";
import {
  currentMonthPeriod,
  formatRate,
  isoDayInPeriod,
  periodFromMonth,
  periodFromPreset,
} from "./stats-period.ts";

test("la période par défaut est le mois en cours", () => {
  assert.deepEqual(currentMonthPeriod("2026-12-19"), {
    preset: "month",
    from: "2026-12-01",
    to: "2026-12-31",
  });
});

test("le mois précédent et une plage personnalisée restent bornés", () => {
  assert.deepEqual(periodFromPreset("previousMonth", "2026-12-19"), {
    preset: "previousMonth",
    from: "2026-11-01",
    to: "2026-11-30",
  });
  assert.deepEqual(periodFromPreset("custom", "2026-12-19", "2026-10-05", "2026-10-01"), {
    preset: "custom",
    from: "2026-10-01",
    to: "2026-10-05",
  });
  assert.equal(isoDayInPeriod("2026-12-19", currentMonthPeriod("2026-12-19")), true);
  assert.equal(isoDayInPeriod("2026-11-30", currentMonthPeriod("2026-12-19")), false);
  assert.deepEqual(periodFromMonth("2026-10"), {
    preset: "custom",
    from: "2026-10-01",
    to: "2026-10-31",
  });
});

test("un taux sans dénominateur reste non disponible", () => {
  assert.equal(formatRate(0, 0), "Non disponible");
  assert.equal(formatRate(31, 62), "50%");
});
