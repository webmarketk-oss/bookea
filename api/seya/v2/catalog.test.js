const assert = require("node:assert/strict");
const test = require("node:test");
const { FORMULAS, grantsForFormula, packSavings } = require("./catalog");
const { MODULES, grantsFrom, moduleAllowed } = require("./modules");

test("Performance et Business coûtent moins cher que les options séparées", () => {
  const performance = packSavings("performance");
  assert.equal(performance.pack, 39.9);
  assert.equal(performance.alone, 59.8);
  assert.equal(performance.saved, 19.9);
  const business = packSavings("business");
  assert.equal(business.pack, 89.9);
  assert.equal(business.alone, 149.6);
  assert.equal(business.saved, 59.7);
  assert.equal(FORMULAS.find((item) => item.id === "essential").extra, 0);
});

test("la fidélisation reste hors pack et la réactivation n'existe plus", () => {
  assert.equal(MODULES.some((item) => item.id === "reactivation"), false);
  assert.equal(MODULES.some((item) => item.id === "loyalty" && item.comingSoon), true);
  assert.equal(FORMULAS.every((item) => !item.modules.includes("loyalty")), true);
  assert.equal(moduleAllowed({ modules: { grants: { loyalty: true } } }, "loyalty"), false);
  const aligned = grantsForFormula("business");
  assert.equal(aligned.negotiation, true);
  assert.equal(aligned.quotes, true);
  assert.equal(aligned.confirmation, true);
  assert.equal(grantsForFormula("performance").confirmation, true);
  assert.equal(grantsForFormula("essential").confirmation, false);
  assert.equal(grantsFrom({ modules: { formula: "business" } }).quotes, false);
  assert.equal(grantsFrom({ modules: { formula: "business" } }).confirmation, false);
});
