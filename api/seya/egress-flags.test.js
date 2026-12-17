const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const {
  ACTIVE_EGRESS_TIER,
  EGRESS_TIERS,
  centersOnLegacy,
  flagsFromSettings,
  pilotIdsForAxis,
} = require("./egress-flags");

function center(id, egress) {
  return { id, settings: { seya: { egress } } };
}

describe("interrupteurs d'économie", () => {
  it("reste éteint quand le réglage est absent", () => {
    const flags = flagsFromSettings({});
    assert.equal(flags.dueQueue, false);
    assert.equal(flags.singleThread, false);
    assert.equal(flags.inboxList, false);
    assert.equal(flags.crmPage, false);
    assert.equal(flags.sqlStats, false);
  });

  it("n'accepte qu'un vrai true", () => {
    const flags = flagsFromSettings({
      seya: { egress: { dueQueue: true, inboxList: "oui", crmPage: 1 } },
    });
    assert.equal(flags.dueQueue, true);
    assert.equal(flags.inboxList, false);
    assert.equal(flags.crmPage, false);
  });

  it("refuse le nouvel axe si plus de deux centres sont allumés", () => {
    const centers = ["a", "b", "c"].map((id) => center(id, { dueQueue: true }));
    const refused = pilotIdsForAxis(centers, "dueQueue");
    assert.equal(refused.refused, true);
    assert.deepEqual(refused.ids, []);
    assert.deepEqual(
      centersOnLegacy(centers, refused.ids).map((item) => item.id),
      ["a", "b", "c"],
    );
  });

  it("garde deux pilotes et laisse les autres sur l'ancien chemin", () => {
    const centers = [
      center("a", { dueQueue: true }),
      center("b", { dueQueue: true, crmPage: true }),
      center("c", {}),
    ];
    const due = pilotIdsForAxis(centers, "dueQueue");
    assert.equal(due.refused, false);
    assert.deepEqual(due.ids, ["a", "b"]);
    assert.deepEqual(
      centersOnLegacy(centers, due.ids).map((item) => item.id),
      ["c"],
    );
    assert.deepEqual(pilotIdsForAxis(centers, "crmPage").ids, ["b"]);
  });

  it("reste au palier 2 tant que le suivant n'est pas publié", () => {
    assert.deepEqual(EGRESS_TIERS, [2, 5, 10, 20]);
    assert.equal(ACTIVE_EGRESS_TIER, 2);
    const centers = ["a", "b", "c", "d", "e"].map((id) => center(id, { dueQueue: true }));
    assert.equal(pilotIdsForAxis(centers, "dueQueue").refused, true);
    assert.equal(pilotIdsForAxis(centers, "dueQueue", 5).refused, false);
    assert.equal(pilotIdsForAxis(centers, "dueQueue", 5).ids.length, 5);
    const sixth = [...centers, center("f", { dueQueue: true })];
    assert.equal(pilotIdsForAxis(sixth, "dueQueue", 5).refused, true);
    assert.deepEqual(pilotIdsForAxis(sixth, "dueQueue", 5).ids, []);
    const many = Array.from({ length: 21 }, (_, index) => center(`c${index}`, { dueQueue: true }));
    assert.equal(pilotIdsForAxis(many, "dueQueue", 10).refused, true);
    assert.equal(pilotIdsForAxis(many.slice(0, 10), "dueQueue", 10).ids.length, 10);
    assert.equal(pilotIdsForAxis(many.slice(0, 20), "dueQueue", 20).ids.length, 20);
    assert.equal(pilotIdsForAxis(many, "dueQueue", "all").ids.length, 21);
  });
});
