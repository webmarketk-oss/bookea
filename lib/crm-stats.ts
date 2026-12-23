import { isInactiveLeadStatus, normalizeLeadStatus } from "@/lib/lead-statuses";
import type {
  Lead,
  LeadActivity,
  LeadAppointmentOutcome,
  LeadStatus,
} from "@/types/lead";

export type CrmQuickFilter =
  | "Tous"
  | "Aujourd'hui"
  | "Hier"
  | "7 derniers jours"
  | "Ce mois"
  | "RDV aujourd'hui"
  | "RDV hier"
  | "RDV 7 jours"
  | "RDV ce mois"
  | "Acompte reçu aujourd'hui";

export const rdvBookedStatusList: LeadStatus[] = [
  "RDV pris",
  "RDV confirmé",
  "Acompte envoyé",
  "Acompte reçu",
  "Acompte en attente",
];

const rdvBookedStatuses = new Set<LeadStatus>(rdvBookedStatusList);

export function isRdvBookedStatus(status?: string | null) {
  return rdvBookedStatuses.has(normalizeLeadStatus(status));
}

export function todayIso() {
  return toLocalIsoDate(new Date());
}

export function monthStartIso(date = todayIso()) {
  return `${date.slice(0, 7)}-01`;
}

/** 1er du mois, deux mois en arrière : le mois en cours et les deux précédents. */
export function threeMonthStartIso(date = todayIso()) {
  const [year, month] = date.split("-").map(Number);
  const start = new Date(year, month - 1 - 2, 1);
  const startMonth = String(start.getMonth() + 1).padStart(2, "0");
  return `${start.getFullYear()}-${startMonth}-01`;
}

export function monthEndIso(date = todayIso()) {
  const [year, month] = date.split("-").map(Number);
  return toLocalIsoDate(new Date(year, month, 0));
}

export function addDaysIso(date: string, days: number) {
  const [year, month, day] = date.split("-").map(Number);
  return toLocalIsoDate(new Date(year, month - 1, day + days));
}

export function toLocalIsoDate(value: string | Date) {
  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) {
    return String(value).slice(0, 10);
  }

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function toDateOnlyIso(value?: string | Date | null) {
  if (!value) {
    return undefined;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : toLocalIsoDate(value);
  }

  const trimmed = value.trim();

  if (!trimmed) {
    return undefined;
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }

  const prefix = trimmed.slice(0, 10);

  if (/^\d{4}-\d{2}-\d{2}$/.test(prefix) && (trimmed[10] === "T" || trimmed[10] === " ")) {
    return toLocalIsoDate(trimmed);
  }

  const localized = toLocalIsoDate(trimmed);
  return /^\d{4}-\d{2}-\d{2}$/.test(localized) ? localized : undefined;
}

export function reminderDayOffset(date?: string | null, today = todayIso()) {
  const reminderDate = toDateOnlyIso(date);

  if (!reminderDate) {
    return null;
  }

  const [reminderYear, reminderMonth, reminderDay] = reminderDate.split("-").map(Number);
  const [todayYear, todayMonth, todayDay] = today.split("-").map(Number);
  const reminderUtc = Date.UTC(reminderYear, reminderMonth - 1, reminderDay);
  const todayUtc = Date.UTC(todayYear, todayMonth - 1, todayDay);

  return Math.round((reminderUtc - todayUtc) / 86_400_000);
}

export function isReminderDueOn(date?: string | null, today = todayIso()) {
  const offset = reminderDayOffset(date, today);
  return offset !== null && offset <= 0;
}

export function isOpenReminderDue(
  lead: Pick<Lead, "reminderDate">,
  today = todayIso(),
) {
  // Un rappel dû reste visible dans la colonne Relance et le filtre À relancer.
  // Un changement de statut ce jour-là ne le cache plus : la date est retirée seulement
  // quand l’équipe enregistre un nouveau statut et que la relance était déjà due.
  return isReminderDueOn(lead.reminderDate, today);
}

