/**
 * Consommation OpenAI réellement renvoyée par le fournisseur.
 * Rien n'est estimé. Aucune interrogation en plus : les nombres voyagent
 * avec la conversation déjà enregistrée, et le centre n'en garde qu'un cumul.
 */
const FORMULAS = new Set(["essential", "performance", "business", "custom"]);

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

function safeFormula(value) {
  const text = String(value || "").trim();
  if (FORMULAS.has(text) || text === "sans_formule" || text === "bloque" || text === "illimite") {
    return text;
  }
  if (/^plafond_[1-9]\d*$/.test(text)) return text;
  return "";
}

function usageFormula(seya, settings) {
  const modules = seya?.modules && typeof seya.modules === "object" ? seya.modules : {};
  const subscription =
    modules.subscription && typeof modules.subscription === "object" ? modules.subscription : {};
  const named = safeFormula(subscription.formula || seya?.subscription?.formula);
  if (named) return named;
  const quota =
    settings?.seyaQuota && typeof settings.seyaQuota === "object" ? settings.seyaQuota : null;
  if (!quota) return "sans_formule";
  if (quota.conversationLimit === null || quota.unlimited === true) return "illimite";
  const pack = Number(quota.conversationLimit ?? quota.packLeads);
  if (pack === 0) return "bloque";
  if (Number.isFinite(pack) && pack > 0) return `plafond_${Math.floor(pack)}`;
  return "sans_formule";
}

function providerUsage(payload) {
  if (!payload || typeof payload !== "object") return null;
  const usage =
    payload.usage && typeof payload.usage === "object"
      ? payload.usage
      : payload.input != null || payload.input_tokens != null || payload.prompt_tokens != null
        ? payload
        : null;
  if (!usage) return null;
  const details =
    usage.input_tokens_details && typeof usage.input_tokens_details === "object"
      ? usage.input_tokens_details
      : {};
  const promptDetails =
    usage.prompt_tokens_details && typeof usage.prompt_tokens_details === "object"
      ? usage.prompt_tokens_details
      : {};
  const outputDetails =
    usage.output_tokens_details && typeof usage.output_tokens_details === "object"
      ? usage.output_tokens_details
      : {};
  const normalized = {
    input: finite(usage.input ?? usage.input_tokens ?? usage.prompt_tokens),
    output: finite(usage.output ?? usage.output_tokens ?? usage.completion_tokens),
    cached: finite(usage.cached ?? details.cached_tokens ?? promptDetails.cached_tokens),
    reasoning: finite(usage.reasoning ?? outputDetails.reasoning_tokens),
  };
  if (!normalized.input && !normalized.output && !normalized.cached && !normalized.reasoning) {
    return null;
  }
  const calls = finite(usage.calls);
  if (calls) normalized.calls = calls;
  return normalized;
}

function noteConversationUsage(conversation, usage, formula) {
  const normalized = providerUsage(usage);
  if (!conversation || typeof conversation !== "object" || !normalized) return conversation;
  const current = conversation.openai && typeof conversation.openai === "object" ? conversation.openai : {};
  const pending =
    conversation.openaiPending && typeof conversation.openaiPending === "object"
      ? conversation.openaiPending
      : {};
  const key =
    safeFormula(formula) ||
    safeFormula(pending.formula) ||
    safeFormula(current.formula) ||
    "sans_formule";
  const calls = finite(normalized.calls) || 1;
  conversation.openai = {
    calls: finite(current.calls) + calls,
    input: finite(current.input) + normalized.input,
    output: finite(current.output) + normalized.output,
    cached: finite(current.cached) + normalized.cached,
    reasoning: finite(current.reasoning) + normalized.reasoning,
    formula: key,
  };
  conversation.openaiPending = {
    calls: finite(pending.calls) + calls,
    input: finite(pending.input) + normalized.input,
    output: finite(pending.output) + normalized.output,
    cached: finite(pending.cached) + normalized.cached,
    reasoning: finite(pending.reasoning) + normalized.reasoning,
    formula: key,
  };
  return conversation;
}

function assignUsageFormula(conversations, formula) {
  const key = safeFormula(formula) || "sans_formule";
  for (const item of conversations || []) {
    if (!item || typeof item !== "object" || !item.openaiPending) continue;
    item.openaiPending.formula = key;
    if (item.openai && typeof item.openai === "object") item.openai.formula = key;
  }
  return conversations;
}

function emptyTotals() {
  return { calls: 0, input: 0, output: 0, cached: 0, reasoning: 0 };
}

function addTotals(left, right) {
  return {
    calls: finite(left?.calls) + finite(right?.calls),
    input: finite(left?.input) + finite(right?.input),
    output: finite(left?.output) + finite(right?.output),
    cached: finite(left?.cached) + finite(right?.cached),
    reasoning: finite(left?.reasoning) + finite(right?.reasoning),
  };
}

function threadId(conversation) {
  const raw = String(conversation?.id || conversation?.leadId || "").trim();
  const clean = raw.replace(/[^a-zA-Z0-9-]/g, "");
  return (clean || "conversation").slice(0, 12);
}

