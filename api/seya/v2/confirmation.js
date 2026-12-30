/**
 * Confirmation de présence, centre par centre.
 * Le cron réveille seulement les conversations déjà datées. Il ne relit pas le planning.
 * La date et l'heure d'un modèle se lisent sur la ligne d'agenda au moment de l'envoi.
 * Un rendez-vous sans réponse reste en place, sauf autorisation explicite du centre.
 * Seule une prestation cochée par son identifiant peut recevoir cette confirmation.
 * Le SMS habituel continue. Seul un accusé WhatsApp déjà envoyé pour la même étape est ignoré.
 */
const { wallTimeToUtcIso } = require("../../../lib/center-timezone");
const { cleanServiceId, serviceAllowed } = require("./automation-services");

const PRESETS = { "72h": 72, "48h": 48, "24h": 24 };
const QUIET_START = 7 * 60;
const QUIET_END = 20 * 60;

function plain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function clampInt(value, min, max, fallback) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, number));
}

function clock(value, fallback) {
  const match = String(value || "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    return fallback;
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    return fallback;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function clockMinutes(value, fallback) {
  const match = String(value || "").match(/^(\d{2}):(\d{2})$/);
  if (!match) {
    return fallback;
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

function normalizeConfirmation(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const delayPreset = Object.prototype.hasOwnProperty.call(PRESETS, source.delayPreset) || source.delayPreset === "custom"
    ? source.delayPreset
    : "48h";
  const customHours = clampInt(source.delayHours, 1, 168, 48);
  const allowedStart = clock(source.allowedStart, "08:00");
  const allowedEnd = clock(source.allowedEnd, "20:00");
  const start = clockMinutes(allowedStart, 8 * 60);
  const end = clockMinutes(allowedEnd, 20 * 60);
  return {
    enabled: source.enabled === true,
    delayPreset,
    delayHours: delayPreset === "custom" ? customHours : PRESETS[delayPreset],
    secondReminder: source.secondReminder === true,
    allowedStart: end > start ? allowedStart : "08:00",
    allowedEnd: end > start ? allowedEnd : "20:00",
    template: String(source.template || "").trim().slice(0, 80),
    instructions: String(source.instructions || "").trim().slice(0, 2000),
    allowReschedule: source.allowReschedule === true,
    allowCancel: source.allowCancel === true,
    cancelIfUnanswered: source.cancelIfUnanswered === true,
    notifyCancelEmail: source.notifyCancelEmail === true || (source.notifyCancelEmail !== false && source.allowCancel === true),
    notifyMoveEmail: source.notifyMoveEmail === true || (source.notifyMoveEmail !== false && source.allowReschedule === true),
  };
}

function localParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timeZone || "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const read = (type) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
  };
}

function windowOf(rules) {
  const start = Math.max(clockMinutes(rules.allowedStart, 8 * 60), QUIET_START);
  let end = Math.min(clockMinutes(rules.allowedEnd, 20 * 60), QUIET_END);
  if (end <= start) {
    end = Math.min(QUIET_END, start + 60);
  }
  return { start, end };
}

function snapToAllowed(date, rules, timeZone) {
  const zone = timeZone || "Europe/Paris";
  const local = localParts(date, zone);
  const { start, end } = windowOf(rules);
  const nowMin = local.hour * 60 + local.minute;
  if (nowMin >= start && nowMin < end) {
    return date.toISOString();
  }
  let year = local.year;
  let month = local.month;
  let day = local.day;
  if (nowMin >= end) {
    const next = new Date(Date.UTC(year, month - 1, day));
    next.setUTCDate(next.getUTCDate() + 1);
    year = next.getUTCFullYear();
    month = next.getUTCMonth() + 1;
    day = next.getUTCDate();
  }
  const hour = Math.floor(start / 60);
  const minute = start % 60;
  const wall = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`;
  return wallTimeToUtcIso(wall, zone) || date.toISOString();
}

function insideAllowed(date, rules, timeZone) {
  const snapped = Date.parse(snapToAllowed(date, rules, timeZone));
  return Number.isFinite(snapped) && Math.abs(snapped - date.getTime()) < 60 * 1000;
}

function appointmentInstant(appointment, timeZone) {
  if (!appointment) {
    return NaN;
  }
  const at = Date.parse(appointment.at || "");
  if (Number.isFinite(at)) {
    return at;
  }
  if (appointment.date && appointment.time) {
    const iso = wallTimeToUtcIso(
      `${appointment.date}T${String(appointment.time).slice(0, 5)}:00`,
      timeZone || "Europe/Paris",
    );
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : NaN;
  }
  return NaN;
}

function confirmationDueAt(appointmentAt, rules, timeZone) {
  const start = typeof appointmentAt === "number" ? appointmentAt : Date.parse(appointmentAt || "");
  if (!Number.isFinite(start)) {
    return "";
  }
  const normalized = normalizeConfirmation(rules);
  const raw = new Date(start - normalized.delayHours * 60 * 60 * 1000);
  const snapped = snapToAllowed(raw, normalized, timeZone);
  if (Date.parse(snapped) >= start) {
    return "";
  }
  return snapped;
}

function secondReminderDueAt(appointmentAt, rules, timeZone) {
  const normalized = normalizeConfirmation(rules);
  if (!normalized.secondReminder) {
    return "";
  }
  const start = typeof appointmentAt === "number" ? appointmentAt : Date.parse(appointmentAt || "");
  const first = Date.parse(confirmationDueAt(start, normalized, timeZone) || "");
  if (!Number.isFinite(start) || !Number.isFinite(first)) {
    return "";
  }
  const target = Math.min(start - 2 * 60 * 60 * 1000, Math.max(first + 60 * 60 * 1000, start - 24 * 60 * 60 * 1000));
  const snapped = snapToAllowed(new Date(target), normalized, timeZone);
  const due = Date.parse(snapped);
  if (!Number.isFinite(due) || due <= first || due >= start) {
    return "";
  }
  return snapped;
}

function normalizeAppointment(raw, timeZone) {
  const source = raw && typeof raw === "object" ? raw : null;
  if (!source) {
    return null;
  }
  const date = String(source.date || "").slice(0, 10);
  const time = String(source.time || "").slice(0, 5);
  const at = String(source.at || source.start || "").trim();
  const instant = appointmentInstant({ at, date, time }, timeZone);
  if (!Number.isFinite(instant) && !(date && time)) {
    return null;
  }
  const when = Number.isFinite(instant) ? new Date(instant) : null;
  const local = when ? localParts(when, timeZone) : null;
  return {
    id: String(source.id || source.appointmentId || "").trim() || `${date}|${time}`,
    at: when ? when.toISOString() : at,
    date: date || (local ? `${local.year}-${String(local.month).padStart(2, "0")}-${String(local.day).padStart(2, "0")}` : ""),
    time: time || (local ? `${String(local.hour).padStart(2, "0")}:${String(local.minute).padStart(2, "0")}` : ""),
    origin: String(source.origin || "crm").trim() || "crm",
    status: String(source.status || "scheduled").trim() || "scheduled",
    serviceId: cleanServiceId(source.serviceId || source.service_id),
    recorded: false,
  };
}

function isStop(text) {
  return /ne m.ecrivez plus|ne plus m.ecrire|ne me contactez plus|ne m.envoyez plus|arretez|stop\b|plus de messages|plus rien/.test(plain(text));
}

function wantsConfirm(text) {
  return /confirme ma presence|je confirme(?! que)\b|je serai la|je serais la|oui je viens|je viendrai|c'est bon pour moi/.test(plain(text));
}

function wantsMove(text) {
  return /deplacer mon rendez|decaler mon rendez|changer (mon rendez|l'heure|le creneau)|autre creneau|reporter mon rendez/.test(plain(text));
}

function wantsCancel(text) {
  return /annuler mon rendez|annule le rendez|annuler le rendez|je ne pourrai pas venir|je ne peux plus venir/.test(plain(text));
}

function alreadyConfirmed(appointment) {
  return /confirm/.test(plain(appointment?.status));
}

function alreadyClosed(appointment) {
  return /annul|honor|termine|no show|absent/.test(plain(appointment?.status));
}

function lastLeadMs(history, now, text) {
  let latest = 0;
  for (const item of Array.isArray(history) ? history : []) {
    if (item?.author === "lead" && item.at) {
      const time = Date.parse(item.at);
      if (Number.isFinite(time)) {
        latest = Math.max(latest, time);
      }
    }
  }
  if (String(text || "").trim() && now) {
    latest = Math.max(latest, now.getTime());
  }
  return latest;
}

function realSlots(slots) {
  return (Array.isArray(slots) ? slots : [])
    .filter((slot) => slot && String(slot.label || slot.date || "").trim() && String(slot.date || "").trim() && String(slot.time || "").trim())
    .slice(0, 3)
    .map((slot) => ({
      id: String(slot.id || `${slot.date}|${slot.time}`),
      label: String(slot.label || `${slot.date} ${slot.time}`),
      date: String(slot.date).slice(0, 10),
      time: String(slot.time).slice(0, 5),
    }));
}

function approvedTemplate(name) {
  return /^[a-z0-9_]{1,80}$/i.test(String(name || ""));
}

function dedupeKey(appointmentId, step) {
  return `confirmation:${appointmentId}:${step}`;
}

function noticeCovers(notices, receipts, appointmentId, step, hours) {
  const key = dedupeKey(appointmentId, step);
  if ((Array.isArray(receipts) ? receipts : []).some((item) => item === key || item?.dedupeKey === key || item?.key === key)) {
    return true;
  }
  return (Array.isArray(notices) ? notices : []).some((item) => {
    if (!item || String(item.appointmentId || "") !== String(appointmentId || "")) {
      return false;
    }
    if (String(item.channel || "") !== "whatsapp") {
      return false;
    }
    if (item.dedupeKey === key || String(item.step || "") === step) {
      return true;
    }
    const kind = String(item.kind || item.template || "");
    if (step === "second" && (kind === "reminder_24h" || kind === "rappel-24h")) {
      return true;
    }
    if (step === "first" && hours <= 24 && (kind === "reminder_24h" || kind === "rappel-24h")) {
      return true;
    }
    if (step === "first" && hours > 24 && hours <= 48 && (kind === "reminder_48h" || kind === "rappel-48h")) {
      return true;
    }
    return false;
  });
}

function planBase(rules, appointment) {
  return {
    enabled: rules.enabled === true,
    planned: false,
    sent: false,
    wrote: false,
    recorded: false,
    cancelled: false,
    moved: false,
    confirmed: false,
    reason: "",
    crmStatus: "",
    agendaStatus: "",
    appointment,
    dueAt: "",
    secondDueAt: "",
    dedupeKey: "",
    channel: "",
    template: "",
    step: "",
    replyHint: "",
  };
}

function decideConfirmation(input = {}) {
  const raw = input.confirmation && typeof input.confirmation === "object" ? input.confirmation : {};
  const rules = normalizeConfirmation(raw);
  const granted = input.granted === true || raw.granted === true;
  const active = rules.enabled === true && granted === true;
  const now = input.now instanceof Date ? input.now : new Date(input.now || Date.now());
  const zone = input.timeZone || "Europe/Paris";
  const appointment = normalizeAppointment(input.appointment, zone);
  const text = String(input.text || "");
  const history = Array.isArray(input.history) ? input.history : [];
  const base = planBase(rules, appointment);
  const stopped = isStop(text) || history.some((item) => isStop(item?.text));
  if (stopped) {
    return { ...base, reason: "stop", replyHint: "C'est noté. Je n'enverrai plus de message." };
  }
  if (input.unanswered === true) {
    if (
      active &&
      rules.cancelIfUnanswered === true &&
      appointment &&
      !alreadyClosed(appointment) &&
      !alreadyConfirmed(appointment) &&
      serviceAllowed(input.automationServices, "confirmation", appointment.serviceId)
    ) {
      return {
        ...base,
        reason: "annulation_autorisee",
        cancelled: true,
        agendaStatus: "cancelled",
        appointment: appointment ? { ...appointment, status: "cancelled", recorded: false } : appointment,
        replyHint: "",
      };
    }
    return { ...base, reason: "silence", cancelled: false, replyHint: "" };
  }
  if (!active) {
    return { ...base, reason: "desactive", replyHint: "La confirmation des rendez-vous est coupée pour ce centre." };
  }
  if (!appointment) {
    return { ...base, reason: "sans_rendez_vous", replyHint: "Je ne vois pas de rendez-vous à confirmer dans cette conversation." };
  }
  if (!serviceAllowed(input.automationServices, "confirmation", appointment.serviceId)) {
    return {
      ...base,
      reason: "prestation_non_eligible",
      replyHint: "Cette prestation n'est pas autorisée pour la confirmation WhatsApp. Aucun message ne part.",
    };
  }
  if (alreadyClosed(appointment)) {
    return { ...base, reason: "ferme", replyHint: "Ce rendez-vous est déjà clos." };
  }
  if (wantsConfirm(text)) {
    if (alreadyConfirmed(appointment)) {
      return { ...base, reason: "deja_confirme", confirmed: true, crmStatus: "RDV confirmé", agendaStatus: "confirmed", replyHint: "Votre venue est déjà notée." };
    }
    return {
      ...base,
      reason: "confirme",
      confirmed: true,
      crmStatus: "RDV confirmé",
      agendaStatus: "confirmed",
      appointment: { ...appointment, status: "confirmed", recorded: false },
      replyHint: rules.instructions
        ? `C'est noté, je transmets votre venue au centre. ${rules.instructions}`
        : "C'est noté, je transmets votre venue au centre.",
    };
  }
  if (wantsCancel(text)) {
    if (!rules.allowCancel) {
      return { ...base, reason: "annulation_refusee", replyHint: "L'équipe du centre s'occupe de l'annulation. Le rendez-vous reste en place." };
    }
    return {
      ...base,
      reason: "annulation",
      cancelled: true,
      agendaStatus: "cancelled",
      appointment: { ...appointment, status: "cancelled", recorded: false },
      replyHint: "C'est noté, je transmets la demande d'annulation au centre.",
    };
  }
  if (wantsMove(text)) {
    if (!rules.allowReschedule) {
      return { ...base, reason: "deplacement_refuse", replyHint: "L'équipe du centre s'occupe d'un changement d'horaire. Le rendez-vous reste en place." };
    }
    const slots = realSlots(input.slots);
    if (!slots.length) {
      return { ...base, reason: "aucun_creneau", replyHint: "Je n'ai pas de créneau réel à proposer pour déplacer ce rendez-vous." };
    }
    const chosen = slots.find((slot) => slot.id === String(input.slotId || "")) || slots[0];
    if (input.slotHeld !== true) {
      return { ...base, reason: "creneau_non_securise", replyHint: "Je vérifie d'abord qu'un créneau réel est libre." };
    }
    return {
      ...base,
      reason: "deplace",
      moved: true,
      confirmed: true,
      crmStatus: "RDV confirmé",
      agendaStatus: "moved",
      appointment: {
        ...appointment,
        date: chosen.date,
        time: chosen.time,
        at: wallTimeToUtcIso(`${chosen.date}T${chosen.time}:00`, zone) || appointment.at,
        status: "confirmed",
        recorded: false,
      },
      replyHint: "Je retiens le créneau proposé. Il n'est pas encore enregistré.",
    };
  }

  const step = input.step === "second" || (input.step !== "first" && Number(input.sentCount) > 0) ? "second" : "first";
  if (alreadyConfirmed(appointment) || input.confirmationState === "confirmed") {
    return { ...base, reason: "deja_confirme", step, confirmed: true, crmStatus: "RDV confirmé", agendaStatus: "confirmed" };
  }
  if (step === "second" && (!rules.secondReminder || Number(input.sentCount) < 1)) {
    return { ...base, reason: "second_refus", step };
  }
  const hours = step === "second" ? 24 : rules.delayHours;
  if (input.duplicate === true || noticeCovers(input.notices, input.receipts, appointment.id, step, hours)) {
    return { ...base, reason: "doublon", step, dedupeKey: dedupeKey(appointment.id, step) };
  }
  const start = appointmentInstant(appointment, zone);
  const dueAt = step === "second"
    ? secondReminderDueAt(start, rules, zone)
    : confirmationDueAt(start, rules, zone);
  if (!dueAt) {
    return { ...base, reason: "hors_delai", step };
  }
  if (Date.parse(dueAt) <= now.getTime() && !insideAllowed(now, rules, zone)) {
    return { ...base, reason: "hors_horaire", step, dueAt };
  }
  const lastLead = lastLeadMs(history, now, text);
  const dueMs = Date.parse(dueAt);
  const session = lastLead > 0 && dueMs >= lastLead && dueMs - lastLead < 24 * 60 * 60 * 1000;
  if (!session && !approvedTemplate(rules.template)) {
    return { ...base, reason: "template_requis", step, dueAt };
  }
  return {
    ...base,
    reason: "demande",
    planned: true,
    step,
    dueAt,
    secondDueAt: step === "first" ? secondReminderDueAt(start, rules, zone) : "",
    dedupeKey: dedupeKey(appointment.id, step),
    channel: session ? "session" : "template",
    template: session ? "" : rules.template,
    replyHint: rules.instructions || "La demande de confirmation est prête, dans les horaires du centre.",
  };
}

