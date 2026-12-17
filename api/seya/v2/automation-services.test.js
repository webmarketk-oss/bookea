const assert = require("node:assert/strict");
const test = require("node:test");
const {
  confirmationHandlesService,
  normalizeAutomationServices,
  serviceAllowed,
} = require("./automation-services");

const BILAN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CURE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("seuls les identifiants cochés autorisent une automatisation, indépendamment du nom", () => {
  const lists = normalizeAutomationServices({
    confirmation: [BILAN, "Bilan découverte", BILAN],
    recoveryCancel: [BILAN],
    recovery_noshow: [CURE],
  });
  assert.deepEqual(lists.confirmation, [BILAN]);
  assert.equal(serviceAllowed(lists, "confirmation", BILAN), true);
  assert.equal(serviceAllowed(lists, "confirmation", CURE), false);
  assert.equal(serviceAllowed(lists, "recovery_cancel", BILAN), true);
  assert.equal(serviceAllowed(lists, "recovery_cancel", CURE), false);
  assert.equal(serviceAllowed(lists, "recovery_noshow", CURE), true);
  assert.equal(serviceAllowed(lists, "recovery_noshow", BILAN), false);
  assert.equal(serviceAllowed(lists, "confirmation", "diagnostic"), false);
  assert.equal(serviceAllowed({}, "confirmation", BILAN), false);
  assert.equal(serviceAllowed(lists, "confirmation", ""), false);
});

test("le SMS de confirmation ne cède la place que si Seya prend vraiment cette prestation", () => {
  const lists = { confirmation: [BILAN] };
  assert.equal(
    confirmationHandlesService({
      enabled: true,
      granted: true,
      automationServices: lists,
      serviceId: BILAN,
    }),
    true,
  );
  assert.equal(
    confirmationHandlesService({
      enabled: true,
      granted: false,
      automationServices: lists,
      serviceId: BILAN,
    }),
    false,
  );
  assert.equal(
    confirmationHandlesService({
      enabled: false,
      granted: true,
      automationServices: lists,
      serviceId: BILAN,
    }),
    false,
  );
  assert.equal(
    confirmationHandlesService({
      enabled: true,
      granted: true,
      automationServices: lists,
      serviceId: CURE,
    }),
    false,
  );
});
