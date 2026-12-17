const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { mutateCenterSettings } = require("../settings-write");
const {
  applySettingsPatch,
  displayedSeyaSettings,
} = require("../settings-patch");
const { commitCenterQuota } = require("../quota-settings");
const { applyPaidOffer } = require("../../billing/_offers");
const { recordSubscriptionEvent } = require("./subscription");
const { applyGrantPatch } = require("./modules");
const { flagsFromSettings } = require("../egress-flags");
const { policyFromCenter } = require("./policy");
const { instructionsFor } = require("./prompt");
const { handleSimulate } = require("./simulate");
const renewals = require("../../billing/renewals");

const BRIEF = "Ne jamais proposer le samedi.";
const RELANCE = "Bonjour, votre bilan est toujours disponible.";

function configuration() {
  return {
    agenda: {
      hours: [{ weekday: 1, startTime: "09:30", endTime: "18:00", closed: false }],
    },
    sms: {
      reminder48hEnabled: true,
      reminder24hEnabled: false,
      quota: { remaining: 12 },
    },
    seyaQuota: {
      conversationLimit: 100,
      packLeads: 100,
      subscribedAt: "2026-11-20T10:00:00.000Z",
      renewsAt: "2026-12-20T10:00:00.000Z",
    },
    seya: {
      seyaMission: "qualify_callback",
      bookAppointment: false,
      whatsappAgentEnabled: true,
      autoMessageOnNewLead: true,
      relanceEnabled: true,
      relanceDays: [1, 5, 14],
      relances: [
        { afterDays: 1, message: RELANCE },
        { afterDays: 5, message: "Deuxième rappel." },
        { afterDays: 14, message: "Dernier rappel." },
      ],
      brief: BRIEF,
      treatmentBriefs: [
        {
          name: "Bilan visage",
          brief: "Bilan de 30 minutes.",
          pricing: { discovery: "29 €" },
        },
      ],
      offerMaps: [{ match: "bilan", label: "Bilan visage", template: "seya_bilan" }],
      centerProfile: { supportEmail: "accueil@centre-a.fr" },
      priceDisclosure: { mode: "center_instructions" },
      negotiation: {
        enabled: true,
        commercialEnabled: false,
        maxDiscountPercent: 10,
        freeSessions: 0,
      },
      recovery: {
        cancelEnabled: true,
        noShowEnabled: false,
        cancelMessage: "Souhaitez-vous un autre créneau ?",
      },
      confirmation: {
        enabled: true,
        delayPreset: "48h",
        secondReminder: true,
        allowReschedule: true,
        allowCancel: false,
        cancelIfUnanswered: false,
        template: "confirmation_rdv",
        instructions: "Confirmer avec le prénom.",
      },
      modules: {
        formula: "performance",
        gifted: { quotes: true },
        subscription: {
          formula: "performance",
          status: "active",
          paidAt: "2026-11-20T10:00:00.000Z",
          renewsAt: "2026-12-20T10:00:00.000Z",
        },
      },
      egress: {
        dueQueue: false,
        singleThread: false,
        inboxList: false,
        crmPage: false,
        sqlStats: false,
      },
    },
  };
}

function otherConfiguration() {
  const settings = configuration();
  settings.seya.brief = "Consignes du centre B.";
  settings.seya.seyaMission = "book";
  settings.seya.centerProfile = { supportEmail: "accueil@centre-b.fr" };
  settings.seyaQuota.conversationLimit = 0;
  settings.seyaQuota.packLeads = null;
  settings.seya.whatsappAgentEnabled = false;
  return settings;
}

function versionedDb(seed) {
  const centers = new Map(
    Object.entries(seed).map(([id, settings]) => [
      id,
      { settings: structuredClone(settings), updated_at: "v1" },
    ]),
  );
  const stats = { reads: [], writes: [] };
  return {
    centers,
    stats,
    from() {
      let centerId = null;
      const filters = [];
      let payload = null;
      const builder = {
        select() {
          return builder;
        },
        eq(key, value) {
          if (key === "id") centerId = value;
          else filters.push([key, value]);
          return builder;
        },
        update(next) {
          payload = next;
          return builder;
        },
        maybeSingle() {
          return run(true);
        },
        then(resolve, reject) {
          return run(false).then(resolve, reject);
        },
      };

      async function run(single) {
        if (!centerId) {
          throw new Error("lecture ou écriture sans centre");
        }
        const row = centers.get(centerId);
        if (!payload) {
          stats.reads.push(centerId);
          return {
            data: row
              ? {
                  id: centerId,
                  settings: structuredClone(row.settings),
                  updated_at: row.updated_at,
                }
              : null,
            error: null,
          };
        }
        const version = filters.find(([key]) => key === "updated_at")?.[1];
        await Promise.resolve();
        const current = centers.get(centerId);
        if (!current || (version && current.updated_at !== version)) {
          return { data: single ? null : [], error: null };
        }
        centers.set(centerId, {
          settings: structuredClone(payload.settings),
          updated_at: payload.updated_at || current.updated_at,
        });
        stats.writes.push(centerId);
        return { data: single ? { id: centerId } : [{ id: centerId }], error: null };
      }

      return builder;
    },
  };
}