/** Relance due ou en retard, hors statuts clos : elle doit remonter en tête de liste. */
export function isDueFollowUpLead(
  lead: Pick<Lead, "reminderDate" | "status">,
  today = todayIso(),
) {
  return isOpenReminderDue(lead, today) && !isInactiveLeadStatus(lead.status);
}

export function compareDueFollowUp(
  left: Pick<Lead, "reminderDate" | "status">,
  right: Pick<Lead, "reminderDate" | "status">,
  today = todayIso(),
) {
  const leftDue = isDueFollowUpLead(left, today);
  const rightDue = isDueFollowUpLead(right, today);
  if (leftDue !== rightDue) {
    return leftDue ? -1 : 1;
  }
  if (leftDue && rightDue) {
    return String(toDateOnlyIso(left.reminderDate) || "").localeCompare(
      String(toDateOnlyIso(right.reminderDate) || ""),
    );
  }
  return 0;
}

export function reminderDateAfterStatusChange(
  previousReminder?: string | null,
  nextReminder?: string | null,
  today = todayIso(),
) {
  const previous = toDateOnlyIso(previousReminder);
  const next = toDateOnlyIso(nextReminder);

  if (next && next !== previous) {
    return next;
  }

  if (isReminderDueOn(previous, today)) {
    return undefined;
  }

  return previous;
}

export function formatReminderDayLabel(date?: string | null, today = todayIso()) {
  const offset = reminderDayOffset(date, today);

  if (offset === null) {
    return null;
  }

  if (offset <= 0) {
    return "J";
  }

  return `J+${offset}`;
}

export function isLeadCreatedToday(lead: Lead) {
  return isLeadCreatedOn(lead, todayIso());
}

export function isLeadCreatedOn(lead: Lead, date: string) {
  if (
    date === todayIso() &&
    lead.createdAt.toLowerCase().includes("aujourd")
  ) {
    return true;
  }

  if (
    date === addDaysIso(todayIso(), -1) &&
    lead.createdAt.toLowerCase().includes("hier")
  ) {
    return true;
  }

  return lead.createdDate === date;
}

export function isLeadCreatedBetween(
  lead: Lead,
  startDate: string,
  endDate: string,
) {
  if (lead.createdAt.toLowerCase().includes("aujourd")) {
    return isDateInRange(todayIso(), startDate, endDate);
  }

  if (lead.createdAt.toLowerCase().includes("hier")) {
    return isDateInRange(addDaysIso(todayIso(), -1), startDate, endDate);
  }

  return isDateInRange(lead.createdDate, startDate, endDate);
}

export function isLeadCreatedSince(lead: Lead, startDate: string) {
  return isLeadCreatedBetween(lead, startDate, todayIso());
}

const outcomeByLeadStatus: Partial<Record<LeadStatus, LeadAppointmentOutcome>> = {
  Devis: "Devis",
  Vendu: "Vendu",
  "Client converti": "Vendu",
  "No show": "PVPP",
  Annulation: "Annulation",
};

function activityOutcome(activity: LeadActivity) {
  if (activity.type === "comment") {
    return undefined;
  }
  const arrowMatch = activity.text.trim().match(/→\s*([^.\n]+)/);
  if (!arrowMatch) {
    return undefined;
  }
  return outcomeByLeadStatus[normalizeLeadStatus(arrowMatch[1].trim())];
}

function leadFallbackDate(lead: Lead) {
  return (
    toDateOnlyIso(lead.lastActivityAt) ||
    toDateOnlyIso(lead.updatedDate) ||
    lead.createdDate ||
    null
  );
}

export function getLeadRdvTakenDates(lead: Lead) {
  const dates = new Set(
    lead.activityLog
      .filter(isRdvTakenActivity)
      .map((activity) => activityDateToIso(activity))
      .filter((date): date is string => Boolean(date)),
  );

  for (const appointment of lead.appointments ?? []) {
    if (appointment.bookedOn) {
      dates.add(appointment.bookedOn);
    }
  }

  if (dates.size === 0) {
    const outcomeDates = lead.activityLog
      .filter((activity) => Boolean(activityOutcome(activity)))
      .map((activity) => activityDateToIso(activity))
      .filter((date): date is string => Boolean(date))
      .sort();
    if (outcomeDates[0]) {
      dates.add(outcomeDates[0]);
    } else if (outcomeByLeadStatus[normalizeLeadStatus(lead.status)]) {
      const fallback = leadFallbackDate(lead);
      if (fallback) {
        dates.add(fallback);
      }
    } else if (rdvBookedStatuses.has(normalizeLeadStatus(lead.status))) {
      const fallback = lead.createdDate || leadFallbackDate(lead);
      if (fallback) {
        dates.add(fallback);
      }
    }
  }

  return Array.from(dates).sort();
}

