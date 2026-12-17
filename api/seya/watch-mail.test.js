const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const {
  buildCriticalMail,
  buildDailyReport,
  buildDecisionReport,
  classifyDues,
  collectDailyFacts,
  criticalReason,
  decisionVerdict,
  foreignTemplate,
  deliverWatchMail,
  estimateSavings,
  maybeWatchMail,
  publicNote,
  shouldSendDaily,
  summarizePasses,
  summarizeReceipts,
} = require("./watch-mail");

const PHONE = "06 12 34 56 78";

function memorySupabase(seed = {}) {
  const tables = {
    bookea_admins: seed.admins || [],
    profiles: seed.profiles || [],
    bookea_features: [],
    seya_job_metrics: seed.metrics || [],
    seya_conversations: seed.conversations || [],
    seya_outbound_receipts: seed.receipts || [],
    appointments: seed.appointments || [],
    lead_events: seed.events || [],
  };
  let nextId = 10;
  return {
    tables,
    from(table) {
      const state = { filters: [], op: "select" };
      const chain = {
        select(_columns, options) {
          state.head = Boolean(options?.head);
          return chain;
        },
        eq(column, value) {
          state.filters.push(["eq", column, value]);
          return chain;
        },
        gte(column, value) {
          state.filters.push(["gte", column, value]);
          return chain;
        },
        lt(column, value) {
          state.filters.push(["lt", column, value]);
          return chain;
        },
        gt(column, value) {
          state.filters.push(["gt", column, value]);
          return chain;
        },
        in(column, value) {
          state.filters.push(["in", column, value]);
          return chain;
        },
        ilike() {
          return chain;
        },
        is(column, value) {
          state.filters.push(["is", column, value]);
          return chain;
        },
        or(expression) {
          state.filters.push(["or", null, expression]);
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          return chain;
        },
        insert(row) {
          state.op = "insert";
          state.row = row;
          return chain;
        },
        delete() {
          state.op = "delete";
          return chain;
        },
        maybeSingle() {
          return Promise.resolve(run());
        },
        then(resolve, reject) {
          return Promise.resolve(run()).then(resolve, reject);
        },
      };

      function matches(row) {
        return state.filters.every(([op, column, value]) => {
          if (op === "eq") return row[column] === value;
          if (op === "in") return value.includes(row[column]);
          if (op === "gte") return String(row[column] || "") >= String(value);
          if (op === "lt") return String(row[column] || "") < String(value);
          if (op === "gt") return Number(row[column]) > Number(value);
          if (op === "is") return value == null ? row[column] == null : row[column] === value;
          if (op === "or") {
            return String(value).split(",").some((part) => {
              const match = part.match(/^([a-z_]+)\.lte\.(.+)$/);
              if (!match) return false;
              const at = Date.parse(row[match[1]] || "");
              return Number.isFinite(at) && at <= Date.parse(match[2]);
            });
          }
          return true;
        });
      }

      function run() {
        const list = tables[table] || [];
        if (state.op === "insert") {
          const row = { id: nextId++, started_at: new Date().toISOString(), ...state.row };
          list.push(row);
          tables[table] = list;
          return { data: row, error: null };
        }
        if (state.op === "delete") {
          tables[table] = list.filter((row) => !matches(row));
          return { data: null, error: null };
        }
        const found = list.filter(matches);
        if (state.head) return { count: found.length, data: null, error: null };
        return { data: found, error: null };
      }

      return chain;
    },
  };
}

