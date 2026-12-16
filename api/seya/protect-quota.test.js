const test = require("node:test");
const assert = require("node:assert/strict");

const { applySeyaBlockProtection } = require("./protect-quota");

test("un vieux settings ne remet pas Illimité un centre bloqué", () => {
  const stored = {
    seyaQuota: { conversationLimit: 0, updatedAt: "2026-12-07T16:00:00.000Z" },
    seya: { whatsappAgentEnabled: false, brief: "accueil" },
    sms: { jobs: [] },
  };
  const stale = {
    seyaQuota: { conversationLimit: null, updatedAt: "2026-12-01T10:00:00.000Z" },
    seya: { whatsappAgentEnabled: true, brief: "accueil" },
    sms: { jobs: [{ id: "job-1" }] },
  };

  const next = applySeyaBlockProtection(stored, stale);

  assert.equal(next.seyaQuota.conversationLimit, 0);
  assert.equal(next.seya.whatsappAgentEnabled, false);
  assert.equal(next.sms.jobs[0].id, "job-1");
  assert.equal(next.seya.brief, "accueil");
});

test("un enregistrement qui oublie le plafond ne l’efface pas", () => {
  const stored = {
    seyaQuota: { conversationLimit: 0, updatedAt: "2026-12-07T16:00:00.000Z" },
    seya: { whatsappAgentEnabled: false },
    agenda: { hours: [] },
  };
  const next = applySeyaBlockProtection(stored, {
    seya: { whatsappAgentEnabled: true },
    agenda: { hours: [{ weekday: 1 }] },
  });

  assert.equal(next.seyaQuota.conversationLimit, 0);
  assert.equal(next.seya.whatsappAgentEnabled, false);
  assert.equal(next.agenda.hours[0].weekday, 1);
});

test("Bloqué explicite reste bloqué et éteint l’agent", () => {
  const next = applySeyaBlockProtection(
    { seyaQuota: { conversationLimit: null, updatedAt: "2026-12-01T10:00:00.000Z" } },
    {
      seyaQuota: { conversationLimit: 0, explicitBlock: true, updatedAt: "2026-12-07T16:10:00.000Z" },
      seya: { whatsappAgentEnabled: true },
    },
  );

  assert.equal(next.seyaQuota.conversationLimit, 0);
  assert.equal(next.seya.whatsappAgentEnabled, false);
});

test("un zéro sans demande explicite ne bloque pas un plafond", () => {
  const next = applySeyaBlockProtection(
    { seyaQuota: { conversationLimit: 200, packLeads: 200, updatedAt: "2026-12-01T10:00:00.000Z" } },
    {
      seyaQuota: { conversationLimit: 0, updatedAt: "2026-12-07T16:10:00.000Z" },
      seya: { modules: { grants: { quotes: true } }, whatsappAgentEnabled: true },
    },
  );

  assert.equal(next.seyaQuota.conversationLimit, 200);
  assert.equal(next.seya.modules.grants.quotes, true);
});

test("une date plus récente et une valeur vide ne passent pas en Illimité", () => {
  const next = applySeyaBlockProtection(
    {
      seyaQuota: { conversationLimit: 0, updatedAt: "2026-12-07T16:00:00.000Z" },
      seya: { whatsappAgentEnabled: false },
    },
    {
      seyaQuota: { conversationLimit: null, updatedAt: "2026-12-07T16:30:00.000Z" },
      seya: { whatsappAgentEnabled: true },
    },
  );

  assert.equal(next.seyaQuota.conversationLimit, 0);
  assert.equal(next.seya.whatsappAgentEnabled, false);
});

test("Illimité seulement avec l’autorisation explicite du super admin", () => {
  const next = applySeyaBlockProtection(
    {
      seyaQuota: { conversationLimit: 0, updatedAt: "2026-12-07T16:00:00.000Z" },
      seya: { whatsappAgentEnabled: false },
    },
    {
      seyaQuota: {
        conversationLimit: null,
        explicitUnlimited: true,
        updatedAt: "2026-12-07T16:30:00.000Z",
      },
      seya: { whatsappAgentEnabled: true },
    },
  );

  assert.equal(next.seyaQuota.conversationLimit, null);
  assert.equal(next.seyaQuota.explicitUnlimited, true);
  assert.equal(next.seya.whatsappAgentEnabled, true);
});

test("un pack payé remplace le blocage", () => {
  const next = applySeyaBlockProtection(
    {
      seyaQuota: { conversationLimit: 0, updatedAt: "2026-12-07T16:00:00.000Z" },
      seya: { whatsappAgentEnabled: false },
    },
    {
      seyaQuota: {
        conversationLimit: 100,
        updatedAt: "2026-12-07T16:30:00.000Z",
      },
      seya: { whatsappAgentEnabled: false },
    },
  );

  assert.equal(next.seyaQuota.conversationLimit, 100);
  assert.equal(next.seya.whatsappAgentEnabled, false);
});
