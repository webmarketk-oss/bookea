const { createToolbelt } = require("./tools");
const { instructionsFor, promptCacheKey, turnInput } = require("./prompt");
const { rememberConversation } = require("./remember");

function crmForModel(plan) {
  const source = plan && typeof plan === "object" ? plan : {};
  const lead = source.lead && typeof source.lead === "object" ? source.lead : {};
  return {
    status: source.status || lead.status || "",
    previousStatus: source.previousStatus || "",
    reason: source.reason || "",
    applied: source.applied === true,
    recallDate: source.recallDate || lead.recall_date || "",
    recallTime: source.recallTime || lead.recall_time || "",
    appointmentDate: source.appointmentDate || lead.appointmentDate || "",
    appointmentTime: source.appointmentTime || lead.appointmentTime || "",
    comment: source.comment || lead.comment || "",
    relance: source.relance || null,
  };
}

async function decideTurn({
  policy,
  memory,
  text,
  history,
  fullHistory,
  offer,
  quote,
  agenda,
  now,
  complete,
  model,
  holds,
  simulator,
  crm,
  previousSlots,
}) {
  const remembered = rememberConversation({
    memory,
    history: Array.isArray(fullHistory) && fullHistory.length ? fullHistory : history,
    text,
  });
  const seeded = {
    ...remembered,
    crm: crm && typeof crm === "object" ? crm : remembered?.crm,
  };
  const offeredBefore = Array.isArray(previousSlots) ? previousSlots : [];
  const belt = createToolbelt({
    policy,
    memory: seeded,
    agenda,
    now,
    holds,
    simulator: simulator === true,
    text,
    history,
    previousSlots: offeredBefore,
  });
  belt.sync();
  belt.setOffer(offer || "");
  const health = belt.noteHealth(text);
  const preparedFacts = belt.execute("read_facts", { offer: offer || "" });
  const preparedCrm = belt.crm() || {};
  const tools = belt.definitions();
  const asked = turnInput({ policy, memory: seeded, text, history, offer, quote, crm, previousSlots: offeredBefore });
  const marker = "Dernier message :";
  const at = asked.lastIndexOf(marker);
  const prepared = [
    `Lecture déjà faite : ${JSON.stringify(preparedFacts)}`,
    `Statut CRM déjà décidé : ${JSON.stringify(crmForModel(preparedCrm))}`,
  ].join("\n");
  const input = [
    {
      role: "user",
      content: at === -1 ? `${asked}\n${prepared}` : `${asked.slice(0, at)}${prepared}\n\n${asked.slice(at)}`,
    },
  ];
  const trace = [
    { name: "read_facts", arguments: { offer: offer || "" }, output: preparedFacts },
    { name: "sync_crm", arguments: { status: "" }, output: preparedCrm },
  ];
  const started = Date.now();
  let calls = 0;
  const usage = { calls: 0, input: 0, output: 0, cached: 0, reasoning: 0 };
  let measured = false;
  for (let round = 0; round < 6; round += 1) {
    const result = await complete({
      model,
      instructions: instructionsFor(policy),
      promptCacheKey: promptCacheKey(),
      input,
      tools,
    });
    if (result?.usage) {
      measured = true;
      usage.calls += 1;
      usage.input += Number(result.usage.input) || 0;
      usage.output += Number(result.usage.output) || 0;
      usage.cached += Number(result.usage.cached) || 0;
      usage.reasoning += Number(result.usage.reasoning) || 0;
    }
    const pending = result?.calls || [];
    if (!pending.length) {
      input.push({
        role: "user",
        content: "Appelle commit avec la réponse, l'action et la mémoire. N'écris pas de texte libre.",
      });
      continue;
    }
    for (const call of pending) {
      calls += 1;
      const output = belt.execute(call.name, call.arguments || {});
      trace.push({ name: call.name, arguments: call.arguments || {}, output });
      const callId = call.callId || `${call.name}-${calls}`;
      input.push({
        type: "function_call",
        id: callId,
        name: call.name,
        arguments: JSON.stringify(call.arguments || {}),
        call_id: callId,
      });
      input.push({
        type: "function_call_output",
        name: call.name,
        call_id: callId,
        output: JSON.stringify(output),
      });
      if (call.name === "commit" && output.accepted) {
        return {
          ok: true,
          reply: output.reply,
          action: output.action,
          memory: output.memory,
          slots: belt.slotsOffered(),
          hold: belt.hold(),
          crm: belt.crm(),
          commercial: belt.commercial(),
          recovery: belt.recovery(),
          confirmation: belt.confirmation(),
          health,
          trace,
          model: model || "scripted",
          ms: Date.now() - started,
          usage: measured ? usage : null,
          via: "v2",
        };
      }
    }
  }
  return {
    ok: false,
    error: "no_commit",
    memory: belt.memory(),
    slots: belt.slotsOffered(),
    crm: belt.crm(),
    commercial: belt.commercial(),
    recovery: belt.recovery(),
    confirmation: belt.confirmation(),
    trace,
    health,
    model: model || "",
    ms: Date.now() - started,
    usage: measured ? usage : null,
    via: "v2",
  };
}

module.exports = {
  decideTurn,
};
