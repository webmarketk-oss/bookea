const { QUOTE_EVENT, loadLatestQuoteSheet, quoteFacts, serializeQuoteSheet } = require("./quote-sheet");
const { installmentPlan, netAmount } = require("./negotiation");

function quoteMemoryFromSheet(sheet) {
  if (!sheet || typeof sheet !== "object") {
    return null;
  }
  return {
    care: String(sheet.care || "").trim(),
    amount: sheet.amount == null || sheet.amount === "" ? null : Number(sheet.amount),
    sessions: sheet.sessions == null || sheet.sessions === "" ? null : sheet.sessions,
    date: String(sheet.date || "").trim(),
    payment: String(sheet.payment || "").trim(),
    comment: String(sheet.comment || sheet.objections || "").trim(),
    included: String(sheet.included || "").trim(),
    advantages: Array.isArray(sheet.advantages) ? sheet.advantages : [],
    source: "sheet",
  };
}

function quoteFactsForTurn(sheet) {
  const base = quoteFacts(sheet);
  if (!sheet || typeof sheet !== "object") {
    return base;
  }
  const net = sheet.net == null ? netAmount(sheet) : sheet.net;
  const extras = [
    net != null && net !== sheet.amount ? `Montant net : ${net} €` : "",
    Array.isArray(sheet.advantages) && sheet.advantages.length
      ? `Avantages déjà accordés : ${sheet.advantages.map((item) => item.label).filter(Boolean).join(", ")}`
      : "",
    sheet.installments?.label || installmentPlan(net, sheet.payment)?.label || "",
  ].filter(Boolean);
  return [base, ...extras].filter(Boolean).join("\n").slice(0, 1200);
}

function negotiationShouldRecord(commercial) {
  if (!commercial?.quote) {
    return false;
  }
  return Boolean(commercial.advantage) || ["paiement", "remise", "seances", "avantage"].includes(commercial.reason);
}

async function recordNegotiatedQuote(supabase, { centerId, leadId, quote, commercial }) {
  if (!supabase || !centerId || !leadId || !quote || typeof quote !== "object") {
    return { recorded: false };
  }
  const previous = await loadLatestQuoteSheet(supabase, leadId).catch(() => null);
  const net = netAmount(quote);
  const payment = String(quote.payment || previous?.payment || "").trim();
  const sheet = {
    ...(previous && typeof previous === "object" ? previous : {}),
    care: String(quote.care || previous?.care || "").trim().slice(0, 120),
    amount: quote.amount == null ? previous?.amount ?? null : quote.amount,
    sessions: quote.sessions == null ? previous?.sessions ?? null : quote.sessions,
    payment,
    included: String(quote.included || previous?.included || "").trim().slice(0, 500),
    comment: String(quote.comment || previous?.comment || "").trim().slice(0, 500),
    details: String(previous?.details || "").trim().slice(0, 500),
    advantages: Array.isArray(quote.advantages) ? quote.advantages : previous?.advantages || [],
    net,
    installments: installmentPlan(net, payment),
    negotiationReason: String(commercial?.reason || "").trim(),
    date: previous?.date || quote.date || "",
    seyaFollow: previous?.seyaFollow === true,
    sentCount: previous?.sentCount || 0,
    followups: previous?.followups || [],
    nextDueOn: previous?.nextDueOn || "",
  };
  const { error } = await supabase.from("lead_events").insert({
    center_id: centerId,
    lead_id: leadId,
    event_type: QUOTE_EVENT,
    note: serializeQuoteSheet(sheet),
  });
  if (error) {
    throw new Error(error.message);
  }
  return { recorded: true, sheet };
}

module.exports = {
  negotiationShouldRecord,
  quoteFactsForTurn,
  quoteMemoryFromSheet,
  recordNegotiatedQuote,
};