describe("rapport quotidien Seya", () => {
  it("retire les numéros du détail technique", () => {
    assert.equal(publicNote(`errors=1 tel ${PHONE}`).includes(PHONE), false);
    assert.match(publicNote(`errors=1 tel ${PHONE}`), /\[numéro\]/);
  });

  it("chiffre la lecture évitée à partir de la taille moyenne mesurée", () => {
    const passes = Array.from({ length: 10 }, () => ({ rows_read: 1235, bytes_read: 0 }));
    const savings = estimateSavings(passes, [1471, 1471]);
    assert.equal(savings.passes, 10);
    assert.equal(savings.baselineRows, 1471);
    assert.equal(savings.avoidedBytes, (1471 - 1235) * 10 * 2920);
  });

  it("résume les envois sans additionner les attentes de chaque minute", () => {
    const summary = summarizePasses([
      { path: "pilot+legacy", sent: 2, failed: 0, note: "uncertain=4 pending=1 ms=70000" },
      { path: "alert", sent: 0, failed: 1, note: "failed" },
      { path: "pilot+legacy", sent: 1, failed: 0, note: `uncertain=0 pending=0 ms=80000 ${PHONE}` },
    ]);
    assert.equal(summary.sent, 3);
    assert.equal(summary.failed, 0);
    assert.equal(summary.alerts, 1);
    assert.equal(summary.uncertain, 0);
    assert.equal(summary.pending, 0);
    assert.equal(summary.lastNote.includes(PHONE), false);
  });

  it("sépare les relances prévues, en cours et oubliées", () => {
    const now = new Date("2026-12-15T18:00:00.000Z");
    const dues = classifyDues(
      [
        { relance_due_at: "2026-12-15T20:00:00.000Z", welcome_due_at: null },
        { relance_due_at: "2026-12-15T10:00:00.000Z", welcome_due_at: null },
        { relance_due_at: "2026-12-15T17:50:00.000Z", welcome_due_at: null },
      ],
      now,
      "2026-12-15",
    );
    assert.equal(dues.planned, 1);
    assert.equal(dues.late, 1);
    assert.equal(dues.soon, 1);
  });

  it("compte une reprise prévue et signale seulement l'excès", () => {
    assert.deepEqual(summarizeReceipts([
      { status: "sent", attempts: 1 },
      { status: "sent", attempts: 2 },
      { status: "calling", attempts: 3 },
      { status: "parked", attempts: 9 },
      { status: "calling", attempts: 10 },
    ]), { sent: 2, retries: 1, extra: 1, calling: 2 });
  });

  it("écrit les cinq parties demandées, sans le numéro collé dans la note", () => {
    const report = buildDailyReport({
      day: "2026-12-15",
      centers: [{ name: "Centre A", conversations: 69, unchecked: 0, receiptsSent: 2 }],
      savings: estimateSavings([{ rows_read: 1235 }], [1471]),
      activity: summarizePasses([
        { path: "pilot+legacy", sent: 4, failed: 0, rows_read: 1235, note: `uncertain=0 pending=0 ms=74000 ${PHONE}` },
      ]),
      dues: { planned: 3, late: 0, soon: 1 },
      receipts: { sent: 4, retries: 0, extra: 0, calling: 0 },
      appointments: 2,
      depositsSent: 1,
      depositsReceived: 0,
      settingsPending: 0,
    });
    assert.match(report.subject, /2026-12-15/);
    assert.match(report.text, /Économies de consommation Supabase/);
    assert.match(report.text, /Erreurs et anomalies/);
    assert.match(report.text, /Relances/);
    assert.match(report.text, /Rendez-vous et acomptes/);
    assert.match(report.text, /Performances des centres pilotes/);
    assert.match(report.text, /Centre A/);
    assert.equal(report.text.includes(PHONE), false);
    assert.match(report.text, /Oubliées/);
    assert.match(report.text, /graphique Supabase/);
  });

  it("n'envoie le rapport suivant qu'une fois, le matin", () => {
    const evening = new Date("2026-12-15T18:00:00.000Z");
    const morning = new Date("2026-12-16T06:10:00.000Z");
    const noon = new Date("2026-12-16T11:00:00.000Z");
    assert.equal(shouldSendDaily(evening, { ever: false, today: false }), true);
    assert.equal(shouldSendDaily(evening, { ever: true, today: true }), false);
    assert.equal(shouldSendDaily(morning, { ever: true, today: false }), true);
    assert.equal(shouldSendDaily(noon, { ever: true, today: false }), false);
  });

  it("alerte tout de suite sur un échec, puis se tait pendant le délai", async () => {
    const supabase = memorySupabase({
      admins: [{ profile_id: "admin-1" }],
      profiles: [{ id: "admin-1", email: "admin@example.com" }],
      metrics: [{ id: 1, job: "seya_watch", path: "daily-report", note: "ok 2026-12-15" }],
    });
    const calls = [];
    const fetchImpl = async (_url, options) => {
      calls.push(JSON.parse(options.body));
      return { ok: true };
    };
    const env = { BREVO_API_KEY: "test-key" };
    const now = new Date("2026-12-15T18:00:00.000Z");
    const metric = { failed: 1, note: `errors=1 ${PHONE}` };
    await maybeWatchMail(supabase, { now, centers: [], metric }, { env, fetchImpl });
    await maybeWatchMail(supabase, { now, centers: [], metric }, { env, fetchImpl });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].subject, "Bookéa — alerte Seya");
    assert.equal(calls[0].textContent.includes(PHONE), false);
    assert.equal(calls[0].to.length, 1);
    assert.equal(criticalReason(metric), "failed");
  });

  it("envoie le rapport de démarrage une seule fois", async () => {
    const supabase = memorySupabase({
      admins: [{ profile_id: "admin-1" }],
      profiles: [{ id: "admin-1", email: "admin@example.com" }],
      metrics: [
        {
          id: 2,
          job: "seya_relance",
          path: "legacy",
          rows_read: 1471,
          note: "pilots=0",
          started_at: "2026-12-15T08:00:00.000Z",
        },
      ],
    });
    const calls = [];
    const fetchImpl = async (_url, options) => {
      calls.push(JSON.parse(options.body));
      return { ok: true };
    };
    const now = new Date("2026-12-15T18:00:00.000Z");
    await maybeWatchMail(
      supabase,
      { now, centers: [], metric: { failed: 0, note: "ok" } },
      { env: { BREVO_API_KEY: "test-key" }, fetchImpl },
    );
    await maybeWatchMail(
      supabase,
      { now, centers: [], metric: { failed: 0, note: "ok" } },
      { env: { BREVO_API_KEY: "test-key" }, fetchImpl },
    );
    assert.equal(calls.length, 1);
    assert.match(calls[0].subject, /rapport du 2026-12-15/);
    assert.match(calls[0].textContent, /Économies de consommation Supabase/);
  });

  it("ne poste rien si la clé d'envoi manque", async () => {
    const supabase = memorySupabase({
      admins: [{ profile_id: "admin-1" }],
      profiles: [{ id: "admin-1", email: "admin@example.com" }],
    });
    let called = false;
    const result = await deliverWatchMail({
      supabase,
      env: {},
      fetchImpl: async () => {
        called = true;
        return { ok: true };
      },
      subject: "Bookéa — alerte Seya",
      text: "essai",
    });
    assert.equal(result.sent, false);
    assert.equal(called, false);
  });

  it("relit les compteurs du jour pour les deux centres seulement", async () => {
    const now = new Date("2026-12-15T18:00:00.000Z");
    const facts = await collectDailyFacts(
      memorySupabase({
        metrics: [
          {
            path: "pilot+legacy",
            sent: 2,
            failed: 0,
            rows_read: 1235,
            note: "pilots=2 ms=74000 uncertain=0 pending=0",
            started_at: "2026-12-15T16:00:00.000Z",
          },
        ],
        conversations: [{ center_id: "a", welcome_due_at: null, relance_due_at: "2026-12-15T20:00:00.000Z", schedule_checked_at: "2026-12-15T10:00:00.000Z" }],
        receipts: [{ center_id: "a", status: "sent", attempts: 1, started_at: "2026-12-15T16:00:00.000Z", sent_at: "2026-12-15T16:00:00.000Z" }],
        appointments: [{ center_id: "a", notes: "", created_at: "2026-12-15T12:00:00.000Z" }],
        events: [{ center_id: "a", event_type: "status", to_value: "Acompte reçu", created_at: "2026-12-15T12:00:00.000Z" }],
      }),
      {
        now,
        day: "2026-12-15",
        pilots: [{ id: "a", name: "Centre A", egress: { dueQueue: true } }],
      },
    );
    assert.equal(facts.centers.length, 1);
    assert.equal(facts.centers[0].name, "Centre A");
    assert.equal(facts.activity.sent, 2);
    assert.equal(facts.dues.planned, 1);
    assert.equal(facts.appointments, 1);
    assert.equal(facts.depositsReceived, 1);
    const mail = buildCriticalMail({ anomaly: "pilot", metric: { failed: 0, note: "refused_too_many_pilots" }, when: "2026-12-15 19:00" });
    assert.match(mail.text, /suit l'index/);
    assert.match(mail.text, /settings\.seya\.egress/);
  });

  it("compte toute la flotte quand l'ancienne lecture est à zéro", async () => {
    const now = new Date("2026-12-15T18:00:00.000Z");
    const facts = await collectDailyFacts(
      memorySupabase({
        metrics: [
          {
            path: "pilot+legacy",
            sent: 10,
            failed: 0,
            rows_read: 100,
            bytes_read: 8000,
            note: "legacy_rows=0 pilot_rows=100 pilots=65 ms=12000",
            started_at: "2026-12-15T16:00:00.000Z",
          },
        ],
        conversations: [
          {
            center_id: "b",
            welcome_due_at: null,
            relance_due_at: "2026-12-15T20:00:00.000Z",
            schedule_checked_at: "2026-12-15T10:00:00.000Z",
          },
        ],
        receipts: [{ center_id: "b", status: "sent", attempts: 1, started_at: "2026-12-15T16:00:00.000Z" }],
        appointments: [{ center_id: "b", notes: "", created_at: "2026-12-15T12:00:00.000Z" }],
        events: [{ center_id: "b", event_type: "status", to_value: "Acompte reçu", created_at: "2026-12-15T12:00:00.000Z" }],
      }),
      {
        now,
        day: "2026-12-15",
        pilots: [{ id: "a", name: "Centre A", egress: { dueQueue: true } }],
        centers: [{ id: "a" }, { id: "b" }, { id: "c" }],
      },
    );
    assert.equal(facts.fleet, true);
    assert.equal(facts.receipts.sent, 1);
    assert.equal(facts.appointments, 1);
    assert.equal(facts.depositsReceived, 1);
    assert.equal(facts.dues.planned, 1);
    assert.equal(facts.unchecked, 0);
    assert.equal(facts.dueNow, 0);
    assert.equal(facts.savings.indexedBytes, 8000);
    const report = buildDailyReport(facts);
    assert.match(report.text, /65 centres/);
    assert.match(report.text, /toute la flotte/);
    assert.match(report.text, /plafond de 100/);
    assert.match(report.text, /8 Ko/);
    assert.match(report.text, /Centre A/);
    assert.match(report.text, /0 ligne sur l'ancien chemin/);
    assert.equal(/restent sur l'ancien chemin/.test(report.text), false);
    assert.match(report.text, /réutiliser un accusé/);
  });

  it("reconnaît un modèle d'un autre centre et laisse le modèle du centre", () => {
    const own = { offerMaps: [{ match: "minceur", template: "seya_acceuil_minceur" }] };
    assert.equal(foreignTemplate(own, "seya_minceur_jerome"), true);
    assert.equal(foreignTemplate(own, "seya_acceuil_minceur"), false);
    assert.equal(foreignTemplate({ offerMaps: [{ match: "laser", template: "" }] }, "seya_accueil"), false);
    assert.equal(criticalReason({ failed: 0, note: "template_etranger=seya_minceur_jerome" }), "template");
  });

  it("prépare le bilan du 19 décembre sans lancer la généralisation", () => {
    const report = buildDecisionReport({
      day: "2026-12-19",
      centers: [{
        name: "Centre A",
        settings: { seya: { seyaMission: "welcome_relance_book", offerMaps: [{ match: "minceur", template: "seya_acceuil_minceur" }] } },
        conversations: 10,
        unchecked: 0,
        receiptsSent: 1,
      }],
      savings: estimateSavings([{ rows_read: 1000 }], [1400]),
      activity: summarizePasses([{ path: "pilot+legacy", sent: 1, failed: 0, note: "ms=40000" }]),
      dues: { planned: 1, late: 0, soon: 0 },
      receipts: { sent: 1, retries: 0, extra: 0, calling: 0 },
      appointments: 1,
      depositsSent: 0,
      depositsReceived: 0,
      foreignTemplates: [],
      settingsPending: 0,
    });
    assert.match(report.subject, /19 décembre/);
    assert.match(report.text, /seya_acceuil_minceur/);
    assert.match(report.text, /ne change aucun interrupteur/);
    assert.match(decisionVerdict({ activity: { failed: 1 }, dues: { late: 0 }, receipts: { extra: 0 }, foreignTemplates: [] }), /settings\.seya\.egress/);
  });
});