function stored(db, id) {
  return db.centers.get(id).settings;
}

function expectUntouched(before, after, changed) {
  const left = structuredClone(before);
  const right = structuredClone(after);
  for (const path of changed) {
    const keys = path.split(".");
    let a = left;
    let b = right;
    for (let index = 0; index < keys.length - 1; index += 1) {
      a = a[keys[index]];
      b = b[keys[index]];
    }
    delete a[keys.at(-1)];
    delete b[keys.at(-1)];
  }
  assert.deepEqual(right, left);
}

function expectCenterB(db) {
  assert.equal(stored(db, "center-b").seya.brief, "Consignes du centre B.");
  assert.equal(stored(db, "center-b").seya.seyaMission, "book");
  assert.equal(stored(db, "center-b").seyaQuota.conversationLimit, 0);
}

test("une actualisation, une reconnexion et un autre appareil relisent la base", () => {
  const remote = configuration().seya;
  const staleDevice = {
    ...remote,
    brief: "Brouillon local qui ne doit pas revenir.",
    seyaMission: "book",
    relances: [{ afterDays: 9, message: "Ancien texte." }],
  };

  assert.deepEqual(displayedSeyaSettings(true, remote), remote);
  assert.equal(displayedSeyaSettings(true, remote).brief, BRIEF);
  assert.notEqual(displayedSeyaSettings(true, remote).brief, staleDevice.brief);
  assert.deepEqual(displayedSeyaSettings(true, null), {});
  assert.deepEqual(displayedSeyaSettings(false, staleDevice), {});

  const page = fs.readFileSync(
    path.join(__dirname, "../../../lib/seya-settings.ts"),
    "utf8",
  );
  assert.match(page, /displayedSeyaSettings\(settingsReadable, remote\)/);
});

