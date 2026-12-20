const test = require("node:test");
const assert = require("node:assert/strict");

const { applyAgentSettings, createAgentSettingsHandler } = require("./agent-settings");
const { clearConversationSourceCache } = require("./conversation-source");

const CENTER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ADMIN = "staff-admin";

function jsonRes() {
  return {
    statusCode: 0,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    setHeader() {},
  };
}

const FICHE_KEYS = [
  "whatsappAgentEnabled",
  "autoMessageOnNewLead",
  "seyaMission",
  "qualifyOnSignup",
  "askForAppointment",
  "bookAppointment",
  "handoffToHuman",
  "relanceEnabled",
  "relanceDays",
  "relances",
  "brief",
  "centerProfile",
  "treatmentBriefs",
  "offerMaps",
  "automationServices",
  "modules",
  "confirmation",
  "recovery",
  "negotiation",
];

function fakeDb({ settings, admin = true, member = false, rpc = "missing", columnError = false } = {}) {
  const db = {
    center: { id: CENTER, name: "Institut Gaillard", public_slug: "gaillard", settings },
    settingsWrites: 0,
    conversationReads: 0,
  };

  function table(name) {
    const filters = {};
    let mode = "select";
    let patch = null;
    let wantsSelect = false;
    const builder = {
      select(query) {
        wantsSelect = true;
        builder.query = String(query || "");
        return builder;
      },
      eq(column, value) {
        filters[column] = value;
        return builder;
      },
      update(value) {
        mode = "update";
        patch = value;
        return builder;
      },
      async maybeSingle() {
        if (name === "bookea_admins") {
          return {
            data: admin && filters.profile_id === ADMIN ? { profile_id: ADMIN } : null,
            error: null,
          };
        }
        if (name === "center_members") {
          return {
            data: member && filters.profile_id === ADMIN ? { profile_id: ADMIN } : null,
            error: null,
          };
        }
        if (name === "seya_conversation_backfills") {
          return { data: { read_source: "table" }, error: null };
        }
        if (name === "seya_conversations") {
          db.conversationReads += 1;
          throw new Error("les conversations ne doivent pas être lues pour un soin");
        }
        if (name === "centers" && mode === "update") {
          if (
            filters.settings &&
            JSON.stringify(filters.settings) !== JSON.stringify(db.center.settings)
          ) {
            return { data: null, error: null };
          }
          db.center.settings = patch.settings;
          db.settingsWrites += 1;
          return { data: wantsSelect ? { id: CENTER } : null, error: null };
        }
        if (name === "centers" && String(builder.query || "").includes("settings->seya")) {
          if (columnError) {
            return { data: null, error: { message: "column read failed" } };
          }
          const seya = (db.center.settings && db.center.settings.seya) || {};
          const projected = {};
          for (const key of FICHE_KEYS) {
            projected[key] = seya[key] == null ? null : seya[key];
          }
          return { data: projected, error: null };
        }
        if (name === "centers") {
          return { data: db.center, error: null };
        }
        return { data: null, error: null };
      },
    };
    return builder;
  }

  return {
    db,
    from: table,
    rpc: async (fn) => {
      if (rpc === "fail") {
        return { data: null, error: { message: "statement timeout" } };
      }
      if (rpc === "ok" && fn === "center_seya_fiche") {
        const seya = { ...((settings && settings.seya) || {}) };
        delete seya.conversations;
        return { data: seya, error: null };
      }
      return {
        data: null,
        error: { message: `Could not find the function public.${fn}` },
      };
    },
    auth: {
      getUser: async (token) =>
        token === "good-token"
          ? { data: { user: { id: ADMIN } }, error: null }
          : { data: { user: null }, error: new Error("bad token") },
    },
  };
}

test.beforeEach(() => {
  clearConversationSourceCache();
});

