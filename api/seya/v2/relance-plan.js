const { conversationOnRelanceHold } = require("../crm-sync");
const { fillRelanceTemplate, relanceTextFitsMission } = require("../mission");
const { isRelanceQuietHours } = require("../relance");
const { knownSummary } = require("./memory");

function planRelance({ policy, memory, conversation, now, round }) {
  const current = memory || {};
  if (current.stopped) {
    return { send: false, reason: "stopped" };
  }
  if (!policy?.relanceEnabled) {
    return { send: false, reason: "disabled" };
  }
  if (conversationOnRelanceHold(conversation, null)) {
    return { send: false, reason: "crm_hold" };
  }
  const index = Math.max(1, Math.min(3, Number(round) || Number(conversation?.relanceCount || 0) + 1));
  if (index > 3 || Number(conversation?.relanceCount || 0) >= 3) {
    return { send: false, reason: "max_rounds" };
  }
  const clock = now instanceof Date ? now : new Date();
  if (isRelanceQuietHours(clock, "Europe/Paris")) {
    return { send: false, reason: "quiet_hours", round: index };
  }
  const row = policy.relances[index - 1] || { afterDays: [1, 5, 14][index - 1], message: "" };
  const imposed = String(row.message || "").trim();
  if (imposed && relanceTextFitsMission(policy?.mission, imposed)) {
    return {
      send: true,
      round: index,
      afterDays: row.afterDays,
      source: "center_text",
      text: fillRelanceTemplate(imposed, {
        prenom: conversation?.firstName || "",
        centre: policy.centerName,
        offre: conversation?.offer || "",
      }),
    };
  }
  return {
    send: true,
    round: index,
    afterDays: row.afterDays,
    source: "context",
    context: knownSummary(current),
  };
}

function contextualRelanceText(plan, memory) {
  if (!plan?.send || plan.source !== "context") {
    return plan?.text || "";
  }
  const open = (memory?.objections || []).concat(memory?.hesitations || []);
  const care = (memory?.cares || [])[0] || "votre demande";
  const pending = open.length ? ` Vous aviez mentionné : ${open.join(", ")}.` : "";
  return `Bonjour, je reviens vers vous au sujet de ${care}.${pending} Dites-moi si vous souhaitez que l'on poursuive.`.replace(/\s+/g, " ").trim();
}

module.exports = {
  contextualRelanceText,
  planRelance,
};
