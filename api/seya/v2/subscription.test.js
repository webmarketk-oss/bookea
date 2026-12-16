const assert = require("node:assert/strict");
const test = require("node:test");

const { applySeyaBlockProtection } = require("../protect-quota");
const { applyGrantPatch, moduleAllowed } = require("./modules");
const {
  applyBillingEvent,
  recordSubscriptionEvent,
  settingsAfterBillingEvent,
} = require("./subscription");

const PAID = "2026-12-16T12:00:00.000Z";

function center(quota, modules) {
  return {
    seyaQuota: quota,
    seya: {
      whatsappAgentEnabled: quota.conversationLimit !== 0,
      conversations: [{ leadId: "deja-la" }],
      modules,
    },
  };
}

test("un paiement confirmé ouvre les options de la formule et laisse le plafond", () => {
  const before = center({ conversationLimit: null }, {});
  const after = settingsAfterBillingEvent(before, {
    type: "subscribed",
    paymentStatus: "paid",
    formula: "performance",
    at: PAID,
    renewsAt: "2027-01-16T12:00:00.000Z",
    conversationLimit: 0,
  });
  assert.equal(after.seyaQuota.conversationLimit, null);
  assert.equal(after.seya.whatsappAgentEnabled, true);
  assert.equal(after.seya.conversations.length, 1);
  assert.equal(after.seya.modules.grants.recovery_cancel, true);
  assert.equal(after.seya.modules.grants.recovery_noshow, true);
  assert.equal(after.seya.modules.origins.recovery_cancel, "formula");
  assert.equal(after.seya.modules.grants.quotes, false);
  assert.equal(moduleAllowed(after.seya, "negotiation"), false);
});

test("une formule sans paiement, un paiement refusé ou une formule inconnue ne change rien", () => {
  const before = center({ conversationLimit: 0, explicitBlock: true }, { grants: { quotes: true } });
  for (const event of [
    { type: "subscribed", formula: "business" },
    { type: "subscribed", paymentStatus: "failed", formula: "business", conversationLimit: null },
    { type: "subscribed", paymentStatus: "paid", formula: "unlimited" },
    { type: "formula_changed", paymentStatus: "paid" },
    { type: "cancelled" },
    { type: "inconnu", paymentStatus: "paid", formula: "business" },
  ]) {
    const after = settingsAfterBillingEvent(before, event);
    assert.equal(after, before);
    assert.equal(after.seyaQuota.conversationLimit, 0);
    assert.equal(after.seya.modules.grants.quotes, true);
  }
});

test("le renouvellement conserve un droit offert, personnalisé ou suspendu", () => {
  const opened = applyBillingEvent(
    { gifted: { quotes: true }, manual: { recovery_cancel: false } },
    {
      type: "subscribed",
      paymentStatus: "confirmed",
      formula: "performance",
      at: PAID,
    },
  );
  assert.equal(opened.modules.origins.quotes, "gift");
  assert.equal(opened.modules.origins.recovery_cancel, "suspended");
  assert.equal(opened.modules.origins.recovery_noshow, "formula");

  const renewed = applyBillingEvent(opened.modules, {
    type: "renewed",
    payment_status: "succeeded",
    formula: "performance",
    at: "2027-01-16T12:00:00.000Z",
    renewsAt: "2027-02-16T12:00:00.000Z",
    conversationLimit: null,
  });
  assert.equal(renewed.applied, true);
  assert.equal(renewed.modules.origins.quotes, "gift");
  assert.equal(renewed.modules.origins.recovery_cancel, "suspended");
  assert.equal(renewed.modules.grants.recovery_noshow, true);
  assert.equal(renewed.modules.manual.recovery_cancel, false);
  assert.deepEqual(renewed.modules.gifted, { quotes: true });
  assert.equal(renewed.modules.subscription.status, "active");
});

test("un renouvellement vers une autre formule ou sans abonnement confirmé est ignoré", () => {
  const performance = applyBillingEvent(null, {
    type: "subscribed",
    paymentStatus: "paid",
    formula: "performance",
    at: PAID,
  }).modules;
  assert.equal(
    applyBillingEvent(performance, {
      type: "renewed",
      paymentStatus: "paid",
      formula: "business",
      at: "2027-01-16T12:00:00.000Z",
    }).applied,
    false,
  );
  assert.equal(
    applyBillingEvent({}, {
      type: "renewed",
      paymentStatus: "paid",
      formula: "performance",
    }).applied,
    false,
  );
});

test("un changement de formule payé suit la nouvelle formule et garde les droits manuels", () => {
  const current = applyBillingEvent(
    { gifted: { quotes: true }, manual: { recovery_noshow: false } },
    { type: "subscribed", paymentStatus: "paid", formula: "performance", at: PAID },
  ).modules;
  const changed = applyBillingEvent(current, {
    type: "formula_changed",
    paymentStatus: "paid",
    formula: "essential",
    at: "2027-01-16T12:00:00.000Z",
  });
  assert.equal(changed.modules.subscription.formula, "essential");
  assert.equal(changed.modules.grants.recovery_cancel, false);
  assert.equal(changed.modules.origins.quotes, "gift");
  assert.equal(changed.modules.origins.recovery_noshow, "suspended");
  assert.equal(changed.modules.grants.welcome, true);
});

