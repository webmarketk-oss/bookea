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
      comment: "",
      seyaFollow: rights?.followEnabled === true,
    };
  }
  return {
    care: String(source.care || ""),
    amount: source.amount == null || source.amount === "" ? "" : String(source.amount),
    sessions: source.sessions ? String(source.sessions) : "",
    payment: String(source.payment || ""),
    comment: String(source.comment || ""),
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
  const sentCount = seyaFollow ? Math.max(0, Math.floor(Number(previous?.sentCount) || 0)) : 0;
  const followups = seyaFollow
    ? followupsFor({ date }, { enabled: true, followups: rules.followups })
    : [];
  const next = followups[sentCount] || null;
  return {
    care: String(draft?.care || "").trim().slice(0, 120),
    amount: Number.isFinite(amountNumber) && amountNumber >= 0 ? Math.round(amountNumber * 100) / 100 : null,
    sessions: Number.isFinite(sessionsNumber) && sessionsNumber > 0 ? Math.min(100, sessionsNumber) : null,
    payment: String(draft?.payment || "").trim().slice(0, 300),
    comment: String(draft?.comment || "").trim().slice(0, 500),
    date,
    seyaFollow,
    sentCount,
    followups,
    nextDueOn: next?.date || "",
    nextMessage: String(next?.message || ""),
    maxDiscountPercent: rules.maxDiscountPercent || 0,
    freeSessions: rules.freeSessions || 0,
    commercial: rules.commercial === true,
  };
}

function serializeQuoteSheet(sheet) {
  return JSON.stringify(sheet);
}

function advanceQuoteSheet(sheet) {
  const sentCount = Math.max(0, Math.floor(Number(sheet?.sentCount) || 0)) + 1;
  const followups = Array.isArray(sheet?.followups) ? sheet.followups : [];
  const next = followups[sentCount] || null;
  return {
    ...sheet,
    sentCount,
    nextDueOn: next?.date || "",
    nextMessage: String(next?.message || ""),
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
  parseQuoteNote,
  quoteRights,
  serializeQuoteSheet,
};
