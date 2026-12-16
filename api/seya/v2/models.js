const QUALITY_ORDER = ["gpt-6.2-sol", "gpt-5.6-terra", "gpt-6.3-astra"];
const REASONING_MODELS = new Set(["gpt-6.3-astra", "gpt-6.2-sol"]);
const CACHE_MS = 10 * 60 * 1000;
const choiceCache = { mark: "", at: 0, model: "" };

function modelUsesReasoning(id) {
  const name = String(id || "").trim();
  return REASONING_MODELS.has(name) || /^o\d/i.test(name);
}

function isUtilityModel(id) {
  return /embed|whisper|tts|dall-e|moderation|realtime|transcri|image|audio|sora|davinci|babbage/i.test(id);
}

function isSmallModel(id) {
  return /mini|nano/i.test(id);
}

function modelScore(id) {
  const name = String(id || "").toLowerCase();
  let score = 0;
  if (/gpt-5/.test(name)) score += 50;
  if (/gpt-4\.1/.test(name)) score += 40;
  if (/gpt-4o/.test(name)) score += 30;
  if (/^o\d/.test(name)) score += 25;
  if (/gpt-4/.test(name)) score += 10;
  if (/\d{4}-\d{2}-\d{2}/.test(name)) score -= 1;
  if (isSmallModel(name)) score -= 100;
  return score;
}

function chooseListedModel(ids, preferred = "") {
  const available = [...new Set((ids || []).map((id) => String(id || "").trim()).filter(Boolean))]
    .filter((id) => !isUtilityModel(id));
  const known = new Set(available);
  const preferredId = String(preferred || "").trim();
  if (preferredId && known.has(preferredId)) {
    return preferredId;
  }
  const listed = QUALITY_ORDER.find((id) => known.has(id));
  if (listed) {
    return listed;
  }
  const chat = available
    .filter((id) => /^(gpt-|o\d|chatgpt-)/i.test(id))
    .sort((left, right) => modelScore(right) - modelScore(left) || right.localeCompare(left));
  return chat.find((id) => !isSmallModel(id)) || chat[0] || "";
}

function tokenMark(apiKey) {
  let hash = 0;
  const text = String(apiKey || "");
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 33 + text.charCodeAt(index)) >>> 0;
  }
  return String(hash);
}

async function listModelIds({ apiKey, fetchImpl }) {
  const response = await fetchImpl("https://api.openai.com/v1/models", {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload?.error?.message || "models_unavailable");
    error.status = response.status;
    throw error;
  }
  return (payload.data || []).map((item) => item.id).filter(Boolean);
}

async function chooseModel({ apiKey, fetchImpl, preferred }) {
  const preferredId = String(preferred || process.env.SEYA_V2_MODEL || "").trim();
  if (preferredId && QUALITY_ORDER.includes(preferredId)) {
    return { model: preferredId, ids: [] };
  }
  const mark = tokenMark(apiKey);
  const now = Date.now();
  if (choiceCache.model && choiceCache.mark === mark && now - choiceCache.at < CACHE_MS) {
    return { model: choiceCache.model, ids: [] };
  }
  const ids = await listModelIds({ apiKey, fetchImpl });
  const chosen = chooseListedModel(ids, preferred || process.env.SEYA_V2_MODEL || "");
  if (!chosen) {
    throw new Error("aucun modèle disponible");
  }
  choiceCache.mark = mark;
  choiceCache.at = now;
  choiceCache.model = chosen;
  return { model: chosen, ids };
}

function clearModelCache() {
  choiceCache.model = "";
  choiceCache.at = 0;
  choiceCache.mark = "";
}

module.exports = {
  QUALITY_ORDER,
  REASONING_MODELS,
  chooseListedModel,
  chooseModel,
  clearModelCache,
  listModelIds,
  modelUsesReasoning,
};