test("la résiliation retire les options de la formule et conserve le plafond", () => {
  const before = center(
    { conversationLimit: 100, packLeads: 100 },
    applyBillingEvent(null, {
      type: "subscribed",
      paymentStatus: "paid",
      formula: "business",
      at: PAID,
    }).modules,
  );
  const gifted = applyGrantPatch({ modules: before.seya.modules }, { gifted: { quotes: true } });
  before.seya.modules = gifted;
  const after = settingsAfterBillingEvent(before, {
    type: "cancelled",
    confirmed: true,
    at: "2027-02-01T12:00:00.000Z",
    conversationLimit: 0,
  });
  assert.equal(after.seyaQuota.conversationLimit, 100);
  assert.equal(after.seyaQuota.packLeads, 100);
  assert.equal(after.seya.whatsappAgentEnabled, true);
  assert.equal(after.seya.modules.subscription.status, "cancelled");
  assert.equal(after.seya.modules.grants.negotiation, false);
  assert.equal(after.seya.modules.origins.quotes, "gift");
  assert.equal(after.seya.modules.grants.relance, true);
});

test("un paiement échoué laisse les droits et le plafond tels qu'ils étaient", () => {
  const before = center(
    { conversationLimit: null },
    applyBillingEvent(null, {
      type: "subscribed",
      paymentStatus: "paid",
      formula: "business",
      at: PAID,
    }).modules,
  );
  const after = settingsAfterBillingEvent(before, {
    type: "payment_failed",
    paymentStatus: "failed",
    formula: "essential",
    at: "2027-01-16T12:00:00.000Z",
    conversationLimit: 0,
  });
  assert.equal(after.seyaQuota.conversationLimit, null);
  assert.equal(after.seya.modules.subscription.status, "active");
  assert.equal(after.seya.modules.subscription.formula, "business");
  assert.equal(after.seya.modules.grants.quotes, true);
  assert.equal(after.seya.modules.origins.quotes, "formula");
  assert.equal(after.seya.modules.subscription.lastEvent.type, "payment_failed");
  assert.equal(settingsAfterBillingEvent(after, {
    type: "payment_failed",
    at: "2027-01-16T12:00:00.000Z",
    formula: "essential",
  }), after);
});

test("le super admin identifie un droit manuel sans fabriquer un abonnement", () => {
  const manual = applyGrantPatch({}, {
    formula: "business",
    grants: { quotes: true, recovery_cancel: false },
    subscription: { status: "active", formula: "business" },
    conversationLimit: null,
  });
  assert.equal(manual.formula, "business");
  assert.equal(manual.subscription.status, null);
  assert.equal(manual.origins.quotes, "manual");
  assert.equal(manual.origins.recovery_cancel, "suspended");
  assert.equal(manual.grants.negotiation, false);
  const renewed = applyBillingEvent(manual, {
    type: "subscribed",
    paymentStatus: "paid",
    formula: "essential",
    at: PAID,
  });
  assert.equal(renewed.modules.origins.quotes, "manual");
  assert.equal(renewed.modules.origins.recovery_cancel, "suspended");
  assert.equal(renewed.modules.grants.recovery_noshow, false);
});

test("un événement de formule ne fait pas basculer Bloqué ni Illimité", () => {
  for (const quota of [
    { conversationLimit: 0, explicitBlock: true },
    { conversationLimit: null },
    { conversationLimit: 100, packLeads: 100 },
  ]) {
    const before = {
      seyaQuota: quota,
      seya: { whatsappAgentEnabled: quota.conversationLimit !== 0, modules: {} },
    };
    const after = settingsAfterBillingEvent(before, {
      type: "payment_failed",
      formula: quota.conversationLimit === 0 ? "unlimited" : "business",
      conversationLimit: quota.conversationLimit === 0 ? null : 0,
      at: PAID,
    });
    const guarded = applySeyaBlockProtection(before, after);
    assert.equal(guarded.seyaQuota.conversationLimit, quota.conversationLimit);
    assert.equal(guarded.seya.whatsappAgentEnabled, before.seya.whatsappAgentEnabled);
  }
});

test("l'écriture de facturation vise un seul centre et saute un événement incomplet", async () => {
  let reads = 0;
  const stored = {
    settings: center({ conversationLimit: 200 }, { grants: { relance: false } }),
  };
  const supabase = {
    from(table) {
      assert.equal(table, "centers");
      return {
        select() {
          reads += 1;
          return {
            eq(column, id) {
              assert.equal(column, "id");
              assert.equal(id, "center-1");
              return {
                maybeSingle: async () => ({ data: { settings: stored.settings }, error: null }),
              };
            },
          };
        },
        update(payload) {
          return {
            eq(column, id) {
              assert.equal(column, "id");
              assert.equal(id, "center-1");
              stored.settings = payload.settings;
              return Promise.resolve({ error: null });
            },
          };
        },
      };
    },
  };
  const ignored = await recordSubscriptionEvent(supabase, "center-1", {
    type: "subscribed",
    formula: "business",
  });
  assert.equal(ignored.skipped, "ignored");
  assert.equal(reads, 0);

  const written = await recordSubscriptionEvent(supabase, "center-1", {
    type: "subscribed",
    paymentStatus: "paid",
    formula: "business",
    at: PAID,
    conversationLimit: 0,
  });
  assert.equal(written.changed, true);
  assert.equal(reads, 2);
  assert.equal(stored.settings.seyaQuota.conversationLimit, 200);
  assert.equal(stored.settings.seya.whatsappAgentEnabled, true);
  assert.equal(stored.settings.seya.modules.grants.quotes, true);
  assert.equal(stored.settings.seya.modules.origins.relance, "suspended");
  assert.equal(stored.settings.seya.conversations[0].leadId, "deja-la");
});
