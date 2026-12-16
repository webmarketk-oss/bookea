/**
 * Réponse WhatsApp V2 pour un centre explicitement basculé.
 * Aucune écriture d'agenda ni de CRM : le rendez-vous réel reste sur le chemin V1.
 * Une erreur ou une clé absente renvoie null, et l'appelant reprend V1 pour ce message.
 */
const { message } = require("../agent");
const { decideTurn } = require("./decide");
const { conversationEngine } = require("./engine");
const { chooseModel, modelUsesReasoning } = require("./models");
const { policyFromCenter } = require("./policy");
const { createResponse } = require("./responses");

async function liveRunner(env = process.env) {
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
  if (!chosen?.model) {
    return null;
  }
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

async function tryLiveV2Reply({
  center,
  seya,
  conversation,
  text,
  appointments,
  now,
  complete,
  env,
}) {
  const source = seya || (center && center.settings && center.settings.seya);
  if (conversationEngine(source) !== "v2") {
    return null;
  }
  const runner = complete ? { model: "injected", complete } : await liveRunner(env).catch(() => null);
  if (!runner?.complete) {
    return null;
  }
  const policy = policyFromCenter(
    center && center.settings ? center : { ...(center || {}), settings: { seya: source || {} } },
  );
  let result;
  try {
    result = await decideTurn({
      policy,
      memory: conversation?.v2Memory,
      text,
      history: (conversation?.messages || []).slice(-64).map((item) => ({
        author: item.author,
        text: item.text,
      })),
      offer: conversation?.qualification?.need || conversation?.treatment || "",
      agenda: { appointments: Array.isArray(appointments) ? appointments : [] },
      now: now instanceof Date ? now : new Date(),
      model: runner.model,
      complete: runner.complete,
      simulator: false,
    });
  } catch {
    return null;
  }
  const reply = String(result?.reply || "").trim();
  if (!result?.ok || !reply) {
    return null;
  }
  return {
    conversation: {
      ...conversation,
      messages: [...(conversation?.messages || []), message("lead", text), message("seya", reply)],
      v2Memory: result.memory,
      stopped: result.memory?.stopped === true,
      proposedSlots: Array.isArray(result.slots) ? result.slots : conversation?.proposedSlots || [],
      updatedAt: (now instanceof Date ? now : new Date()).toISOString(),
    },
    shouldBook: null,
    via: "v2",
    model: result.model || runner.model,
  };
}

module.exports = {
  tryLiveV2Reply,
};
