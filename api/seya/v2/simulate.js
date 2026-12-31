const { applyLeadReply, pickSlotsForState } = require("../agent");
const { grantsForFormula } = require("./catalog");
const { decideTurn } = require("./decide");
const { readLabMemory, writeLabMemory } = require("./memory-lab");
const { chooseModel, clearModelCache, modelUsesReasoning } = require("./models");
const { hoursLine, policyFromCenter } = require("./policy");
const { createResponse } = require("./responses");
const { scriptedComplete } = require("./scripted-model");
const { secureCommercialReply } = require("../commercial-guard");

const WRITE_METHODS = new Set(["insert", "update", "delete", "upsert"]);

function readOnlyQuery(query) {
  return new Proxy(query, {
    get(target, prop, receiver) {
      if (WRITE_METHODS.has(String(prop))) {
        return () => Promise.reject(new Error("simulator_readonly"));
      }
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") {
        return value;
      }
      return (...args) => {
        const result = value.apply(target, args);
        if (result && typeof result === "object" && typeof result.insert === "function") {
          return readOnlyQuery(result);
        }
        return result;
      };
    },
  });
}

function readOnlySupabase(client) {
  if (!client || client.__simulatorReadonly) {
    return client;
  }
  return {
    __simulatorReadonly: true,
    auth: client.auth,
    from(table) {
      return readOnlyQuery(client.from(table));
    },
  };
}

function publicModelError(error) {
  const message = error instanceof Error ? error.message : String(error || "");
  if (/api key|incorrect|invalid_api_key|unauthorized/i.test(message)) {
    return "OpenAI refuse la clé configurée. La réponse affichée est l'aperçu de secours, pas le modèle.";
  }
  return "Le modèle n'a pas répondu. La réponse affichée est l'aperçu de secours.";
}

function supabaseClient(req) {
  const { createClient } = require("@supabase/supabase-js");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const token = bearer(req);
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (url && anon && token) {
    return createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
  }
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    return null;
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function bearer(req) {
  return String(req.headers?.authorization || "")
    .replace(/^Bearer\s+/i, "")
    .trim();
}

async function requireAdmin(supabase, req) {
  const token = bearer(req);
  if (!token) {
    return false;
  }
  const { data, error } = await supabase.auth.getUser(token);
  const userId = data?.user?.id;
  if (error || !userId) {
    return false;
  }
  const { data: admin } = await supabase
    .from("bookea_admins")
    .select("profile_id")
    .eq("profile_id", userId)
    .maybeSingle();
  return Boolean(admin?.profile_id);
}

function mapAppointments(rows) {
  return (rows || []).map((row) => ({
    date: String(row.appointment_date || "").slice(0, 10),
    start: String(row.starts_at || "").slice(0, 5),
    starts_at: String(row.starts_at || "").slice(0, 5),
    duration: row.duration_minutes || row.duration || 45,
    status: row.status || "",
    cabinId: row.room_id || "",
  }));
}

async function loadAgenda(supabase, centerId, now) {
  const clock = now instanceof Date ? now : new Date();
  const start = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(clock);
  const endDate = new Date(`${start}T12:00:00Z`);
  endDate.setUTCDate(endDate.getUTCDate() + 186);
  const end = endDate.toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from("appointments")
    .select("appointment_date,starts_at,status,room_id,duration_minutes")
    .eq("center_id", centerId)
    .gte("appointment_date", start)
    .lte("appointment_date", end)
    .limit(1000);
  if (error) {
    return [];
  }
  return mapAppointments(data);
}

function v1Reply({ policy, seya, text, history, agenda, now, offer }) {
  const started = Date.now();
  const conversation = {
    messages: history || [],
    qualification: { need: offer || "" },
    treatment: offer || "",
    status: "En cours",
    centerId: policy.centerId,
  };
  const state = {
    dayPart: "",
    requestedDate: "",
  };
  const slots = policy.canBook
    ? pickSlotsForState(agenda?.appointments || [], policy.hours, state, now, 45)
    : [];
  const result = applyLeadReply(conversation, text, seya, slots, {
    now,
    centerName: policy.centerName,
    centerId: policy.centerId,
  });
  const messages = result?.conversation?.messages || [];
  const last = [...messages].reverse().find((item) => item.author === "seya");
  return {
    reply: secureCommercialReply({
      reply: String(last?.text || ""),
      policy,
      offer,
      text,
      history,
    }),
    ms: Date.now() - started,
    via: "v1",
  };
}

async function liveComplete(env) {
  const apiKey = env.OPENAI_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return null;
  }
  const fetchImpl = env.fetchImpl || fetch;
  const chosen = await chooseModel({
    apiKey,
    fetchImpl,
    preferred: env.SEYA_V2_MODEL || process.env.SEYA_V2_MODEL,
  });
  return {
    model: chosen.model,
    complete: (input) =>
      createResponse({
        apiKey,
        model: chosen.model,
        fetchImpl,
        reasoning: modelUsesReasoning(chosen.model) ? "low" : false,
        ...input,
      }),
  };
}

