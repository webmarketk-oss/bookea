/**
 * Dates de réveil d'une conversation. Elles appellent les mêmes règles que le cron
 * (pickRelanceRound, shouldSkipRelance, heures calmes). Elles ne décident pas d'envoyer :
 * le cron relit la conversation et applique encore ces règles au moment de l'envoi.
 */
const { conversationStartedAt } = require("../billing/_renewal");
const { quietEndIso } = require("./quiet-hours");

function relanceRules() {
  return require("./relance-rules");
}

function messageList(conversation) {
  return Array.isArray(conversation?.messages) ? conversation.messages : [];
}

function listViewOf(conversation) {
  const data = conversation && typeof conversation === "object" ? conversation : {};
  const messages = messageList(data);
  const last = messages.length ? messages[messages.length - 1] : null;
  let lastOutgoing = null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const author = messages[index]?.author;
    if (author === "seya" || author === "centre") {
      lastOutgoing = messages[index];
      break;
    }
  }
  const preview = [];
  if (last) {
    preview.push(last);
  }
  if (lastOutgoing && lastOutgoing !== last) {
    preview.push(lastOutgoing);
  }
  const view = { ...data, messageCount: messages.length, messages: preview };
  return view;
}

function correctionPause(conversation, now) {
  if (conversation?.sendError === "needs_correction") {
    return "stop";
  }
  const hold = Date.parse(conversation?.correctionHoldUntil || "");
  if (Number.isFinite(hold) && hold > now.getTime()) {
    return new Date(hold).toISOString();
  }
  return null;
}

function nextWelcomeDueAt(conversation, now = new Date(), extras = {}) {
  const pause = correctionPause(conversation, now);
  if (pause === "stop") {
    return null;
  }
  if (pause) {
    return pause;
  }
  if (extras && extras.welcomeEnabled === false) {
    return null;
  }
  if (!conversation || conversation.status !== "À envoyer" || !conversation.welcomeSendAt) {
    return null;
  }
  const at = Date.parse(conversation.welcomeSendAt);
  if (!Number.isFinite(at)) {
    return null;
  }
  if (messageList(conversation).some((item) => item.author === "lead")) {
    return now.toISOString();
  }
  return new Date(at).toISOString();
}

function originMs(conversation) {
  const { firstSeyaAt, lastLeadAt, lastSeyaAt } = relanceRules();
  const origin = lastLeadAt(conversation) || firstSeyaAt(conversation) || lastSeyaAt(conversation);
  const ms = Date.parse(origin || "");
  return Number.isFinite(ms) ? ms : null;
}

function recallWakeMs(conversation, extras) {
  try {
    const { crmRecallDayFor } = require("./crm-sync");
    const day = crmRecallDayFor(conversation, extras?.crmHold);
    const ms = Date.parse(day ? `${day}T00:00:00Z` : "");
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

function nextRelanceDueAt(conversation, now = new Date(), extras = {}) {
  const pause = correctionPause(conversation, now);
  if (pause === "stop") {
    return null;
  }
  if (pause) {
    return pause;
  }
  const rules = relanceRules();
  if (extras && extras.relanceEnabled === false) {
    return null;
  }
  if (rules.shouldSkipRelance(conversation, extras)) {
    const recall = recallWakeMs(conversation, extras);
    if (recall && recall > now.getTime()) {
      return new Date(recall).toISOString();
    }
    return null;
  }
  const times = new Set([now.getTime()]);
  const origin = originMs(conversation);
  if (origin != null) {
    for (const day of rules.relanceAfterDays(extras)) {
      times.add(origin + day * 86400000);
    }
  }
  const lastRelance = Date.parse(conversation?.lastRelanceAt || "");
  if (Number.isFinite(lastRelance)) {
    times.add(lastRelance + 12 * 3600000);
  }
  const recall = recallWakeMs(conversation, extras);
  if (recall) {
    times.add(recall);
  }
  const ordered = [...times].filter((time) => Number.isFinite(time)).sort((left, right) => left - right);
  for (const time of ordered) {
    let check = new Date(Math.max(time, now.getTime()));
    if (rules.isRelanceQuietHours(check, extras.timeZone)) {
      check = new Date(quietEndIso(check, extras.timeZone));
    }
    if (rules.pickRelanceRound(conversation, check, extras) > 0) {
      return check.toISOString();
    }
  }
  return null;
}

function startedAtIso(conversation) {
  const ms = conversationStartedAt(conversation);
  return ms == null ? null : new Date(ms).toISOString();
}

function automationWakeAt(conversation) {
  const times = [];
  const singles = [conversation?.confirmationReminder?.dueAt, conversation?.recoveryReminder?.dueAt];
  const lists = [conversation?.confirmationJobs, conversation?.recoveryJobs];
  for (const value of singles) {
    times.push(Date.parse(value || ""));
  }
  for (const list of lists) {
    for (const item of Array.isArray(list) ? list : []) {
      times.push(Date.parse(item?.dueAt || ""));
    }
  }
  const ready = times.filter((value) => Number.isFinite(value));
  if (!ready.length) {
    return null;
  }
  return new Date(Math.min(...ready)).toISOString();
}

function earliestIso(left, right) {
  const a = Date.parse(left || "");
  const b = Date.parse(right || "");
  if (!Number.isFinite(a)) {
    return Number.isFinite(b) ? right : null;
  }
  if (!Number.isFinite(b)) {
    return left;
  }
  return a <= b ? left : right;
}

function scheduleColumns(conversation, now = new Date(), extras = {}) {
  return {
    welcome_due_at: nextWelcomeDueAt(conversation, now, extras),
    relance_due_at: earliestIso(nextRelanceDueAt(conversation, now, extras), automationWakeAt(conversation)),
    started_at: startedAtIso(conversation),
    list_view: listViewOf(conversation),
    schedule_checked_at: now.toISOString(),
  };
}

function isDueRow(row, now = new Date(), allowedCenterIds) {
  if (!row?.center_id) {
    return false;
  }
  if (allowedCenterIds && !allowedCenterIds.has(String(row.center_id))) {
    return false;
  }
  const nowMs = now.getTime();
  const claimed = Date.parse(row.claimed_until || "");
  if (Number.isFinite(claimed) && claimed > nowMs) {
    return false;
  }
  const welcome = Date.parse(row.welcome_due_at || "");
  const relance = Date.parse(row.relance_due_at || "");
  return (
    (Number.isFinite(welcome) && welcome <= nowMs) ||
    (Number.isFinite(relance) && relance <= nowMs)
  );
}

function selectDue(rows, now = new Date(), allowedCenterIds) {
  const allowed = allowedCenterIds ? new Set([...allowedCenterIds].map((id) => String(id))) : null;
  return (rows || []).filter((row) => isDueRow(row, now, allowed));
}

module.exports = {
  automationWakeAt,
  isDueRow,
  listViewOf,
  nextRelanceDueAt,
  nextWelcomeDueAt,
  quietEndIso,
  scheduleColumns,
  selectDue,
  startedAtIso,
};