export function getLeadOutcomes(lead: Lead) {
  const outcomes: Array<{ outcome: LeadAppointmentOutcome; date: string }> = [];
  const fromAgenda = new Set<LeadAppointmentOutcome>();

  for (const appointment of lead.appointments ?? []) {
    if (appointment.outcome && appointment.date) {
      outcomes.push({ outcome: appointment.outcome, date: appointment.date });
      fromAgenda.add(appointment.outcome);
    }
  }

  const fromLog = new Set<LeadAppointmentOutcome>();
  for (const activity of lead.activityLog) {
    const outcome = activityOutcome(activity);
    const date = activityDateToIso(activity);
    if (outcome && date && !fromAgenda.has(outcome)) {
      outcomes.push({ outcome, date });
      fromLog.add(outcome);
    }
  }

  const current = outcomeByLeadStatus[normalizeLeadStatus(lead.status)];
  if (current && !fromAgenda.has(current) && !fromLog.has(current)) {
    const fallback = leadFallbackDate(lead);
    if (fallback) {
      outcomes.push({ outcome: current, date: fallback });
    }
  }

  return outcomes;
}

export function leadHasOutcomeBetween(
  lead: Lead,
  outcomes: LeadAppointmentOutcome[],
  isInPeriod: (date: string) => boolean,
) {
  return getLeadOutcomes(lead).some(
    (item) => outcomes.includes(item.outcome) && isInPeriod(item.date),
  );
}

export function isLeadRdvTakenOn(lead: Lead, date: string) {
  return getLeadRdvTakenDates(lead).includes(date);
}

function statusChangeTarget(text: string) {
  const arrowMatch = text.match(/→\s*([^.\n]+)/);
  return arrowMatch ? normalizeLeadStatus(arrowMatch[1].trim()) : undefined;
}

function statusChangeSource(text: string) {
  const sourceMatch = text.match(/(?:Statut changé\s*:\s*)?([^→\n]+?)\s*→/);
  return sourceMatch ? normalizeLeadStatus(sourceMatch[1].trim()) : undefined;
}

function activityInstant(activity: LeadActivity) {
  const time = Date.parse(activity.occurredAt || "");
  return Number.isNaN(time) ? 0 : time;
}

/**
 * Statut à réafficher après suppression d’une ligne d’historique.
 * null : la colonne ne change pas (ancien passage, ou un statut plus récent existe).
 * Le retour ne doit pas créer une nouvelle ligne, sinon les KPI recompteraient.
 */
export function statusAfterDeletedStatus(
  currentStatus: string | null | undefined,
  activities: LeadActivity[],
  removedId: string,
): LeadStatus | null {
  const current = normalizeLeadStatus(currentStatus);
  const removed = activities.find((activity) => activity.id === removedId);
  if (!removed || removed.type !== "status") {
    return null;
  }
  const removedTarget = statusChangeTarget(removed.text);
  if (!removedTarget || removedTarget !== current) {
    return null;
  }
  const removedAt = activityInstant(removed);
  const newer = activities.some(
    (activity) =>
      activity.id !== removedId &&
      activity.type === "status" &&
      activityInstant(activity) > removedAt,
  );
  if (newer) {
    return null;
  }
  const previous = activities
    .filter((activity) => activity.id !== removedId && activity.type === "status")
    .sort((left, right) => activityInstant(right) - activityInstant(left))[0];
  if (previous) {
    const target = statusChangeTarget(previous.text);
    if (target) {
      return target;
    }
  }
  return statusChangeSource(removed.text) || "Nouveau";
}