function plain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function needsAgenda(text) {
  return /dispo|creneau|venir|apres\s+\d|deplacer|decaler|annul|no show|no-show|pas venue|absente|absent|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre|\d{1,2}\s*\/\s*\d{1,2}/.test(
    plain(text),
  );
}

function policyForTrial(policy, trial) {
  if (trial !== "performance" && trial !== "business") {
    return policy;
  }
  const grants = grantsForFormula(trial);
  const negotiation = { ...policy.negotiation };
  const recovery = { ...policy.recovery };
  const confirmation = { ...policy.confirmation };
  if (grants.quotes) {
    negotiation.quotesGranted = true;
    negotiation.enabled = true;
  }
  if (grants.negotiation) {
    negotiation.commercialGranted = true;
  }
  if (grants.recovery_cancel) {
    recovery.cancelGranted = true;
    recovery.cancelEnabled = true;
  }
  if (grants.recovery_noshow) {
    recovery.noShowGranted = true;
    recovery.noShowEnabled = true;
  }
  if (grants.confirmation) {
    confirmation.granted = true;
    confirmation.enabled = true;
  }
  return { ...policy, negotiation, recovery, confirmation };
}

function memoryForScene(memory, body, now) {
  const current = memory && typeof memory === "object" ? { ...memory } : {};
  const date = String(body.appointmentDate || "").slice(0, 10);
  const time = String(body.appointmentTime || "").slice(0, 5);
  if (!date || !time || current.appointment?.date) {
    return memory || null;
  }
  return {
    ...current,
    appointment: {
      date,
      time,
      at: `${date}T${time}:00`,
      status: "scheduled",
      origin: "simulateur",
      recorded: false,
    },
    appointmentNotedAt: now.toISOString(),
  };
}

async function runTurn({ policy, seya, body, agenda, env }) {
  const now = body.now ? new Date(body.now) : new Date();
  const text = String(body.text || "");
  const history = Array.isArray(body.messages) ? body.messages : [];
  const v2History = Array.isArray(body.v2Messages) ? body.v2Messages : history;
  const v1History = Array.isArray(body.v1Messages) ? body.v1Messages : history;
  const offer = String(body.offer || "");
  const prospectKey = String(body.prospectKey || "");
  const trial = body.trial === "performance" || body.trial === "business" ? body.trial : "recorded";
  const scenePolicy = policyForTrial(policy, trial);
  const storedMemory = body.memory || (prospectKey ? readLabMemory(policy.centerId, prospectKey) : null);
  const memory = memoryForScene(storedMemory, body, now);
  const v1 = v1Reply({ policy: scenePolicy, seya, text, history: v1History, agenda, now, offer });
  const premium = body.engine === "premium";
  let runner = null;
  let modelError = "";
  if (premium) {
    try {
      runner = await liveComplete(env || process.env);
    } catch (error) {
      clearModelCache();
      modelError = publicModelError(error);
    }
    if (!runner && !modelError) {
      modelError = "Aucune clé modèle n'est configurée. La réponse affichée est l'aperçu de secours, pas le modèle premium.";
    }
  }
  let preview = !runner;
  let v2;
  try {
    v2 = await decideTurn({
      policy: scenePolicy,
      memory,
      text,
      history: v2History,
      offer,
      agenda,
      now,
      model: runner?.model || "scripted-preview",
      complete: runner?.complete || scriptedComplete,
      simulator: true,
      previousSlots: Array.isArray(body.proposedSlots) ? body.proposedSlots : [],
    });
  } catch (error) {
    clearModelCache();
    preview = true;
    modelError = modelError || publicModelError(error);
    v2 = await decideTurn({
      policy: scenePolicy,
      memory,
      text,
      history: v2History,
      offer,
      agenda,
      now,
      model: "scripted-preview",
      complete: scriptedComplete,
      simulator: true,
      previousSlots: Array.isArray(body.proposedSlots) ? body.proposedSlots : [],
    });
  }
  if (prospectKey) {
    writeLabMemory(policy.centerId, prospectKey, v2.memory || null);
  }
  const safeV2Reply = secureCommercialReply({
    reply: v2.reply,
    policy: scenePolicy,
    offer,
    text,
    history: v2History,
    quote: v2.commercial?.quote || v2.memory?.quote || null,
    advantages: v2.commercial?.quote?.advantages || v2.memory?.quote?.advantages || [],
    keepCommercialReply: true,
  });
  return {
    center: { id: policy.centerId, name: policy.centerName, mission: policy.mission },
    offer,
    v1,
    v2: { ...v2, reply: safeV2Reply, preview, modelError },
    slots: v2.slots || [],
    hold: v2.hold || null,
    memory: v2.memory || body.memory || null,
    crm: v2.crm || null,
    quote: v2.commercial?.quote || v2.memory?.quote || null,
    commercial: v2.commercial || null,
    recovery: v2.recovery || null,
    confirmation: v2.confirmation || null,
    wroteCrm: false,
    wroteAppointment: false,
    sentMessage: false,
    trial,
    engine: runner ? "premium" : "preview",
  };
}