test("ajouter un soin ne vide pas les briefs déjà en fiche", () => {
  const next = applyAgentSettings(
    {
      seya: {
        brief: "Consignes centre",
        treatmentBriefs: [{ name: "Hydrafacial", brief: "Visage" }],
      },
    },
    {
      settings: {
        brief: "Consignes centre",
        treatmentBriefs: [
          { name: "Hydrafacial", brief: "Visage" },
          { name: "Nouveau soin", brief: "Prix seulement si on te le demande." },
        ],
      },
      changedKeys: ["treatmentBriefs"],
    },
    { id: CENTER, name: "Laxou" },
  );

  assert.equal(next.seya.brief, "Consignes centre");
  assert.equal(next.seya.treatmentBriefs.length, 2);
  assert.equal(next.seya.treatmentBriefs[0].name, "Hydrafacial");
  assert.equal(next.seya.treatmentBriefs[1].name, "Nouveau soin");
  assert.equal(Object.prototype.hasOwnProperty.call(next.seya, "whatsappAgentEnabled"), false);
});

test("retirer un soin n’enlève que celui demandé", () => {
  const next = applyAgentSettings(
    {
      seya: {
        treatmentBriefs: [
          { name: "Hydrafacial", brief: "Visage" },
          { name: "Soin minceur", brief: "Minceur" },
        ],
      },
    },
    {
      settings: {
        treatmentBriefs: [{ name: "Soin minceur", brief: "Minceur" }],
      },
      changedKeys: ["treatmentBriefs"],
      removedTreatmentNames: ["Hydrafacial"],
    },
    { id: CENTER, name: "Laxou" },
  );

  assert.equal(next.seya.treatmentBriefs.length, 1);
  assert.equal(next.seya.treatmentBriefs[0].name, "Soin minceur");
});

test("sans jeton, l’enregistrement est refusé", async () => {
  const supabase = fakeDb({
    settings: { seya: { treatmentBriefs: [] } },
  });
  const handler = createAgentSettingsHandler({ createSupabase: () => supabase });
  const res = jsonRes();
  await handler(
    {
      method: "POST",
      headers: {},
      body: {
        centerId: CENTER,
        settings: { treatmentBriefs: [{ name: "Nouveau soin" }] },
        changedKeys: ["treatmentBriefs"],
      },
    },
    res,
  );
  assert.equal(res.statusCode, 401);
  assert.equal(supabase.db.settingsWrites, 0);
});

test("un formulaire vide ne remplace pas une fiche Gaillard déjà en base", () => {
  const next = applyAgentSettings(
    {
      seya: {
        brief: "Consignes Gaillard",
        centerProfile: { activity: "Minceur, laser, visage" },
        treatmentBriefs: [
          { name: "Soin minceur", brief: "Cryo et radiofréquence." },
          { name: "Épilation définitive", brief: "Laser." },
        ],
        offerMaps: [{ match: "laser", label: "Épilation laser" }],
      },
    },
    {
      settings: {
        brief: "",
        centerProfile: {},
        treatmentBriefs: [],
        offerMaps: [],
      },
    },
    { id: CENTER, name: "JFG Clinic Gaillard" },
  );
  assert.equal(next.seya.treatmentBriefs.length, 2);
  assert.equal(next.seya.offerMaps.length, 1);
  assert.equal(next.seya.brief, "Consignes Gaillard");
  assert.equal(next.seya.centerProfile.activity, "Minceur, laser, visage");
});

test("un patch de soins vide ne remplace pas les fiches déjà en base", () => {
  const next = applyAgentSettings(
    {
      seya: {
        brief: "Consignes",
        treatmentBriefs: [{ name: "Hydrafacial", brief: "Visage" }],
      },
    },
    {
      settings: { treatmentBriefs: [] },
      changedKeys: ["treatmentBriefs"],
    },
    { id: CENTER, name: "Laxou" },
  );
  assert.equal(next.seya.treatmentBriefs.length, 1);
  assert.equal(next.seya.treatmentBriefs[0].name, "Hydrafacial");
});

