const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  dropStaleTeamPatch,
  preserveCenterSettings,
  withSettingsBaseline,
  wrapCenterSettingsClient,
} = require("./guard-center-update");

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
  assert.equal(writes[0].settings.agenda.hours.length, 0);
});

function memoryClient(stored) {
  const writes = [];
  const state = { stored, stamp: "t0", failOnce: false };
  const client = wrapCenterSettingsClient({
    from() {
      return {
        select() {
          return {
            eq() {
              return {
                maybeSingle: async () => ({
                  data: { settings: state.stored, updated_at: state.stamp },
                  error: null,
                }),
              };
            },
          };
        },
        update(values) {
          const filters = [];
          const query = {
            eq(column, value) {
              filters.push([column, value]);
              return query;
            },
            select() {
              return query;
            },
            maybeSingle: async () => {
              if (state.failOnce) {
                state.failOnce = false;
                state.stamp = "t1";
                state.stored = {
                  ...state.stored,
                  sms: { jobs: [{ id: "autre" }] },
                };
                return { data: null, error: null };
              }
              const expected = filters.find((item) => item[0] === "updated_at");
              if (expected && expected[1] !== state.stamp) {
                return { data: null, error: null };
              }
              state.stored = values.settings;
              state.stamp = "t2";
              writes.push(values);
              return { data: { id: "center-1" }, error: null };
            },
          };
          return query;
        },
      };
    },
  });
  return { client, writes, state };
}

test("un ancien bloc complet sans correctif déclaré n'écrit rien", async () => {
  const { client, writes } = memoryClient({
    seya: { brief: "fiche actuelle", seyaMission: "book" },
    agenda: { hours: ["lundi"], team: { id: "equipe" } },
    sms: { jobs: [] },
  });
  const result = await client
    .from("centers")
    .update({
      settings: {
        seya: { brief: "fiche périmée" },
        agenda: { hours: ["dimanche"] },
        sms: { jobs: [{ id: "vieux" }] },
      },
    })
    .eq("id", "center-1");

  assert.equal(result.error.message, "settings_patch_required");
  assert.equal(writes.length, 0);
});

test("un onglet ancien ne remplace que le champ qu'il a vraiment changé", async () => {
  const { client, writes, state } = memoryClient({
    seya: { brief: "fiche actuelle", seyaMission: "qualify_callback" },
    agenda: { hours: ["lundi"], team: { id: "equipe" } },
    sms: { jobs: [] },
  });
  state.failOnce = true;
  const baseline = {
    seya: { brief: "fiche périmée", seyaMission: "qualify_callback" },
    agenda: { hours: ["lundi"], team: { id: "ancienne" } },
    sms: { jobs: [{ id: "vieux" }] },
  };
  const next = {
    ...baseline,
    agenda: { hours: ["mardi"], team: { id: "ancienne" } },
  };
  withSettingsBaseline(next, baseline);
  const result = await client.from("centers").update({ settings: next }).eq("id", "center-1");

  assert.equal(result.error, null);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].settings.seya.brief, "fiche actuelle");
  assert.equal(writes[0].settings.agenda.hours[0], "mardi");
  assert.equal(writes[0].settings.agenda.team.id, "equipe");
  assert.equal(writes[0].settings.sms.jobs[0].id, "autre");
});

test("une copie d'équipe à date égale n'écrase pas le planning déjà enregistré", async () => {
  const stored = {
    agenda: {
      hours: ["lundi"],
      team: {
        updatedAt: 100,
        practitioners: [{ id: "agathe", name: "AGATHE" }],
        schedules: [{ practitionerId: "agathe", dayHours: [{ weekday: 6, startTime: "09:00", endTime: "14:00" }] }],
      },
    },
    sms: { jobs: [] },
  };
  const { client, writes } = memoryClient(stored);
  const baseline = {
    agenda: {
      hours: ["lundi"],
      team: {
        updatedAt: 100,
        practitioners: [{ id: "agathe", name: "AGATHE" }],
        schedules: [{ practitionerId: "agathe", dayHours: [{ weekday: 2, startTime: "12:00", endTime: "19:00" }] }],
      },
    },
    sms: { jobs: [] },
  };
  const next = {
    ...baseline,
    agenda: {
      ...baseline.agenda,
      team: baseline.agenda.team,
    },
  };
  withSettingsBaseline(next, { ...baseline, agenda: { ...baseline.agenda, team: { ...baseline.agenda.team, updatedAt: 90 } } });
  const result = await client.from("centers").update({ settings: next }).eq("id", "center-1");

  assert.equal(result.error, null);
  assert.equal(writes.length, 0);
  assert.equal(dropStaleTeamPatch({ agenda: { team: baseline.agenda.team } }, stored).agenda, undefined);
});

test("le verrou SQL refuse un objet complet et n'installe pas les autres migrations", () => {
  const root = path.join(__dirname, "../../supabase/migrations");
  const sql = fs.readFileSync(path.join(root, "0022_center_settings_patch.sql"), "utf8");
  const rollback = fs.readFileSync(path.join(root, "0022_center_settings_patch_rollback.sql"), "utf8");
  assert.match(sql, /raise exception 'settings_patch_required'/);
  assert.match(sql, /is_center_owner_or_manager/);
  assert.match(sql, /service_role/);
  assert.match(sql, /before update of settings on public\.centers/);
  assert.match(sql, /revoke all on function public\.bookea_patch_center_settings/);
  assert.doesNotMatch(sql, /bookea_seya_commercial_stats|bookea_lead_search|bookea_center_head/i);
  assert.doesNotMatch(sql, /\binsert\s+into\b|\bdelete\s+from\b/i);
  assert.match(rollback, /drop trigger if exists protect_center_settings_replace/i);
  assert.match(rollback, /save_center_seya_settings/);
  assert.doesNotMatch(rollback, /drop table/i);
});
