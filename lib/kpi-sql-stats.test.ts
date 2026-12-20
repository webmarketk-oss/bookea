import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { kpiSqlPeriodBounds, kpiViewFromCrmKpi } from "./kpi-sql-stats.ts";

describe("KPI depuis les agrégations SQL", () => {
  it("borne la période comme le filtre KPI, sans relire les prospects", () => {
    assert.deepEqual(kpiSqlPeriodBounds("month", "", "", "2026-12-20"), {
      from: "2026-12-01",
      to: "2026-12-31",
    });
    assert.deepEqual(kpiSqlPeriodBounds("previousMonth", "", "", "2026-12-20"), {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    assert.deepEqual(kpiSqlPeriodBounds("last15", "", "", "2026-12-20"), {
      from: "2026-12-06",
      to: "2026-12-20",
    });
    assert.deepEqual(kpiSqlPeriodBounds("all", "", "", "2026-12-20"), {
      from: null,
      to: null,
    });
  });

  it("reprend factures, annulations, PVPP, axes et courbes depuis l'agrégat SQL", () => {
    const view = kpiViewFromCrmKpi({
      prospects: 120,
      rdv: 40,
      devis: 18,
      invoices: 9,
      sold: 12,
      cancelled: 5,
      pvpp: 3,
      depositsValidated: 6,
      depositsWaiting: 4,
      lost: 18,
      remaining: 22,
      revenue: 6000,
      horsZone: 2,
      quoted: 18,
      soldForRate: 11,
      attended: 20,
      missed: 6,
      depositReceived: 6,
      depositFunnel: 10,
      campaignRows: [{ name: "Épilation", count: 70, revenue: 3500 }],
      sourceRows: [{ source: "Facebook", total: 80, sold: 8, revenue: 4000 }],
      campaignStats: [{ name: "Épilation", leads: 70, rdv: 22, devis: 11, invoices: 6 }],
      axes: [{ axis: "epilation", prospects: 70, rdv: 22, sold: 7, cancelled: 3, noShow: 2, revenue: 3500, remaining: 12 }],
      axisRates: [{ axis: "epilation", prospects: 70, quoted: 11, soldForRate: 7, attended: 14, missed: 4, rdv: 22, depositReceived: 4, depositFunnel: 6, lost: 8, horsZone: 1, remaining: 12 }],
      yearly: [{ year: 2026, leads: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], rdv: [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6] }],
    });
    assert.equal(view.prospects, 120);
    assert.equal(view.invoices, 9);
    assert.equal(view.cancelled, 5);
    assert.equal(view.pvpp, 3);
    assert.equal(view.axes[0]?.cancelled, 3);
    assert.equal(view.axes[0]?.noShow, 2);
    assert.equal(view.axisRates[0]?.attendance, (14 / 18) * 100);
    assert.equal(view.yearly[0]?.leads[11], 12);
    assert.equal(view.yearly[0]?.rdv[11], 6);
    assert.equal(view.campaignStats[0]?.invoices, 6);
    assert.notEqual(view.prospects, 20);
  });
});