test("un admin Bookea enregistre un soin via le rôle service", async () => {
  const supabase = fakeDb({
    settings: {
      seya: {
        brief: "Consignes",
        treatmentBriefs: [{ name: "Hydrafacial", brief: "Visage" }],
      },
    },
  });
  const handler = createAgentSettingsHandler({ createSupabase: () => supabase });
  const res = jsonRes();
  await handler(
    {
      method: "POST",
      headers: { authorization: "Bearer good-token" },
      body: {
        centerId: CENTER,
        settings: {
          brief: "Consignes",
          treatmentBriefs: [
            { name: "Hydrafacial", brief: "Visage" },
            { name: "Nouveau soin", brief: "Prix seulement si on te le demande." },
          ],
        },
        changedKeys: ["treatmentBriefs"],
      },
    },
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.centerId, CENTER);
  assert.equal(supabase.db.settingsWrites, 1);
  assert.equal(supabase.db.center.settings.seya.treatmentBriefs.length, 2);
  assert.equal(supabase.db.center.settings.seya.treatmentBriefs[1].name, "Nouveau soin");
  assert.equal(supabase.db.center.settings.seya.brief, "Consignes");
  assert.equal(supabase.db.conversationReads, 0);
});

test("une fiche vide ne se crée pas depuis le formulaire, seulement par initialisation", () => {
  const current = {
    agenda: { hours: ["lun"] },
    sms: { remaining: 4 },
    seyaQuota: { conversationLimit: 12 },
    seya: {},
  };
  assert.throws(
    () => applyAgentSettings(
      current,
      {
        settings: {
          seyaMission: "qualify_callback",
          whatsappAgentEnabled: true,
          autoMessageOnNewLead: true,
          treatmentBriefs: [{ name: "Soin visage", brief: "Texte logiciel" }],
          offerMaps: [{ match: "visage", template: "seya_visage" }],
          centerProfile: { activity: "Visage" },
        },
        changedKeys: ["centerProfile", "seyaMission", "whatsappAgentEnabled", "treatmentBriefs", "offerMaps"],
      },
      { id: CENTER, name: "Saint-Just" },
    ),
    /seya_fiche_init_required/,
  );
  assert.deepEqual(current.seya, {});
  assert.equal(current.sms.remaining, 4);

  const created = applyAgentSettings(
    current,
    {
      initialize: "empty-fiche",
      settings: {
        seyaMission: "qualify_callback",
        whatsappAgentEnabled: true,
        offerMaps: [{ match: "visage", template: "seya_visage" }],
        treatmentBriefs: [{ name: "Soin visage", brief: "Texte logiciel" }],
      },
    },
    { id: CENTER, name: "Saint-Just" },
  );
  assert.equal(created.seya.whatsappAgentEnabled, false);
  assert.equal(created.seya.autoMessageOnNewLead, false);
  assert.equal(created.seya.relanceEnabled, false);
  assert.equal(Object.prototype.hasOwnProperty.call(created.seya, "seyaMission"), false);
  assert.deepEqual(created.seya.treatmentBriefs, []);
  assert.deepEqual(created.seya.offerMaps, []);
  assert.equal(created.sms.remaining, 4);
  assert.equal(created.seyaQuota.conversationLimit, 12);
  assert.deepEqual(created.agenda.hours, ["lun"]);

  const edited = applyAgentSettings(
    created,
    {
      settings: { seyaMission: "welcome_relance", brief: "Consigne du centre" },
      changedKeys: ["seyaMission", "brief"],
    },
    { id: CENTER, name: "Saint-Just" },
  );
  assert.equal(edited.seya.seyaMission, "welcome_relance");
  assert.equal(edited.seya.brief, "Consigne du centre");
  assert.equal(edited.seya.whatsappAgentEnabled, false);
  assert.equal(edited.seya.autoMessageOnNewLead, true);
  assert.equal(edited.seya.bookAppointment, false);
  assert.equal(edited.sms.remaining, 4);
});

