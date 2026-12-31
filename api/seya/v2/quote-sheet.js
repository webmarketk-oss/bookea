const { moduleAllowed } = require("./modules");
const { followupsFor, normalizeNegotiation } = require("./negotiation");

const QUOTE_EVENT = "seya_quote";

function parisDate(now) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(
    now instanceof Date ? now : new Date(),
  );
}

function quoteRights(seya) {
  const source = seya && typeof seya === "object" ? seya : {};
  const negotiation = normalizeNegotiation(source.negotiation);
  const quotes = moduleAllowed(source, "quotes");
  const commercialGranted = moduleAllowed(source, "negotiation");
  const followEnabled = quotes && negotiation.enabled === true;
  const commercial = followEnabled && commercialGranted && negotiation.commercialEnabled === true;
  return {
    quotes,
    followEnabled,
    commercial,
    followups: negotiation.followups.map((item) => ({
      afterDays: item.afterDays,
      message: item.message,
      template: String(item.template || "").trim(),
    })),
    paymentOptions: negotiation.paymentOptions,
    maxDiscountPercent: commercial ? negotiation.maxDiscountPercent : 0,
    freeSessions: commercial ? negotiation.freeSessions : 0,
  };
}

function parseQuoteNote(note) {
  if (!note || typeof note !== "string") {
    return null;
  }
  try {
    const value = JSON.parse(note);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

function draftFromQuote(stored, lead, rights) {
  const source = stored && typeof stored === "object" ? stored : null;
  if (!source) {
    return {
      care: String(lead?.treatment || ""),
      amount: lead?.dealAmount ? String(lead.dealAmount) : "",
      sessions: "",
      payment: String(rights?.paymentOptions || ""),
      included: "",
      comment: "",
      details: "",
      firstFollowOn: "",
      seyaFollow: rights?.followEnabled === true,
    };
  }
  return {
    care: String(source.care || ""),
    amount: source.amount == null || source.amount === "" ? "" : String(source.amount),
    sessions: source.sessions ? String(source.sessions) : "",
    payment: String(source.payment || ""),
    included: String(source.included || ""),
    comment: String(source.objections || source.comment || ""),
    details: String(source.details || ""),
    firstFollowOn: String(source.firstFollowOn || ""),
    seyaFollow: source.seyaFollow === true,
  };
}

function buildQuoteSheet({ draft, rights, now, previous }) {
  const rules = rights || quoteRights({});
  const amountNumber = Number(String(draft?.amount ?? "").replace(",", ".").trim());
  const sessionsNumber = Math.floor(Number(String(draft?.sessions ?? "").trim()));
  const keptDate = String(previous?.date || "");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(keptDate) ? keptDate : parisDate(now);
  const seyaFollow = draft?.seyaFollow === true && rules.followEnabled === true;
  const previousCount = Math.max(0, Math.floor(Number(previous?.sentCount) || 0));
  const provenId = String(previous?.lastProviderId || "").trim();
  // Un palier sans identifiant Meta n'a pas été envoyé : la date choisie redevient l'échéance.
  const sentCount = seyaFollow && provenId ? previousCount : 0;
  const followups = seyaFollow
    ? followupsFor({ date }, { enabled: true, followups: rules.followups })
    : [];
  const next = followups[sentCount] || null;
  const chosenDate = String(draft?.firstFollowOn || "").trim();
  const firstFollowOn = /^\d{4}-\d{2}-\d{2}$/.test(chosenDate) ? chosenDate : "";
  const nextDueOn = sentCount === 0 && firstFollowOn ? firstFollowOn : (next?.date || "");
  return {
    care: String(draft?.care || "").trim().slice(0, 120),
    amount: Number.isFinite(amountNumber) && amountNumber >= 0 ? Math.round(amountNumber * 100) / 100 : null,
    sessions: Number.isFinite(sessionsNumber) && sessionsNumber > 0 ? Math.min(100, sessionsNumber) : null,
    payment: String(draft?.payment || "").trim().slice(0, 300),
    included: String(draft?.included || "").trim().slice(0, 500),
    comment: String(draft?.comment || "").trim().slice(0, 500),
    details: String(draft?.details || "").trim().slice(0, 500),
    firstFollowOn: seyaFollow ? firstFollowOn : "",
    date,
    seyaFollow,
    sentCount,
    followups,
    nextDueOn: seyaFollow ? nextDueOn : "",
    nextMessage: String(next?.message || ""),
    lastProviderId: sentCount > 0 ? provenId : "",
    maxDiscountPercent: rules.maxDiscountPercent || 0,
    freeSessions: rules.freeSessions || 0,
    commercial: rules.commercial === true,
  };
}

function frenchDay(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "";
}

function quotePublicSummary(sheetOrNote) {
  if (typeof sheetOrNote === "string" && !sheetOrNote.trim().startsWith("{")) {
    return "";
  }
  const sheet = typeof sheetOrNote === "string" ? parseQuoteNote(sheetOrNote) : sheetOrNote;
  if (!sheet || typeof sheet !== "object") {
    return "";
  }
  const commercial = "seyaFollow" in sheet || "followups" in sheet || "nextDueOn" in sheet || "included" in sheet;
  if (!commercial || !("care" in sheet || "amount" in sheet || "seyaFollow" in sheet)) {
    return "";
  }
  const objections = String(sheet.objections || sheet.comment || "").trim();
  const teamNote = String(sheet.details || "").trim();
  const amount = sheet.amount == null || sheet.amount === "" ? "" : `${sheet.amount} €`;
  const next = sheet.seyaFollow === true ? frenchDay(sheet.nextDueOn) : "";
  return [
    sheet.care ? `Soin ou cure : ${String(sheet.care).trim()}` : "",
    amount ? `Montant du devis : ${amount}` : "",
    sheet.included ? `Prestations comprises : ${String(sheet.included).trim()}` : "",
    sheet.payment ? `Modalités de paiement : ${String(sheet.payment).trim()}` : "",
    objections ? `Objections : ${objections}` : "",
    teamNote ? `Commentaire : ${teamNote}` : "",
    sheet.seyaFollow === true ? "Suivi Seya actif" : "Suivi Seya inactif",
    next ? `Prochaine relance : ${next}` : "",
  ].filter(Boolean).join("\n");
}

function quoteFacts(sheet) {
  if (!sheet || typeof sheet !== "object") {
    return "";
  }
  const objections = sheet.objections || sheet.comment;
  return [
    sheet.care ? `Soin ou cure : ${sheet.care}` : "",
    sheet.included ? `Prestations comprises : ${sheet.included}` : "",
    sheet.amount == null || sheet.amount === "" ? "" : `Montant du devis : ${sheet.amount} €`,
    sheet.payment ? `Modalités de paiement : ${sheet.payment}` : "",
    objections ? `Objections : ${objections}` : "",
    sheet.details ? `Informations complémentaires : ${sheet.details}` : "",
    sheet.seyaFollow === true ? "La secrétaire autorise la relance." : "",
    sheet.seyaFollow === false ? "Relance non demandée." : "",
    sheet.firstFollowOn ? `Première relance : ${sheet.firstFollowOn}` : "",
    sheet.maxDiscountPercent ? `Remise maximale du centre : ${sheet.maxDiscountPercent} %.` : "",
    sheet.freeSessions ? `Séances offertes au plus : ${sheet.freeSessions}.` : "",
  ].filter(Boolean).join("\n").slice(0, 900);
}

async function loadLatestQuoteSheet(supabase, leadId) {
  if (!supabase || !leadId) {
    return null;
  }
  const { data, error } = await supabase
    .from("lead_events")
    .select("note")
    .eq("lead_id", leadId)
    .eq("event_type", QUOTE_EVENT)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data?.note) {
    return null;
  }
  return parseQuoteNote(data.note);
}

function serializeQuoteSheet(sheet) {
  return JSON.stringify(sheet);
}

function advanceQuoteSheet(sheet, providerId = "", sentAt = "") {
  const sentCount = Math.max(0, Math.floor(Number(sheet?.sentCount) || 0)) + 1;
  const followups = Array.isArray(sheet?.followups) ? sheet.followups : [];
  const next = followups[sentCount] || null;
  const accepted = String(providerId || "").trim();
  const stamp = String(sentAt || "").trim();
  return {
    ...sheet,
    sentCount,
    nextDueOn: next?.date || "",
    nextMessage: String(next?.message || ""),
    lastProviderId: accepted || String(sheet?.lastProviderId || ""),
    lastSentAt: /^\d{4}-\d{2}-\d{2}/.test(stamp) ? stamp : new Date().toISOString(),
  };
}

function latestDueQuotes(rows, today) {
  const byLead = new Map();
  for (const row of rows || []) {
    const leadId = String(row?.lead_id || "");
    if (!leadId || byLead.has(leadId)) {
      continue;
    }
    byLead.set(leadId, row);
  }
  const due = [];
  for (const row of byLead.values()) {
    const sheet = parseQuoteNote(row.note);
    const dueOn = String(sheet?.nextDueOn || row?.to_value || "");
    if (!sheet || sheet.seyaFollow !== true || !dueOn || dueOn > today) {
      continue;
    }
    due.push({ id: row.id, leadId: row.lead_id, centerId: row.center_id, sheet });
  }
  return due;
}

module.exports = {
  QUOTE_EVENT,
  advanceQuoteSheet,
  buildQuoteSheet,
  draftFromQuote,
  latestDueQuotes,
  loadLatestQuoteSheet,
  parseQuoteNote,
  quoteFacts,
  quotePublicSummary,
  quoteRights,
  serializeQuoteSheet,
};
