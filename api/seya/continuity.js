/**
 * Continuité des conversations Seya.
 * Une anomalie technique reste visible. Un arrêt légitime est nommé à part.
 * Aucune lecture hors du centre demandé.
 */
const { isCenterDiscussionStatus } = require("./booking-close");
const { crmHoldUnreadable } = require("./crm-sync");
const { isSeyaOff } = require("./store");
const { pickRelanceRound, isRelanceQuietHours } = require("./relance-rules");
const { refusedInThread } = require("./conversation");

const RESUME_MAX_ATTEMPTS = 3;
const RESUME_GRACE_MS = 2 * 60 * 1000;
const RESUME_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const INSPECT_LIMIT = 2000;
const ADMIN_LIST_LIMIT = 40;

function lastSpoken(conversation) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index];
    if (String(item?.text || "").trim()) {
      return item;
    }
  }
  return null;
}

function lastLead(conversation) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.author === "lead" && String(messages[index].text || "").trim()) {
      return messages[index];
    }
  }
  return null;
}

function lastSeya(conversation) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.author === "seya" && String(messages[index].text || "").trim()) {
      return messages[index];
    }
  }
  return null;
}

function phoneTail(conversation) {
  const digits = String(conversation?.phone || "").replace(/\D/g, "");
  return digits ? digits.slice(-4) : "";
}

function resumeAttempts(conversation) {
  return Math.max(0, Math.floor(Number(conversation?.continuityResume?.attempts) || 0));
}

function legitimateStop(conversation, extras = {}) {
  if (extras.seyaOff) {
    return { reason: "seya_off", label: "Seya désactivée pour ce centre." };
  }
  if (isCenterDiscussionStatus(conversation?.crmStatus) || isCenterDiscussionStatus(extras.crmStatus)) {
    return { reason: "human_handoff", label: "Discussion avec le centre : l’équipe a pris la main." };
  }
  if (conversation?.v2Memory?.stopped === true || conversation?.stopped === true || refusedInThread(conversation)) {
    return { reason: "refused", label: "La personne a demandé l’arrêt des messages." };
  }
  const last = lastSpoken(conversation);
  if (last?.author === "centre") {
    return { reason: "human_handoff", label: "Le dernier message vient de l’équipe." };
  }
  if (conversation?.healthReview?.status === "awaiting_human_health_review") {
    return { reason: "health_review", label: "Revue santé en attente de l’équipe." };
  }
  if (conversation?.quotaBlocked === true) {
    return { reason: "quota", label: "Plafond de conversations atteint. Le message est conservé, sans réponse automatique." };
  }
  return null;
}

function technicalCause(conversation) {
  const error = String(conversation?.sendError || conversation?.relanceError || "").trim();
  if (conversation?.sendError === "needs_correction") {
    return { reason: "whatsapp_restriction", label: "WhatsApp a refusé l’envoi. Une correction humaine est nécessaire." };
  }
  if (/n’a pas pu répondre|generate|openai|timeout|délai/i.test(error)) {
    return { reason: "openai_or_timeout", label: error };
  }
  if (/n’a pas pu envoyer|whatsapp|meta|template/i.test(error)) {
    return { reason: "whatsapp_send", label: error };
  }
  if (error) {
    return { reason: "technical", label: error };
  }
  const seya = lastSeya(conversation);
  if (seya && (seya.delivery === "failed" || seya.delivery === "undelivered")) {
    return { reason: "whatsapp_delivery", label: "Le fournisseur n’a pas confirmé la livraison." };
  }
  return null;
}

function unansweredInbound(conversation, now) {
  const last = lastSpoken(conversation);
  if (!last || last.author !== "lead") {
    return false;
  }
  const at = Date.parse(last.at || conversation?.updatedAt || "");
  if (Number.isFinite(at) && now.getTime() - at < RESUME_GRACE_MS) {
    return false;
  }
  return true;
}

function inspectConversation(conversation, extras = {}) {
  const now = extras.now instanceof Date ? extras.now : new Date();
  const stop = legitimateStop(conversation, extras);
  const cause = technicalCause(conversation);
  const unanswered = unansweredInbound(conversation, now);
  const attempts = resumeAttempts(conversation);
  const lead = lastLead(conversation);
  const age = Date.parse(lead?.at || conversation?.updatedAt || "");
  const tooOld = Number.isFinite(age) && now.getTime() - age > RESUME_MAX_AGE_MS;

  if ((cause || unanswered) && stop) {
    return {
      kind: "legitimate",
      reason: stop.reason,
      cause: stop.label,
      resume: false,
      human: false,
      attempts,
      phoneTail: phoneTail(conversation),
      leadId: conversation?.leadId || "",
      at: lead?.at || conversation?.updatedAt || "",
    };
  }

  if (cause || unanswered) {
    const human = attempts >= RESUME_MAX_ATTEMPTS || tooOld || conversation?.sendError === "needs_correction";
    return {
      kind: unanswered ? "unanswered" : "blocked",
      reason: cause?.reason || "unanswered",
      cause: cause?.label || "Message reçu, resté sans réponse de Seya.",
      resume: !human,
      human,
      attempts,
      phoneTail: phoneTail(conversation),
      leadId: conversation?.leadId || "",
      at: lead?.at || conversation?.updatedAt || "",
    };
  }

  if (extras.relanceDue && extras.relanceFailed) {
    return {
      kind: "relance_failed",
      reason: "relance_failed",
      cause: String(conversation?.relanceError || "Relance due, envoi non confirmé."),
      resume: false,
      human: true,
      attempts,
      phoneTail: phoneTail(conversation),
      leadId: conversation?.leadId || "",
    };
  }

  if (extras.relanceDue) {
    const quiet = extras.quietHours === true;
    return {
      kind: quiet ? "legitimate" : "relance_due",
      reason: quiet ? "quiet_hours" : "relance_due",
      cause: quiet
        ? "Relance due, retenue pendant les heures calmes."
        : "Relance due, pas encore envoyée.",
      resume: false,
      human: !quiet,
      attempts,
      phoneTail: phoneTail(conversation),
      leadId: conversation?.leadId || "",
    };
  }

  if (extras.relanceFailed) {
    return {
      kind: "relance_failed",
      reason: "relance_failed",
      cause: String(conversation?.relanceError || "Relance en échec."),
      resume: false,
      human: true,
      attempts,
      phoneTail: phoneTail(conversation),
      leadId: conversation?.leadId || "",
    };
  }

  return null;
}