function isAcompteReceivedActivity(activity: LeadActivity) {
  if (activity.type === "comment") {
    return false;
  }

  const text = activity.text.trim();
  const target = statusChangeTarget(text);
  // Ne compter que le passage VERS « Acompte reçu », pas une sortie
  // (ex. « Acompte reçu → Vendu ») qui contient encore le libellé.
  if (target) {
    return target === "Acompte reçu";
  }

  const status = normalizeLeadStatus(text);
  if (status === "Acompte reçu") {
    return true;
  }

  return /acompte\s+(re[cç]u|valid[eé])/i.test(text);
}

export function isLeadAcompteReceivedOn(lead: Lead, date: string) {
  const fromLog = lead.activityLog.some(
    (activity) =>
      isAcompteReceivedActivity(activity) && activityDateToIso(activity) === date,
  );
  if (fromLog) {
    return true;
  }

  return (
    normalizeLeadStatus(lead.status) === "Acompte reçu" &&
    lead.createdDate === date
  );
}

export function isLeadRdvTakenBetween(
  lead: Lead,
  startDate: string,
  endDate: string,
) {
  return getLeadRdvTakenDates(lead).some((takenDate) =>
    isDateInRange(takenDate, startDate, endDate),
  );
}

export function matchesCrmQuickFilter(lead: Lead, filter: CrmQuickFilter) {
  if (filter === "Tous") {
    return true;
  }

  const today = todayIso();
  const yesterday = addDaysIso(today, -1);
  const last7Start = addDaysIso(today, -6);

  if (filter === "Aujourd'hui") {
    return isLeadCreatedOn(lead, today);
  }

  if (filter === "Hier") {
    return isLeadCreatedOn(lead, yesterday);
  }

  if (filter === "7 derniers jours") {
    return isLeadCreatedBetween(lead, last7Start, today);
  }

  if (filter === "Ce mois") {
    return isLeadCreatedSince(lead, monthStartIso(today));
  }

  if (filter === "Acompte reçu aujourd'hui") {
    return isLeadAcompteReceivedOn(lead, today);
  }

  if (filter === "RDV aujourd'hui") {
    return isLeadRdvTakenOn(lead, today);
  }

  if (filter === "RDV hier") {
    return isLeadRdvTakenOn(lead, yesterday);
  }

  if (filter === "RDV ce mois") {
    return isLeadRdvTakenBetween(lead, monthStartIso(today), monthEndIso(today));
  }

  return isLeadRdvTakenBetween(lead, last7Start, today);
}

function isRdvTakenActivity(activity: LeadActivity) {
  if (activity.type === "comment") {
    return false;
  }

  const text = activity.text.trim();
  const target = statusChangeTarget(text);

  if (target) {
    if (!rdvBookedStatuses.has(target)) {
      return false;
    }

    // Un passage entre statuts déjà « RDV / acompte » (ex. Acompte envoyé →
    // Acompte reçu) n’est pas une nouvelle prise de RDV.
    const source = statusChangeSource(text);
    if (source && rdvBookedStatuses.has(source)) {
      return false;
    }

    return true;
  }

  if (rdvBookedStatuses.has(normalizeLeadStatus(text))) {
    return true;
  }

  return /réservation publique confirmée|rdv posé dans l'agenda/i.test(text);
}

function activityDateToIso(activity: LeadActivity) {
  if (activity.occurredAt) {
    return toLocalIsoDate(activity.occurredAt);
  }

  const label = activity.date.toLowerCase();

  if (label.includes("aujourd")) {
    return todayIso();
  }

  if (label.includes("hier")) {
    return addDaysIso(todayIso(), -1);
  }

  const withYear = activity.date.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (withYear) {
    const [, day, month, year] = withYear;
    return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }

  const shortDate = activity.date.match(/(\d{1,2})\/(\d{1,2})/);
  if (!shortDate) {
    return null;
  }

  const [, day, month] = shortDate;
  return `${new Date().getFullYear()}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function isDateInRange(date: string, startDate: string, endDate: string) {
  return date >= startDate && date <= endDate;
}