test("le moteur suit la fiche en base, pas un formulaire affiché", async () => {
  const settings = configuration();
  const row = {
    id: "center-a",
    name: "Centre A",
    slug: "centre-a",
    city: "Clermont-Ferrand",
    email: "accueil@centre-a.fr",
    settings,
  };
  const policy = policyFromCenter(row);
  const instructions = instructionsFor(policy);
  assert.equal(policy.mission, "qualify_callback");
  assert.equal(policy.relances[0].message, RELANCE);
  assert.match(instructions, /Ne jamais proposer le samedi/);
  assert.match(instructions, /Ne propose aucun créneau/);
  assert.match(policy.hours.map((item) => item.startTime).join(" "), /09:30/);

  const uiDraft = policyFromCenter({
    ...row,
    settings: {
      ...settings,
      seya: { ...settings.seya, seyaMission: "book", brief: "Texte seulement à l'écran." },
    },
  });
  assert.notEqual(uiDraft.mission, policy.mission);
  assert.doesNotMatch(instructionsFor(policy), /Texte seulement à l'écran/);

  const response = {
    statusCode: 0,
    body: null,
    setHeader() {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.statusCode = this.statusCode || 200;
      return this;
    },
  };
  await handleSimulate(
    {
      method: "POST",
      body: {
        centerId: "center-a",
        action: "center",
        seyaMission: "book",
        settings: { seya: { brief: "Texte seulement à l'écran.", seyaMission: "book" } },
      },
    },
    response,
    {
      admin: true,
      supabase: {
        from() {
          const builder = {
            select() {
              return builder;
            },
            eq() {
              return builder;
            },
            maybeSingle() {
              return Promise.resolve({ data: row, error: null });
            },
          };
          return builder;
        },
      },
    },
  );

  assert.equal(response.body.policy.mission, "qualify_callback");
  assert.equal(response.body.policy.relanceMessages[0], RELANCE);
  assert.equal(response.body.policy.hasInstructions, true);
});

test("renouvellement, quota, option premium, réglage, egress et conflit préservent le reste", async () => {
  const db = versionedDb({
    "center-a": configuration(),
    "center-b": otherConfiguration(),
  });
  const before = structuredClone(stored(db, "center-a"));

  const renewed = await recordSubscriptionEvent(db, "center-a", {
    type: "renewed",
    paymentStatus: "paid",
    formula: "performance",
    at: "2026-12-20T10:00:00.000Z",
    renewsAt: "2027-01-20T10:00:00.000Z",
  });
  assert.equal(renewed.changed, true);
  assert.equal(stored(db, "center-a").seya.modules.subscription.renewsAt, "2027-01-20T10:00:00.000Z");
  assert.equal(stored(db, "center-a").seya.modules.subscription.formula, "performance");
  assert.equal(stored(db, "center-a").seya.brief, BRIEF);
  assert.equal(stored(db, "center-a").seya.confirmation.instructions, "Confirmer avec le prénom.");
  assert.equal(stored(db, "center-a").seyaQuota.conversationLimit, 100);
  assert.equal(stored(db, "center-a").agenda.hours[0].startTime, "09:30");
  expectCenterB(db);

  const paid = applyPaidOffer(structuredClone(stored(db, "center-a")), {
    centerName: "Centre A",
    offer: { type: "renew_seya", kind: "seya_pack", quantity: 100, price: 69.97 },
    alertId: "renew-1",
    readSmsQuota: (sms) => sms.quota,
    now: new Date("2026-12-20T10:00:00.000Z"),
  });
  assert.deepEqual(paid.settings.seya, stored(db, "center-a").seya);
  assert.equal(paid.settings.seyaQuota.conversationLimit, 100);
  assert.equal(paid.settings.sms.reminder48hEnabled, true);
  assert.equal(paid.settings.agenda.hours[0].endTime, "18:00");

  const quota = await commitCenterQuota(db, "center-a", 150, {
    at: "2026-12-16T15:00:00.000Z",
    author: "super_admin",
  });
  assert.equal(quota.changed, true);
  assert.equal(stored(db, "center-a").seyaQuota.conversationLimit, 150);
  assert.equal(stored(db, "center-a").seyaQuota.packLeads, 150);
  assert.equal(stored(db, "center-a").seya.whatsappAgentEnabled, true);
  expectUntouched(before, stored(db, "center-a"), [
    "seyaQuota",
    "seya.modules",
    "seyaHistory",
  ]);
  assert.equal(stored(db, "center-a").seyaHistory.length >= 1, true);
  assert.equal(stored(db, "center-a").seyaHistory[0].seya.brief, BRIEF);
  expectCenterB(db);

  const sameQuota = await commitCenterQuota(db, "center-a", 150, {
    at: "2026-12-16T15:05:00.000Z",
    author: "super_admin",
  });
  assert.equal(sameQuota.changed, false);
  assert.equal(stored(db, "center-a").seya.brief, BRIEF);

  await mutateCenterSettings(
    db,
    "center-a",
    (current) => ({
      ...current,
      seya: {
        ...current.seya,
        modules: applyGrantPatch(current.seya, { grants: { quotes: false } }),
      },
    }),
    { settingsOnly: true },
  );
  assert.equal(stored(db, "center-a").seya.modules.manual.quotes, false);
  assert.equal(stored(db, "center-a").seya.confirmation.instructions, "Confirmer avec le prénom.");
  assert.equal(stored(db, "center-a").seya.negotiation.maxDiscountPercent, 10);
  assert.equal(stored(db, "center-a").seyaQuota.conversationLimit, 150);

  await mutateCenterSettings(
    db,
    "center-a",
    (current) => ({
      ...current,
      seya: {
        ...current.seya,
        modules: applyGrantPatch(current.seya, { grants: { quotes: true } }),
      },
    }),
    { settingsOnly: true },
  );
  assert.equal(stored(db, "center-a").seya.modules.manual.quotes, true);
  assert.equal(stored(db, "center-a").seya.relances[0].message, RELANCE);

  const patched = applySettingsPatch(
    stored(db, "center-a").seya,
    {
      brief: "Fermeture exceptionnelle le jeudi.",
      egress: {},
      relances: [],
    },
    ["brief"],
  );
  await mutateCenterSettings(
    db,
    "center-a",
    (current) => ({ ...current, seya: patched }),
    { settingsOnly: true },
  );
  assert.equal(stored(db, "center-a").seya.brief, "Fermeture exceptionnelle le jeudi.");
  assert.equal(stored(db, "center-a").seya.relances[0].message, RELANCE);
  assert.equal(stored(db, "center-a").seya.egress.dueQueue, false);
  assert.equal(stored(db, "center-a").seya.treatmentBriefs[0].pricing.discovery, "29 €");
  assert.equal(stored(db, "center-a").sms.reminder24hEnabled, false);

  await mutateCenterSettings(
    db,
    "center-a",
    (current) => ({
      ...current,
      seya: {
        ...current.seya,
        egress: { ...current.seya.egress, dueQueue: true, sqlStats: true },
      },
    }),
    { settingsOnly: true },
  );
  assert.deepEqual(flagsFromSettings(stored(db, "center-a")), {
    dueQueue: true,
    singleThread: false,
    inboxList: false,
    crmPage: false,
    sqlStats: true,
  });
  assert.equal(stored(db, "center-a").seya.brief, "Fermeture exceptionnelle le jeudi.");
  assert.equal(stored(db, "center-a").seyaQuota.conversationLimit, 150);
  expectCenterB(db);

  const again = policyFromCenter({
    id: "center-a",
    name: "Centre A",
    settings: stored(db, "center-a"),
  });
  assert.equal(again.mission, "qualify_callback");
  assert.equal(again.centerInstructions, "Fermeture exceptionnelle le jeudi.");
  assert.equal(again.confirmation.template, "confirmation_rdv");

  const sql = fs.readFileSync(path.join(__dirname, "../agent-settings.js"), "utf8");
  assert.match(sql, /- 'egress'/);
  const billing = fs.readFileSync(
    path.join(__dirname, "../../../lib/center-billing.ts"),
    "utf8",
  );
  assert.match(billing, /commitCenterQuota/);
});

test("deux modifications simultanées gardent chacune leur réglage", async () => {
  const db = versionedDb({
    "center-a": configuration(),
    "center-b": otherConfiguration(),
  });

  const [marie, paul] = await Promise.all([
    mutateCenterSettings(
      db,
      "center-a",
      (current) => ({
        ...current,
        seya: { ...current.seya, brief: "Consignes enregistrées par Marie." },
      }),
      { settingsOnly: true },
    ),
    mutateCenterSettings(
      db,
      "center-a",
      (current) => ({
        ...current,
        seya: {
          ...current.seya,
          relances: current.seya.relances.map((item, index) =>
            index === 0 ? { ...item, message: "Rappel rédigé par Paul." } : item,
          ),
        },
      }),
      { settingsOnly: true },
    ),
  ]);

  assert.ok(marie.attempts > 1 || paul.attempts > 1);

  const seya = stored(db, "center-a").seya;
  assert.equal(seya.brief, "Consignes enregistrées par Marie.");
  assert.equal(seya.relances[0].message, "Rappel rédigé par Paul.");
  assert.equal(seya.relances[1].message, "Deuxième rappel.");
  assert.equal(seya.confirmation.instructions, "Confirmer avec le prénom.");
  assert.equal(stored(db, "center-a").seyaQuota.conversationLimit, 100);
  assert.equal(stored(db, "center-a").agenda.hours[0].startTime, "09:30");
  expectCenterB(db);
});

test("un quota enregistré en même temps qu'une consigne ne revient pas en arrière", async () => {
  const db = versionedDb({
    "center-a": configuration(),
    "center-b": otherConfiguration(),
  });

  await Promise.all([
    mutateCenterSettings(
      db,
      "center-a",
      (current) => ({
        ...current,
        seya: { ...current.seya, brief: "Consigne posée pendant le changement de quota." },
      }),
      { settingsOnly: true },
    ),
    commitCenterQuota(db, "center-a", 200, {
      at: "2026-12-16T16:00:00.000Z",
      author: "super_admin",
    }),
  ]);

  assert.equal(
    stored(db, "center-a").seya.brief,
    "Consigne posée pendant le changement de quota.",
  );
  assert.equal(stored(db, "center-a").seyaQuota.conversationLimit, 200);
  assert.equal(stored(db, "center-a").seya.relances[0].message, RELANCE);
  expectCenterB(db);
});

test("un plafond inchangé et une échéance lointaine n'écrivent rien", async () => {
  const db = versionedDb({
    "center-a": configuration(),
    "center-b": otherConfiguration(),
  });

  const same = await commitCenterQuota(db, "center-a", 100, {
    at: "2026-12-16T15:00:00.000Z",
    author: "super_admin",
  });
  assert.equal(same.changed, false);
  assert.deepEqual(db.stats.writes, []);
  assert.deepEqual(db.stats.reads, ["center-a"]);

  const idle = await mutateCenterSettings(db, "center-a", (current) => current, {
    settingsOnly: true,
  });
  assert.equal(idle.changed, false);
  assert.deepEqual(db.stats.writes, []);

  const quiet = await renewals.processCenter(
    db,
    {
      id: "center-a",
      name: "Centre A",
      email: "",
      settings: stored(db, "center-a"),
    },
    new Date("2026-12-16T12:00:00.000Z"),
  );
  assert.deepEqual(quiet, []);
  assert.deepEqual(db.stats.writes, []);
  expectCenterB(db);
});

test("le renouvellement du quota ne réécrit que l'échéance du centre concerné", async () => {
  const db = versionedDb({
    "center-a": configuration(),
    "center-b": otherConfiguration(),
  });
  const before = structuredClone(stored(db, "center-a"));
  before.seyaQuota.renewsAt = "2026-11-10T10:00:00.000Z";
  db.centers.get("center-a").settings = structuredClone(before);

  const paid = applyPaidOffer(structuredClone(before), {
    centerName: "Centre A",
    offer: { type: "renew_seya", kind: "seya_pack", quantity: 100, price: 69.97 },
    alertId: "renew-dates",
    readSmsQuota: (sms) => sms.quota,
    now: new Date("2026-12-16T12:00:00.000Z"),
  });
  assert.deepEqual(paid.settings.seya, before.seya);
  assert.equal(paid.settings.seyaQuota.conversationLimit, 100);
  assert.equal(paid.settings.seyaQuota.lastChange, undefined);
  assert.equal(paid.settings.seyaQuota.renewsAt, "2027-01-16T12:00:00.000Z");

  const invalid = applyPaidOffer(structuredClone(before), {
    centerName: "Centre A",
    offer: { type: "seya", kind: "seya_pack", quantity: 0, price: 1 },
    alertId: "renew-zero",
    readSmsQuota: (sms) => sms.quota,
    now: new Date("2026-12-16T12:00:00.000Z"),
  });
  assert.equal(invalid.settings.seyaQuota.conversationLimit, 100);
  assert.equal(invalid.settings.seya.whatsappAgentEnabled, true);

  const due = await renewals.processCenter(
    db,
    {
      id: "center-a",
      name: "Centre A",
      email: "",
      settings: stored(db, "center-a"),
    },
    new Date("2026-12-16T12:00:00.000Z"),
  );
  assert.equal(due[0].adminAlert, true);
  assert.equal(db.stats.writes.length, 1);
  assert.deepEqual(db.stats.writes, ["center-a"]);
  assert.equal(stored(db, "center-a").seyaQuota.conversationLimit, 100);
  assert.equal(stored(db, "center-a").seya.brief, BRIEF);
  assert.equal(stored(db, "center-a").adminAlerts[0].kind, "pack_expired");
  assert.match(stored(db, "center-a").adminAlerts[0].message, /Coupez Seya/);
  assert.equal(db.centers.get("center-b").updated_at, "v1");
  expectCenterB(db);
});

test("deux centres modifiés ensemble ne partagent ni lecture ni réglage", async () => {
  const db = versionedDb({
    "center-a": configuration(),
    "center-b": otherConfiguration(),
  });

  await Promise.all([
    mutateCenterSettings(
      db,
      "center-a",
      (current) => ({
        ...current,
        seya: { ...current.seya, brief: "Consigne propre au centre A." },
      }),
      { settingsOnly: true },
    ),
    mutateCenterSettings(
      db,
      "center-b",
      (current) => ({
        ...current,
        seya: { ...current.seya, brief: "Consigne propre au centre B." },
      }),
      { settingsOnly: true },
    ),
  ]);

  assert.equal(stored(db, "center-a").seya.brief, "Consigne propre au centre A.");
  assert.equal(stored(db, "center-a").seya.seyaMission, "qualify_callback");
  assert.equal(stored(db, "center-a").seyaQuota.conversationLimit, 100);
  assert.equal(stored(db, "center-b").seya.brief, "Consigne propre au centre B.");
  assert.equal(stored(db, "center-b").seya.seyaMission, "book");
  assert.equal(stored(db, "center-b").seyaQuota.conversationLimit, 0);
  assert.equal(db.stats.reads.includes(undefined), false);
  assert.equal(db.stats.writes.includes("center-a"), true);
  assert.equal(db.stats.writes.includes("center-b"), true);
  assert.equal(db.stats.reads.every((id) => id === "center-a" || id === "center-b"), true);
});
