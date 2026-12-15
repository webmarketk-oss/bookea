import { followUpLeadStatuses, inactiveLeadStatuses } from "@/lib/lead-statuses";
import {
  addDaysIso,
  monthEndIso,
  monthStartIso,
  rdvBookedStatusList,
  threeMonthStartIso,
} from "@/lib/crm-stats";

const statusGroups: Partial<Record<string, readonly string[]>> = {
  "À relancer": followUpLeadStatuses,
  "Acompte envoyé": ["Acompte envoyé", "Acompte en attente"],
  "RDV pris": rdvBookedStatusList,
  "Client converti": ["Client converti", "Vendu"],
  "Prospect perdu": [...inactiveLeadStatuses, "Annulation"],
};

export function leadMatchesStatusFilter(leadStatus: string, filter: string) {
  const group = statusGroups[filter];
  return group ? group.includes(leadStatus) : leadStatus === filter;
}

export function expandCrmStatuses(status: string, statuses: string[] = []) {
  const chosen = statuses.length ? statuses : status && status !== "Tous" ? [status] : [];
  if (!chosen.length) {
    return null;
  }
  return [...new Set(chosen.flatMap((item) => statusGroups[item] || [item]))];
}

type PilotFilters = {
  search?: string;
  sources?: string[];
  campaigns?: string[];
  commercials?: string[];
  updatedFrom?: string;
  updatedTo?: string;
};

/**
 * L'onglet Prospects, sans recherche ni filtre avancé, se pagine.
 * Imports, acomptes, KPI et filtres qui dépendent de l'historique restent
 * sur la lecture complète : les chiffres ne bougent pas.
 */
export function crmPilotNeedsFull(input: {
  tab: string;
  filters: PilotFilters;
  quickFilter?: string;
}) {
  if (input.tab !== "prospects") {
    return true;
  }
  if (input.quickFilter === "Acompte reçu aujourd'hui") {
    return true;
  }
  const filters = input.filters || {};
  return Boolean(
    String(filters.search || "").trim() ||
      filters.sources?.length ||
      filters.campaigns?.length ||
      filters.commercials?.length ||
      filters.updatedFrom ||
      filters.updatedTo,
  );
}

export function quickCreatedRange(filter: string, today: string) {
  if (filter === "Aujourd'hui") {
    return { from: today, to: today };
  }
  if (filter === "Hier") {
    const day = addDaysIso(today, -1);
    return { from: day, to: day };
  }
  if (filter === "7 derniers jours") {
    return { from: addDaysIso(today, -6), to: today };
  }
  if (filter === "Ce mois") {
    return { from: monthStartIso(today), to: null };
  }
  return { from: null, to: null };
}

export function quickRdvRange(filter: string, today: string) {
  if (filter === "RDV aujourd'hui") {
    return { from: today, to: today };
  }
  if (filter === "RDV hier") {
    const day = addDaysIso(today, -1);
    return { from: day, to: day };
  }
  if (filter === "RDV 7 jours") {
    return { from: addDaysIso(today, -6), to: today };
  }
  if (filter === "RDV ce mois") {
    return { from: monthStartIso(today), to: monthEndIso(today) };
  }
  return { from: null, to: null };
}

export function createdFloorForStatus(status: string, today: string) {
  if (
    status === "À relancer" ||
    status === "Prospect perdu" ||
    status === "Reviendra vers nous"
  ) {
    return threeMonthStartIso(today);
  }
  return null;
}

export const CRM_CARD_IDS = [
  "acquiredToday",
  "acquiredYesterday",
  "acquired7d",
  "acquiredMonth",
  "rdvToday",
  "rdvYesterday",
  "rdv7d",
  "rdvMonth",
  "acomptePending",
  "statusNouveau",
  "followUp3m",
  "willReturn3m",
  "acompteReceivedToday",
  "lost3m",
] as const;