function threadSnapshot(conversation) {
  const usage = conversation?.openai && typeof conversation.openai === "object" ? conversation.openai : {};
  const pending =
    conversation?.openaiPending && typeof conversation.openaiPending === "object"
      ? conversation.openaiPending
      : {};
  return {
    id: threadId(conversation),
    at: String(conversation?.updatedAt || "").slice(0, 24),
    formula: safeFormula(pending.formula || usage.formula) || "sans_formule",
    ...addTotals(emptyTotals(), usage),
  };
}

function cleanThreads(list) {
  const threads = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== "object") continue;
    threads.push({
      id: threadId(item),
      at: String(item.at || "").slice(0, 24),
      formula: safeFormula(item.formula) || "sans_formule",
      ...addTotals(emptyTotals(), item),
    });
  }
  return threads.slice(0, 8);
}

function upsertThread(threads, snapshot) {
  const next = [snapshot, ...threads.filter((item) => item.id !== snapshot.id)];
  next.sort((left, right) => String(right.at).localeCompare(String(left.at)));
  return next.slice(0, 8);
}

function foldCenterUsage(previous, conversations, formulaFallback) {
  const base = previous && typeof previous === "object" ? previous : {};
  let totals = addTotals(emptyTotals(), base);
  const byFormula = {};
  const source = base.byFormula && typeof base.byFormula === "object" ? base.byFormula : {};
  for (const [key, value] of Object.entries(source)) {
    const formula = safeFormula(key);
    if (!formula) continue;
    byFormula[formula] = addTotals(emptyTotals(), value);
  }
  let threads = cleanThreads(base.threads);
  const fallback = safeFormula(formulaFallback) || "sans_formule";
  for (const conversation of conversations || []) {
    const pending = conversation?.openaiPending;
    if (!pending || typeof pending !== "object") continue;
    const delta = addTotals(emptyTotals(), pending);
    if (!delta.calls && !delta.input && !delta.output && !delta.cached && !delta.reasoning) continue;
    const formula = safeFormula(pending.formula) || fallback;
    totals = addTotals(totals, delta);
    byFormula[formula] = addTotals(byFormula[formula] || emptyTotals(), delta);
    const snapshot = threadSnapshot(conversation);
    snapshot.formula = formula;
    threads = upsertThread(threads, snapshot);
  }
  return { ...totals, byFormula, threads };
}

function conversationsForStore(conversations) {
  return (conversations || []).map((item) => {
    if (!item || typeof item !== "object" || !item.openaiPending) return item;
    const rest = { ...item };
    delete rest.openaiPending;
    return rest;
  });
}

function snapshotPending(conversations) {
  return (conversations || [])
    .filter((item) => item?.openaiPending)
    .map((item) => ({
      openaiPending: { ...item.openaiPending },
      openai: item.openai ? { ...item.openai } : undefined,
      id: item.id,
      leadId: item.leadId,
      updatedAt: item.updatedAt,
    }));
}

function clearPending(conversations) {
  for (const item of conversations || []) {
    if (item && typeof item === "object") delete item.openaiPending;
  }
}

function cleanByFormula(source) {
  const byFormula = {};
  if (!source || typeof source !== "object") return byFormula;
  for (const [key, value] of Object.entries(source)) {
    const formula = safeFormula(key);
    if (!formula) continue;
    byFormula[formula] = addTotals(emptyTotals(), value);
  }
  return byFormula;
}

function publicUsageView(seya) {
  const ledger = seya?.openai && typeof seya.openai === "object" ? seya.openai : null;
  const fromThreads = [];
  for (const item of Array.isArray(seya?.conversations) ? seya.conversations : []) {
    if (!item?.openai) continue;
    const totals = addTotals(emptyTotals(), item.openai);
    if (!totals.calls && !totals.input && !totals.output && !totals.cached) continue;
    fromThreads.push({
      id: threadId(item),
      at: String(item.updatedAt || "").slice(0, 24),
      formula: safeFormula(item.openai.formula) || "sans_formule",
      ...totals,
    });
  }
  fromThreads.sort((left, right) => right.at.localeCompare(left.at));
  if (!ledger && !fromThreads.length) return null;
  const totals = ledger
    ? addTotals(emptyTotals(), ledger)
    : fromThreads.reduce((sum, item) => addTotals(sum, item), emptyTotals());
  if (!totals.calls && !totals.input && !totals.output && !totals.cached && !totals.reasoning) {
    return null;
  }
  const storedThreads = cleanThreads(ledger?.threads);
  let byFormula = ledger ? cleanByFormula(ledger.byFormula) : {};
  if (!ledger) {
    byFormula = {};
    for (const item of fromThreads) {
      byFormula[item.formula] = addTotals(byFormula[item.formula] || emptyTotals(), item);
    }
  }
  return {
    ...totals,
    byFormula,
    threads: storedThreads.length ? storedThreads : fromThreads.slice(0, 8),
  };
}

module.exports = {
  assignUsageFormula,
  clearPending,
  conversationsForStore,
  foldCenterUsage,
  noteConversationUsage,
  providerUsage,
  publicUsageView,
  snapshotPending,
  usageFormula,
};
