const QUALITY_ORDER = ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-4o"];
const REASONING_MODELS = new Set(["gpt-6.3-astra", "gpt-6.2-sol"]);

function modelUsesReasoning(id) {
  return REASONING_MODELS.has(String(id || "").trim());
}

function chooseListedModel(ids, preferred = "") {
  const available = new Set((ids || []).map((id) => String(id || "").trim()).filter(Boolean));
  const order = [preferred, ...QUALITY_ORDER].map((id) => String(id || "").trim()).filter(Boolean);
  return order.find((id) => available.has(id)) || "";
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
  const ids = await listModelIds({ apiKey, fetchImpl });
  const chosen = chooseListedModel(ids, preferred || process.env.SEYA_V2_MODEL || "");
  if (!chosen) {
    throw new Error("aucun modèle premium disponible");
  }
  return { model: chosen, ids };
}

module.exports = {
  QUALITY_ORDER,
  REASONING_MODELS,
  chooseListedModel,
  chooseModel,
  listModelIds,
  modelUsesReasoning,
};
