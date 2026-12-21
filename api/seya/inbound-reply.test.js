const assert = require("node:assert/strict");
const test = require("node:test");

delete process.env.OPENAI_API_KEY;
delete process.env.WHATSAPP_TOKEN;
delete process.env.WHATSAPP_PHONE_NUMBER_ID;

const { clearConversationSourceCache } = require("./conversation-source");
const { buildCriticalMail, sendCritical } = require("./watch-mail");
const { handleIncoming, inboundShouldAlert, processInbound } = require("./whatsapp");

function chain(state, table) {
  const query = {
    table,
    filters: [],
    payload: null,
    head: false,
    select(_columns, options) {
      query.head = Boolean(options && (options.head || options.count));
      return query;
    },
    eq(column, value) {
      query.filters.push([column, value]);
      return query;
    },
    is() {
      return query;
    },
    or() {
      return query;
    },
    gte() {
      return query;
    },
    lte() {
      return query;
    },
    in() {
      return query;
    },
    order() {
      return query;
    },
    limit() {
      return query;
    },
    insert(payload) {
      query.payload = payload;
      return query;
    },
    update(payload) {
      query.payload = payload;
      return query;
    },
    delete() {
      return query;
    },
    maybeSingle() {
      return Promise.resolve(query.one());
    },
    then(resolve, reject) {
      return Promise.resolve(query.many()).then(resolve, reject);
    },
    one() {
      if (table === "centers" && query.payload?.settings) {
        const id = query.filters.find((item) => item[0] === "id")?.[1];
        if (id && state.centers[id]) {
          state.centers[id].settings = query.payload.settings;
          state.centerWrites.push(id);
        }
        return { data: { id: id || "" }, error: null };
      }
      if (table === "centers") {
        const id = query.filters.find((item) => item[0] === "id")?.[1];
        if (state.failSettings) {
          return { data: null, error: { message: "timeout" } };
        }
        return { data: (id && state.centers[id]) || null, error: null };
      }
      if (table === "clients") {
        const id = query.filters.find((item) => item[0] === "id")?.[1];
        const row = state.clients.find((item) => !id || item.id === id) || null;
        return { data: row, error: null };
      }
      if (table === "leads") {
        const id = query.filters.find((item) => item[0] === "id")?.[1];
        const row = state.leads.find((item) => !id || item.id === id) || null;
        return { data: row, error: null };
      }
      if (table === "seya_conversation_backfills") {
        return { data: null, error: null };
      }
      if (table === "seya_inbound_receipts") {
        return { data: { message_id: "local-1" }, error: null };
      }
      return { data: null, error: null };
    },
    many() {
      if (query.head) {
        return { count: 1, error: null };
      }
      if (table === "centers") {
        return { data: Object.values(state.centers), error: state.failSettings ? { message: "timeout" } : null };
      }
      if (table === "clients") return { data: state.clients, error: null };
      if (table === "leads") return { data: state.leads, error: null };
      if (table === "seya_conversations") return { data: state.threads, error: null };
      if (table === "rooms" || table === "appointments") return { data: [], error: null };
      if (table === "seya_job_metrics") return { data: null, error: { message: "missing" } };
      return { data: [], error: null };
    },
  };
  return query;
}

function world(center, extras = {}) {
  const state = {
    failSettings: Boolean(extras.failSettings),
    centers: { [center.id]: center },
    clients: [
      {
        id: `client-${center.id}`,
        center_id: center.id,
        first_name: "Camille",
        last_name: "Test",
        phone: extras.national,
        updated_at: "2026-12-18T08:00:00.000Z",
      },
    ],
    leads: [
      {
        id: `lead-${center.id}`,
        center_id: center.id,
        client_id: `client-${center.id}`,
        status: extras.status || "Nouveau",
        recall_date: null,
        service_id: null,
        created_at: "2026-12-18T08:00:00.000Z",
        updated_at: "2026-12-18T08:00:00.000Z",
        last_activity_at: "2026-12-18T08:00:00.000Z",
        campaigns: null,
      },
    ],
    threads: [
      {
        center_id: center.id,
        data: center.settings.seya.conversations[0],
        last_activity_at: "2026-12-18T08:00:00.000Z",
      },
    ],
    centerWrites: [],
  };
  return {
    state,
    from(table) {
      return chain(state, table);
    },
  };
}

function center({ id, name, price, engine, phone }) {
  return {
    id,
    name,
    email: "centre@example.com",
    phone: "0400000000",
    address_line1: "1 rue du Centre",
    address_line2: "",
    city: "Lyon",
    postal_code: "69001",
    settings: {
      seya: {
        engine,
        seyaMission: "welcome_relance_book",
        whatsappAgentEnabled: true,
        modules: { quotes: true, relance: true },
        treatmentBriefs: [
          { name: "Soin du centre", brief: "Soin enregistré.", pricing: { package: price } },
        ],
        conversations: [
          {
            id: `conv-${id}`,
            centerId: id,
            leadId: `lead-${id}`,
            phone,
            firstName: "Camille",
            treatment: "Soin du centre",
            messages: [{ author: "seya", text: "Bonjour.", at: "2026-12-18T08:00:00.000Z" }],
            lastInboundIds: [],
          },
        ],
      },
    },
  };
}

function savedReply(state, id) {
  const messages = state.centers[id].settings.seya.conversations[0].messages;
  return messages.filter((item) => item.author === "seya").map((item) => item.text).join("\n");
}

