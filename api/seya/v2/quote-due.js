const {
  QUOTE_EVENT,
  advanceQuoteSheet,
  latestDueQuotes,
  parseQuoteNote,
  quoteRights,
  serializeQuoteSheet,
} = require("./quote-sheet");

const QUOTE_PASS_LIMIT = 20;
const QUOTE_PER_CENTER = 2;

function parisToday(now) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(
    now instanceof Date ? now : new Date(),
  );
}

function clientOf(lead) {
  const client = Array.isArray(lead?.clients) ? lead.clients[0] : lead?.clients;
  return {
    phone: String(client?.phone || "").trim(),
    firstName: String(client?.first_name || "").trim(),
  };
}

function plainStatus(status) {
  return String(status || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** Relu sur la fiche juste avant l'envoi. Vide = le devis peut partir. */
function quoteSendBlock(status) {
  const value = plainStatus(status);
  if (!value) {
    return "";
  }
  if (value === "vendu" || value === "client converti") {
    return "vendu";
  }
  if (/pas interesse|prospect perdu|client perdu|intraitable|hors[- ]?zone|doublon|numero invalide|contre[- ]?indication/.test(value)) {
    return "arret";
  }
  if (/discussion avec ?le centre/.test(value)) {
    return "discussion";
  }
  return "";
}

function quoteProviderId(result) {
  if (!result || (result.sent !== true && result.alreadyStored !== true)) {
    return "";
  }
  return String(result.providerId || result.id || "").trim();
}

function shareQuoteSends(items, budget = {}) {
  const total = Math.max(0, Number(budget.total ?? QUOTE_PASS_LIMIT) || 0);
  const perCenter = Math.max(1, Number(budget.perCenter ?? QUOTE_PER_CENTER) || 1);
  const groups = new Map();
  for (const item of items || []) {
    const id = String(item?.centerId || "");
    const list = groups.get(id) || [];
    list.push(item);
    groups.set(id, list);
  }
  const picked = [];
  let moved = true;
  while (moved && picked.length < total) {
    moved = false;
    for (const [id, list] of groups) {
      if (picked.length >= total || !list.length) {
        continue;
      }
      const used = picked.filter((item) => item.centerId === id).length;
      if (used >= perCenter) {
        continue;
      }
      picked.push(list.shift());
      moved = true;
    }
  }
  return picked;
}

function selectQuoteSends(items, today, budget) {
  const dueToday = (items || []).filter((item) => String(item?.dueOn || "") === String(today || ""));
  return shareQuoteSends(dueToday, budget);
}

async function sendDueQuoteFollowUps({ supabase, now, isQuiet, deliver, budget } = {}) {
  const { data: centers, error } = await supabase
    .from("centers")
    .select("id,name,modules:settings->seya->modules,negotiation:settings->seya->negotiation");
  if (error || !Array.isArray(centers) || centers.length === 0) {
    return [];
  }
  const eligible = centers.filter((row) => {
    const rights = quoteRights({ modules: row.modules, negotiation: row.negotiation });
    return rights.quotes === true && rights.followEnabled === true;
  });
  if (!eligible.length) {
    return [];
  }
  const today = parisToday(now);
  const sent = [];
  for (const center of eligible) {
    if (typeof isQuiet === "function" && isQuiet(center)) {
      continue;
    }
    const { data: rows, error: readError } = await supabase
      .from("lead_events")
      .select("id,center_id,lead_id,note,to_value,created_at")
      .eq("center_id", center.id)
      .eq("event_type", QUOTE_EVENT)
      .lte("to_value", today)
      .order("created_at", { ascending: false })
      .limit(20);
    if (readError || !Array.isArray(rows) || rows.length === 0) {
      continue;
    }
    const rights = quoteRights({ modules: center.modules, negotiation: center.negotiation });
    const due = latestDueQuotes(rows, today).filter((item) => !budget || String(item.sheet.nextDueOn || "") === today);
    const chosen = budget
      ? selectQuoteSends(due.map((item) => ({ ...item, centerId: center.id, dueOn: item.sheet.nextDueOn })), today, budget)
      : due;
    for (const item of chosen) {
      const step = Math.max(0, Math.floor(Number(item.sheet?.sentCount ?? item.sentCount) || 0));
      const sheet = item.sheet || item.item?.sheet;
      if (!sheet) {
        continue;
      }
      const live = rights.followups[step] || {};
      const templateName = String(live.template || "").trim();
      const liveMessage = String(live.message || "").trim();
      const message = String(sheet.nextMessage || liveMessage).trim();
      if (!message || !templateName) {
        continue;
      }
      const leadId = item.leadId || item.item?.leadId;
      const eventId = item.id || item.item?.id;
      const { data: lead, error: leadError } = await supabase
        .from("leads")
        .select("id,status,clients(first_name,phone)")
        .eq("id", leadId)
        .eq("center_id", center.id)
        .maybeSingle();
      const person = clientOf(lead);
      if (leadError || !person.phone) {
        continue;
      }
      const blocked = quoteSendBlock(lead?.status);
      if (blocked === "discussion") {
        continue;
      }
      if (blocked) {
        const closed = { ...sheet, seyaFollow: false, nextDueOn: "", nextMessage: "" };
        await supabase
          .from("lead_events")
          .update({ to_value: null, note: serializeQuoteSheet(closed) })
          .eq("id", eventId)
          .eq("center_id", center.id);
        continue;
      }
      const result = await deliver({
        centerId: center.id,
        centerName: center.name || "",
        leadId,
        phone: person.phone,
        firstName: person.firstName,
        care: sheet.care || "",
        message,
        template: templateName,
        step: sheet.sentCount || 0,
        dueOn: sheet.nextDueOn,
        quoteTemplate: true,
      });
      const acceptedId = quoteProviderId(result);
      if (!acceptedId) {
        const failed = {
          ...sheet,
          lastSendError: String(result?.error || result?.reason || "envoi WhatsApp non confirmé").slice(0, 180),
          lastSendAttemptAt: new Date().toISOString(),
        };
        await supabase
          .from("lead_events")
          .update({ note: serializeQuoteSheet(failed) })
          .eq("id", eventId)
          .eq("center_id", center.id);
        continue;
      }
      const next = advanceQuoteSheet({ ...sheet, nextMessage: message }, acceptedId);
      await supabase
        .from("lead_events")
        .update({
          to_value: next.nextDueOn || null,
          note: serializeQuoteSheet(next),
        })
        .eq("id", eventId)
        .eq("center_id", center.id);
      sent.push({ centerId: center.id, leadId, kind: "quote", providerId: acceptedId });
    }
  }
  return sent;
}

function dated(value) {
  const text = String(value || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
}

/**
 * Envoie la relance devis d'un seul prospect.
 * Un palier sans identifiant Meta est considéré comme non envoyé.
 * Les autres prospects ne sont pas lus pour envoi.
 */
async function sendOneQuoteFollowUp({ supabase, centerId, leadId, now = new Date(), deliver } = {}) {
  const { data: centers, error } = await supabase
    .from("centers")
    .select("id,name,modules:settings->seya->modules,negotiation:settings->seya->negotiation")
    .eq("id", centerId);
  if (error) {
    throw new Error(error.message);
  }
  const center = (centers || []).find((row) => row.id === centerId);
  if (!center) {
    return { ok: false, reason: "center" };
  }
  const rights = quoteRights({ modules: center.modules, negotiation: center.negotiation });
  if (rights.quotes !== true || rights.followEnabled !== true) {
    return { ok: false, reason: "rights" };
  }
  const { data: rows, error: readError } = await supabase
    .from("lead_events")
    .select("id,center_id,lead_id,note,to_value,created_at")
    .eq("center_id", centerId)
    .eq("lead_id", leadId)
    .eq("event_type", QUOTE_EVENT)
    .order("created_at", { ascending: false })
    .limit(1);
  if (readError) {
    throw new Error(readError.message);
  }
  const row = Array.isArray(rows) ? rows[0] : null;
  const sheet = row ? parseQuoteNote(row.note) : null;
  if (!row || !sheet || sheet.seyaFollow !== true) {
    return { ok: false, reason: "no_follow" };
  }
  const today = parisToday(now);
  const proven = String(sheet.lastProviderId || "").trim();
  const step = proven ? Math.max(0, Math.floor(Number(sheet.sentCount) || 0)) : 0;
  const storedStep = Array.isArray(sheet.followups) ? sheet.followups[step] || {} : {};
  const live = rights.followups[step] || {};
  const templateName = String(storedStep.template || live.template || "").trim();
  const message = String(storedStep.message || live.message || (step === 0 ? "" : sheet.nextMessage) || "").trim();
  const dueOn = step === 0 ? dated(sheet.firstFollowOn) || dated(sheet.nextDueOn) || dated(storedStep.date) : dated(sheet.nextDueOn);
  if (!dueOn || dueOn > today) {
    return { ok: false, reason: "not_due", nextDueOn: dueOn || sheet.nextDueOn || "" };
  }
  if (!message || !templateName) {
    return { ok: false, reason: "template" };
  }
  const { data: lead, error: leadError } = await supabase
    .from("leads")
    .select("id,status,clients(first_name,phone)")
    .eq("id", leadId)
    .eq("center_id", centerId)
    .maybeSingle();
  const person = clientOf(lead);
  if (leadError || !person.phone) {
    return { ok: false, reason: "phone" };
  }
  const blocked = quoteSendBlock(lead?.status);
  if (blocked) {
    return { ok: false, reason: blocked };
  }
  const result = await deliver({
    centerId,
    centerName: center.name || "",
    leadId,
    phone: person.phone,
    firstName: person.firstName,
    care: sheet.care || "",
    message,
    template: templateName,
    step,
    dueOn,
    quoteTemplate: true,
  });
  const acceptedId = quoteProviderId(result);
  if (!acceptedId) {
    return {
      ok: false,
      reason: result?.reason || "not_sent",
      code: result?.code || null,
      error: result?.error || "",
      template: result?.template || templateName,
    };
  }
  const base = proven ? sheet : { ...sheet, sentCount: 0, nextMessage: message };
  const next = advanceQuoteSheet({ ...base, nextMessage: message }, acceptedId);
  const { error: writeError } = await supabase
    .from("lead_events")
    .update({
      to_value: next.nextDueOn || null,
      note: serializeQuoteSheet(next),
    })
    .eq("id", row.id)
    .eq("center_id", centerId);
  if (writeError) {
    throw new Error(writeError.message);
  }
  return {
    ok: true,
    providerId: acceptedId,
    template: result.template || templateName,
    via: result.via || "template",
    text: String(result.text || message),
    nextDueOn: next.nextDueOn || "",
    step,
    phone: person.phone,
    firstName: person.firstName,
  };
}

module.exports = {
  QUOTE_PASS_LIMIT,
  QUOTE_PER_CENTER,
  quoteProviderId,
  quoteSendBlock,
  selectQuoteSends,
  sendDueQuoteFollowUps,
  sendOneQuoteFollowUp,
};
