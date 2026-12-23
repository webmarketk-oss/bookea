import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});

const {
  applyCrmImportShift,
  applyCrmStatusShift,
  createdFloorForStatus,
  crmPilotNeedsFull,
  crmPilotServerFilters,
  crmProspectListSort,
  expandCrmStatuses,
  leadStaysOnStatusPage,
  quickCreatedRange,
  quickRdvRange,
} = await import("./crm-pilot.ts");

describe("pagination CRM pilote", () => {
  it("ne pagine que l'onglet Prospects sans recherche ni filtre avancé", () => {
    assert.equal(crmPilotNeedsFull({ tab: "prospects", filters: {} }), false);
    assert.equal(crmPilotNeedsFull({ tab: "deposits", filters: {} }), true);
    assert.equal(crmPilotNeedsFull({ tab: "imports", filters: {} }), true);
    assert.equal(crmPilotNeedsFull({ tab: "kpi", filters: {} }), false);
    assert.equal(
      crmPilotNeedsFull({ tab: "prospects", filters: { search: "martin" } }),
      true,
    );
    assert.equal(
      crmPilotNeedsFull({ tab: "prospects", filters: { sources: ["Facebook"] } }),
      true,
    );
    assert.equal(
      crmPilotNeedsFull({
        tab: "prospects",
        filters: {},
        quickFilter: "Acompte reçu aujourd'hui",
      }),
      true,
    );
    assert.equal(
      crmPilotServerFilters({ tab: "prospects", filters: { search: "martin" } }),
      true,
    );
    assert.equal(crmPilotServerFilters({ tab: "prospects", filters: {} }), false);
    assert.equal(
      crmPilotServerFilters({
        tab: "prospects",
        filters: { search: "martin" },
        quickFilter: "Acompte reçu aujourd'hui",
      }),
      false,
    );
    assert.equal(crmPilotServerFilters({ tab: "imports", filters: { search: "martin" } }), false);
  });

  it("étend les groupes de statuts et borne les trois mois", () => {
    assert.equal(expandCrmStatuses("Tous", []), null);
    const follow = expandCrmStatuses("À relancer", []);
    assert.ok(follow?.includes("Nouveau"));
    assert.ok(follow?.includes("À relancer"));
    assert.ok(follow?.includes("Message WhatsApp envoyé"));
    assert.equal(createdFloorForStatus("À relancer", "2026-12-15"), "2026-10-01");
    assert.equal(createdFloorForStatus("Nouveau", "2026-12-15"), null);
    assert.equal(crmProspectListSort({ status: "Tous", sortBy: "created" }), "followup");
    assert.equal(crmProspectListSort({ status: "À relancer", sortBy: "created" }), "followup");
    assert.equal(crmProspectListSort({ status: "Tous", sortBy: "updated" }), "updated");
    assert.deepEqual(quickCreatedRange("Aujourd'hui", "2026-12-15"), {
      from: "2026-12-15",
      to: "2026-12-15",
    });
    assert.deepEqual(quickRdvRange("RDV ce mois", "2026-12-15"), {
      from: "2026-12-01",
      to: "2026-12-31",
    });
  });
});

describe("changement de statut CRM", () => {
  const today = "2026-12-17";
  const counts = {
    acomptePending: 4,
    statusNouveau: 6,
    followUp3m: 9,
    willReturn3m: 2,
    lost3m: 3,
    acquiredToday: 1,
    rdvToday: 5,
  };

  function page(total = 12, depositCount = 7) {
    return {
      total,
      depositCount,
      importedCount: 2,
      counts: { ...counts },
    };
  }

  it("retire aussitôt un acompte passé en devis du filtre et des compteurs", () => {
    const next = applyCrmStatusShift(page(), {
      from: "Acompte envoyé",
      to: "Devis",
      createdDate: "2026-11-02",
      today,
      filterStatus: "Acompte envoyé",
    });
    assert.equal(
      leadStaysOnStatusPage({
        status: "Devis",
        filterStatus: "Acompte envoyé",
        createdDate: "2026-11-02",
        today,
      }),
      false,
    );
    assert.equal(next.total, 11);
    assert.equal(next.depositCount, 6);
    assert.equal(next.counts.acomptePending, 3);
    assert.equal(next.counts.rdvToday, 5);
    assert.equal(next.importedCount, 2);
  });

  it("garde l'acompte en attente dans le même filtre", () => {
    const next = applyCrmStatusShift(page(), {
      from: "Acompte envoyé",
      to: "Acompte en attente",
      createdDate: "2026-11-02",
      today,
      filterStatus: "Acompte envoyé",
    });
    assert.equal(next.total, 12);
    assert.equal(next.depositCount, 7);
    assert.equal(next.counts.acomptePending, 4);
    assert.equal(
      leadStaysOnStatusPage({
        status: "Acompte en attente",
        filterStatus: "Acompte envoyé",
        today,
      }),
      true,
    );
  });

  it("annule le décalage si l'enregistrement échoue", () => {
    const start = page();
    const changed = applyCrmStatusShift(start, {
      from: "Acompte envoyé",
      to: "Devis",
      createdDate: "2026-11-02",
      today,
      filterStatus: "Acompte envoyé",
    });
    const restored = applyCrmStatusShift(changed, {
      from: "Devis",
      to: "Acompte envoyé",
      createdDate: "2026-11-02",
      today,
      filterStatus: "Acompte envoyé",
    });
    assert.deepEqual(restored, start);
  });

  it("ne compte un perdu que s'il a été créé dans les trois mois", () => {
    const recent = applyCrmStatusShift(page(), {
      from: "Nouveau",
      to: "Prospect perdu",
      createdDate: "2026-11-02",
      today,
      filterStatus: "Tous",
    });
    assert.equal(recent.counts.statusNouveau, 5);
    assert.equal(recent.counts.followUp3m, 8);
    assert.equal(recent.counts.lost3m, 4);
    assert.equal(recent.total, 12);

    const old = applyCrmStatusShift(page(), {
      from: "Nouveau",
      to: "Prospect perdu",
      createdDate: "2026-01-02",
      today,
      filterStatus: "Tous",
    });
    assert.equal(old.counts.lost3m, 3);
    assert.equal(old.counts.followUp3m, 9);
  });

  it("ajoute un prospect créé sans relire la page", () => {
    const next = applyCrmStatusShift(page(), {
      from: "",
      to: "Nouveau",
      fromPresent: false,
      createdDate: today,
      createdAt: "",
      today,
      filterStatus: "Tous",
    });
    assert.equal(next.total, 13);
    assert.equal(next.counts.statusNouveau, 7);
    assert.equal(next.counts.followUp3m, 10);
    assert.equal(next.counts.acquiredToday, 2);
    assert.equal(next.depositCount, 7);
  });

  it("sort un prospect des cartes quand il est classé en import, sans toucher aux acomptes", () => {
    const next = applyCrmImportShift(page(), {
      status: "Acompte envoyé",
      imported: true,
      createdDate: "2026-11-02",
      today,
      filterStatus: "Acompte envoyé",
    });
    assert.equal(next.counts.acomptePending, 3);
    assert.equal(next.depositCount, 7);
    assert.equal(next.importedCount, 3);
    assert.equal(next.total, 11);
  });
});
