const assert = require("node:assert/strict");
const test = require("node:test");
const admin = require("./modules-admin");
const { lockCenterSettings, normalizeModules } = require("./modules");
const { OPTIONS } = require("./catalog");

const COMMERCIAL = ["confirmation", ...OPTIONS.map((item) => item.id)];

function center() {
  return {
    seyaQuota: { conversationLimit: 100, packLeads: 100, reason: "paiement" },
    seya: {
      seyaMission: "welcome_relance_book",
      brief: "Ne jamais proposer le samedi.",
      whatsappAgentEnabled: true,
      confirmation: { enabled: false, instructions: "Confirmer avec le prénom.", delayPreset: "48h" },
      recovery: { cancelEnabled: false, noShowEnabled: false, instructions: "Rester douce." },
      negotiation: { enabled: false, instructions: "Pas de remise d'entrée." },
      modules: {},
    },
  };
}

function sameCenter(next, before) {
  assert.deepEqual(next.seyaQuota, before.seyaQuota);
  assert.equal(next.seya.seyaMission, before.seya.seyaMission);
  assert.equal(next.seya.brief, before.seya.brief);
  assert.equal(next.seya.whatsappAgentEnabled, before.seya.whatsappAgentEnabled);
  assert.equal(next.seya.confirmation.enabled, false);
  assert.equal(next.seya.confirmation.instructions, "Confirmer avec le prénom.");
  assert.equal(next.seya.recovery.instructions, "Rester douce.");
  assert.equal(next.seya.negotiation.instructions, "Pas de remise d'entrée.");
  assert.equal(next.seya.modules.subscription.status, null);
}

test("offrir toutes les options n'exige pas d'abonnement et n'allume rien", () => {
  const before = center();
  const gifted = {};
  for (const id of COMMERCIAL) gifted[id] = true;
  const saved = admin.settingsAfterAdminAccess(before, { gifted });
  const reloaded = normalizeModules(saved.seya.modules);
  sameCenter(saved, before);
  for (const id of COMMERCIAL) {
    assert.equal(reloaded.grants[id], true, id);
    assert.equal(reloaded.origins[id], "gift", id);
  }
  assert.equal(reloaded.formula, null);
});

test("autoriser, suspendre, réactiver, retirer et tarifer laissent le centre intact", () => {
  const before = center();
  const authorized = admin.settingsAfterAdminAccess(before, { authorize: { quotes: true } });
  sameCenter(authorized, before);
  assert.equal(authorized.seya.modules.origins.quotes, "manual");
  assert.equal(authorized.seya.modules.grants.quotes, true);

  const suspended = admin.settingsAfterAdminAccess(authorized, { suspend: { quotes: true } });
  sameCenter(suspended, before);
  assert.equal(suspended.seya.modules.origins.quotes, "suspended");
  assert.equal(suspended.seya.modules.grants.quotes, false);
  assert.equal(suspended.seya.modules.manual.quotes, true);

  const reloaded = normalizeModules(suspended.seya.modules);
  assert.equal(reloaded.origins.quotes, "suspended");
  assert.equal(reloaded.manual.quotes, true);

  const restored = admin.settingsAfterAdminAccess(suspended, { reactivate: { quotes: true } });
  sameCenter(restored, before);
  assert.equal(restored.seya.modules.origins.quotes, "manual");
  assert.equal(restored.seya.modules.grants.quotes, true);

  const priced = admin.settingsAfterAdminAccess(restored, { prices: { quotes: 12 } });
  sameCenter(priced, before);
  assert.equal(priced.seya.modules.prices.quotes, 12);
  assert.equal(priced.seya.modules.formula, null);

  const cleared = admin.settingsAfterAdminAccess(priced, { prices: { quotes: null } });
  assert.equal(cleared.seya.modules.prices.quotes, undefined);

  const removed = admin.settingsAfterAdminAccess(restored, { revoke: { quotes: true } });
  sameCenter(removed, before);
  assert.equal(removed.seya.modules.origins.quotes, "closed");
  assert.equal(removed.seya.modules.grants.quotes, false);
  assert.equal(removed.seya.modules.manual.quotes, undefined);
});

test("réactiver une offre suspendue à l'ancienne retrouve le cadeau", () => {
  const before = center();
  before.seya.modules = { gifted: { quotes: true }, manual: { quotes: false } };
  const saved = admin.settingsAfterAdminAccess(before, { reactivate: { quotes: true } });
  const reloaded = normalizeModules(saved.seya.modules);
  assert.equal(reloaded.origins.quotes, "gift");
  assert.equal(reloaded.grants.quotes, true);
  assert.equal(reloaded.gifted.quotes, true);
  sameCenter(saved, before);
});

test("retirer une autorisation laisse l'abonnement payé en place", () => {
  const before = center();
  before.seya.modules = {
    formula: "business",
    subscription: { status: "active", formula: "business" },
    gifted: { quotes: true },
  };
  const saved = admin.settingsAfterAdminAccess(before, { revoke: { quotes: true } });
  assert.equal(saved.seya.modules.origins.quotes, "formula");
  assert.equal(saved.seya.modules.grants.quotes, true);
  assert.equal(saved.seya.modules.gifted.quotes, undefined);
  assert.equal(saved.seyaQuota.conversationLimit, 100);
});

test("après autorisation, le centre allume l'option sans pouvoir se l'accorder seul", () => {
  const before = center();
  const gifted = admin.settingsAfterAdminAccess(before, { gifted: { confirmation: true } });
  const turnedOn = lockCenterSettings(gifted.seya, {
    ...gifted.seya,
    confirmation: { ...gifted.seya.confirmation, enabled: true },
  });
  assert.equal(turnedOn.confirmation.enabled, true);
  assert.equal(turnedOn.confirmation.instructions, "Confirmer avec le prénom.");
  assert.equal(turnedOn.seyaMission, "welcome_relance_book");
  assert.equal(turnedOn.modules.origins.confirmation, "gift");

  const closed = center();
  const refused = lockCenterSettings(closed.seya, {
    ...closed.seya,
    confirmation: { enabled: true, instructions: "Confirmer avec le prénom." },
    modules: { grants: { confirmation: true } },
  });
  assert.equal(refused.confirmation.enabled, false);
  assert.equal(refused.modules.grants.confirmation, false);
});
