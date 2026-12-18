const test = require("node:test");
const assert = require("node:assert/strict");

const { preserveCenterSettings, wrapCenterSettingsClient } = require("./guard-center-update");

test("un enregistrement partiel ne retire pas la fiche ni le blocage", () => {
  const stored = {
    sms: { jobs: [] },
    agenda: { hours: [] },
    seya: {
      brief: "consignes du centre",
      seyaMission: "qualify_callback",
      treatmentBriefs: [{ name: "Visage", brief: "bilan" }],
      offerMaps: [{ match: "Visage", template: "seya_visage" }],
    },
    seyaHistory: [{ at: "2026-12-17T18:00:00.000Z" }],
    seyaQuota: { conversationLimit: 0, explicitBlock: true },
  };
  const next = preserveCenterSettings(stored, { sms: { jobs: [{ id: "sms-1" }] }, agenda: { hours: ["lundi"] } });

  assert.equal(next.seya.brief, "consignes du centre");
  assert.equal(next.seya.treatmentBriefs.length, 1);
  assert.equal(next.seya.offerMaps.length, 1);
  assert.equal(next.seyaHistory.length, 1);
  assert.equal(next.seyaQuota.conversationLimit, 0);
  assert.equal(next.seya.whatsappAgentEnabled, false);
  assert.equal(next.sms.jobs[0].id, "sms-1");
});

test("le client relit la fiche avant d'écrire un bloc incomplet", async () => {
  const stored = {
    sms: { jobs: [] },
    agenda: { hours: [] },
    seya: { brief: "fiche encore là", seyaMission: "book" },
    seyaQuota: { conversationLimit: 100 },
  };
  const writes = [];
  const client = wrapCenterSettingsClient({
    from() {
      return {
        select() {
          return {
            eq() {
              return { maybeSingle: async () => ({ data: { settings: stored }, error: null }) };
            },
          };
        },
        update(values) {
          const query = {
            eq() {
              return query;
            },
            select() {
              return query;
            },
            maybeSingle: async () => {
              writes.push(values);
              return { data: { id: "center-1" }, error: null };
            },
            then(resolve) {
              writes.push(values);
              return Promise.resolve({ data: null, error: null }).then(resolve);
            },
          };
          return query;
        },
      };
    },
  });

  const result = await client
    .from("centers")
    .update({ settings: { sms: { jobs: [{ id: "job" }] } } })
    .eq("id", "center-1")
    .select("id")
    .maybeSingle();

  assert.equal(result.data.id, "center-1");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].settings.seya.brief, "fiche encore là");
  assert.equal(writes[0].settings.seyaQuota.conversationLimit, 100);
  assert.equal(writes[0].settings.sms.jobs[0].id, "job");
});
