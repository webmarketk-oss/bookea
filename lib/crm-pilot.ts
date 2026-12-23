import { DEPOSIT_PENDING_STATUSES, DEPOSIT_STATUSES } from "@/lib/crm-deposit";
import { followUpLeadStatuses, inactiveLeadStatuses } from "@/lib/lead-statuses";
import {
  addDaysIso,
  isLeadCreatedBetween,
  isLeadCreatedOn,
  monthEndIso,
  monthStartIso,
  rdvBookedStatusList,
  threeMonthStartIso,
} from "@/lib/crm-stats";
import type { Lead } from "@/types/lead";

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
 * KPI lit l'agrégation SQL du centre, sans recharger les prospects.
 * Imports, acomptes et filtres qui dépendent de l'historique restent
 * sur la lecture complète : les chiffres ne bougent pas.
 */
/**
 * Recherche et filtres avancés de l'onglet Prospects.
 * Ils peuvent passer par le serveur quand la fonction répond.
 * Sans elle, la lecture complète reste la source exacte.
 */
export function crmPilotServerFilters(input: {
  tab: string;
  filters: PilotFilters;
  quickFilter?: string;
}) {
  if (input.tab !== "prospects") {
    return false;
  }
  if (input.quickFilter === "Acompte reçu aujourd'hui") {
    return false;
  }
  return crmPilotNeedsFull(input);
}