function publicIssue(issue) {
  return {
    kind: issue.kind,
    reason: issue.reason,
    cause: issue.cause,
    resume: Boolean(issue.resume),
    human: Boolean(issue.human),
    attempts: issue.attempts || 0,
    phoneTail: issue.phoneTail || "",
    leadId: issue.leadId || "",
    at: issue.at || "",
  };
}

function inspectCenter({ conversations, seya, settings, centerName, crmHold, now = new Date(), timeZone = "Europe/Paris" } = {}) {
  const seyaOff = isSeyaOff(seya, centerName, settings);
  const quietHours = isRelanceQuietHours(now, timeZone);
  const rows = [];
  if (crmHoldUnreadable(crmHold)) {
    rows.push({
      kind: "blocked",
      reason: "crm_unreadable",
      cause: "Les statuts CRM n’ont pas pu être lus. Les relances de ce centre sont retenues.",
      resume: false,
      human: true,
      attempts: 0,
      phoneTail: "",
      leadId: "",
      at: now.toISOString(),
    });
  }
  for (const conversation of (conversations || []).slice(0, INSPECT_LIMIT)) {
    const round = seyaOff
      ? 0
      : pickRelanceRound(conversation, now, {
          crmHold,
          relances: seya?.relances,
          timeZone,
        });
    const issue = inspectConversation(conversation, {
      now,
      seyaOff,
      crmHold,
      crmStatus: conversation?.crmStatus,
      quietHours,
      relanceDue: round > 0,
      relanceFailed: Boolean(conversation?.relanceError),
    });
    if (issue) {
      rows.push(issue);
    }
  }
  const listed = rows.map(publicIssue);
  return {
    unanswered: listed.filter((item) => item.kind === "unanswered").slice(0, ADMIN_LIST_LIMIT),
    relanceDue: listed.filter((item) => item.kind === "relance_due").slice(0, ADMIN_LIST_LIMIT),
    relanceFailed: listed.filter((item) => item.kind === "relance_failed").slice(0, ADMIN_LIST_LIMIT),
    blocked: listed.filter((item) => item.kind === "blocked").slice(0, ADMIN_LIST_LIMIT),
    legitimate: listed.filter((item) => item.kind === "legitimate").slice(0, ADMIN_LIST_LIMIT),
    resume: listed.filter((item) => item.resume).slice(0, ADMIN_LIST_LIMIT),
    human: listed.filter((item) => item.human).slice(0, ADMIN_LIST_LIMIT),
    counts: {
      unanswered: listed.filter((item) => item.kind === "unanswered").length,
      relanceDue: listed.filter((item) => item.kind === "relance_due").length,
      relanceFailed: listed.filter((item) => item.kind === "relance_failed").length,
      blocked: listed.filter((item) => item.kind === "blocked").length,
      legitimate: listed.filter((item) => item.kind === "legitimate").length,
      resume: listed.filter((item) => item.resume).length,
      human: listed.filter((item) => item.human).length,
    },
  };
}

function resumeCandidate(conversation, now = new Date(), extras = {}) {
  const issue = inspectConversation(conversation, { now, ...extras });
  if (!issue?.resume) {
    return null;
  }
  const lead = lastLead(conversation);
  if (!lead) {
    return null;
  }
  const ids = Array.isArray(conversation.lastInboundIds)
    ? conversation.lastInboundIds.map((item) => String(item || "")).filter(Boolean)
    : [];
  const messageId = ids.length ? ids[ids.length - 1] : "";
  const phone = String(conversation?.phone || "").trim();
  if (!phone) {
    return null;
  }
  return {
    phone,
    text: String(lead.text || "").trim(),
    messageId,
    messageIds: messageId ? [messageId] : [],
    resume: true,
    key: `${phone.replace(/\D/g, "").slice(-9)}|${messageId}|${String(lead.text || "").trim()}`,
  };
}

module.exports = {
  ADMIN_LIST_LIMIT,
  INSPECT_LIMIT,
  RESUME_GRACE_MS,
  RESUME_MAX_AGE_MS,
  RESUME_MAX_ATTEMPTS,
  inspectCenter,
  inspectConversation,
  legitimateStop,
  resumeCandidate,
  resumeAttempts,
};