function selectConfirmationDue(rows, now = new Date(), allowedCenterIds) {
  const allowed = allowedCenterIds ? new Set([...allowedCenterIds].map((id) => String(id))) : null;
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  return (rows || []).filter((row) => {
    if (allowed && row?.center_id && !allowed.has(String(row.center_id))) {
      return false;
    }
    const claimed = Date.parse(row?.claimed_until || "");
    if (Number.isFinite(claimed) && claimed > nowMs) {
      return false;
    }
    const due = Date.parse(row?.confirmation_due_at || row?.confirmationDueAt || "");
    return Number.isFinite(due) && due <= nowMs;
  });
}

const MONTHS = [
  "janvier",
  "février",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "août",
  "septembre",
  "octobre",
  "novembre",
  "décembre",
];

function agendaClock(row) {
  if (!row || typeof row !== "object") {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(row, "appointment_date") || !Object.prototype.hasOwnProperty.call(row, "starts_at")) {
    return null;
  }
  const date = String(row.appointment_date || "").slice(0, 10);
  const time = String(row.starts_at || "").slice(0, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    return null;
  }
  return { date, time };
}

function formatAgendaDate(date) {
  const [year, month, day] = date.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

function formatAgendaTime(time) {
  const [hour, minute] = time.split(":");
  return minute === "00" ? `${Number(hour)}h` : `${Number(hour)}h${minute}`;
}

function confirmationTemplateVars(row, options = {}) {
  if (!options.allowClosed && /annul|cancel|no_show|noshow/i.test(String(row?.status || ""))) {
    return null;
  }
  const clock = agendaClock(row);
  if (!clock) {
    return null;
  }
  return {
    date: formatAgendaDate(clock.date),
    time: formatAgendaTime(clock.time),
    appointmentId: String(row.id || ""),
  };
}

function usesConfirmationAgenda(template, extras = {}) {
  const name = String(template?.name || "").trim().toLowerCase();
  const asked = String(extras.templateName || extras.confirmationTemplate || "").trim().toLowerCase();
  if (name === "confirmation_rdv") {
    return true;
  }
  const purpose = String(extras.purpose || "");
  if (purpose === "recovery" && !extras.appointmentId) {
    return false;
  }
  return (purpose === "confirmation" || purpose === "recovery") && Boolean(name) && (!asked || name === asked);
}

async function readAgendaAppointment(supabase, centerId, appointmentId) {
  const center = String(centerId || "").trim();
  const id = String(appointmentId || "").trim();
  if (!supabase || !center || !id) {
    return null;
  }
  const { data, error } = await supabase
    .from("appointments")
    .select("id,appointment_date,starts_at,status")
    .eq("id", id)
    .eq("center_id", center)
    .maybeSingle();
  if (error || !data) {
    return null;
  }
  return data;
}

async function confirmationVarsAtSend(extras = {}) {
  const row = await readAgendaAppointment(extras.supabase, extras.centerId, extras.appointmentId);
  const filled = confirmationTemplateVars(row, { allowClosed: extras.purpose === "recovery" });
  if (!filled) {
    return { ok: false, vars: null };
  }
  return { ok: true, vars: filled };
}

function nextConfirmationReminderAt(row, rules, timeZone = "Europe/Paris") {
  const clock = agendaClock(row);
  if (!clock || /annul|cancel/i.test(String(row?.status || ""))) {
    return "";
  }
  const start = Date.parse(wallTimeToUtcIso(`${clock.date}T${clock.time}:00`, timeZone || "Europe/Paris") || "");
  if (!Number.isFinite(start)) {
    return "";
  }
  return confirmationDueAt(start, rules, timeZone) || secondReminderDueAt(start, rules, timeZone);
}

function filterReminderList(list, appointmentId) {
  if (!Array.isArray(list)) {
    return undefined;
  }
  const id = String(appointmentId || "");
  const kept = list.filter((item) => !id || String(item?.appointmentId || item?.appointment_id || "") !== id);
  return kept.length ? kept : undefined;
}

function reminderMemory(memory, appointmentId, mode) {
  if (!memory || typeof memory !== "object") {
    return undefined;
  }
  const next = { ...memory };
  const notices = filterReminderList(memory.confirmationNotices, appointmentId);
  const receipts = filterReminderList(memory.confirmationReceipts, appointmentId);
  if (notices) {
    next.confirmationNotices = notices;
  } else {
    delete next.confirmationNotices;
  }
  if (receipts) {
    next.confirmationReceipts = receipts;
  } else {
    delete next.confirmationReceipts;
  }
  if (memory.confirmation && typeof memory.confirmation === "object") {
    next.confirmation = {
      ...memory.confirmation,
      sent: 0,
      state: "",
      confirmed: false,
      rescheduled: mode === "move" ? true : memory.confirmation.rescheduled === true,
    };
  }
  return next;
}

function rescheduleConfirmationReminder(conversation, row, rules, timeZone = "Europe/Paris") {
  const next = { ...(conversation || {}) };
  const id = String(row?.id || "");
  delete next.confirmationDueAt;
  delete next.confirmationReminder;
  const notices = filterReminderList(next.confirmationNotices, id);
  const receipts = filterReminderList(next.confirmationReceipts, id);
  if (notices) {
    next.confirmationNotices = notices;
  } else {
    delete next.confirmationNotices;
  }
  if (receipts) {
    next.confirmationReceipts = receipts;
  } else {
    delete next.confirmationReceipts;
  }
  const memory = reminderMemory(next.v2Memory, id, "move");
  if (memory) {
    next.v2Memory = memory;
  } else {
    delete next.v2Memory;
  }
  const due = id ? nextConfirmationReminderAt(row, rules, timeZone) : "";
  if (id && due) {
    next.confirmationDueAt = due;
    next.confirmationReminder = { appointmentId: id, dueAt: due };
  }
  return next;
}

function dropConfirmationReminder(conversation, appointmentId) {
  const next = { ...(conversation || {}) };
  const current = String(next.confirmationReminder?.appointmentId || "");
  const wanted = String(appointmentId || "");
  if (wanted && current && current !== wanted) {
    return next;
  }
  const id = wanted || current;
  delete next.confirmationDueAt;
  delete next.confirmationReminder;
  const notices = filterReminderList(next.confirmationNotices, id);
  const receipts = filterReminderList(next.confirmationReceipts, id);
  if (notices) {
    next.confirmationNotices = notices;
  } else {
    delete next.confirmationNotices;
  }
  if (receipts) {
    next.confirmationReceipts = receipts;
  } else {
    delete next.confirmationReceipts;
  }
  const memory = reminderMemory(next.v2Memory, id, "cancel");
  if (memory) {
    next.v2Memory = memory;
  } else {
    delete next.v2Memory;
  }
  return next;
}

function stampConfirmationDue(row, rules, timeZone) {
  const source = row && typeof row === "object" ? row : {};
  const appointmentAt = source.appointmentAt || source.appointment?.at || "";
  const dueAt = confirmationDueAt(appointmentAt, rules, timeZone);
  return { ...source, confirmationDueAt: dueAt, confirmation_due_at: dueAt };
}

function confirmationStatsFromConversations(conversations) {
  const stats = { requestsSent: 0, confirmed: 0, unconfirmed: 0, rescheduled: 0 };
  for (const conversation of conversations || []) {
    const log = conversation && typeof conversation === "object" ? conversation.confirmation : null;
    if (!log || typeof log !== "object") {
      continue;
    }
    const sent = Math.max(0, Math.floor(Number(log.sent) || 0));
    stats.requestsSent += sent;
    const confirmed = log.state === "confirmed" || log.confirmed === true;
    const moved = log.state === "rescheduled" || log.rescheduled === true;
    if (confirmed) {
      stats.confirmed += 1;
    }
    if (moved) {
      stats.rescheduled += 1;
    }
    if (sent > 0 && !confirmed && !moved && log.state !== "stopped") {
      stats.unconfirmed += 1;
    }
  }
  return stats;
}

module.exports = {
  confirmationDueAt,
  confirmationStatsFromConversations,
  confirmationTemplateVars,
  confirmationVarsAtSend,
  decideConfirmation,
  dropConfirmationReminder,
  isStop,
  wantsConfirm,
  normalizeConfirmation,
  readAgendaAppointment,
  rescheduleConfirmationReminder,
  secondReminderDueAt,
  selectConfirmationDue,
  stampConfirmationDue,
  usesConfirmationAgenda,
};
