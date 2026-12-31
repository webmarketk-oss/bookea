const { createToolbelt } = require("./tools");
const { spokenSlots } = require("../catalog-booking");
const { instructionsFor, promptCacheKey, turnInput } = require("./prompt");
const { rememberConversation } = require("./remember");
const { classifyHealthMessage } = require("../health");
const { asksPriceTurn, completePriceReply, leadContext, offerForConversation, selectPriceLines } = require("./price-talk");
const { isLeadRefusal } = require("../conversation");
const { isStop } = require("./confirmation");

function stoppedReply(text, memory) {
  if (memory?.stopped === true || isStop(text) || isLeadRefusal(text)) {
    return "Bien compris, nous ne vous recontacterons pas.";
  }
  return "";
}

function recoveredReply({ policy, text, history, offer, facts, memory }) {
  const closed = stoppedReply(text, memory);
  if (closed) {
    return closed;
  }
  if (classifyHealthMessage(text).personal) {
    return "Je transmets votre situation à l'équipe du centre. Une experte vous recontactera sur ce point.";
  }
  const plan = selectPriceLines({ policy, offer, text, context: leadContext(history), history });
  const priced = (plan.lines || []).filter((line) => /\d|offert|gratuit/i.test(line));
  if ((asksPriceTurn(policy, text, leadContext(history)) || /offre|formule/.test(String(text || "").toLowerCase())) && priced.length) {
    return completePriceReply("", plan);
  }
  if (priced.length && (facts?.prices || []).length) {
    return completePriceReply("", { ...plan, lines: priced });
  }
  return "Je reste avec vous. Dites-moi ce que vous souhaitez savoir, je vous réponds avec les informations du centre.";
}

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
  const turnOffer = offerForConversation(policy, offer || "", text, Array.isArray(fullHistory) && fullHistory.length ? fullHistory : history) || offer || "";
  belt.setOffer(turnOffer);
  const health = belt.noteHealth(text);
  const preparedFacts = belt.execute("read_facts", { offer: turnOffer });
  const preparedCrm = belt.crm() || {};
  const tools = belt.definitions();
  const asked = turnInput({ policy, memory: seeded, text, history, offer: turnOffer, quote, crm, previousSlots: offeredBefore });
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
    { name: "read_facts", arguments: { offer: turnOffer }, output: preparedFacts },
    { name: "sync_crm", arguments: { status: "" }, output: preparedCrm },
  ];
  const started = Date.now();
  let calls = 0;
  const usage = { calls: 0, input: 0, output: 0, cached: 0, reasoning: 0 };
  let measured = false;
  for (let round = 0; round < 6; round += 1) {
    let result = null;
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        result = await complete({
          model,
          instructions: instructionsFor(policy),
          promptCacheKey: promptCacheKey(),
          input,
          tools,
        });
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!result) {
      const reply = recoveredReply({
        policy,
        text,
        history,
        offer: turnOffer,
        facts: preparedFacts,
        memory: seeded,
      });
      return {
        ok: true,
        reply,
        action: stoppedReply(text, seeded) ? "stop" : "reply",
        memory: belt.memory(),
        slots: spokenSlots(reply, belt.slotsOffered(), offeredBefore),
        hold: belt.hold(),
        crm: belt.crm(),
        commercial: belt.commercial(),
        recovery: belt.recovery(),
        confirmation: belt.confirmation(),
        health,
        trace,
        model: model || "",
        ms: Date.now() - started,
        usage: measured ? usage : null,
        via: "v2",
        recovered: true,
        error: lastError ? String(lastError.message || lastError) : "no_response",
      };
    }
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
          slots: spokenSlots(output.reply, belt.slotsOffered(), offeredBefore),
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
  const closed = stoppedReply(text, seeded);
  const recovered = recoveredReply({
    policy,
    text,
    history,
    offer: turnOffer,
    facts: preparedFacts,
    memory: seeded,
  });
  return {
    ok: true,
    reply: recovered,
    action: closed ? "stop" : "reply",
    recovered: true,
    error: "no_commit",
    memory: belt.memory(),
    slots: spokenSlots(recovered, belt.slotsOffered(), offeredBefore),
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
