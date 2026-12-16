const { createToolbelt } = require("./tools");
const { instructionsFor, turnInput } = require("./prompt");

async function decideTurn({
  policy,
  memory,
  text,
  history,
  offer,
  agenda,
  now,
  complete,
  model,
  holds,
  simulator,
}) {
  const belt = createToolbelt({ policy, memory, agenda, now, holds, simulator: simulator === true, text, history });
  belt.sync();
  belt.setOffer(offer || "");
  const health = belt.noteHealth(text);
  const tools = belt.definitions();
  const input = [
    {
      role: "user",
      content: turnInput({ policy, memory, text, history, offer }),
    },
  ];
  const trace = [];
  const started = Date.now();
  let calls = 0;
  for (let round = 0; round < 6; round += 1) {
    const result = await complete({
      model,
      instructions: instructionsFor(policy),
      input,
      tools,
    });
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
    via: "v2",
  };
}

module.exports = {
  decideTurn,
};