function publicPolicy(policy) {
  return {
    id: policy.centerId,
    name: policy.centerName,
    mission: policy.mission,
    missionRecorded: policy.missionRecorded,
    canBook: policy.canBook,
    offers: (policy.offerMaps || []).map((item) => item.label || item.match).filter(Boolean),
    services: policy.services.map((item) => item.name),
    relanceEnabled: policy.relanceEnabled,
    relances: (policy.relances || []).map((item) => item.afterDays),
    relanceMessages: (policy.relances || []).map((item) => String(item.message || "").slice(0, 160)),
    notifyCount: (policy.notifyEmails || []).length,
    hours: hoursLine(policy),
    city: policy.city,
    whatsappEnabled: policy.whatsappEnabled,
    templates: (policy.offerMaps || []).map((item) => item.template).filter(Boolean),
    hasInstructions: Boolean(policy.centerInstructions),
    negotiation: {
      enabled: policy.negotiation?.enabled === true,
      maxDiscountPercent: policy.negotiation?.maxDiscountPercent || 0,
      freeSessions: policy.negotiation?.freeSessions || 0,
      stackAdvantages: policy.negotiation?.stackAdvantages === true,
    },
    priceDisclosure: policy.priceDisclosure?.mode || "packages_on_request",
    confirmation: {
      enabled: policy.confirmation?.enabled === true && policy.confirmation?.granted === true,
      delayPreset: policy.confirmation?.delayPreset || "48h",
      delayHours: policy.confirmation?.delayHours || 48,
      secondReminder: policy.confirmation?.secondReminder === true,
      allowReschedule: policy.confirmation?.allowReschedule === true,
      allowCancel: policy.confirmation?.allowCancel === true,
      template: policy.confirmation?.template || "",
    },
    recovery: {
      cancelEnabled: policy.recovery?.cancelEnabled === true && policy.recovery?.cancelGranted !== false,
      noShowEnabled: policy.recovery?.noShowEnabled === true && policy.recovery?.noShowGranted !== false,
    },
    quotesEnabled: policy.negotiation?.enabled === true && policy.negotiation?.quotesGranted !== false,
    negotiationEnabled:
      policy.negotiation?.commercialEnabled === true && policy.negotiation?.commercialGranted === true,
  };
}

async function handleSimulate(req, res, deps = {}) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  const supabase = readOnlySupabase(deps.supabase || supabaseClient(req));
  if (!supabase) {
    return res.status(503).json({ error: "supabase_unavailable" });
  }
  const allowed = deps.admin ?? (await requireAdmin(supabase, req));
  if (!allowed) {
    return res.status(401).json({ error: "admin_required" });
  }
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const centerId = String(body.centerId || "").trim();
  if (!centerId) {
    return res.status(400).json({ error: "missing_center" });
  }
  const { data, error } = await supabase
    .from("centers")
    .select("id,name,slug,city,email,settings")
    .eq("id", centerId)
    .maybeSingle();
  if (error || !data) {
    return res.status(404).json({ error: "center_not_found" });
  }
  const policy = policyFromCenter(data);
  if (body.action === "center") {
    return res.status(200).json({ ok: true, policy: publicPolicy(policy) });
  }
  const loadCenterAgenda = policy.canBook === true || needsAgenda(body.text);
  const agenda = {
    appointments: Array.isArray(body.appointments)
      ? body.appointments
      : loadCenterAgenda
        ? await loadAgenda(supabase, centerId, new Date())
        : [],
    rooms: Array.isArray(body.rooms) ? body.rooms : [],
  };
  if (!agenda.rooms.length && loadCenterAgenda) {
    const { data: rooms } = await supabase.from("rooms").select("id,name").eq("center_id", centerId);
    agenda.rooms = rooms || [];
  }
  if (loadCenterAgenda && !Array.isArray(agenda.practitioners)) {
    const { data: practitioners } = await supabase
      .from("practitioners")
      .select("id,first_name,last_name")
      .eq("center_id", centerId);
    agenda.practitioners = practitioners || [];
  }
  const result = await runTurn({
    policy,
    seya: data.settings?.seya || {},
    body,
    agenda,
    env: deps.env || process.env,
  });
  return res.status(200).json({ ok: true, ...result });
}

module.exports = handleSimulate;
module.exports.handleSimulate = handleSimulate;
module.exports.runTurn = runTurn;
module.exports.v1Reply = v1Reply;
module.exports.readOnlySupabase = readOnlySupabase;
