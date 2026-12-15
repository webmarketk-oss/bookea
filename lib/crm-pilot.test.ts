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

const { createdFloorForStatus, crmPilotNeedsFull, expandCrmStatuses, quickCreatedRange, quickRdvRange } =
  await import("./crm-pilot.ts");

describe("pagination CRM pilote", () => {
  it("ne pagine que l'onglet Prospects sans recherche ni filtre avancé", () => {
    assert.equal(crmPilotNeedsFull({ tab: "prospects", filters: {} }), false);
    assert.equal(crmPilotNeedsFull({ tab: "deposits", filters: {} }), true);
    assert.equal(crmPilotNeedsFull({ tab: "imports", filters: {} }), true);
    assert.equal(crmPilotNeedsFull({ tab: "kpi", filters: {} }), true);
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
  });

  it("étend les groupes de statuts et borne les trois mois", () => {
    assert.equal(expandCrmStatuses("Tous", []), null);
    const follow = expandCrmStatuses("À relancer", []);
    assert.ok(follow?.includes("Nouveau"));
    assert.ok(follow?.includes("À relancer"));
    assert.equal(createdFloorForStatus("À relancer", "2026-12-15"), "2026-10-01");
    assert.equal(createdFloorForStatus("Nouveau", "2026-12-15"), null);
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
