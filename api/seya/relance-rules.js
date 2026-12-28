/**
 * Règles de date des relances, séparées du cron.
 * Le tableau de bord les applique quand il enregistre un fil, pour que l'index
 * reste complet. Le cron les réapplique encore au moment de l'envoi.
 * Ce fichier ne charge pas le cron : le cron installe un client Postgres
 * que le navigateur ne peut pas embarquer.
 */
const { conversationHasStaffBooking } = require("./booking-close");
const {
  closesAfterOffer,
  isCentrePause,
  isOutOfZone,
  isThreadComplaint,
  isWillCallBack,
  isWillComeBack,
  parseLaterIso,
  refusedInThread,
  threadIsPaused,
} = require("./conversation");
const { conversationOnRelanceHold, crmRecallDayFor } = require("./crm-sync");
const { clockHour } = require("../../lib/center-timezone");
const { activeLeadPause } = require("./lead-pause");
const { isNearDuplicate } = require("./price");

const MIN_RELANCE_GAP_HOURS = 12;
const RELANCE_QUIET_START_HOUR = 20;
const RELANCE_QUIET_END_HOUR = 7;
const DEFAULT_RELANCE_DAYS = [1, 5, 14];
const HEALTH_REVIEWED_NOTE = /^Vérification santé faite\. Seya peut reprendre la conversation\.$/;

function lastSeyaAt(conversation) {
  const last = [...(conversation.messages || [])]
    .reverse()
    .find((item) => item.author === "seya");
  return last?.at || conversation.updatedAt || null;
}

function lastLeadAt(conversation) {
  const last = [...(conversation.messages || [])]
    .reverse()
    .find((item) => item.author === "lead");
  return last?.at || null;
}