test("l'initialisation ne remplace pas une fiche déjà enregistrée", () => {
  const current = {
    sms: { remaining: 3 },
    seya: { brief: "Consignes du centre", seyaMission: "book", whatsappAgentEnabled: true },
  };
  assert.throws(
    () => applyAgentSettings(current, { initialize: "empty-fiche" }, { id: CENTER, name: "Sallanches" }),
    /seya_fiche_already_present/,
  );
  assert.equal(current.seya.brief, "Consignes du centre");
  assert.equal(current.seya.seyaMission, "book");
  assert.equal(current.sms.remaining, 3);
});

test("une lecture vide confirmée ouvre la création, un échec de lecture non", async () => {
  const empty = fakeDb({ settings: { seya: {}, agenda: { hours: ["mar"] } } });
  const emptyRes = jsonRes();
  await createAgentSettingsHandler({ createSupabase: () => empty })(
    { method: "GET", headers: { authorization: "Bearer good-token" }, query: { centerId: CENTER } },
    emptyRes,
  );
  assert.equal(emptyRes.statusCode, 200);
  assert.equal(emptyRes.body.ok, true);
  assert.equal(emptyRes.body.complete, true);
  assert.equal(emptyRes.body.empty, true);
  assert.deepEqual(emptyRes.body.settings, {});
  assert.equal(empty.db.settingsWrites, 0);
  assert.deepEqual(empty.db.center.settings.agenda.hours, ["mar"]);

  const filled = fakeDb({
    settings: {
      seya: {
        brief: "Consignes du centre",
        seyaMission: "qualify_callback",
        treatmentBriefs: [{ name: "Laser", brief: "Tarif du centre" }],
      },
    },
  });
  const filledRes = jsonRes();
  await createAgentSettingsHandler({ createSupabase: () => filled })(
    { method: "GET", headers: { authorization: "Bearer good-token" }, query: { centerId: CENTER } },
    filledRes,
  );
  assert.equal(filledRes.statusCode, 200);
  assert.equal(filledRes.body.empty, false);
  assert.equal(filledRes.body.settings.brief, "Consignes du centre");
  assert.equal(filledRes.body.settings.seyaMission, "qualify_callback");
  assert.equal(filled.db.settingsWrites, 0);

  const failed = fakeDb({ settings: { seya: { brief: "À préserver" } }, rpc: "fail" });
  const failedRes = jsonRes();
  await createAgentSettingsHandler({ createSupabase: () => failed })(
    { method: "GET", headers: { authorization: "Bearer good-token" }, query: { centerId: CENTER } },
    failedRes,
  );
  assert.equal(failedRes.statusCode, 503);
  assert.equal(failedRes.body.complete, false);
  assert.equal(failed.db.settingsWrites, 0);
  assert.equal(failed.db.center.settings.seya.brief, "À préserver");

  const columnsDown = fakeDb({
    settings: { seya: { brief: "À préserver" } },
    columnError: true,
  });
  const columnsRes = jsonRes();
  await createAgentSettingsHandler({ createSupabase: () => columnsDown })(
    { method: "GET", headers: { authorization: "Bearer good-token" }, query: { centerId: CENTER } },
    columnsRes,
  );
  assert.equal(columnsRes.statusCode, 503);
  assert.equal(columnsDown.db.settingsWrites, 0);
});

