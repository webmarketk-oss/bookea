const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { centersOnLegacy, flagsFromSettings, pilotIdsForAxis } = require("./egress-flags");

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
});
