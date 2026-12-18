const test = require("node:test");
const assert = require("node:assert/strict");

const { preserveStoredSeya } = require("./settings-write");

test("une écriture vide ne remplace pas une fiche déjà enregistrée", () => {
  const stored = {
    seya: {
      brief: "consignes du centre",
      seyaMission: "qualify_callback",
      treatmentBriefs: [{ name: "Visage", brief: "bilan" }],
      offerMaps: [{ match: "Visage", template: "seya_visage" }],
    },
    seyaHistory: [{ at: "2026-12-17T18:00:00.000Z", seya: { brief: "précédent" } }],
    seyaQuota: { conversationLimit: 0, explicitBlock: true },
    sms: { jobs: [] },
  };
  const next = preserveStoredSeya(stored, {
    seya: {},
    sms: { jobs: [{ id: "sms-1" }] },
  });

  assert.equal(next.seya.brief, "consignes du centre");
  assert.equal(next.seya.seyaMission, "qualify_callback");
  assert.equal(next.seya.treatmentBriefs.length, 1);
  assert.equal(next.seya.offerMaps.length, 1);
  assert.equal(next.seya.conversations, undefined);
  assert.equal(next.seyaHistory.length, 1);
  assert.equal(next.seyaQuota.conversationLimit, 0);
  assert.equal(next.seya.whatsappAgentEnabled, false);
  assert.equal(next.sms.jobs[0].id, "sms-1");
});

test("une nouvelle consigne remplace l’ancienne, le plafond bloqué reste", () => {
  const stored = {
    seya: { brief: "ancienne", seyaMission: "book" },
    seyaQuota: { conversationLimit: 0, explicitBlock: true },
  };
  const next = preserveStoredSeya(stored, {
    seya: { brief: "nouvelle consigne du centre", seyaMission: "book" },
  });

  assert.equal(next.seya.brief, "nouvelle consigne du centre");
  assert.equal(next.seyaQuota.conversationLimit, 0);
  assert.equal(next.seya.whatsappAgentEnabled, false);
});
