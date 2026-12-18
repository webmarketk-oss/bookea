const assert = require("node:assert/strict");
const test = require("node:test");
const { grantsFrom, lockCenterSettings, moduleAllowed, resolveAccess } = require("./modules");

test("un centre existant garde l'accueil et les relances, pas les options nouvelles", () => {
  const grants = grantsFrom({});
  assert.equal(grants.welcome, true);
  assert.equal(grants.qualify, true);
  assert.equal(grants.booking, true);
  assert.equal(grants.relance, true);
  assert.equal(grants.quotes, false);
  assert.equal(grants.negotiation, false);
  assert.equal(grants.recovery_cancel, false);
  assert.equal(grants.loyalty, false);
  assert.equal(moduleAllowed({ modules: { grants: { relance: false } } }, "relance"), false);
});

test("le responsable ne peut pas s'accorder une option ni effacer ses textes", () => {
  const current = {
    relanceEnabled: true,
    relances: [{ afterDays: 30, message: "Texte du centre" }],
    recovery: { cancelEnabled: false, instructions: "Rester douce." },
    modules: { grants: { quotes: false }, planId: null, addons: [] },
  };
  const saved = lockCenterSettings(current, {
    ...current,
    modules: { grants: { quotes: true, relance: false } },
    recovery: { cancelEnabled: true, instructions: "Rester douce." },
    negotiation: { enabled: true, instructions: "Plafond 10 %." },
  });
  assert.equal(saved.modules.grants.quotes, false);
  assert.equal(saved.modules.grants.relance, true);
  assert.equal(saved.recovery.cancelEnabled, false);
  assert.equal(saved.recovery.instructions, "Rester douce.");
  assert.equal(saved.negotiation.enabled, false);
  assert.equal(saved.negotiation.instructions, "Plafond 10 %.");
  assert.equal(saved.relances[0].message, "Texte du centre");
});

test("une option achetée ouvre ce droit, un cadeau et une suspension restent prioritaires", () => {
  const access = resolveAccess({
    gifted: { quotes: true },
    addons: ["negotiation"],
    subscription: { formula: "essential", status: "active" },
  });
  assert.equal(access.grants.quotes, true);
  assert.equal(access.origins.quotes, "gift");
  assert.equal(access.grants.negotiation, true);
  assert.equal(access.origins.negotiation, "addon");
  assert.equal(access.grants.recovery_cancel, false);
  const blocked = resolveAccess({
    suspended: { negotiation: true },
    addons: ["negotiation"],
  });
  assert.equal(blocked.grants.negotiation, false);
  assert.equal(blocked.origins.negotiation, "suspended");
});

test("retirer une option suspend sans effacer un réglage déjà choisi", () => {
  const current = {
    relanceEnabled: true,
    relances: [{ afterDays: 60, message: "On reste là." }],
    modules: { grants: { relance: false } },
  };
  const saved = lockCenterSettings(current, current);
  assert.equal(moduleAllowed(saved, "relance"), false);
  assert.equal(saved.relanceEnabled, true);
  assert.equal(saved.relances[0].message, "On reste là.");
});