function shouldSkipRelance(conversation, extras = {}) {
  const status = String(conversation?.status || "");
  if (conversation?.v2Memory?.stopped === true || conversation?.stopped === true) {
    return true;
  }
  const pause = activeLeadPause(conversation);
  if (pause) {
    const pauseText = String(pause.text || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    const thinkingOnly =
      /reflech|penser/.test(pauseText) &&
      !/reviens vers|reviendrai|recontacterai|rappellerai|tiens au courant|tiendrai au courant/.test(pauseText);
    if (!thinkingOnly) {
      return true;
    }
  }
  if (conversation?.teamHandoff?.status === "failed") {
    return true;
  }
  if (conversationOnRelanceHold(conversation, extras.crmHold)) {
    return true;
  }
  const messages = conversation?.messages || [];
  const lastHuman = [...messages]
    .reverse()
    .find(
      (item) =>
        item.author === "lead" ||
        (item.author === "centre" && !HEALTH_REVIEWED_NOTE.test(String(item.text || ""))),
    );
  if (lastHuman?.author === "centre") {
    return true;
  }
  if (threadIsPaused(conversation) || isCentrePause(lastHuman?.text || "")) {
    return true;
  }
  const lastLeadIndex = messages.lastIndexOf(lastHuman);
  if (
    lastHuman?.author === "lead" &&
    (closesAfterOffer(lastHuman.text || "", { messages: messages.slice(0, lastLeadIndex) }) ||
      isWillComeBack(lastHuman.text || "") ||
      isWillCallBack(lastHuman.text || "") ||
      isOutOfZone(lastHuman.text || "") ||
      isThreadComplaint(lastHuman.text || ""))
  ) {
    return true;
  }
  const leadTexts = messages.filter((item) => item.author === "lead");
  if (refusedInThread(conversation) || leadTexts.some((item) => isOutOfZone(item.text || ""))) {
    return true;
  }
  if (
    conversation?.bookingState?.pendingQuestion === "callback" ||
    conversation?.teamNotes?.handedOffAt ||
    conversation?.teamHandoff?.status === "sent"
  ) {
    return true;
  }
  const seyaTexts = (conversation?.messages || [])
    .filter((item) => item.author === "seya")
    .map((item) => String(item.text || ""));
  if (
    seyaTexts.length >= 2 &&
    isNearDuplicate(seyaTexts[seyaTexts.length - 1], seyaTexts[seyaTexts.length - 2])
  ) {
    return true;
  }
  if (conversationHasStaffBooking(conversation)) {
    return true;
  }
  if (conversation?.bookingState?.pendingQuestion === "no_slots") {
    const pause = activeLeadPause(conversation);
    const pauseText = String(pause?.text || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    const thinkingOnly =
      pause &&
      /reflech|penser/.test(pauseText) &&
      !/reviens vers|reviendrai|recontacterai|rappellerai|tiens au courant|tiendrai au courant/.test(pauseText);
    if (!thinkingOnly) {
      return true;
    }
  }
  return (
    conversation?.healthReview?.status === "awaiting_human_health_review" ||
    /rdv pris|rdv confirm|terminé|termine|ferm[eé]|pas int[eé]ress|hors[- ]?zone|reviendra vers nous|intraitable|contre[- ]?indication|recontacter|revue santé/i.test(
      status,
    )
  );
}

function firstSeyaAt(conversation) {
  const first = (conversation?.messages || []).find((item) => item.author === "seya");
  return first?.at || conversation?.updatedAt || null;
}

function hoursSince(iso, now = new Date()) {
  if (!iso) {
    return 9999;
  }
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) {
    return 9999;
  }
  return (now.getTime() - then) / 3600000;
}

function relanceAfterDays(extras = {}) {
  const rows = Array.isArray(extras.relances) ? extras.relances : [];
  return [0, 1, 2].map((index) => {
    const day = Math.floor(Number(rows[index]?.afterDays));
    return Number.isFinite(day) && day > 0 ? Math.min(365, day) : DEFAULT_RELANCE_DAYS[index];
  });
}

function parisHour(now = new Date()) {
  return clockHour(now, "Europe/Paris");
}

function isRelanceQuietHours(now = new Date(), timeZone = "") {
  const hour = clockHour(now, timeZone || "Europe/Paris");
  return hour >= RELANCE_QUIET_START_HOUR || hour < RELANCE_QUIET_END_HOUR;
}

function roundAfterRecall(conversation, now, recallStart, days) {
  const lastRelance = Date.parse(conversation.lastRelanceAt || "");
  const sentAfter =
    Number.isFinite(lastRelance) && lastRelance >= recallStart
      ? Number(conversation.relanceCount || 0)
      : 0;
  const sinceRecall = (now.getTime() - recallStart) / 86400000;
  const due = days.filter((day) => sinceRecall >= day).length;
  return due === sentAfter + 1 ? due : 0;
}

function laterHoldStart(conversation) {
  const lastLead = [...(conversation?.messages || [])]
    .reverse()
    .find((item) => item.author === "lead");
  if (!lastLead?.text) {
    return NaN;
  }
  const spoken = Date.parse(lastLead.at || "");
  const base = Number.isFinite(spoken) ? new Date(spoken) : new Date();
  const iso = parseLaterIso(lastLead.text, base);
  return iso ? Date.parse(`${iso}T00:00:00Z`) : NaN;
}

function pickRelanceRound(conversation, now = new Date(), extras = {}) {
  if (isRelanceQuietHours(now, extras.timeZone) || shouldSkipRelance(conversation, extras)) {
    return 0;
  }

  const lastLead = lastLeadAt(conversation);
  const lastRelance = conversation.lastRelanceAt;
  const repliedAfterRelance =
    lastLead && lastRelance && new Date(lastLead).getTime() > new Date(lastRelance).getTime();
  const already = repliedAfterRelance ? 0 : Number(conversation.relanceCount || 0);
  const origin = lastLead || firstSeyaAt(conversation) || lastSeyaAt(conversation);
  const idleDays = hoursSince(origin, now) / 24;
  const sinceRelance = hoursSince(lastRelance, now);
  const days = relanceAfterDays(extras);

  if (!repliedAfterRelance && lastRelance && sinceRelance < MIN_RELANCE_GAP_HOURS) {
    return 0;
  }

  const recall = crmRecallDayFor(conversation, extras.crmHold);
  const recallStart = recall ? Date.parse(`${recall}T00:00:00Z`) : NaN;
  const laterStart = laterHoldStart(conversation);
  const holdStart = Number.isFinite(recallStart) ? recallStart : laterStart;
  if (Number.isFinite(holdStart) && !(lastLead && Date.parse(lastLead) >= holdStart)) {
    return roundAfterRecall(conversation, now, holdStart, days);
  }

  if (already >= 3) {
    return 0;
  }

  // J+1, J+15, J+30 : le message est celui du palier atteint, pas le premier
  // message dès que J+1 est dépassé. Un palier manqué ne décale pas les suivants.
  let due = 0;
  for (let index = 0; index < days.length; index += 1) {
    if (idleDays < days[index]) {
      break;
    }
    due = index + 1;
  }
  return due > already ? due : 0;
}

module.exports = {
  firstSeyaAt,
  hoursSince,
  isRelanceQuietHours,
  lastLeadAt,
  lastSeyaAt,
  parisHour,
  pickRelanceRound,
  relanceAfterDays,
  shouldSkipRelance,
};
