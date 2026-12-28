const { canSeyaSetCrmStatus } = require("./crm-sync");
const { asksForCallback, isShortYes } = require("./conversation");

const ADVANCED_CRM = /rdv pris|rdv confirm|devis|vendu|client converti|acompte|creation de compte/i;
const CALLBACK_CRM_STATUS = "À relancer";

function plain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function offeredCallback(previous) {
  const raw = String(previous || "");
  if ((raw.match(/\?/g) || []).length > 1) {
    return false;
  }
  return /rappel|rappelle|rappeler|vous appeler|vous contacter|par telephone|etre rappelee?/.test(plain(previous));
}

function asksDirectCallback(text) {
  const value = plain(text);
  if (!value) {
    return false;
  }
  if (asksForCallback(text)) {
    return true;
  }
  return /vous pouvez m'appeler|faites[- ]moi rappeler|je prefere en parler par telephone|une experte peut me contacter|je veux bien etre rappelee?|pouvez[- ]vous me rappeler/.test(
    value,
  );
}

function isPoliteOnly(text) {
  const value = plain(text);
  if (!value) {
    return false;
  }
  if (/\boui\b|\bouais\b|rappel|appeler|contacter/.test(value)) {
    return false;
  }
  return /^(ok|okay|okey|parfait|super|top|nickel|merci( beaucoup)?|je vous remercie|c'est gentil)([ .!]|$)/.test(value)
    || /^(ok|okay|parfait|super) (merci( beaucoup)?|a vous)([ .!]|$)/.test(value);
}

function acceptsCallbackOffer(text) {
  const value = plain(text);
  if (!value || isPoliteOnly(text)) {
    return false;
  }
  if (isShortYes(text) && !/^(ok|okay|okey|parfait|super|top|nickel)\b/.test(value)) {
    return true;
  }
  return /^(oui merci|avec plaisir|d'accord|je veux bien|dac|volontiers|bien sur)([ .!]|$)/.test(value)
    || /^(oui|d'accord).{0,40}(rappel|rappeler|appelez|contacter)/.test(value);
}

function callbackAccepted(text, previousSeya) {
  if (asksDirectCallback(text)) {
    return true;
  }
  return offeredCallback(previousSeya) && acceptsCallbackOffer(text);
}

function alreadyRecorded(conversation) {
  return Boolean(
    conversation?.teamNotes?.handedOffAt &&
      conversation?.bookingState?.pendingQuestion === "callback",
  );
}

function callbackReply(conversation, recorded, { collectAvailability = false } = {}) {
  if (!recorded) {
    return "Je n'ai pas encore pu enregistrer votre demande de rappel. Je réessaie tout de suite auprès de l'équipe.";
  }
  const availability = String(conversation?.qualification?.availability || "").trim()
    || ((conversation?.teamNotes?.preferences || []).length ? "connue" : "");
  if (collectAvailability && !availability) {
    return "Parfait. Je transmets votre demande à notre équipe. Quelles sont vos disponibilités pour ce rappel ?";
  }
  const first = String(conversation?.firstName || "").trim();
  const variants = [
    "Parfait. Je transmets votre demande à notre équipe. Une experte du centre prendra prochainement contact avec vous afin d'échanger sur vos besoins et de convenir d'un rendez-vous. Belle journée à vous !",
    "Très bien. Une experte du centre prendra contact avec vous prochainement pour faire le point ensemble et convenir d'un rendez-vous.",
    first
      ? `C'est noté ${first}. L'équipe du centre vous rappellera pour reprendre votre demande et convenir d'un rendez-vous.`
      : "C'est noté. L'équipe du centre vous rappellera pour reprendre votre demande et convenir d'un rendez-vous.",
  ];
  const index = Math.abs(String(conversation?.phone || conversation?.id || "0").length) % variants.length;
  return variants[index];
}

function refusesRecordedCallback(reply) {
  return /ne peux pas encore vous confirmer|ne peux pas confirmer le rappel|pas encore confirmer/.test(plain(reply));
}

function conversationSummary(conversation) {
  return (conversation?.messages || [])
    .slice(-8)
    .map((item) => {
      const who = item?.author === "lead" ? "Prospect" : item?.author === "centre" ? "Équipe" : "Seya";
      return `${who} : ${String(item?.text || "").trim()}`;
    })
    .filter((line) => line.length > 8)
    .join("\n")
    .slice(0, 1200);
}

function callbackSummary(conversation, centerName) {
  const facts = conversation?.prospectFacts || {};
  const memory = conversation?.v2Memory || {};
  const lines = [
    "Résumé prospect — rappel demandé",
    `Centre : ${String(centerName || "").trim() || "non précisé"}`,
    facts.goal ? `Objectif : ${facts.goal}` : "",
    facts.zone ? `Zone : ${facts.zone}` : "",
    facts.tried ? `Déjà essayé : ${facts.tried}` : "",
    (memory.objections || []).length ? `Objections : ${memory.objections.join(", ")}` : "",
    (memory.hesitations || []).length ? `Hésitations : ${memory.hesitations.join(", ")}` : "",
    conversationSummary(conversation),
  ].filter(Boolean);
  return lines.join("\n").slice(0, 2000);
}

function recordCallbackRequest(conversation, { text, previousSeya, now = new Date() } = {}) {
  if (!callbackAccepted(text, previousSeya) && !alreadyRecorded(conversation)) {
    return { conversation, recorded: false, duplicate: false };
  }
  if (alreadyRecorded(conversation)) {
    return { conversation, recorded: true, duplicate: true };
  }
  const at = now.toISOString();
  const next = {
    ...conversation,
    status: "À recontacter",
    bookingState: {
      ...(conversation?.bookingState || {}),
      pendingQuestion: "callback",
      lastOfferedSlots: [],
    },
    teamNotes: {
      ...(conversation?.teamNotes || {}),
      handedOffAt: at,
      need:
        conversation?.teamNotes?.need ||
        conversation?.qualification?.need ||
        conversation?.treatment ||
        conversation?.prospectFacts?.goal ||
        "",
      tried: conversation?.teamNotes?.tried || conversation?.prospectFacts?.tried || "",
    },
    prospectCrm: ADVANCED_CRM.test(String(conversation?.crmStatus || ""))
      ? conversation.prospectCrm || null
      : CALLBACK_CRM_STATUS,
    updatedAt: at,
  };
  return { conversation: next, recorded: true, duplicate: false };
}

async function persistCallbackRecord({ supabase, centerId, leadId, conversation, summary, now = new Date() }) {
  if (!supabase?.from || !centerId || !leadId) {
    return { saved: false, crm: false, eventId: "" };
  }
  let eventId = String(conversation?.callbackEventId || conversation?.prospectFacts?.callbackEventId || "");
  if (!eventId) {
    const inserted = await supabase
      .from("lead_events")
      .insert({
        center_id: centerId,
        lead_id: leadId,
        event_type: "seya_handoff",
        from_value: "",
        to_value: "callback",
        note: summary,
      })
      .select("id")
      .maybeSingle();
    if (inserted?.error || !inserted?.data?.id) {
      return { saved: false, crm: false, eventId: "" };
    }
    eventId = inserted.data.id;
  }
  const { data: lead } = await supabase
    .from("leads")
    .select("id,status,recall_date,latest_comment")
    .eq("id", leadId)
    .eq("center_id", centerId)
    .maybeSingle();
  const currentComment = String(lead?.latest_comment || "").trim();
  if (summary && currentComment !== summary && !currentComment.includes(summary)) {
    const nextComment = currentComment ? `${currentComment}\n${summary}`.slice(0, 2000) : summary;
    await supabase.from("leads").update({ latest_comment: nextComment }).eq("id", leadId).eq("center_id", centerId);
  }
  let crm = false;
  const current = String(lead?.status || "");
  if (lead && !ADVANCED_CRM.test(current) && canSeyaSetCrmStatus(lead, { status: CALLBACK_CRM_STATUS })) {
    const at = now.toISOString();
    const { error } = await supabase
      .from("leads")
      .update({
        status: CALLBACK_CRM_STATUS,
        next_action: CALLBACK_CRM_STATUS,
        last_activity_at: at,
        updated_at: at,
      })
      .eq("id", leadId)
      .eq("center_id", centerId);
    if (!error) {
      crm = true;
      await supabase.from("lead_events").insert({
        center_id: centerId,
        lead_id: leadId,
        event_type: "status",
        from_value: current,
        to_value: CALLBACK_CRM_STATUS,
        note: "Seya : rappel demandé.",
      });
    }
  } else if (ADVANCED_CRM.test(current)) {
    crm = true;
  }
  return { saved: true, crm, eventId };
}

module.exports = {
  CALLBACK_CRM_STATUS,
  acceptsCallbackOffer,
  alreadyRecorded,
  asksDirectCallback,
  callbackAccepted,
  callbackReply,
  callbackSummary,
  conversationSummary,
  offeredCallback,
  persistCallbackRecord,
  recordCallbackRequest,
  refusesRecordedCallback,
};