export function crmPilotNeedsFull(input: {
  tab: string;
  filters: PilotFilters;
  quickFilter?: string;
}) {
  if (input.tab === "kpi") {
    return false;
  }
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

/** Les relances dues doivent être choisies avant la pagination, sinon elles restent plus loin. */
export function crmProspectListSort(filters: {
  status?: string;
  statuses?: string[];
  sortBy?: string;
}): "created" | "updated" | "followup" {
  if (filters.status === "À relancer" || filters.statuses?.includes("À relancer")) {
    return "followup";
  }
  if (filters.sortBy === "updated") {
    return "updated";
  }
  return "followup";
}

const pendingDeposits = new Set<string>(DEPOSIT_PENDING_STATUSES);
const depositStatuses = new Set<string>(DEPOSIT_STATUSES);
const followUpStatuses = new Set<string>(followUpLeadStatuses);
const lostStatuses = new Set<string>([...inactiveLeadStatuses, "Annulation"]);

function dateLead(createdDate?: string, createdAt?: string) {
  return { createdDate: createdDate || "", createdAt: createdAt || "" } as Lead;
}

export function leadStaysOnStatusPage(input: {
  status: string;
  filterStatus?: string;
  filterStatuses?: string[];
  createdDate?: string;
  createdAt?: string;
  today: string;
}) {
  const filter = input.filterStatus || "Tous";
  const matchesStatus =
    filter === "Tous" || leadMatchesStatusFilter(input.status, filter);
  const extras = input.filterStatuses || [];
  const matchesExtras =
    extras.length === 0 ||
    extras.some(
      (item) => item === "Tous" || leadMatchesStatusFilter(input.status, item),
    );
  const needsRecent =
    filter === "À relancer" ||
    filter === "Prospect perdu" ||
    filter === "Reviendra vers nous";
  const matchesRecent =
    !needsRecent ||
    isLeadCreatedBetween(
      dateLead(input.createdDate, input.createdAt),
      threeMonthStartIso(input.today),
      input.today,
    );
  return matchesStatus && matchesExtras && matchesRecent;
}

export type CrmCountSnapshot = {
  total: number;
  depositCount: number;
  counts: Record<string, number>;
  importedCount?: number;
};

function bump(counts: Record<string, number>, id: string, delta: number) {
  if (delta === 0 || !Object.prototype.hasOwnProperty.call(counts, id)) {
    return;
  }
  counts[id] = Math.max(0, counts[id] + delta);
}

function statusMembership(
  status: string,
  present: boolean,
  recent: boolean,
) {
  return {
    acomptePending: present && pendingDeposits.has(status),
    statusNouveau: present && status === "Nouveau",
    followUp3m: present && recent && followUpStatuses.has(status),
    willReturn3m: present && recent && status === "Reviendra vers nous",
    lost3m: present && recent && lostStatuses.has(status),
    deposit: present && depositStatuses.has(status),
  };
}

/**
 * Ajuste les cartes et le total de la page déjà filtrée, sans relire le centre.
 * Le prospect quitte la liste dès que son nouveau statut ne correspond plus au filtre.
 */
export function applyCrmStatusShift<T extends CrmCountSnapshot>(
  snapshot: T,
  input: {
    from: string;
    to: string;
    createdDate?: string;
    createdAt?: string;
    today: string;
    filterStatus?: string;
    filterStatuses?: string[];
    fromPresent?: boolean;
    toPresent?: boolean;
    countDeposit?: boolean;
  },
): T {
  const fromPresent = input.fromPresent !== false;
  const toPresent = input.toPresent !== false;
  const countDeposit = input.countDeposit !== false;
  if (input.from === input.to && fromPresent === toPresent) {
    return snapshot;
  }
  const lead = dateLead(input.createdDate, input.createdAt);
  const recent = isLeadCreatedBetween(
    lead,
    threeMonthStartIso(input.today),
    input.today,
  );
  const before = statusMembership(input.from, fromPresent, recent);
  const after = statusMembership(input.to, toPresent, recent);
  const counts = { ...snapshot.counts };
  bump(counts, "acomptePending", Number(after.acomptePending) - Number(before.acomptePending));
  bump(counts, "statusNouveau", Number(after.statusNouveau) - Number(before.statusNouveau));
  bump(counts, "followUp3m", Number(after.followUp3m) - Number(before.followUp3m));
  bump(counts, "willReturn3m", Number(after.willReturn3m) - Number(before.willReturn3m));
  bump(counts, "lost3m", Number(after.lost3m) - Number(before.lost3m));
  if (fromPresent !== toPresent) {
    const sign = toPresent ? 1 : -1;
    if (isLeadCreatedOn(lead, input.today)) {
      bump(counts, "acquiredToday", sign);
    }
    if (isLeadCreatedOn(lead, addDaysIso(input.today, -1))) {
      bump(counts, "acquiredYesterday", sign);
    }
    if (isLeadCreatedBetween(lead, addDaysIso(input.today, -6), input.today)) {
      bump(counts, "acquired7d", sign);
    }
    if (isLeadCreatedBetween(lead, monthStartIso(input.today), input.today)) {
      bump(counts, "acquiredMonth", sign);
    }
  }
  const wasVisible =
    fromPresent &&
    leadStaysOnStatusPage({ ...input, status: input.from });
  const nowVisible =
    toPresent &&
    leadStaysOnStatusPage({ ...input, status: input.to });
  return {
    ...snapshot,
    counts,
    total: Math.max(0, snapshot.total + Number(nowVisible) - Number(wasVisible)),
    depositCount: countDeposit
      ? Math.max(0, snapshot.depositCount + Number(after.deposit) - Number(before.deposit))
      : snapshot.depositCount,
  };
}

/** Classer ou sortir un prospect des imports, sans relire le centre. */
export function applyCrmImportShift<T extends CrmCountSnapshot & { importedCount: number }>(
  snapshot: T,
  input: {
    status: string;
    imported: boolean;
    createdDate?: string;
    createdAt?: string;
    today: string;
    filterStatus?: string;
    filterStatuses?: string[];
  },
): T {
  const next = applyCrmStatusShift(snapshot, {
    from: input.status,
    to: input.status,
    fromPresent: input.imported,
    toPresent: !input.imported,
    countDeposit: false,
    createdDate: input.createdDate,
    createdAt: input.createdAt,
    today: input.today,
    filterStatus: input.filterStatus,
    filterStatuses: input.filterStatuses,
  });
  return {
    ...next,
    importedCount: Math.max(0, snapshot.importedCount + (input.imported ? 1 : -1)),
  };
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
