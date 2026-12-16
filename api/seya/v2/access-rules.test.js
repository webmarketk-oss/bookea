const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { applyAgentSettings } = require("../agent-settings");
const renewals = require("../../billing/renewals");
const { applyExpiredPolicy, applyUnpaidPolicy } = require("./billing-policy");
const admin = require("./modules-admin");
const { settingsAfterBillingEvent } = require("./subscription");

function activeCenter() {
  return {
    seya: {
      brief: "Ne jamais proposer le samedi.",
      whatsappAgentEnabled: true,
      treatmentBriefs: [
        {
          name: "Épilation laser",
          opening: "Bonjour",
          pricing: { package: "à partir de 300 €", discovery: "", session: "49 €" },
        },
      ],
    },
    seyaQuota: { conversationLimit: 100, packLeads: 100, renewsAt: "2026-11-10T10:00:00.000Z" },
    agenda: { hours: [{ weekday: 1, startTime: "09:30", endTime: "18:00" }] },
  };
}

test("le super admin règle la conduite sans toucher au plafond", () => {
  const before = activeCenter();
  const access = admin.settingsAfterAdminAccess(before, {
    grants: { quotes: true },
  });
  assert.equal(access.seya.modules.manual.quotes, true);
  assert.deepEqual(access.seyaQuota, before.seyaQuota);
  assert.equal(access.seya.brief, before.seya.brief);

  const policy = admin.settingsAfterAdminAccess(access, {
    billingPolicy: { expired: "close_new", unpaid: "keep" },
  });
  assert.equal(policy.seya.billingPolicy.expired, "close_new");
  assert.equal(policy.seya.billingPolicy.unpaid, "keep");
  assert.deepEqual(policy.seyaQuota, before.seyaQuota);
  assert.equal(policy.seya.modules.manual.quotes, true);
});

test("sans conduite enregistrée, une échéance et un impayé laissent le plafond", () => {
  const before = activeCenter();
  const expired = applyExpiredPolicy(before, new Date("2026-12-16T12:00:00.000Z"));
  assert.equal(expired.seyaQuota.conversationLimit, 100);
  const unpaid = settingsAfterBillingEvent(before, {
    type: "payment_failed",
    at: "2026-12-16T12:00:00.000Z",
  });
  assert.equal(unpaid.seyaQuota.conversationLimit, 100);
  assert.equal(unpaid.seya.whatsappAgentEnabled, true);
  assert.equal(applyUnpaidPolicy(before).seyaQuota.conversationLimit, 100);
});

test("la fermeture des nouvelles conversations n'agit que si le centre l'a choisie", () => {
  const chosen = activeCenter();
  chosen.seya.billingPolicy = { expired: "close_new", unpaid: "close_new" };
  const expired = applyExpiredPolicy(chosen, new Date("2026-12-16T12:00:00.000Z"));
  assert.equal(expired.seyaQuota.conversationLimit, 0);
  assert.equal(expired.seyaQuota.explicitBlock, true);
  assert.equal(expired.seyaQuota.reason, "abonnement_expire");
  assert.equal(expired.seya.brief, "Ne jamais proposer le samedi.");
  assert.equal(expired.seya.whatsappAgentEnabled, false);
  const neighbor = activeCenter();
  assert.equal(applyExpiredPolicy(neighbor).seyaQuota.conversationLimit, 100);
});

test("l'échéance du cron suit la conduite et n'écrit que ce centre", async () => {
  const writes = [];
  const row = {
    settings: activeCenter(),
    updated_at: "v1",
  };
  row.settings.seyaQuota.renewsAt = "2026-11-10T10:00:00.000Z";
  const supabase = {
    from() {
      const builder = {
        select() {
          return builder;
        },
        eq() {
          return builder;
        },
        update(payload) {
          builder.payload = payload;
          return builder;
        },
        maybeSingle() {
          return Promise.resolve({ data: { settings: row.settings, updated_at: row.updated_at }, error: null });
        },
        then(resolve, reject) {
          writes.push(builder.payload.settings);
          return Promise.resolve({ data: [{ id: "center-a" }], error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  const due = await renewals.processCenter(
    supabase,
    { id: "center-a", name: "Centre actif", email: "", settings: row.settings },
    new Date("2026-12-16T12:00:00.000Z"),
  );
  assert.equal(due[0].adminAlert, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].seyaQuota.conversationLimit, 100);
  assert.equal(writes[0].seya.brief, "Ne jamais proposer le samedi.");
  assert.match(writes[0].adminAlerts[0].message, /Coupez Seya/);
});

test("l'écran de Gaillard reprend la fiche enregistrée", () => {
  const stored = {
    treatmentBriefs: [
      {
        name: "Épilation laser",
        opening: "Bonjour {centre}",
        pricing: { package: "à partir de 300 €", discovery: "", session: "" },
      },
    ],
  };
  const saved = applyAgentSettings(
    { seya: stored },
    { settings: stored, changedKeys: ["treatmentBriefs"] },
    { name: "JFG Clinic Gaillard", id: "gaillard" },
  );
  assert.equal(saved.seya.treatmentBriefs[0].pricing.discovery, "");
  assert.equal(saved.seya.treatmentBriefs[0].pricing.package, "à partir de 300 €");
  const page = readFileSync(path.join(__dirname, "../../../lib/seya-settings.ts"), "utf8");
  const handler = readFileSync(path.join(__dirname, "../agent-settings.js"), "utf8");
  assert.equal(page.includes("repairGaillardLaserSettings"), false);
  assert.equal(handler.includes("repairGaillardLaserSettings"), false);
});