test("une réponse V1 ou V2 n'utilise que la fiche du centre du prospect", async () => {
  clearConversationSourceCache();
  const alpha = center({
    id: "center-alpha",
    name: "Centre Alpha",
    price: "TARIF-ALPHA-111",
    engine: "v1",
    phone: "33601010101",
  });
  const beta = center({
    id: "center-beta",
    name: "Centre Beta",
    price: "TARIF-BETA-777",
    engine: "v2",
    phone: "33602020202",
  });
  const alphaDb = world(alpha, { national: "0601010101" });
  alphaDb.state.centers[beta.id] = beta;
  const answered = await handleIncoming(
    alphaDb,
    { phone: "33601010101", text: "Combien coûte la cure ?", messageId: "in-alpha" },
    { stage: "start", centerId: null, sentTexts: [] },
  );
  assert.equal(answered.centerId, alpha.id);
  const reply = savedReply(alphaDb.state, alpha.id);
  assert.match(reply, /TARIF-ALPHA-111/);
  assert.doesNotMatch(reply, /TARIF-BETA-777/);
  assert.equal(alphaDb.state.centers[alpha.id].settings.seya.seyaMission, "welcome_relance_book");
  assert.equal(alphaDb.state.centers[beta.id].settings.seya.treatmentBriefs[0].pricing.package, "TARIF-BETA-777");
  assert.equal(alphaDb.state.centerWrites.includes(beta.id), false);

  clearConversationSourceCache();
  const betaDb = world(beta, { national: "0602020202", status: "Devis" });
  const objection = await handleIncoming(
    betaDb,
    { phone: "33602020202", text: "C'est chère", messageId: "in-beta" },
    { stage: "start", centerId: null, sentTexts: [] },
  );
  assert.equal(objection.centerId, beta.id);
  const thread = betaDb.state.centers[beta.id].settings.seya.conversations[0];
  const last = thread.messages[thread.messages.length - 1];
  assert.equal(last.author, "seya");
  assert.doesNotMatch(last.text, /TARIF-ALPHA-111/);
  assert.equal(thread.prospectSilence, false);
  assert.equal(betaDb.state.centers[beta.id].settings.seya.engine, "v2");
  assert.equal(betaDb.state.centers[beta.id].settings.seya.seyaMission, "welcome_relance_book");
});

test("une fiche illisible ne produit aucun tarif ni aucune mission de remplacement", async () => {
  clearConversationSourceCache();
  const alpha = center({
    id: "center-alpha",
    name: "Centre Alpha",
    price: "TARIF-ALPHA-111",
    engine: "v1",
    phone: "33601010101",
  });
  const db = world(alpha, { national: "0601010101", failSettings: true });
  const result = await processInbound(
    db,
    { phone: "33601010101", text: "Je voudrais savoir le tarif", messageId: "in-fail" },
    { attempts: 1, retryDelayMs: 0 },
  );
  assert.equal(result.error, "inbound_failed");
  assert.equal(result.sent, false);
  assert.equal(db.state.centerWrites.length, 0);
  assert.equal(db.state.centers[alpha.id].settings.seya.seyaMission, "welcome_relance_book");
  assert.equal(savedReply(db.state, alpha.id), "Bonjour.");
});

test("une alerte entrante part par la surveillance déjà en place", async () => {
  const mail = buildCriticalMail({
    anomaly: "inbound",
    metric: { failed: 1, note: "entrant load_center settings_unreadable" },
    when: "18/12 06:40",
  });
  assert.match(mail.subject, /alerte Seya/);
  assert.match(mail.text, /message entrant qui devait recevoir une réponse/);
  assert.match(mail.text, /30 minutes/);
  assert.doesNotMatch(mail.text, /33601010101/);

  let captured = null;
  const supabase = {
    from(table) {
      const query = {
        select() {
          return query;
        },
        eq() {
          return query;
        },
        gte() {
          return query;
        },
        in() {
          return query;
        },
        order() {
          return query;
        },
        limit() {
          return query;
        },
        insert() {
          return Promise.resolve({ error: null });
        },
        maybeSingle: async () => ({ data: null, error: null }),
        then(resolve, reject) {
          const data =
            table === "bookea_admins"
              ? [{ profile_id: "admin-1" }]
              : table === "profiles"
                ? [{ email: "ops@bookea.test" }]
                : [];
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
  await sendCritical(supabase, {
    now: new Date("2026-12-18T10:00:00.000Z"),
    anomaly: "inbound",
    metric: { failed: 1, note: "entrant load_center 33601010101 settings_unreadable" },
    env: { BREVO_API_KEY: "local-test", BREVO_EMAIL_SENDER: "seya@bookea.test" },
    fetchImpl: async (_url, init) => {
      captured = JSON.parse(init.body);
      return { ok: true };
    },
  });
  assert.match(captured.textContent, /message entrant qui devait recevoir une réponse/);
  assert.doesNotMatch(captured.textContent, /33601010101/);
  assert.match(captured.textContent, /\[numéro\]/);
});

test("seuls les échecs techniques d'une réponse entrante alertent", () => {
  assert.equal(inboundShouldAlert({ error: "inbound_failed", sent: false }), true);
  assert.equal(inboundShouldAlert({ skipped: "settings_unreadable", sent: false }), true);
  assert.equal(inboundShouldAlert({ error: "Seya n’a pas pu envoyer sa réponse WhatsApp.", sent: false }), true);
  assert.equal(inboundShouldAlert({ skipped: "lead_pause", sent: false }), false);
  assert.equal(inboundShouldAlert({ skipped: "agent_disabled", sent: false }), false);
  assert.equal(inboundShouldAlert({ skipped: "center_discussion", sent: false }), false);
  assert.equal(inboundShouldAlert({ skipped: "duplicate", sent: false }), false);
  assert.equal(inboundShouldAlert({ sent: true }), false);
});
