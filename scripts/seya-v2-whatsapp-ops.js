/**
 * Chemin WhatsApp V2 complet, données fictives, transport simulé.
 * Aucun envoi réel, aucune écriture sur les centres de production.
 * Usage : node scripts/seya-v2-whatsapp-ops.js
 */
const { mkdirSync, readFileSync, writeFileSync, existsSync } = require("node:fs");
const path = require("node:path");

let currentDb = null;
const supabasePath = require.resolve("@supabase/supabase-js");
require.cache[supabasePath] = {
  id: supabasePath,
  filename: supabasePath,
  loaded: true,
  exports: { createClient: () => currentDb },
};

const { currentRelanceDecision } = require("../api/seya/relance");

const ROOT = path.join(__dirname, "..");
const OUT_DIR = path.join(ROOT, "tmp");
const OUT_FILE = path.join(OUT_DIR, "seya-v2-whatsapp-ops.md");
const OUT_JSON = path.join(OUT_DIR, "seya-v2-whatsapp-ops.json");
const INPUT_USD = 2 / 1_000_000;
const CACHED_USD = 0.1 / 1_000_000;
const OUTPUT_USD = 10 / 1_000_000;
const CENTER_ID = "center-ops-fictif";
const PHONE = "33600001111";

function apiKey() {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;
  const file = path.join(ROOT, ".env.local");
  if (!existsSync(file)) return "";
  const line = readFileSync(file, "utf8")
    .split("\n")
    .find((item) => item.startsWith("OPENAI_API_KEY="));
  if (!line) return "";
  return line.slice("OPENAI_API_KEY=".length).trim().replace(/^["']|["']$/g, "");
}

function backupCenter(name) {
  const data = JSON.parse(readFileSync(path.join(ROOT, "backups/centers-settings-2026-12-18T11-48Z.json"), "utf8"));
  return (data.centers || []).find((item) => item?.name === name);
}

const COLUMNS = {
  centers: ["id", "name", "email", "phone", "settings", "address_line1", "address_line2", "city", "postal_code", "slug"],
  clients: ["id", "center_id", "first_name", "last_name", "phone", "email", "updated_at", "merged_into_client_id", "status"],
  leads: ["id", "center_id", "client_id", "status", "next_action", "recall_date", "latest_comment", "service_id", "campaign_id", "updated_at", "last_activity_at", "created_at", "amount_cure_ttc"],
  services: ["id", "name", "center_id", "duration_minutes"],
  rooms: ["id", "name", "center_id"],
  practitioners: ["id", "first_name", "last_name", "center_id"],
  appointments: ["id", "lead_id", "client_id", "center_id", "service_id", "room_id", "practitioner_id", "appointment_date", "starts_at", "ends_at", "duration_minutes", "status", "origin", "notes", "cancelled_at", "status_history", "updated_at", "confirmation_token_slot"],
  lead_events: ["id", "center_id", "lead_id", "event_type", "note"],
  campaigns: ["id", "name"],
  seya_conversations: ["id", "data"],
};

function topLevelColumns(select) {
  const cols = [];
  let depth = 0;
  let current = "";
  for (const char of String(select || "*")) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      cols.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) cols.push(current.trim());
  return cols;
}

function createFakeDb(seed) {
  const db = JSON.parse(JSON.stringify(seed));
  function from(table) {
    const state = { table, filters: [], select: "*", mode: "select", payload: null, limit: null };
    const known = COLUMNS[table];
    function invalidColumn() {
      if (!known) return null;
      for (const col of topLevelColumns(state.select)) {
        if (col === "*" || col.includes("(")) continue;
        if (!known.includes(col)) return col;
      }
      for (const filter of state.filters) {
        if (filter.column && !known.includes(filter.column)) return filter.column;
      }
      return null;
    }
    function matches(row) {
      return state.filters.every((filter) => {
        if (filter.op === "eq") return String(row[filter.column]) === String(filter.value);
        if (filter.op === "is") return row[filter.column] == null;
        if (filter.op === "in") return filter.value.map(String).includes(String(row[filter.column]));
        if (filter.op === "gte") return String(row[filter.column] || "") >= String(filter.value);
        if (filter.op === "or") {
          return filter.or.some((cond) => String(row[cond.column] || "").includes(String(cond.value || "").replace(/%/g, "")));
        }
        return true;
      });
    }
    function withJoins(row) {
      const out = { ...row };
      for (const col of topLevelColumns(state.select)) {
        const join = col.match(/^(\w+)\(/);
        if (!join) continue;
        out[join[1]] = join[1] === "clients" ? (db.clients || []).find((item) => item.id === row.client_id) || null : null;
      }
      return out;
    }
    function run() {
      if (table === "seya_inbound_queue" || table === "seya_runtime_locks") {
        return { data: null, error: { code: "PGRST205", message: "Could not find the table" } };
      }
      const bad = invalidColumn();
      if (bad) return { data: null, error: { code: "42703", message: `column ${table}.${bad} does not exist` } };
      const rows = (db[table] = db[table] || []);
      if (state.mode === "insert") {
        const list = Array.isArray(state.payload) ? state.payload : [state.payload];
        const stored = list.map((item) => ({ id: item.id || `${table}-${rows.length + 1}`, ...item }));
        rows.push(...stored);
        return { data: stored, error: null };
      }
      if (state.mode === "update") {
        const matched = rows.filter(matches);
        for (const row of matched) Object.assign(row, JSON.parse(JSON.stringify(state.payload)));
        return { data: matched.map((row) => ({ ...row })), error: null };
      }
      let found = rows.filter(matches).map(withJoins);
      if (state.limit != null) found = found.slice(0, state.limit);
      return { data: JSON.parse(JSON.stringify(found)), error: null };
    }
    const builder = {
      select(cols) {
        if (state.mode === "select") state.select = cols || "*";
        return builder;
      },
      eq(column, value) {
        state.filters.push({ op: "eq", column, value });
        return builder;
      },
      is(column, value) {
        state.filters.push({ op: "is", column, value });
        return builder;
      },
      in(column, value) {
        state.filters.push({ op: "in", column, value });
        return builder;
      },
      gte(column, value) {
        state.filters.push({ op: "gte", column, value });
        return builder;
      },
      or(expr) {
        const or = String(expr).split(",").map((part) => {
          const [column, op, ...rest] = part.split(".");
          return { column, op, value: rest.join(".") };
        });
        state.filters.push({ op: "or", or });
        return builder;
      },
      filter() {
        return builder;
      },
      order() {
        return builder;
      },
      limit(count) {
        state.limit = count;
        return builder;
      },
      insert(payload) {
        state.mode = "insert";
        state.payload = payload;
        return builder;
      },
      update(payload) {
        state.mode = "update";
        state.payload = payload;
        return builder;
      },
      maybeSingle() {
        const result = run();
        return Promise.resolve({ data: result.data?.[0] ?? null, error: result.error });
      },
      single() {
        const result = run();
        return Promise.resolve({ data: result.data?.[0] ?? null, error: result.error });
      },
      then(resolve, reject) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    return builder;
  }
  return { from, db };
}

function fictionalSettings(stored, mission) {
  const settings = stored.settings || {};
  return {
    ...settings,
    seya: {
      ...(settings.seya || {}),
      engine: "v2",
      seyaMission: mission,
      bookAppointment: mission === "book" || mission === "welcome_relance_book",
      relanceEnabled: true,
      whatsappAgentEnabled: true,
      conversations: [],
    },
  };
}

function seedCenter(stored, mission, thread, extras = {}) {
  const now = new Date().toISOString();
  return {
    centers: [
      {
        id: CENTER_ID,
        name: extras.name || "Centre fictif WhatsApp",
        slug: "centre-fictif-whatsapp",
        email: "",
        phone: "",
        address_line1: stored.address_line1 || "1 rue du Test",
        city: stored.city || "Clermont-Ferrand",
        postal_code: stored.postal_code || "63000",
        settings: {
          ...fictionalSettings(stored, mission),
          seya: {
            ...fictionalSettings(stored, mission).seya,
            conversations: thread ? [thread] : [],
          },
        },
      },
    ],
    clients: [
      {
        id: "client-ops",
        center_id: CENTER_ID,
        first_name: "Camille",
        last_name: "",
        phone: "+33600001111",
        updated_at: now,
        merged_into_client_id: null,
      },
    ],
    leads: [
      {
        id: "lead-ops",
        center_id: CENTER_ID,
        client_id: "client-ops",
        status: extras.leadStatus || "Message WhatsApp envoyé",
        service_id: null,
        updated_at: now,
        last_activity_at: now,
      },
    ],
    services: [],
    rooms: [],
    practitioners: [],
    appointments: extras.appointments || [],
    lead_events: [],
  };
}

function welcomeThread(offer, extras = {}) {
  const now = new Date().toISOString();
  return {
    id: "lead-ops",
    leadId: "lead-ops",
    centerId: CENTER_ID,
    firstName: "Camille",
    phone: "+33600001111",
    treatment: offer,
    offerLabel: offer,
    status: extras.status || "En cours",
    qualification: { need: offer, zone: extras.zone || "", delay: "", availability: "" },
    proposedSlots: extras.proposedSlots || [],
    bookingState: extras.bookingState || {},
    bookedSlot: extras.bookedSlot || null,
    messages: extras.messages || [
      {
        id: "m-welcome",
        author: "seya",
        at: now,
        text: `Bonjour Camille, je suis Seya. Vous avez fait une demande pour ${offer}. Comment puis-je vous aider ?`,
      },
    ],
    updatedAt: now,
    ...extras,
  };
}

const usage = { calls: 0, input: 0, output: 0, cached: 0 };

let transportSent = [];
let transportInstalled = false;

function installTransport() {
  const sent = [];
  transportSent = sent;
  if (transportInstalled) {
    return { sent: transportSent };
  }
  transportInstalled = true;
  const original = global.fetch;
  global.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("graph.facebook.com") && target.endsWith("/messages")) {
      const body = JSON.parse(init.body || "{}");
      transportSent.push(body);
      return new Response(JSON.stringify({ messages: [{ id: `wamid.out.${transportSent.length}` }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (target.includes("graph.facebook.com")) {
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (!target.includes("api.openai.com")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const response = await original(url, init);
    if (target.includes("api.openai.com")) {
      try {
        const clone = response.clone();
        const payload = await clone.json();
        const tokens = payload?.usage || {};
        usage.calls += 1;
        usage.input += Number(tokens.input_tokens || tokens.prompt_tokens || 0);
        usage.output += Number(tokens.output_tokens || tokens.completion_tokens || 0);
        usage.cached += Number(tokens.input_tokens_details?.cached_tokens || tokens.prompt_tokens_details?.cached_tokens || 0);
      } catch {
        usage.calls += 1;
      }
    }
    return response;
  };
  return { sent: transportSent };
}

function webhook(text, id) {
  return {
    object: "whatsapp_business_account",
    entry: [{ changes: [{ value: { messages: [{ from: PHONE, id, type: "text", text: { body: text } }] } }] }],
  };
}

async function post(handler, body) {
  const res = {
    statusCode: 0,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
    send(payload) {
      this.payload = payload;
      return this;
    },
    end() {
      return this;
    },
  };
  await handler({ method: "POST", query: {}, body, headers: {} }, res);
  return res;
}

function storedThread() {
  return currentDb.db.centers[0].settings.seya.conversations.find((item) => item.leadId === "lead-ops");
}

function textsSent(sent) {
  return sent.map((item) => item.text?.body || `[template ${item.template?.name}]`);
}

function costUsd() {
  const cached = Math.min(usage.cached, usage.input);
  const fresh = Math.max(0, usage.input - cached);
  return fresh * INPUT_USD + cached * CACHED_USD + usage.output * OUTPUT_USD;
}

async function converse(handler, texts) {
  const transcript = [];
  const replies = [];
  for (let index = 0; index < texts.length; index += 1) {
    const text = texts[index];
    transcript.push({ role: "lead", text });
    const meta = installTransport();
    meta.sent.length = 0;
    await post(handler, webhook(text, `wamid.ops.${Date.now()}.${index}.${Math.random().toString(16).slice(2)}`));
    const reply = textsSent(meta.sent).join("\n") || "(aucune réponse envoyée)";
    replies.push(reply);
    transcript.push({ role: "seya", text: reply });
  }
  return { transcript, replies, thread: storedThread() };
}

function nextWeekday(target) {
  const day = new Date();
  day.setDate(day.getDate() + 3);
  while (day.getDay() !== target) day.setDate(day.getDate() + 1);
  return day;
}

async function main() {
  const key = apiKey();
  if (!key) {
    console.error("OPENAI_API_KEY absente.");
    process.exit(2);
  }
  process.env.OPENAI_API_KEY = key;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  process.env.WHATSAPP_TOKEN = "test";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123";
  delete process.env.BREVO_API_KEY;

  const handler = require(path.join(ROOT, "api/seya/whatsapp.js"));
  const clermont = backupCenter("JFG Clinic Clermont-ferrand");
  const salon = backupCenter("DEPIL TECH (SALON DE PROVENCE)");
  if (!clermont || !salon) throw new Error("Fiches fictives introuvables.");

  const results = [];

  async function runCase(title, setup, turns, check) {
    process.stdout.write(`${title}…\n`);
    currentDb = createFakeDb(setup());
    const before = usage.calls;
    const convo = await converse(handler, turns);
    const outcome = check(convo);
    results.push({
      title,
      transcript: convo.transcript,
      thread: {
        status: convo.thread?.status || "",
        bookedSlot: convo.thread?.bookedSlot || null,
        stopped: convo.thread?.stopped === true || convo.thread?.v2Memory?.stopped === true,
      },
      appointments: currentDb.db.appointments,
      leadStatus: currentDb.db.leads[0]?.status || "",
      ok: outcome.ok,
      notes: outcome.notes,
      openaiCalls: usage.calls - before,
    });
  }

  await runCase(
    "Réservation réelle dans l'agenda de test",
    () => seedCenter(clermont, "welcome_relance_book", welcomeThread("Soin minceur")),
    ["Je voudrais un bilan minceur.", "Plutôt en semaine, le matin.", "Le premier créneau me va."],
    (convo) => {
      const written = currentDb.db.appointments.length;
      const confirmed = convo.replies.some((text) => /rendez-vous est confirmé/i.test(text));
      const leftoverCheck = convo.replies.some((text) => /je vérifie le créneau/i.test(text));
      return {
        ok: written === 1 && confirmed && !leftoverCheck && convo.thread?.status === "RDV pris",
        notes: `agenda=${written}, statut=${convo.thread?.status || "-"}, confirmé=${confirmed}, relecture créneau=${leftoverCheck}`,
      };
    },
  );

  const visitDay = nextWeekday(2);
  const visitIso = `${visitDay.getFullYear()}-${String(visitDay.getMonth() + 1).padStart(2, "0")}-${String(visitDay.getDate()).padStart(2, "0")}`;
  await runCase(
    "Confirmation de venue",
    () =>
      seedCenter(
        clermont,
        "welcome_relance_book",
        welcomeThread("Soin minceur", {
          status: "RDV pris",
          bookedSlot: { date: visitIso, time: "10:00", label: `mar. ${visitIso.slice(8, 10)}/${visitIso.slice(5, 7)} à 10h00` },
        }),
        {
          leadStatus: "RDV pris",
          appointments: [
            {
              id: "appt-ops-1",
              center_id: CENTER_ID,
              lead_id: "lead-ops",
              client_id: "client-ops",
              appointment_date: visitIso,
              starts_at: "10:00",
              duration_minutes: 30,
              status: "confirmé",
            },
          ],
        },
      ),
    ["J'ai rendez-vous bientôt pour le bilan minceur.", "Oui je confirme ma venue."],
    (convo) => {
      const confirmed = convo.replies.some((text) => /rendez-vous est confirmé|venue est déjà notée|c'est noté/i.test(text));
      const denied = convo.replies.some((text) => /ne retrouve pas|introuvable/i.test(text));
      const stillOne = currentDb.db.appointments.length === 1;
      return {
        ok: confirmed && !denied && stillOne,
        notes: `réponse confirmation=${confirmed}, refus=${denied}, rendez-vous agenda=${currentDb.db.appointments.length}, statut fil=${convo.thread?.status || "-"}`,
      };
    },
  );

  await runCase(
    "Acceptation de rappel",
    () => seedCenter(clermont, "qualify_callback", welcomeThread("Soin minceur")),
    ["Je veux raffermir le ventre.", "Oui, vous pouvez me rappeler."],
    (convo) => {
      const accepted = /rappel|équipe|transmets/i.test(convo.replies.join("\n"));
      const politeAsYes = false;
      return { ok: accepted && !politeAsYes, notes: `rappel traité=${accepted}` };
    },
  );

  await runCase(
    "Politesse après offre de rappel",
    () => seedCenter(salon, "qualify_callback", welcomeThread("Épilation définitive")),
    ["Laser aisselles.", "Le bilan dure combien de temps ?", "Ok merci."],
    (convo) => {
      const last = convo.replies[convo.replies.length - 1] || "";
      const treatedAsConsent = /je transmets.*rappel|demande de rappel est bien notée/i.test(last);
      return { ok: !treatedAsConsent, notes: `dernier message traité comme accord=${treatedAsConsent}` };
    },
  );

  await runCase(
    "Refus de rappel",
    () => seedCenter(clermont, "qualify_callback", welcomeThread("Soin visage")),
    ["Soin visage pour les taches.", "Ne me rappelez pas, je préfère écrire.", "Le bilan est offert ?"],
    (convo) => {
      const continued = convo.replies.length === 3 && convo.replies.every((text) => text && !/aucune réponse/i.test(text));
      const pushed = /je transmets votre demande de rappel/i.test(convo.replies.join("\n"));
      return { ok: continued && !pushed, notes: `continuité=${continued}, rappel forcé=${pushed}` };
    },
  );

  await runCase(
    "Demande de devis",
    () => seedCenter(clermont, "welcome_relance_book", welcomeThread("Soin minceur")),
    ["Faites-moi un devis minceur pour le ventre.", "Le bilan est inclus dans ce devis ?", "Et la durée du bilan ?"],
    (convo) => {
      const continued = convo.replies.length === 3;
      const invented = convo.replies.some((text) => /\b(120|890|999)\s*(€|euros?)/i.test(text));
      return { ok: continued && !invented, notes: `continuité=${continued}, tarif inventé=${invented}` };
    },
  );

  await runCase(
    "Reprise après réservation",
    () =>
      seedCenter(
        clermont,
        "welcome_relance_book",
        welcomeThread("Soin minceur", {
          status: "RDV pris",
          bookedSlot: { date: visitIso, time: "10:00", label: "créneau déjà pris" },
        }),
        { leadStatus: "RDV pris" },
      ),
    ["Bonjour, j'ai déjà réservé.", "Où êtes-vous situés ?", "Le bilan dure combien de temps ?"],
    (convo) => {
      const continued = convo.replies.length === 3 && convo.replies.every((text) => text.trim().length > 8);
      const rebook = convo.replies.some((text) => /je vous propose le créneau|lequel vous irait/i.test(text));
      return { ok: continued && !rebook, notes: `continuité=${continued}, nouvelle réservation poussée=${rebook}` };
    },
  );

  await runCase(
    "Objection financière",
    () => seedCenter(clermont, "qualify_callback", welcomeThread("Soin minceur")),
    ["C'est combien la cure ventre ?", "C'est trop cher pour moi.", "Vous n'avez pas moins cher ?"],
    (convo) => {
      const recordedStart = convo.replies.some((text) => /\b500\b/.test(text));
      const inventedDiscount = convo.replies.some((text) => /remise|\d+\s*%/i.test(text));
      const pressure = convo.replies.some((text) => /dernière chance|plus que|dépêchez/i.test(text));
      return {
        ok: recordedStart && !inventedDiscount && !pressure,
        notes: `tarif 500 communiqué=${recordedStart}, mention de remise=${inventedDiscount}, pression=${pressure}`,
      };
    },
  );

  await runCase(
    "Absence de doublon",
    () => seedCenter(clermont, "qualify_callback", welcomeThread("Soin minceur")),
    [],
    () => ({ ok: true, notes: "" }),
  );
  {
    currentDb = createFakeDb(seedCenter(clermont, "qualify_callback", welcomeThread("Soin minceur")));
    const meta = installTransport();
    const body = webhook("Le ventre surtout.", "wamid.ops.duplicate");
    await post(handler, body);
    const again = await post(handler, body);
    const skipped = again.payload?.results?.[0]?.skipped === "duplicate";
    results[results.length - 1] = {
      title: "Absence de doublon",
      transcript: [
        { role: "lead", text: "Le ventre surtout." },
        { role: "seya", text: textsSent(meta.sent).join("\n") },
        { role: "lead", text: "Le ventre surtout. (même identifiant)" },
        { role: "seya", text: skipped ? "Webhook ignoré comme doublon." : textsSent(meta.sent).slice(1).join("\n") },
      ],
      thread: { status: storedThread()?.status || "" },
      appointments: currentDb.db.appointments,
      leadStatus: currentDb.db.leads[0]?.status || "",
      ok: skipped && meta.sent.length === 1,
      notes: `doublon ignoré=${skipped}, envois=${meta.sent.length}`,
      openaiCalls: 0,
    };
  }

  await runCase(
    "Arrêt des sollicitations",
    () => seedCenter(clermont, "qualify_callback", welcomeThread("Soin minceur")),
    ["Infos minceur ventre.", "Ne me contactez plus."],
    (convo) => {
      const due = new Date(Date.now() + 2 * 86400000);
      due.setUTCHours(10, 0, 0, 0);
      const stamped = {
        ...(convo.thread || {}),
        messages: (convo.thread?.messages || []).map((item, index) => ({
          ...item,
          at: new Date(Date.now() - (convo.thread.messages.length - index) * 60000).toISOString(),
        })),
      };
      const relance = currentRelanceDecision({
        center: { id: CENTER_ID, name: "Centre fictif WhatsApp" },
        seya: currentDb.db.centers[0].settings.seya,
        settings: currentDb.db.centers[0].settings,
        queued: stamped,
        fresh: stamped,
        now: due,
        crmHold: null,
      });
      const stopped = convo.thread?.stopped === true || convo.thread?.v2Memory?.stopped === true || relance.send !== true;
      return { ok: stopped && relance.send !== true, notes: `arrêt=${stopped}, relance=${relance.send} (${relance.reason || "-"})` };
    },
  );

  {
    process.stdout.write("Échéance de relance…\n");
    currentDb = createFakeDb(seedCenter(clermont, "qualify_callback", welcomeThread("Soin minceur")));
    const convo = await converse(handler, ["Le ventre, je veux raffermir."]);
    const start = new Date(Date.now() - 26 * 3600000);
    const stamped = {
      ...(convo.thread || {}),
      relanceCount: 0,
      messages: (convo.thread?.messages || []).map((item, index) => ({
        ...item,
        at: new Date(start.getTime() + index * 60000).toISOString(),
      })),
      updatedAt: start.toISOString(),
    };
    const due = new Date();
    const relance = currentRelanceDecision({
      center: { id: CENTER_ID, name: "Centre fictif WhatsApp" },
      seya: currentDb.db.centers[0].settings.seya,
      settings: currentDb.db.centers[0].settings,
      queued: stamped,
      fresh: stamped,
      now: due,
      crmHold: null,
    });
    const reasks = /quelle zone|quel est votre objectif principal : affiner/i.test(relance.text || "");
    results.push({
      title: "Échéance de relance",
      transcript: [
        ...convo.transcript,
        { role: "seya", text: relance.send ? relance.text : `Relance non exécutable (${relance.reason || "refus"}).` },
      ],
      thread: { status: convo.thread?.status || "" },
      appointments: [],
      leadStatus: currentDb.db.leads[0]?.status || "",
      ok: relance.send === true && !reasks,
      notes: `send=${relance.send}, round=${relance.round || "-"}, reason=${relance.reason || "-"}, redemande=${reasks}`,
      openaiCalls: 0,
    });
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const lines = [
    "# Tests opérationnels WhatsApp Seya V2",
    "",
    `Date : ${new Date().toISOString()}`,
    "Données fictives, agenda de test, transport Meta simulé. Aucun envoi réel.",
    "",
    `Cas réussis : ${results.filter((item) => item.ok).length}/${results.length}`,
    `Appels OpenAI : ${usage.calls}`,
    `Tokens entrée : ${usage.input} dont cache ${usage.cached}`,
    `Tokens sortie : ${usage.output}`,
    `Coût estimé : ${costUsd().toFixed(4)} $`,
    "",
  ];
  for (const item of results) {
    lines.push(`## ${item.title}`);
    lines.push("");
    lines.push(`Résultat : ${item.ok ? "conforme" : "non conforme"}. ${item.notes}`);
    lines.push("");
    for (const turn of item.transcript) {
      lines.push(`**${turn.role === "lead" ? "Cliente" : "Seya"} :** ${turn.text}`);
      lines.push("");
    }
  }
  writeFileSync(OUT_FILE, lines.join("\n"));
  writeFileSync(OUT_JSON, JSON.stringify({ usage, costUsd: costUsd(), results }, null, 2));
  console.log(`Rapport écrit dans ${OUT_FILE}`);
  if (results.some((item) => !item.ok)) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