test("créer puis modifier une fiche vide conserve l’historique et les autres réglages", async () => {
  const member = fakeDb({
    settings: { seya: {}, sms: { remaining: 8 } },
    admin: false,
    member: true,
  });
  const memberRes = jsonRes();
  await createAgentSettingsHandler({ createSupabase: () => member })(
    {
      method: "POST",
      headers: { authorization: "Bearer good-token" },
      body: { centerId: CENTER, initialize: "empty-fiche" },
    },
    memberRes,
  );
  assert.equal(memberRes.statusCode, 403);
  assert.equal(member.db.settingsWrites, 0);
  assert.deepEqual(member.db.center.settings.seya, {});

  const supabase = fakeDb({
    settings: {
      agenda: { hours: ["jeu"] },
      sms: { remaining: 8 },
      seyaQuota: { conversationLimit: 30 },
      seya: {},
    },
  });
  const handler = createAgentSettingsHandler({ createSupabase: () => supabase });
  const refused = jsonRes();
  await handler(
    {
      method: "POST",
      headers: { authorization: "Bearer good-token" },
      body: {
        centerId: CENTER,
        settings: { seyaMission: "qualify_callback", whatsappAgentEnabled: true },
        changedKeys: ["seyaMission", "whatsappAgentEnabled"],
      },
    },
    refused,
  );
  assert.equal(refused.statusCode, 403);
  assert.equal(supabase.db.settingsWrites, 0);

  const created = jsonRes();
  await handler(
    {
      method: "POST",
      headers: { authorization: "Bearer good-token" },
      body: {
        centerId: CENTER,
        initialize: "empty-fiche",
        settings: {
          seyaMission: "qualify_callback",
          whatsappAgentEnabled: true,
          offerMaps: [{ match: "laser", template: "seya_laser" }],
        },
      },
    },
    created,
  );
  assert.equal(created.statusCode, 200);
  const stored = supabase.db.center.settings;
  assert.equal(stored.seya.whatsappAgentEnabled, false);
  assert.equal(stored.seya.autoMessageOnNewLead, false);
  assert.equal(stored.seya.seyaMission, undefined);
  assert.deepEqual(stored.seya.offerMaps, []);
  assert.equal(stored.seyaHistory, undefined);
  assert.equal(stored.sms.remaining, 8);
  assert.deepEqual(stored.agenda.hours, ["jeu"]);
  assert.equal(stored.seyaQuota.conversationLimit, 30);

  const again = jsonRes();
  await handler(
    {
      method: "POST",
      headers: { authorization: "Bearer good-token" },
      body: { centerId: CENTER, initialize: "empty-fiche" },
    },
    again,
  );
  assert.equal(again.statusCode, 409);
  assert.equal(supabase.db.center.settings.seya.whatsappAgentEnabled, false);
  assert.equal(supabase.db.settingsWrites, 1);

  const reread = jsonRes();
  await handler(
    { method: "GET", headers: { authorization: "Bearer good-token" }, query: { centerId: CENTER } },
    reread,
  );
  assert.equal(reread.statusCode, 200);
  assert.equal(reread.body.empty, false);
  assert.equal(reread.body.settings.whatsappAgentEnabled, false);
  assert.equal(reread.body.settings.seyaMission, undefined);
  assert.deepEqual(reread.body.settings.offerMaps, []);

  const edited = jsonRes();
  await handler(
    {
      method: "POST",
      headers: { authorization: "Bearer good-token" },
      body: {
        centerId: CENTER,
        settings: { seyaMission: "book", brief: "Consigne du centre" },
        changedKeys: ["seyaMission", "brief"],
      },
    },
    edited,
  );
  assert.equal(edited.statusCode, 200);
  const after = supabase.db.center.settings;
  assert.equal(after.seya.seyaMission, "book");
  assert.equal(after.seya.brief, "Consigne du centre");
  assert.equal(after.seya.whatsappAgentEnabled, false);
  assert.equal(after.seyaHistory.length, 1);
  assert.equal(after.seyaHistory[0].seya.whatsappAgentEnabled, false);
  assert.equal(after.seyaHistory[0].seya.seyaMission, undefined);
  assert.equal(after.sms.remaining, 8);
  assert.equal(after.seyaQuota.conversationLimit, 30);
});
