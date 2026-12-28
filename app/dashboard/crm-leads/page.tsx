"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import CRMHeader from "@/components/crm/crm-header";
import DashboardCards from "@/components/crm/dashboard-cards";
import Filters, {
  defaultProspectFilters,
  ProspectFilters,
} from "@/components/crm/filters";
import KPIDashboard from "@/components/crm/kpi-dashboard";
import LeadDetails from "@/components/crm/lead-details";
import { QuoteFollowUpDialog, type QuoteRights } from "@/components/crm/quote-follow-up-dialog";
import ProspectsTable from "@/components/crm/prospects-table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { getActiveCenterContext, readActiveCenterId, saveActiveCenterId } from "@/lib/center-access";
import { timezoneForCenter } from "@/lib/center-timezone";
import { loadCenterStats } from "@/lib/center-egress";
import {
  applyCrmImportShift,
  applyCrmStatusShift,
  createdFloorForStatus,
  crmPilotNeedsFull,
  crmPilotServerFilters,
  crmProspectListSort,
  expandCrmStatuses,
  leadMatchesStatusFilter,
  leadStaysOnStatusPage,
  quickCreatedRange,
  quickRdvRange,
} from "@/lib/crm-pilot";
import { importPelissanneOctoberLeads } from "@/lib/pelissanne-october-import";
import { importSaintGillesLeads } from "@/lib/saint-gilles-import";
import { gaillardOnlyLeadStatuses, leadStatuses, leadStatusesForCenter, sallanchesOnlyLeadStatuses } from "@/lib/lead-statuses";
import { matchesPersonSearch, matchesPhoneSearch } from "@/lib/person-search";
import {
  addDaysIso,
  isLeadCreatedSince,
  matchesCrmQuickFilter,
  reminderDateAfterStatusChange,
  statusAfterDeletedStatus,
  threeMonthStartIso,
  todayIso,
  type CrmQuickFilter,
} from "@/lib/crm-stats";
import { recordedCommentKey, withoutRepeatedStoredComment } from "@/lib/lead-comment";
import {
  addCrmLeadActivity,
  createCrmLead,
  deleteCrmLeadComment,
  deleteCrmLeadStatus,
  loadBookedCrmLeads,
  loadCrmLeadById,
  loadCrmLeadPage,
  loadCrmLeadSearch,
  loadLeadIdentities,
  leadSearchReady,
  leadSearchUnavailable,
  loadCenterQuoteRights,
  loadCrmLeads,
  loadDepositLeads,
  loadCrmWhatsAppThreads,
  mergeCrmDuplicateLeads,
  readCrmLeadsSnapshot,
  saveCrmLeadsSnapshot,
  setCrmLeadImportOrigin,
  updateCrmLeadAmount,
  updateCrmLeadDepositReminder,
  updateCrmLeadCommercial,
  updateCrmLeadDetails,
  updateCrmLeadReminder,
  updateCrmLeadReminderTime,
  updateCrmLeadStatus,
  updateCrmLeadVisitDate,
} from "@/lib/crm-supabase";
import {
  practitionerLabel,
  practitionerNamesMatch,
} from "@/lib/lead-practitioner";
import {
  compareBookedLeads,
  displayVisitDate,
  displayVisitTime,
  isEverBookedLead,
  leadWithVisitDate,
} from "@/lib/crm-rdv";
import {
  depositTabCount,
  fromDatetimeLocalValue,
  isDepositManagedLead,
  matchesDepositPhaseFilter,
  type DepositPhaseFilter,
  type DepositReminderIndex,
} from "@/lib/crm-deposit";
import { duplicateMergeTarget } from "@/lib/duplicate-merge";
import { syncBirthdaySms } from "@/lib/send-sms";
import {
  APPOINTMENT_STATUS_UPDATED_EVENT,
  applyAppointmentStatusOverrides,
  readAppointmentStatusOverrides,
} from "@/lib/appointment-crm-sync";
import {
  duplicateLeadGroupKey,
  findDuplicateLeadGroups,
  leadsAreSureDuplicates,
  mergeDuplicateLeads,
  mergePublicBookingsIntoLeads,
  PUBLIC_BOOKINGS_UPDATED_EVENT,
  readPublicBookingsForCenter,
} from "@/lib/public-bookings";
import {
  getSourceNames,
  readCenterSettings,
} from "@/lib/center-settings";
import {
  cachedTeamCommercial,
  commercialNamesFromTeam,
  commercialSelectOptions,
  loadTeamPlanning,
  TEAM_PLANNING_UPDATED_EVENT,
  teamPlanningStorageKey,
} from "@/lib/team-planning";
import { SEYA_CONVERSATIONS_UPDATED_EVENT } from "@/lib/seya-settings";
import { leadWhatsAppSummaries, type WhatsAppThread } from "@/lib/lead-whatsapp";
import { Lead, LeadActivity, LeadStatus } from "@/types/lead";

/** Historique complet lu sur la fiche + entrées récentes de la liste (nouveaux statuts, saisies en cours). */
function mergeActivityLogs(full: LeadActivity[], current: LeadActivity[]) {
  const ids = new Set(full.map((activity) => activity.id));
  const texts = new Set(full.map((activity) => `${activity.type}|${activity.text.trim()}`));
  const recordedComments = new Set(
    full
      .filter(
        (activity) =>
          activity.type === "comment" && !activity.id.endsWith("-latest-comment"),
      )
      .map((activity) => recordedCommentKey(activity.text)),
  );
  const extra = current.filter((activity) => {
    if (ids.has(activity.id) || activity.id.endsWith("-created")) {
      return false;
    }
    // La copie d'affichage du commentaire courant ne doit pas s'ajouter à l'événement déjà enregistré.
    if (
      activity.id.endsWith("-latest-comment") &&
      recordedComments.has(recordedCommentKey(activity.text))
    ) {
      return false;
    }
    return !texts.has(`${activity.type}|${activity.text.trim()}`);
  });
  return withoutRepeatedStoredComment([...extra, ...full]);
}

const emptyLeadForm = {
  firstName: "",
  lastName: "",
  phone: "",
  email: "",
  treatment: "",
  source: "Facebook" as Lead["source"],
  campaign: "",
  commercial: "Équipe",
  status: "Nouveau" as LeadStatus,
  dealAmount: 0,
  nextAction: "À contacter",
  reminderDate: "",
  reminderTime: "",
};

type CRMTab = "prospects" | "booked" | "imports" | "deposits" | "kpi";
type KpiScope = "campaigns" | "imports";
type FicheBox = {
  top: number;
  left: number;
  width: number;
};

const FICHE_BOTTOM_GAP = 12;
const CATEGORY_KEEP_SELECTOR = [
  "[data-lead-fiche]",
  "[data-lead-row]",
  "[data-lead-form]",
  "table",
  "button",
  "a",
  "input",
  "select",
  "textarea",
  "label",
  "[role='button']",
  "[role='listbox']",
  "[role='option']",
  "[role='dialog']",
  "[role='alert']",
  "[contenteditable='true']",
].join(",");
const CRM_DISMISSED_DUPLICATES_KEY = "bookea-crm-dismissed-duplicates";

function readDismissedDuplicateKeys() {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(CRM_DISMISSED_DUPLICATES_KEY) || "[]"
    );
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

function getLeadRow(leadId: string) {
  return document.querySelector(`[data-lead-id="${leadId}"]`);
}

function ficheMinHeight() {
  return Math.round(window.innerHeight * 0.62);
}

function ensureFicheHasRoom(row: Element) {
  if (!(row instanceof HTMLElement)) {
    return;
  }

  const minHeight = ficheMinHeight();
  const room =
    window.innerHeight - row.getBoundingClientRect().top - FICHE_BOTTOM_GAP;

  if (room >= minHeight) {
    return;
  }

  window.scrollBy({
    top:
      row.getBoundingClientRect().top -
      (window.innerHeight - minHeight - FICHE_BOTTOM_GAP),
    behavior: "auto",
  });
}

function measureFicheBox(column: HTMLElement, row: Element | null): FicheBox {
  const columnRect = column.getBoundingClientRect();
  const minHeight = ficheMinHeight();
  const maxTop = window.innerHeight - minHeight - FICHE_BOTTOM_GAP;
  const rowTop =
    row instanceof HTMLElement ? row.getBoundingClientRect().top : 12;

  return {
    top: Math.min(Math.max(rowTop, 8), Math.max(8, maxTop)),
    left: columnRect.left,
    width: columnRect.width,
  };
}
type QuickDateFilter = CrmQuickFilter;

function readCrmPageSize() {
  if (typeof window === "undefined") {
    return 20;
  }
  const stored = Number(window.localStorage.getItem("bookea-crm-page-size"));
  return stored === 50 || stored === 100 ? stored : 20;
}

function latestDate(values: Array<string | null | undefined>) {
  const dates = values.filter((value): value is string => Boolean(value));
  return dates.sort()[dates.length - 1] || null;
}

function earliestDate(values: Array<string | null | undefined>) {
  const dates = values.filter((value): value is string => Boolean(value));
  return dates.sort()[0] || null;
}

type RemoteCrm = {
  total: number;
  page: number;
  pageSize: number;
  counts: Record<string, number>;
  importedCount: number;
  depositCount: number;
  sourceLabels?: string[];
  campaignLabels?: string[];
};

export default function CRMLeadsPage() {
  const [initialSnapshot] = useState(readCrmLeadsSnapshot);
  const [leadList, setLeadList] = useState<Lead[]>(
    () => initialSnapshot?.leads ?? [],
  );
  const [selectedLeadId, setSelectedLeadId] = useState(
    () => initialSnapshot?.leads[0]?.id ?? "",
  );
  const [isLoadingCrm, setIsLoadingCrm] = useState(!initialSnapshot);
  const [crmError, setCrmError] = useState<string | null>(null);
  const [crmNotice, setCrmNotice] = useState<string | null>(null);
  const [statusSaveError, setStatusSaveError] = useState<string | null>(null);
  const [isLeadDetailsOpen, setIsLeadDetailsOpen] = useState(false);
  const [isNewLeadOpen, setIsNewLeadOpen] = useState(false);
  const [isMergingDuplicates, setIsMergingDuplicates] = useState(false);
  const [dismissedDuplicateKeys, setDismissedDuplicateKeys] = useState<string[]>(
    []
  );
  const [newLeadForm, setNewLeadForm] = useState(emptyLeadForm);
  const [activeTab, setActiveTab] = useState<CRMTab>("prospects");
  const [bookedLeads, setBookedLeads] = useState<Lead[] | null>(null);
  const [bookedCenterId, setBookedCenterId] = useState("");
  const [bookedLoading, setBookedLoading] = useState(false);
  const [bookedError, setBookedError] = useState<string | null>(null);
  const bookedRequestRef = useRef(0);
  const [depositPhaseFilter, setDepositPhaseFilter] =
    useState<DepositPhaseFilter>("Tous");
  const [kpiScope, setKpiScope] = useState<KpiScope>("campaigns");
  const [quickDateFilter, setQuickDateFilter] =
    useState<QuickDateFilter>("Tous");
  const centerNameRef = useRef(initialSnapshot?.centerName ?? "");
  const centerIdRef = useRef(initialSnapshot?.centerId ?? "");
  const [quoteRights, setQuoteRights] = useState<QuoteRights | null>(null);
  const [quoteLead, setQuoteLead] = useState<Lead | null>(null);
  const [quoteReloadKey, setQuoteReloadKey] = useState(0);
  const [leadsCenterId, setLeadsCenterId] = useState(
    initialSnapshot?.centerId ?? "",
  );
  const [leadsCenterName, setLeadsCenterName] = useState(
    initialSnapshot?.centerName ?? "",
  );
  const statusOptions = leadStatusesForCenter(leadsCenterName);
  const [whatsAppThreads, setWhatsAppThreads] = useState<{
    centerId: string;
    threads: WhatsAppThread[];
  } | null>(null);
  const [whatsAppLoadFailed, setWhatsAppLoadFailed] = useState(false);
  const whatsAppSeqRef = useRef(0);
  const refreshesInFlightRef = useRef(0);
  const lastRefreshAtRef = useRef(0);
  const ficheRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const ficheColumnRef = useRef<HTMLDivElement>(null);
  const [ficheBox, setFicheBox] = useState<FicheBox | null>(null);
  const openedLeadFromQuery = useRef(false);
  const listImportRan = useRef(false);
  const [filters, setFilters] = useState<ProspectFilters>(defaultProspectFilters);
  const [remoteCrm, setRemoteCrm] = useState<RemoteCrm | null>(null);
  const remotePageRef = useRef(0);
  const [crmLoadSettled, setCrmLoadSettled] = useState(false);
  const [kpiReloadKey, setKpiReloadKey] = useState(0);
  const [depositListReady, setDepositListReady] = useState(false);
  const pilotEnabledRef = useRef(false);
  const filtersRef = useRef(filters);
  const quickRef = useRef(quickDateFilter);
  const tabRef = useRef(activeTab);
  const deepLinkTriedRef = useRef(false);
  filtersRef.current = filters;
  quickRef.current = quickDateFilter;
  tabRef.current = activeTab;
  const [commercialNames, setCommercialNames] = useState<string[]>([]);
  const commercialOptions = useMemo(
    () => commercialSelectOptions(commercialNames),
    [commercialNames],
  );
  const [duplicateIdentities, setDuplicateIdentities] = useState<
    Array<{
      id: string;
      firstName: string;
      lastName: string;
      phone: string;
      email: string;
      treatment: string;
      campaign: string;
      createdAt: string;
      createdDate: string;
    }>
  >([]);
  const duplicateLeadGroups = useMemo(
    () => findDuplicateLeadGroups(remoteCrm ? duplicateIdentities : leadList),
    [duplicateIdentities, leadList, remoteCrm]
  );
  const visibleDuplicateGroups = useMemo(
    () =>
      duplicateLeadGroups.filter(
        (group) =>
          !dismissedDuplicateKeys.includes(duplicateLeadGroupKey(group))
      ),
    [dismissedDuplicateKeys, duplicateLeadGroups]
  );

  const editSeqRef = useRef(0);
  const pendingSavesRef = useRef(0);
  const refreshAfterSavesRef = useRef(false);
  const pendingCommentIdsRef = useRef(new Map<string, { text: string; eventId: string }>());

  async function trackSave<T>(save: () => Promise<T>) {
    editSeqRef.current += 1;
    pendingSavesRef.current += 1;
    try {
      return await save();
    } finally {
      pendingSavesRef.current -= 1;
      editSeqRef.current += 1;
      if (pendingSavesRef.current === 0 && refreshAfterSavesRef.current) {
        refreshAfterSavesRef.current = false;
        void refreshCrmLeads();
      }
    }
  }

  // Historique complet des fiches déjà ouvertes : la liste n’en contient qu’un résumé.
  const fullHistoryRef = useRef(new Map<string, LeadActivity[]>());
  const [historyReloadKey, setHistoryReloadKey] = useState(0);

  // Une seule lecture complète à la fois : les demandes pendant un chargement sont regroupées en une.
  const refreshPromiseRef = useRef<Promise<void> | null>(null);
  const refreshQueuedRef = useRef(false);

  function refreshCrmLeads(): Promise<void> {
    if (refreshPromiseRef.current) {
      refreshQueuedRef.current = true;
      return refreshPromiseRef.current;
    }
    const run = runCrmRefresh().finally(() => {
      refreshPromiseRef.current = null;
      if (refreshQueuedRef.current) {
        refreshQueuedRef.current = false;
        void refreshCrmLeads();
      }
    });
    refreshPromiseRef.current = run;
    return run;
  }

  async function runCrmRefresh() {
    setCrmError(null);
    const editSeqAtStart = editSeqRef.current;
    refreshesInFlightRef.current += 1;
    lastRefreshAtRef.current = Date.now();
    void refreshWhatsAppThreads();
    if (tabRef.current === "deposits") {
      setDepositListReady(false);
    }

    try {
      const active = await getActiveCenterContext();
      pilotEnabledRef.current = true;
      const currentFilters = filtersRef.current;
      const currentQuick = quickRef.current;
      const needsFull = crmPilotNeedsFull({
        tab: tabRef.current,
        filters: currentFilters,
        quickFilter: currentQuick,
      });
      if (tabRef.current === "kpi") {
        const zone =
          timezoneForCenter({
            name: active.centerName,
            slug: active.centerSlug,
          }) || "Europe/Paris";
        try {
          const stats = await loadCenterStats(
            active.centerId,
            todayIso(),
            zone,
          );
          setRemoteCrm((current) =>
            current
              ? {
                  ...current,
                  counts: stats.cards,
                  importedCount: stats.importedCount,
                  depositCount: stats.depositCount,
                }
              : {
                  total: stats.leadCount,
                  page: 0,
                  pageSize: 20,
                  counts: stats.cards,
                  importedCount: stats.importedCount,
                  depositCount: stats.depositCount,
                },
          );
        } catch {
          // Les totaux KPI restent lus par bookea_crm_kpi, sans recharger les prospects.
        }
        if (active.centerId !== centerIdRef.current) {
          setBookedLeads(null);
          setBookedCenterId("");
          fullHistoryRef.current.clear();
        }
        centerNameRef.current = active.centerName;
        centerIdRef.current = active.centerId;
        setLeadsCenterName(active.centerName);
        setLeadsCenterId(active.centerId);
        setKpiReloadKey((key) => key + 1);
        setCrmLoadSettled(true);
        return;
      }
      let loadedLeads: Lead[] = [];
      let center = {
        centerId: active.centerId,
        centerName: active.centerName,
        centerSlug: active.centerSlug,
      };
      let remote: RemoteCrm | null = null;
      if (!needsFull) {
        try {
          const pageSize = readCrmPageSize();
          const today = todayIso();
          const zone =
            timezoneForCenter({
              name: active.centerName,
              slug: active.centerSlug,
            }) || "Europe/Paris";
          const stats = await loadCenterStats(active.centerId, today, zone);
          const created = quickCreatedRange(currentQuick, today);
          const rdv = quickRdvRange(currentQuick, today);
          const page = await loadCrmLeadPage({
            page: remotePageRef.current,
            pageSize,
            statuses: expandCrmStatuses(currentFilters.status, currentFilters.statuses),
            imported: false,
            createdFrom: latestDate([
              createdFloorForStatus(currentFilters.status, today),
              created.from,
              currentFilters.createdFrom,
            ]),
            createdTo: earliestDate([created.to, currentFilters.createdTo]),
            rdvFrom: rdv.from,
            rdvTo: rdv.to,
            today,
            timeZone: zone,
            sortBy: crmProspectListSort(currentFilters),
          });
          loadedLeads = page.leads;
          center = page.center;
          remote = {
            total: page.total,
            page: remotePageRef.current,
            pageSize,
            counts: stats.cards,
            importedCount: stats.importedCount,
            depositCount: stats.depositCount,
            sourceLabels: stats.sources.map((item) => item.label).filter(Boolean),
            campaignLabels: stats.campaigns.map((item) => item.label).filter(Boolean),
          };
        } catch {
          remote = null;
        }
      }
      if (
        !remote &&
        crmPilotServerFilters({
          tab: tabRef.current,
          filters: currentFilters,
          quickFilter: currentQuick,
        }) &&
        !leadSearchUnavailable()
      ) {
        try {
          const pageSize = readCrmPageSize();
          const today = todayIso();
          const zone =
            timezoneForCenter({
              name: active.centerName,
              slug: active.centerSlug,
            }) || "Europe/Paris";
          const created = quickCreatedRange(currentQuick, today);
          const rdv = quickRdvRange(currentQuick, today);
          const page = await loadCrmLeadSearch({
            page: remotePageRef.current,
            pageSize,
            statuses: expandCrmStatuses(currentFilters.status, currentFilters.statuses),
            imported: false,
            createdFrom: latestDate([
              createdFloorForStatus(currentFilters.status, today),
              created.from,
              currentFilters.createdFrom,
            ]),
            createdTo: earliestDate([created.to, currentFilters.createdTo]),
            rdvFrom: rdv.from,
            rdvTo: rdv.to,
            today,
            timeZone: zone,
            sortBy: crmProspectListSort(currentFilters),
            search: currentFilters.search,
            sources: currentFilters.sources,
            campaigns: currentFilters.campaigns,
            commercials: currentFilters.commercials,
            updatedFrom: currentFilters.updatedFrom,
            updatedTo: currentFilters.updatedTo,
          });
          const stats = await loadCenterStats(active.centerId, today, zone);
          loadedLeads = page.leads;
          center = page.center;
          remote = {
            total: page.total,
            page: remotePageRef.current,
            pageSize,
            counts: stats.cards,
            importedCount: stats.importedCount,
            depositCount: stats.depositCount,
            sourceLabels: stats.sources.map((item) => item.label).filter(Boolean),
            campaignLabels: stats.campaigns.map((item) => item.label).filter(Boolean),
          };
        } catch {
          remote = null;
        }
      }
      if (!remote && tabRef.current === "deposits") {
        try {
          const today = todayIso();
          const zone =
            timezoneForCenter({
              name: active.centerName,
              slug: active.centerSlug,
            }) || "Europe/Paris";
          const [loaded, stats] = await Promise.all([
            loadDepositLeads(),
            loadCenterStats(active.centerId, today, zone),
          ]);
          loadedLeads = loaded.leads;
          center = loaded.center;
          remote = {
            total: loaded.leads.length,
            page: 0,
            pageSize: Math.max(loaded.leads.length, 1),
            counts: stats.cards,
            importedCount: stats.importedCount,
            depositCount: stats.depositCount,
          };
        } catch {
          remote = null;
        }
      }
      if (!remote) {
        const full = await loadCrmLeads();
        loadedLeads = full.leads;
        center = full.center;
      }
      if (center.centerId !== centerIdRef.current) {
        setBookedLeads(null);
        setBookedCenterId("");
        fullHistoryRef.current.clear();
      }
      centerNameRef.current = center.centerName;
      centerIdRef.current = center.centerId;
      setLeadsCenterName(center.centerName);

      // Une liste lue avant une modification de l’équipe écraserait le statut ou le commentaire saisi.
      if (pendingSavesRef.current > 0) {
        refreshAfterSavesRef.current = true;
        return;
      }
      if (editSeqRef.current !== editSeqAtStart) {
        refreshQueuedRef.current = true;
        return;
      }

      const nextLeads =
        loadedLeads.length > 0
          ? applyAppointmentStatusOverrides(
              mergePublicBookingsIntoLeads(
                loadedLeads,
                readPublicBookingsForCenter(center.centerName),
              ),
              readAppointmentStatusOverrides()
            ).map((lead) => {
              const full = fullHistoryRef.current.get(lead.id);
              return full
                ? { ...lead, activityLog: mergeActivityLogs(full, lead.activityLog) }
                : lead;
            })
          : [];

      setRemoteCrm(remote);
      setLeadList(nextLeads);
      setHistoryReloadKey((key) => key + 1);
      setLeadsCenterId(center.centerId);
      setSelectedLeadId((currentId) => {
        if (nextLeads.some((lead) => lead.id === currentId)) {
          return currentId;
        }

        return nextLeads[0]?.id ?? "";
      });
    } catch (error) {
      setCrmError(
        error instanceof Error
          ? error.message
          : "Impossible de charger les prospects CRM."
      );
    } finally {
      refreshesInFlightRef.current -= 1;
      setIsLoadingCrm(false);
      if (tabRef.current === "deposits") {
        setDepositListReady(true);
      }
      setCrmLoadSettled(true);
    }
  }

  async function refreshWhatsAppThreads() {
    const seq = ++whatsAppSeqRef.current;
    try {
      const result = await loadCrmWhatsAppThreads();
      if (seq !== whatsAppSeqRef.current) {
        return;
      }
      setWhatsAppThreads(result);
      setWhatsAppLoadFailed(false);
    } catch {
      if (seq === whatsAppSeqRef.current) {
        setWhatsAppLoadFailed(true);
      }
    }
  }

  function refreshOnReturn() {
    // Retour sur l’onglet : pas plus d’une relecture complète par minute et par poste.
    if (
      refreshesInFlightRef.current > 0 ||
      Date.now() - lastRefreshAtRef.current < 60000
    ) {
      return;
    }
    void refreshCrmLeads();
  }

  useEffect(() => {
    if (!centerIdRef.current || remoteCrm) {
      return;
    }
    saveCrmLeadsSnapshot({
      centerId: centerIdRef.current,
      centerName: centerNameRef.current,
      leads: leadList,
    });
  }, [leadList, remoteCrm]);

  useEffect(() => {
    if (!remoteCrm || !leadsCenterId) {
      setDuplicateIdentities([]);
      return;
    }
    if (activeTab !== "prospects") {
      return;
    }
    let cancelled = false;
    void loadLeadIdentities(leadsCenterId)
      .then((rows) => {
        if (cancelled) {
          return;
        }
        setDuplicateIdentities(
          rows.map((row) => ({
            id: row.id,
            firstName: row.firstName || "",
            lastName: row.lastName || "",
            phone: row.phone || "",
            email: row.email || "",
            treatment: "",
            campaign: "",
            createdAt: row.createdAt,
            createdDate: row.createdDate || String(row.createdAt || "").slice(0, 10),
          })),
        );
      })
      .catch(() => {
        if (!cancelled) {
          setDuplicateIdentities([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [remoteCrm, leadsCenterId, kpiReloadKey, activeTab]);

  function scrollToLeadList() {
    window.setTimeout(() => {
      document
        .getElementById("crm-leads-results")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
  }

  useEffect(() => {
    // Lien « Consulter le prospect » : ouvre le centre du prospect (ignoré si le compte n’y a pas accès).
    const linkedCenterId = String(
      new URLSearchParams(window.location.search).get("center") || "",
    ).trim();
    if (linkedCenterId && linkedCenterId !== readActiveCenterId()) {
      saveActiveCenterId(linkedCenterId);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refreshCrmLeads();
  }, []);

  const skipFilterRefreshRef = useRef(true);
  const pilotWasFullRef = useRef(false);
  useEffect(() => {
    if (skipFilterRefreshRef.current) {
      skipFilterRefreshRef.current = false;
      return;
    }
    if (!pilotEnabledRef.current) {
      return;
    }
    const needsFull = crmPilotNeedsFull({
      tab: activeTab,
      filters,
      quickFilter: quickDateFilter,
    });
    pilotWasFullRef.current = needsFull;
    remotePageRef.current = 0;
    if (activeTab === "kpi") {
      return;
    }
    const serverSearch =
      crmPilotServerFilters({
        tab: activeTab,
        filters,
        quickFilter: quickDateFilter,
      }) && leadSearchReady();
    const run = () => {
      // Imports et acomptes rechargent leur liste. KPI relit seulement les agrégations SQL.
      void refreshCrmLeads();
    };
    if (serverSearch && needsFull) {
      const timer = window.setTimeout(run, 300);
      return () => window.clearTimeout(timer);
    }
    run();
    // Le rafraîchissement lit les filtres via des refs, pas via cette closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, filters, quickDateFilter]);

  useEffect(() => {
    let cancelled = false;
    let newestAt = 0;

    function applyNames(names: string[], updatedAt = 0, force = false) {
      if (cancelled || (!force && updatedAt < newestAt)) {
        return;
      }
      if (updatedAt) {
        newestAt = updatedAt;
      }
      if (names.length > 0) {
        setCommercialNames(names);
      }
    }

    function applyCached() {
      const cached = cachedTeamCommercial(readActiveCenterId() || "");
      applyNames(cached.names, cached.updatedAt);
    }

    function refreshNames() {
      applyCached();
      void loadTeamPlanning(readActiveCenterId() || undefined)
        .then((team) => {
          applyNames(
            commercialNamesFromTeam(team?.practitioners ?? []),
            team?.updatedAt || 0,
            true,
          );
        })
        .catch(() => {});
    }

    function onTeamPlanning(event: Event) {
      const detail = (event as CustomEvent<{
        centerId?: string;
        names?: string[];
        updatedAt?: number;
      }>).detail;
      if (!detail || detail.centerId !== readActiveCenterId()) {
        return;
      }
      applyNames(detail.names || [], detail.updatedAt || 0);
    }

    function onTeamStorage(event: StorageEvent) {
      const centerId = readActiveCenterId() || "";
      if (event.key !== teamPlanningStorageKey(centerId)) {
        return;
      }
      applyCached();
    }

    function refreshIfVisible() {
      if (document.visibilityState === "visible") {
        refreshNames();
      }
    }

    function onActiveCenterChanged() {
      newestAt = 0;
      refreshNames();
    }

    refreshNames();
    window.addEventListener(TEAM_PLANNING_UPDATED_EVENT, onTeamPlanning);
    window.addEventListener("storage", onTeamStorage);
    window.addEventListener("bookea-active-center-changed", onActiveCenterChanged);
    window.addEventListener("focus", refreshIfVisible);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      cancelled = true;
      window.removeEventListener(TEAM_PLANNING_UPDATED_EVENT, onTeamPlanning);
      window.removeEventListener("storage", onTeamStorage);
      window.removeEventListener(
        "bookea-active-center-changed",
        onActiveCenterChanged,
      );
      window.removeEventListener("focus", refreshIfVisible);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, []);


  useEffect(() => {
    setDismissedDuplicateKeys(readDismissedDuplicateKeys());
  }, []);

  useEffect(() => {
    function syncPublicBookings() {
      setLeadList((currentLeads) => {
        const nextLeads = mergePublicBookingsIntoLeads(
          currentLeads,
          readPublicBookingsForCenter(centerNameRef.current),
        );

        return applyAppointmentStatusOverrides(
          nextLeads,
          readAppointmentStatusOverrides()
        );
      });
    }

    function syncAppointmentStatuses() {
      setLeadList((currentLeads) =>
        applyAppointmentStatusOverrides(
          currentLeads,
          readAppointmentStatusOverrides()
        )
      );
    }

    function refreshIfVisible() {
      if (document.visibilityState === "visible") {
        refreshOnReturn();
      }
    }

    window.addEventListener(PUBLIC_BOOKINGS_UPDATED_EVENT, syncPublicBookings);
    window.addEventListener(
      APPOINTMENT_STATUS_UPDATED_EVENT,
      syncAppointmentStatuses
    );
    window.addEventListener("storage", syncPublicBookings);
    window.addEventListener(
      SEYA_CONVERSATIONS_UPDATED_EVENT,
      refreshWhatsAppThreads,
    );
    window.addEventListener("focus", refreshOnReturn);
    document.addEventListener("visibilitychange", refreshIfVisible);

    return () => {
      window.removeEventListener(
        PUBLIC_BOOKINGS_UPDATED_EVENT,
        syncPublicBookings
      );
      window.removeEventListener(
        APPOINTMENT_STATUS_UPDATED_EVENT,
        syncAppointmentStatuses
      );
      window.removeEventListener("storage", syncPublicBookings);
      window.removeEventListener(
        SEYA_CONVERSATIONS_UPDATED_EVENT,
        refreshWhatsAppThreads,
      );
      window.removeEventListener("focus", refreshOnReturn);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, []);

  useEffect(() => {
    const searchParams = new URLSearchParams(window.location.search);
    const status = searchParams.get("status");
    const quick = searchParams.get("quick");
    if (searchParams.get("importListe") === "octobre" && !listImportRan.current) {
      listImportRan.current = true;
      setCrmNotice("Import Pélissanne en cours…");
      void importPelissanneOctoberLeads()
        .then((result) => {
          setCrmNotice(
            `Import Pélissanne : ${result.created} créés, ${result.skipped} déjà là${
              result.errors.length ? `, ${result.errors.length} erreur(s)` : ""
            }.`,
          );
          if (result.created > 0) {
            void loadCrmLeads().then(({ leads, center: { centerId, centerName } }) => {
              centerIdRef.current = centerId;
              centerNameRef.current = centerName;
              setLeadsCenterName(centerName);
              setLeadsCenterId(centerId);
              setLeadList(leads);
              saveCrmLeadsSnapshot({ leads, centerId, centerName });
            });
          }
        })
        .catch((error) => {
          setCrmError(error instanceof Error ? error.message : "Import impossible.");
        });
    }

    if (searchParams.get("importListe") === "saint-gilles" && !listImportRan.current) {
      listImportRan.current = true;
      setCrmNotice("Import Saint-Gilles en cours…");
      void importSaintGillesLeads()
        .then((result) => {
          setCrmNotice(
            `Import Saint-Gilles : ${result.created} créés, ${result.skipped} déjà là${
              result.errors.length ? `, ${result.errors.length} erreur(s)` : ""
            }.`,
          );
          if (result.created > 0) {
            void loadCrmLeads().then(({ leads, center: { centerId, centerName } }) => {
              centerIdRef.current = centerId;
              centerNameRef.current = centerName;
              setLeadsCenterName(centerName);
              setLeadsCenterId(centerId);
              setLeadList(leads);
              saveCrmLeadsSnapshot({ leads, centerId, centerName });
            });
          }
        })
        .catch((error) => {
          setCrmError(error instanceof Error ? error.message : "Import impossible.");
        });
    }

    if (searchParams.get("tab") === "imports") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setActiveTab("imports");
    }

    if (status && isLeadStatusFilter(status)) {
      setActiveTab("prospects");
      setQuickDateFilter("Tous");
      setFilters((currentFilters) => ({
        ...currentFilters,
        status,
      }));
    }

    if (quick && isQuickDateFilter(quick)) {
      setActiveTab("prospects");
      setQuickDateFilter(quick);
      setFilters((currentFilters) => ({
        ...currentFilters,
        status: "Tous",
      }));
    }
  }, []);

  useEffect(() => {
    if (openedLeadFromQuery.current) {
      return;
    }
    const searchParams = new URLSearchParams(window.location.search);
    const leadId = String(searchParams.get("lead") || "").trim();
    if (leadList.length === 0 && !(remoteCrm && leadId)) {
      return;
    }

    const phone = String(searchParams.get("phone") || "").replace(/\D/g, "");
    const match =
      (leadId && leadList.find((item) => item.id === leadId)) ||
      (phone &&
        leadList.find((item) => {
          const digits = String(item.phone || "").replace(/\D/g, "");
          return (
            Boolean(digits) &&
            (digits === phone || digits.endsWith(phone) || phone.endsWith(digits))
          );
        }));

    if (!match) {
      if (remoteCrm && leadId && !deepLinkTriedRef.current) {
        deepLinkTriedRef.current = true;
        void loadCrmLeadById(leadId)
          .then((lead) => {
            if (!lead) {
              return;
            }
            openedLeadFromQuery.current = true;
            setLeadList((current) =>
              current.some((item) => item.id === lead.id) ? current : [lead, ...current],
            );
            setActiveTab(lead.imported ? "imports" : "prospects");
            setSelectedLeadId(lead.id);
            setIsLeadDetailsOpen(true);
          })
          .catch(() => undefined);
      }
      return;
    }

    openedLeadFromQuery.current = true;
    setActiveTab(match.imported ? "imports" : "prospects");
    setSelectedLeadId(match.id);
    setIsLeadDetailsOpen(true);
  }, [leadList, remoteCrm]);

  const campaignLeads = useMemo(
    () => leadList.filter((lead) => !lead.imported),
    [leadList],
  );
  const importedLeads = useMemo(
    () => leadList.filter((lead) => lead.imported),
    [leadList],
  );
  const depositLeads = useMemo(
    () => leadList.filter((lead) => isDepositManagedLead(lead)),
    [leadList],
  );
  const importCandidates = useMemo(
    () => campaignLeads.filter((lead) => lead.importCandidate),
    [campaignLeads],
  );
  const scopeLeads =
    activeTab === "imports"
      ? importedLeads
      : activeTab === "deposits"
        ? depositLeads
        : campaignLeads;
  const selectedLead =
    scopeLeads.find((lead) => lead.id === selectedLeadId) ??
    scopeLeads[0] ??
    leadList[0];
  const centerWhatsAppThreads =
    whatsAppThreads && whatsAppThreads.centerId === leadsCenterId
      ? whatsAppThreads.threads
      : null;
  const whatsAppByLead = useMemo(
    () =>
      centerWhatsAppThreads
        ? leadWhatsAppSummaries(leadList, centerWhatsAppThreads)
        : new Map(),
    [leadList, centerWhatsAppThreads],
  );
  const isRecontactCategory =
    filters.status === "À relancer" || filters.statuses.includes("À relancer");
  const whatsAppState = centerWhatsAppThreads
    ? "ready"
    : whatsAppLoadFailed
      ? "error"
      : "loading";

  useEffect(() => {
    if (!isRecontactCategory) {
      return;
    }
    // Seya envoie aussi depuis le serveur : on relit les messages tant que la catégorie est ouverte.
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshWhatsAppThreads();
      }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [isRecontactCategory]);
  const newLeadSourceOptions = useMemo(
    () =>
      Array.from(
        new Set([
          ...getSourceNames(readCenterSettings()),
          "Facebook",
          "Instagram",
          "Google",
          "Site Web",
          "Organique",
          newLeadForm.source,
        ]),
      ).filter(Boolean),
    [newLeadForm.source],
  );
  const newLeadCampaignOptions = useMemo(
    () =>
      Array.from(
        new Set(
          leadList
            .map((lead) => lead.campaign.trim())
            .filter(
              (campaign) => campaign && campaign.toLowerCase() !== "crm manuel",
            ),
        ),
      ),
    [leadList],
  );

  const filterSourceOptions = useMemo(
    () =>
      Array.from(
        new Set(
          [
            "Facebook",
            "Instagram",
            "Google",
            "Site Web",
            "Organique",
            ...(remoteCrm?.sourceLabels || leadList.map((lead) => lead.source.trim())),
          ].filter(Boolean),
        ),
      ),
    [leadList, remoteCrm],
  );
  const filterCampaignOptions = useMemo(() => {
    const labels = remoteCrm?.campaignLabels
      ? remoteCrm.campaignLabels
      : leadList.map((lead) => lead.campaign.trim());
    return Array.from(new Set(labels.filter(Boolean))).sort((left, right) =>
      left.localeCompare(right, "fr"),
    );
  }, [leadList, remoteCrm]);

  const tablePageResetKey = JSON.stringify([
    activeTab,
    quickDateFilter,
    depositPhaseFilter,
    { ...filters, sortBy: undefined },
  ]);

  const threeMonthStart = threeMonthStartIso();
  const filteredLeads = scopeLeads.filter((lead) => {
    const search = filters.search.trim().toLowerCase();
    const matchesSearch =
      search.length === 0 ||
      matchesPersonSearch(search, lead.firstName, lead.lastName) ||
      matchesPhoneSearch(search, lead.phone) ||
      lead.email.toLowerCase().includes(search) ||
      lead.treatment.toLowerCase().includes(search);

    const matchesSource =
      filters.sources.length === 0 ||
      filters.sources.includes(lead.source.trim());
    const matchesCommercial =
      filters.commercials.length === 0 ||
      filters.commercials.includes(lead.commercial.trim());
    const matchesStatus =
      (filters.status === "Tous" ||
        leadMatchesStatusFilter(lead.status, filters.status)) &&
      (filters.statuses.length === 0 ||
        filters.statuses.some((status) =>
          leadMatchesStatusFilter(lead.status, status),
        ));
    const matchesCampaign =
      filters.campaigns.length === 0 ||
      filters.campaigns.includes(lead.campaign.trim());
    const matchesQuickDate = matchesCrmQuickFilter(lead, quickDateFilter);
    const matchesRecentCategory =
      (filters.status !== "À relancer" &&
        filters.status !== "Prospect perdu" &&
        filters.status !== "Reviendra vers nous") ||
      isLeadCreatedSince(lead, threeMonthStart);
    const matchesCreatedDate = isDateInRange(
      lead.createdDate,
      filters.createdFrom,
      filters.createdTo
    );
    const matchesUpdatedDate = isDateInRange(
      getLeadUpdatedDate(lead),
      filters.updatedFrom,
      filters.updatedTo
    );
    const matchesDepositPhase =
      activeTab !== "deposits" ||
      matchesDepositPhaseFilter(lead, depositPhaseFilter);

    return (
      matchesSearch &&
      matchesSource &&
      matchesCommercial &&
      matchesStatus &&
      matchesCampaign &&
      matchesQuickDate &&
      matchesRecentCategory &&
      matchesCreatedDate &&
      matchesUpdatedDate &&
      matchesDepositPhase
    );
  });
  const remoteProspects = Boolean(remoteCrm) && activeTab === "prospects";
  const statusPageToday = todayIso();
  const tableLeads = remoteProspects
    ? leadList.filter(
        (lead) =>
          !lead.imported &&
          leadStaysOnStatusPage({
            status: lead.status,
            filterStatus: filters.status,
            filterStatuses: filters.statuses,
            createdDate: lead.createdDate,
            createdAt: lead.createdAt,
            today: statusPageToday,
          }),
      )
    : filteredLeads;
  const listIsEmpty = remoteProspects
    ? (remoteCrm?.total || 0) === 0
    : scopeLeads.length === 0;

  useLayoutEffect(() => {
    if (!isLeadDetailsOpen || !selectedLeadId) {
      setFicheBox(null);
      return;
    }

    const row = getLeadRow(selectedLeadId);

    if (row) {
      ensureFicheHasRoom(row);
    }

    function placeFiche() {
      const column = ficheColumnRef.current;
      const currentRow = getLeadRow(selectedLeadId);

      if (!column) {
        return;
      }

      setFicheBox(measureFicheBox(column, currentRow));
    }

    placeFiche();
    ficheRef.current?.scrollTo({ top: 0 });

    window.addEventListener("resize", placeFiche);
    window.addEventListener("scroll", placeFiche, true);

    return () => {
      window.removeEventListener("resize", placeFiche);
      window.removeEventListener("scroll", placeFiche, true);
    };
  }, [isLeadDetailsOpen, selectedLeadId]);

  const openLeadId = isLeadDetailsOpen ? selectedLeadId : "";
  useEffect(() => {
    if (!openLeadId) {
      return;
    }
    let cancelled = false;
    void loadCrmLeadById(openLeadId)
      .then((fresh) => {
        if (cancelled || !fresh) {
          return;
        }
        const history = fresh.activityLog || [];
        if (history.length > 0) {
          fullHistoryRef.current.set(openLeadId, history);
        }
        setLeadList((currentLeads) =>
          currentLeads.map((lead) =>
            lead.id === openLeadId
              ? {
                  ...lead,
                  ...fresh,
                  activityLog: mergeActivityLogs(history, lead.activityLog),
                }
              : lead,
          ),
        );
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [openLeadId, historyReloadKey]);

  useEffect(() => {
    const node = ficheRef.current;

    if (!node || !isLeadDetailsOpen) {
      return;
    }

    const panel: HTMLElement = node;

    function lockListScroll(event: WheelEvent) {
      const canScroll = panel.scrollHeight > panel.clientHeight + 1;

      if (!canScroll) {
        event.preventDefault();
        return;
      }

      const atTop = panel.scrollTop <= 0 && event.deltaY < 0;
      const atBottom =
        panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 1 &&
        event.deltaY > 0;

      if (atTop || atBottom) {
        event.preventDefault();
      }
    }

    panel.addEventListener("wheel", lockListScroll, { passive: false });

    return () => {
      panel.removeEventListener("wheel", lockListScroll);
    };
  }, [ficheBox, isLeadDetailsOpen, selectedLeadId]);

  useEffect(() => {
    if (!isLeadDetailsOpen) {
      return;
    }

    function closeFicheOnEmptySpace(event: PointerEvent) {
      const target = event.target;

      if (!(target instanceof HTMLElement)) {
        return;
      }

      if (
        target.closest("[data-lead-fiche]") ||
        target.closest("[data-lead-row]") ||
        target.closest("[data-lead-form]") ||
        target.closest("button") ||
        target.closest("a") ||
        target.closest("input") ||
        target.closest("select") ||
        target.closest("textarea") ||
        target.closest("label") ||
        target.closest("[role='button']")
      ) {
        return;
      }

      setIsLeadDetailsOpen(false);
    }

    document.addEventListener("pointerdown", closeFicheOnEmptySpace);
    return () => {
      document.removeEventListener("pointerdown", closeFicheOnEmptySpace);
    };
  }, [isLeadDetailsOpen]);

  const isCategorySelected =
    filters.status !== "Tous" || quickDateFilter !== "Tous";

  useEffect(() => {
    if (!isCategorySelected || activeTab === "kpi" || isNewLeadOpen) {
      return;
    }

    let pressedTarget: EventTarget | null = null;

    function rememberPressedTarget(event: PointerEvent) {
      pressedTarget = event.target;
    }

    // « click » plutôt que « pointerdown » : faire défiler au doigt ne doit pas vider la catégorie.
    function clearCategoryOnEmptySpace(event: MouseEvent) {
      const target = event.target;

      if (
        event.button !== 0 ||
        target !== pressedTarget ||
        !(target instanceof HTMLElement) ||
        !mainRef.current?.contains(target) ||
        target.closest(CATEGORY_KEEP_SELECTOR)
      ) {
        return;
      }

      // Clic sur la barre de défilement d’un bloc : ce n’est pas une zone vide.
      if (
        event.offsetX > target.clientWidth ||
        event.offsetY > target.clientHeight
      ) {
        return;
      }

      setQuickDateFilter("Tous");
      setFilters((currentFilters) =>
        currentFilters.status === "Tous"
          ? currentFilters
          : { ...currentFilters, status: "Tous" },
      );
    }

    document.addEventListener("pointerdown", rememberPressedTarget);
    document.addEventListener("click", clearCategoryOnEmptySpace);
    return () => {
      document.removeEventListener("pointerdown", rememberPressedTarget);
      document.removeEventListener("click", clearCategoryOnEmptySpace);
    };
  }, [isCategorySelected, activeTab, isNewLeadOpen]);

  useEffect(() => {
    if (!leadsCenterId) {
      setQuoteRights(null);
      return;
    }
    let alive = true;
    void loadCenterQuoteRights(leadsCenterId).then((rights) => {
      if (alive) setQuoteRights(rights as QuoteRights);
    });
    return () => {
      alive = false;
    };
  }, [leadsCenterId]);

  function openQuoteAfterStatus(lead: Lead | undefined, nextStatus: LeadStatus) {
    if (!lead || nextStatus !== "Devis" || lead.status === "Devis" || !quoteRights?.quotes) {
      return;
    }
    setQuoteLead({ ...lead, status: "Devis" });
  }

  function restoreLead(lead: Lead | undefined) {
    if (!lead) {
      return;
    }
    setLeadList((currentLeads) =>
      currentLeads.map((item) => (item.id === lead.id ? lead : item)),
    );
  }

  function shiftRemoteStatus(
    lead: Pick<Lead, "imported" | "createdDate" | "createdAt">,
    from: string,
    to: string,
    presence?: { fromPresent?: boolean; toPresent?: boolean },
  ) {
    if (activeTab !== "prospects" || lead.imported || from === to) {
      return;
    }
    setRemoteCrm((current) =>
      current
        ? applyCrmStatusShift(current, {
            from,
            to,
            createdDate: lead.createdDate,
            createdAt: lead.createdAt,
            today: todayIso(),
            filterStatus: filters.status,
            filterStatuses: filters.statuses,
            fromPresent: presence?.fromPresent,
            toPresent: presence?.toPresent,
          })
        : current,
    );
  }

  async function handleStatusChange(leadId: string, status: LeadStatus) {
    const leadBeforeUpdate = leadList.find((lead) => lead.id === leadId);

    setLeadList((currentLeads) =>
      currentLeads.map((lead) => {
        if (lead.id !== leadId || lead.status === status) {
          return lead;
        }

        const nextReminder = reminderDateAfterStatusChange(
          lead.reminderDate,
          lead.reminderDate,
        );

        return {
          ...lead,
          status,
          reminderDate: nextReminder,
          reminderTime: nextReminder ? lead.reminderTime : undefined,
          depositTracked:
            lead.depositTracked ||
            status === "Acompte envoyé" ||
            status === "Acompte en attente" ||
            status === "Acompte reçu" ||
            lead.status === "Acompte envoyé" ||
            lead.status === "Acompte en attente" ||
            lead.status === "Acompte reçu"
              ? true
              : lead.depositTracked,
          activityLog: [
            {
              id: crypto.randomUUID(),
              author: practitionerLabel(lead.commercial),
              date: formatActivityDate(),
              text: `Statut changé : ${lead.status} → ${status}.`,
              type: "status",
              occurredAt: new Date().toISOString(),
            },
            ...lead.activityLog,
          ],
        };
      })
    );

    if (!leadBeforeUpdate) {
      return;
    }

    shiftRemoteStatus(leadBeforeUpdate, leadBeforeUpdate.status, status);

    try {
      await trackSave(() => updateCrmLeadStatus(leadBeforeUpdate, status));
      openQuoteAfterStatus(leadBeforeUpdate, status);
      setStatusSaveError(null);
      setCrmNotice(
        ["Vendu", "Client converti"].includes(status)
          ? "Statut enregistré et fiche client synchronisée."
          : "Statut enregistré."
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Le statut n'a pas pu être enregistré.";
      restoreLead(leadBeforeUpdate);
      shiftRemoteStatus(leadBeforeUpdate, status, leadBeforeUpdate.status);
      setCrmNotice(null);
      // Le rechargement efface crmError : l’erreur est posée après.
      await refreshCrmLeads();
      setCrmError(message);
      setStatusSaveError(
        `Échec de l'enregistrement du statut « ${status} » pour ${leadBeforeUpdate.firstName} ${leadBeforeUpdate.lastName}`.trim() +
          ` : ${message}`,
      );
    }
  }

  async function handleAddActivity(leadId: string, text: string) {
    const comment = text.trim();
    if (!comment) {
      return true;
    }
    const pending = pendingCommentIdsRef.current.get(leadId);
    const eventId = pending?.text === comment ? pending.eventId : crypto.randomUUID();
    pendingCommentIdsRef.current.set(leadId, { text: comment, eventId });
    const leadBefore = leadList.find((lead) => lead.id === leadId);
    setLeadList((currentLeads) =>
      currentLeads.map((lead) => {
        if (lead.id !== leadId) {
          return lead;
        }
        const alreadyThere = lead.activityLog.some((activity) => activity.id === eventId);
        return {
          ...lead,
          updatedDate: todayIso(),
          latestComment: comment,
          activityLog: alreadyThere
            ? lead.activityLog
            : [
                {
                  id: eventId,
                  author: "Samantha",
                  date: formatActivityDate(),
                  text: comment,
                  type: "comment" as const,
                },
                ...lead.activityLog,
              ],
        };
      })
    );

    try {
      await trackSave(() => addCrmLeadActivity(leadId, comment, { eventId }));
      pendingCommentIdsRef.current.delete(leadId);
      setCrmNotice(comment.startsWith("SMS envoyé") ? "SMS envoyé." : "Commentaire enregistré.");
      return true;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Le commentaire n'a pas pu être enregistré.";
      restoreLead(leadBefore);
      setCrmNotice(null);
      await refreshCrmLeads();
      setCrmError(message);
      setStatusSaveError(`Commentaire non enregistré : ${message}`);
      return false;
    }
  }

  async function handleImportOrigin(leadIds: string[], imported: boolean) {
    const ids = new Set(leadIds);
    const changed = leadList.filter(
      (lead) => ids.has(lead.id) && Boolean(lead.imported) !== imported,
    );
    const leadsBefore = leadList;
    const remoteBefore = remoteCrm;
    setLeadList((currentLeads) =>
      currentLeads.map((lead) =>
        ids.has(lead.id)
          ? { ...lead, imported, importCandidate: undefined }
          : lead
      )
    );
    if (changed.length) {
      const today = todayIso();
      setRemoteCrm((current) => {
        if (!current) {
          return current;
        }
        return changed.reduce(
          (snapshot, lead) =>
            applyCrmImportShift(snapshot, {
              status: lead.status,
              imported,
              createdDate: lead.createdDate,
              createdAt: lead.createdAt,
              today,
              filterStatus: filters.status,
              filterStatuses: filters.statuses,
            }),
          current,
        );
      });
    }

    try {
      await trackSave(async () => {
        for (const leadId of leadIds) {
          await setCrmLeadImportOrigin(leadId, imported);
        }
      });
      setCrmNotice(
        imported
          ? `${leadIds.length} prospect${leadIds.length > 1 ? "s" : ""} classé${leadIds.length > 1 ? "s" : ""} dans CRM Imports.`
          : `${leadIds.length} prospect${leadIds.length > 1 ? "s" : ""} laissé${leadIds.length > 1 ? "s" : ""} dans CRM Leads.`
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Le classement n'a pas pu être enregistré.";
      setLeadList(leadsBefore);
      setRemoteCrm(remoteBefore);
      await refreshCrmLeads();
      setCrmError(message);
    }
  }

  async function handleQuickComment(leadId: string, text: string) {
    const comment = text.trim();

    if (!comment) {
      return true;
    }

    return handleAddActivity(leadId, comment);
  }

  async function handleDeleteStatus(leadId: string, activityId: string) {
    const leadBefore = leadList.find((lead) => lead.id === leadId);
    const storedHistory = fullHistoryRef.current.get(leadId);
    const history = storedHistory?.length
      ? storedHistory
      : leadBefore?.activityLog ?? [];
    const nextStatus = leadBefore
      ? statusAfterDeletedStatus(leadBefore.status, history, activityId)
      : null;

    if (storedHistory) {
      fullHistoryRef.current.set(
        leadId,
        storedHistory.filter((activity) => activity.id !== activityId),
      );
    }

    const paintedStatus = nextStatus || leadBefore?.status || "";
    setLeadList((currentLeads) =>
      currentLeads.map((lead) => {
        if (lead.id !== leadId) {
          return lead;
        }
        return {
          ...lead,
          status: nextStatus || lead.status,
          activityLog: lead.activityLog.filter((activity) => activity.id !== activityId),
        };
      }),
    );
    if (leadBefore && paintedStatus && paintedStatus !== leadBefore.status) {
      shiftRemoteStatus(leadBefore, leadBefore.status, paintedStatus);
    }

    try {
      const saved = await trackSave(() => deleteCrmLeadStatus(leadId, activityId));
      if (saved.status !== paintedStatus && leadBefore) {
        setLeadList((currentLeads) =>
          currentLeads.map((lead) =>
            lead.id === leadId ? { ...lead, status: saved.status } : lead,
          ),
        );
        shiftRemoteStatus(leadBefore, paintedStatus || leadBefore.status, saved.status);
      }
      setCrmNotice("Statut retiré. Il ne compte plus dans les KPI.");
      setStatusSaveError(null);
      return true;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Le statut n'a pas pu être retiré.";
      if (storedHistory) {
        fullHistoryRef.current.set(leadId, storedHistory);
      }
      if (leadBefore) {
        restoreLead(leadBefore);
        if (paintedStatus && paintedStatus !== leadBefore.status) {
          shiftRemoteStatus(leadBefore, paintedStatus, leadBefore.status);
        }
      }
      setCrmNotice(null);
      await refreshCrmLeads();
      setCrmError(message);
      setStatusSaveError(`Statut non retiré : ${message}`);
      return false;
    }
  }

  async function handleDeleteActivity(leadId: string, activityId: string) {
    const leadBefore = leadList.find((lead) => lead.id === leadId);
    setLeadList((currentLeads) =>
      currentLeads.map((lead) => {
        if (lead.id !== leadId) {
          return lead;
        }
        const activityLog = lead.activityLog.filter(
          (activity) => activity.id !== activityId
        );
        return {
          ...lead,
          updatedDate: todayIso(),
          activityLog,
          latestComment:
            activityLog.find(
              (activity) => activity.type === "comment" && activity.text.trim()
            )?.text ?? "",
        };
      })
    );

    try {
      await trackSave(() => deleteCrmLeadComment(leadId, activityId));
      setCrmNotice("Activité supprimée.");
      return true;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "L'activité n'a pas pu être supprimée.";
      restoreLead(leadBefore);
      setCrmNotice(null);
      await refreshCrmLeads();
      setCrmError(message);
      setStatusSaveError(`Commentaire non supprimé : ${message}`);
      return false;
    }
  }

  async function handleDealAmountChange(leadId: string, amount: number) {
    const leadBefore = leadList.find((lead) => lead.id === leadId);
    setLeadList((currentLeads) =>
      currentLeads.map((lead) =>
        lead.id === leadId
          ? { ...lead, dealAmount: amount, updatedDate: todayIso() }
          : lead
      )
    );

    try {
      await trackSave(() => updateCrmLeadAmount(leadId, amount));
      setCrmNotice("Montant enregistré.");
    } catch (error) {
      restoreLead(leadBefore);
      setCrmError(
        error instanceof Error
          ? error.message
          : "Le montant n'a pas pu être enregistré."
      );
      await refreshCrmLeads();
    }
  }

  async function refreshBookedLeads() {
    const request = bookedRequestRef.current + 1;
    bookedRequestRef.current = request;
    setBookedLoading(true);
    setBookedError(null);
    try {
      const loaded = await loadBookedCrmLeads();
      if (
        bookedRequestRef.current === request &&
        loaded.centerId === centerIdRef.current
      ) {
        setBookedLeads(loaded.leads);
        setBookedCenterId(loaded.centerId);
      }
    } catch (error) {
      if (bookedRequestRef.current === request) {
        setBookedError(
          error instanceof Error
            ? error.message
            : "Les rendez-vous n'ont pas pu être chargés.",
        );
      }
    } finally {
      if (bookedRequestRef.current === request) {
        setBookedLoading(false);
      }
    }
  }

  useEffect(() => {
    if (
      activeTab !== "booked" ||
      (bookedLeads && bookedCenterId === leadsCenterId)
    ) {
      return;
    }
    void refreshBookedLeads();
  }, [activeTab, bookedLeads, bookedCenterId, leadsCenterId]);

  function patchVisitDate(leadId: string, date: string, time?: string) {
    setLeadList((currentLeads) =>
      currentLeads.map((lead) =>
        lead.id === leadId ? leadWithVisitDate(lead, date, time) : lead,
      ),
    );
    setBookedLeads((currentLeads) => {
      if (!currentLeads) {
        return currentLeads;
      }
      const known =
        currentLeads.find((lead) => lead.id === leadId) ||
        leadList.find((lead) => lead.id === leadId);
      const next = known
        ? currentLeads.some((lead) => lead.id === leadId)
          ? currentLeads.map((lead) =>
              lead.id === leadId ? leadWithVisitDate(lead, date, time) : lead,
            )
          : [...currentLeads, leadWithVisitDate(known, date, time)]
        : currentLeads.map((lead) =>
            lead.id === leadId ? leadWithVisitDate(lead, date, time) : lead,
          );
      return next.filter(isEverBookedLead).sort(compareBookedLeads);
    });
  }

  async function handleVisitDateChange(leadId: string, date: string) {
    const current =
      leadList.find((lead) => lead.id === leadId) ||
      bookedLeads?.find((lead) => lead.id === leadId);
    const time = current ? displayVisitTime(current) : "";
    patchVisitDate(leadId, date, time);
    try {
      await trackSave(() =>
        updateCrmLeadVisitDate(
          leadId,
          date,
          current ? displayVisitDate(current) : "",
          current?.appointments,
          time,
        ),
      );
      setCrmNotice("Date du rendez-vous enregistrée.");
    } catch (error) {
      restoreLead(current);
      if (current) {
        setBookedLeads((list) =>
          list
            ? list
                .map((item) => (item.id === current.id ? current : item))
                .filter(isEverBookedLead)
                .sort(compareBookedLeads)
            : list,
        );
      }
      setCrmError(
        error instanceof Error
          ? error.message
          : "La date du rendez-vous n'a pas pu être enregistrée.",
      );
      await refreshCrmLeads();
      if (bookedLeads) {
        await refreshBookedLeads();
      }
    }
  }

  async function handleVisitTimeChange(leadId: string, time: string) {
    const current =
      leadList.find((lead) => lead.id === leadId) ||
      bookedLeads?.find((lead) => lead.id === leadId);
    const date = current ? displayVisitDate(current) : "";
    if (!date) {
      setCrmError("Choisis d’abord la date du rendez-vous.");
      return;
    }
    patchVisitDate(leadId, date, time);
    try {
      await trackSave(() =>
        updateCrmLeadVisitDate(
          leadId,
          date,
          date,
          current?.appointments,
          time,
        ),
      );
      setCrmNotice("Heure du rendez-vous enregistrée.");
    } catch (error) {
      restoreLead(current);
      if (current) {
        setBookedLeads((list) =>
          list
            ? list
                .map((item) => (item.id === current.id ? current : item))
                .filter(isEverBookedLead)
                .sort(compareBookedLeads)
            : list,
        );
      }
      setCrmError(
        error instanceof Error
          ? error.message
          : "L'heure du rendez-vous n'a pas pu être enregistrée.",
      );
      await refreshCrmLeads();
      if (bookedLeads) {
        await refreshBookedLeads();
      }
    }
  }

  async function handleReminderDateChange(leadId: string, reminderDate: string) {
    const leadBefore = leadList.find((lead) => lead.id === leadId);
    setLeadList((currentLeads) =>
      currentLeads.map((lead) =>
        lead.id === leadId
          ? {
              ...lead,
              reminderDate: reminderDate || undefined,
              reminderTime: reminderDate ? lead.reminderTime : undefined,
              updatedDate: todayIso(),
            }
          : lead
      )
    );

    try {
      await trackSave(() => updateCrmLeadReminder(leadId, reminderDate));
      setCrmNotice("Rappel enregistré.");
      await refreshCrmLeads();
    } catch (error) {
      restoreLead(leadBefore);
      setCrmError(
        error instanceof Error
          ? error.message
          : "La date de rappel n'a pas pu être enregistrée."
      );
      await refreshCrmLeads();
    }
  }

  async function handleReminderTimeChange(leadId: string, reminderTime: string) {
    const leadBefore = leadList.find((lead) => lead.id === leadId);
    setLeadList((currentLeads) =>
      currentLeads.map((lead) =>
        lead.id === leadId
          ? {
              ...lead,
              reminderTime: reminderTime || undefined,
            }
          : lead
      )
    );

    try {
      await trackSave(() => updateCrmLeadReminderTime(leadId, reminderTime));
      setCrmNotice("Heure de relance enregistrée.");
    } catch (error) {
      restoreLead(leadBefore);
      setCrmError(
        error instanceof Error
          ? error.message
          : "L'heure de relance n'a pas pu être enregistrée."
      );
      await refreshCrmLeads();
    }
  }

  async function handleDepositReminderChange(
    leadId: string,
    index: DepositReminderIndex,
    datetimeLocal: string,
    comment = "",
  ) {
    const isoDatetime = fromDatetimeLocalValue(datetimeLocal);
    const note = comment.trim().slice(0, 500);
    const leadBefore = leadList.find((lead) => lead.id === leadId);
    setLeadList((currentLeads) =>
      currentLeads.map((lead) =>
        lead.id === leadId
          ? {
              ...lead,
              depositTracked: true,
              depositReminders: {
                ...(lead.depositReminders || {}),
                [index]: isoDatetime,
              },
              depositReminderNotes: {
                ...(lead.depositReminderNotes || {}),
                [index]: note,
              },
              updatedDate: todayIso(),
            }
          : lead,
      ),
    );

    try {
      await trackSave(() =>
        updateCrmLeadDepositReminder(leadId, index, isoDatetime, note),
      );
      setCrmNotice(`Relance acompte ${index} enregistrée.`);
    } catch (error) {
      restoreLead(leadBefore);
      setCrmError(
        error instanceof Error
          ? error.message
          : "La relance acompte n'a pas pu être enregistrée.",
      );
      await refreshCrmLeads();
    }
  }

  function handleCommercialChange(leadId: string, commercial: string) {
    const lead = leadList.find((item) => item.id === leadId);
    const nextName = practitionerLabel(commercial);
    setLeadList((currentLeads) =>
      currentLeads.map((item) =>
        item.id === leadId
          ? {
              ...item,
              commercial,
              updatedDate: todayIso(),
              activityLog: practitionerNamesMatch(nextName, item.commercial)
                ? item.activityLog
                : [
                    {
                      id: crypto.randomUUID(),
                      author: nextName,
                      date: formatActivityDate(),
                      text: `Praticienne : ${nextName}`,
                      type: "system" as const,
                      occurredAt: new Date().toISOString(),
                    },
                    ...item.activityLog,
                  ],
            }
          : item
      )
    );
    if (!lead) {
      return;
    }
    void trackSave(() => updateCrmLeadCommercial(lead, commercial)).catch((error) => {
      restoreLead(lead);
      setCrmError(
        error instanceof Error
          ? error.message
          : "La praticienne n'a pas pu être enregistrée.",
      );
      void refreshCrmLeads();
    });
  }

  async function handleUpdateLead(
    leadId: string,
    patch: {
      firstName: string;
      lastName: string;
      phone: string;
      email: string;
      birthDate: string;
      gender: string;
      address: string;
      postalCode: string;
      city: string;
      source: Lead["source"];
      campaign: string;
      treatment: string;
      commercial: string;
      status: LeadStatus;
      dealAmount: string;
      reminderDate: string;
      reminderTime: string;
      nextAction: string;
    }
  ) {
    const leadBeforeUpdate = leadList.find((lead) => lead.id === leadId);

    if (!leadBeforeUpdate) {
      return;
    }

    const dealAmount = Number(patch.dealAmount || 0);
    const nextStatus = patch.status;
    const statusChanged = leadBeforeUpdate.status !== nextStatus;
    const commercialChanged = !practitionerNamesMatch(
      patch.commercial,
      leadBeforeUpdate.commercial,
    );
    const nextCommercial = commercialChanged
      ? patch.commercial
      : leadBeforeUpdate.commercial;
    const nextReminder = statusChanged
      ? reminderDateAfterStatusChange(
          leadBeforeUpdate.reminderDate,
          patch.reminderDate,
        )
      : patch.reminderDate || undefined;

    if (statusChanged) {
      shiftRemoteStatus(leadBeforeUpdate, leadBeforeUpdate.status, nextStatus);
    }

    setLeadList((currentLeads) =>
      currentLeads.map((lead) => {
        if (lead.id !== leadId) {
          return lead;
        }

        return {
          ...lead,
          firstName: patch.firstName,
          lastName: patch.lastName,
          phone: patch.phone,
          email: patch.email,
          birthDate: patch.birthDate,
          gender: patch.gender,
          address: patch.address,
          postalCode: patch.postalCode,
          city: patch.city,
          source: patch.source,
          campaign: patch.campaign,
          treatment: patch.treatment,
          commercial: commercialChanged ? patch.commercial : lead.commercial,
          status: nextStatus,
          dealAmount: Number.isFinite(dealAmount) ? dealAmount : lead.dealAmount,
          reminderDate: nextReminder,
          reminderTime: nextReminder ? patch.reminderTime || undefined : undefined,
          nextAction: patch.nextAction,
          updatedDate: statusChanged ? lead.updatedDate : todayIso(),
          activityLog: statusChanged
            ? [
                {
                  id: crypto.randomUUID(),
                  author: practitionerLabel(nextCommercial),
                  date: formatActivityDate(),
                  text: `Statut changé : ${lead.status} → ${nextStatus}.`,
                  type: "status" as const,
                  occurredAt: new Date().toISOString(),
                },
                ...lead.activityLog,
              ]
            : lead.activityLog,
        };
      })
    );

    try {
      await trackSave(() => updateCrmLeadDetails(leadBeforeUpdate, {
        firstName: patch.firstName,
        lastName: patch.lastName,
        phone: patch.phone,
        email: patch.email,
        birthDate: patch.birthDate,
        gender: patch.gender,
        address: patch.address,
        postalCode: patch.postalCode,
        city: patch.city,
        treatment: patch.treatment,
        source: patch.source,
        campaign: patch.campaign,
        commercial: nextCommercial,
        status: nextStatus,
        dealAmount: Number.isFinite(dealAmount) ? dealAmount : leadBeforeUpdate.dealAmount,
        nextAction: patch.nextAction,
        reminderDate: nextReminder || "",
        reminderTime: nextReminder ? patch.reminderTime : "",
      }));
      if (patch.phone) {
        void syncBirthdaySms({
          birthDate: patch.birthDate,
          phone: patch.phone,
          firstName: patch.firstName,
          lastName: patch.lastName,
          enabled: Boolean(patch.birthDate),
        }).catch(() => null);
      }
      if (statusChanged) {
        setStatusSaveError(null);
        openQuoteAfterStatus(leadBeforeUpdate, nextStatus);
      }
      setCrmNotice("Fiche prospect enregistrée.");
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "La fiche n'a pas pu être enregistrée.";
      restoreLead(leadBeforeUpdate);
      if (statusChanged) {
        shiftRemoteStatus(leadBeforeUpdate, nextStatus, leadBeforeUpdate.status);
      }
      setCrmNotice(null);
      await refreshCrmLeads();
      setCrmError(message);
      if (statusChanged) {
        setStatusSaveError(
          `Échec de l'enregistrement du statut « ${nextStatus} » pour ${leadBeforeUpdate.firstName} ${leadBeforeUpdate.lastName}`.trim() +
            ` : ${message}`,
        );
      }
      throw error;
    }
  }

  async function handleMergeDuplicate(group: Array<{
    id: string;
    firstName: string;
    lastName: string;
    phone?: string;
    email?: string;
    createdAt?: string;
    createdDate?: string;
  }>) {
    const { kept: primaryLead, linked: duplicateLeads } = duplicateMergeTarget(group);

    if (!primaryLead || duplicateLeads.length === 0 || isMergingDuplicates) {
      return;
    }

    if (!leadsAreSureDuplicates(group)) {
      setCrmError(
        "Fusion refusée : ces fiches n'ont pas le même téléphone ni le même email."
      );
      return;
    }

    setIsMergingDuplicates(true);
    setCrmError(null);
    setCrmNotice(null);

    try {
      await mergeCrmDuplicateLeads(
        primaryLead.id,
        duplicateLeads.map((lead) => lead.id),
      );

      setLeadList((currentLeads) =>
        duplicateLeads.reduce(
          (leads, duplicateLead) =>
            mergeDuplicateLeads(leads, primaryLead.id, duplicateLead.id),
          currentLeads,
        ),
      );
      setSelectedLeadId(primaryLead.id);
      setCrmNotice(
        `${duplicateLeads.length + 1} fiches fusionnées vers ${primaryLead.firstName} ${primaryLead.lastName}.`,
      );
      setKpiReloadKey((key) => key + 1);
      await refreshCrmLeads();
    } catch (error) {
      setCrmError(
        error instanceof Error
          ? error.message
          : "Les fiches n'ont pas pu être fusionnées.",
      );
      await refreshCrmLeads();
    } finally {
      setIsMergingDuplicates(false);
    }
  }

  function handleDismissDuplicate(group: Array<{ id: string }>) {
    const key = duplicateLeadGroupKey(group);

    setDismissedDuplicateKeys((current) => {
      if (current.includes(key)) {
        return current;
      }

      const next = [...current, key];

      try {
        window.localStorage.setItem(
          CRM_DISMISSED_DUPLICATES_KEY,
          JSON.stringify(next)
        );
      } catch {
        // ignore quota / private mode
      }

      return next;
    });
  }

  function openNewLeadModal() {
    setNewLeadForm({
      ...emptyLeadForm,
      commercial: commercialNames[0] || "Équipe",
    });
    setIsNewLeadOpen(true);
  }

  async function handleNewLeadSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const optimisticLead: Lead = {
      id: crypto.randomUUID(),
      firstName: newLeadForm.firstName.trim(),
      lastName: newLeadForm.lastName.trim(),
      phone: newLeadForm.phone.trim(),
      email: newLeadForm.email.trim(),
      treatment: newLeadForm.treatment.trim(),
      source: newLeadForm.source.trim(),
      campaign: newLeadForm.campaign.trim(),
      commercial: newLeadForm.commercial,
      status: newLeadForm.status,
      dealAmount: newLeadForm.dealAmount,
      createdAt: `Aujourd'hui ${new Date().toLocaleTimeString("fr-FR", {
        hour: "2-digit",
        minute: "2-digit",
      })}`,
      createdDate: new Date().toISOString().slice(0, 10),
      updatedDate: new Date().toISOString().slice(0, 10),
      nextAction: newLeadForm.nextAction.trim() || "À contacter",
      reminderDate: newLeadForm.reminderDate || undefined,
      reminderTime: newLeadForm.reminderDate
        ? newLeadForm.reminderTime || undefined
        : undefined,
      activityLog: [
        {
          id: crypto.randomUUID(),
          author: "Système",
          date: formatActivityDate(),
          text: `Lead créé avec le statut ${newLeadForm.status}.`,
          type: "system",
        },
      ],
    };

    const remoteBefore = remoteCrm;
    setLeadList((currentLeads) => [optimisticLead, ...currentLeads]);
    setSelectedLeadId(optimisticLead.id);
    setIsNewLeadOpen(false);
    shiftRemoteStatus(optimisticLead, "", optimisticLead.status, {
      fromPresent: false,
    });

    try {
      const createdLead = await createCrmLead({
        firstName: newLeadForm.firstName,
        lastName: newLeadForm.lastName,
        phone: newLeadForm.phone,
        email: newLeadForm.email,
        treatment: newLeadForm.treatment,
        source: newLeadForm.source.trim(),
        campaign: newLeadForm.campaign.trim(),
        commercial: newLeadForm.commercial,
        status: newLeadForm.status,
        dealAmount: newLeadForm.dealAmount,
        nextAction: newLeadForm.nextAction,
        reminderDate: newLeadForm.reminderDate || undefined,
        reminderTime: newLeadForm.reminderDate
          ? newLeadForm.reminderTime || undefined
          : undefined,
      });

      setLeadList((currentLeads) => [
        createdLead,
        ...currentLeads.filter((lead) => lead.id !== optimisticLead.id),
      ]);
      setSelectedLeadId(createdLead.id);
      setCrmNotice("Prospect créé.");
    } catch (error) {
      setCrmError(
        error instanceof Error
          ? error.message
          : "Le prospect n'a pas pu être créé."
      );
      setLeadList((currentLeads) =>
        currentLeads.filter((lead) => lead.id !== optimisticLead.id)
      );
      setRemoteCrm(remoteBefore);
    }
  }

  return (
    <main
      ref={mainRef}
      className="min-h-screen bg-slate-100"
      data-sidebar-collapse-area="true"
    >
      {quoteLead && quoteRights?.quotes ? (
        <QuoteFollowUpDialog
          lead={quoteLead}
          rights={quoteRights}
          onClose={() => setQuoteLead(null)}
          onSaved={(sheet) => {
            setLeadList((current) =>
              current.map((item) =>
                item.id === quoteLead.id
                  ? {
                      ...item,
                      dealAmount: typeof sheet.amount === "number" ? sheet.amount : item.dealAmount,
                    }
                  : item,
              ),
            );
            setQuoteReloadKey((key) => key + 1);
            setCrmNotice(
              sheet.nextDueOn
                ? "Devis enregistré. La relance est dans la file d'échéances."
                : "Devis enregistré.",
            );
            setQuoteLead(null);
          }}
        />
      ) : null}
      <div className="w-full space-y-6 px-2 py-4 lg:px-2 lg:pt-5 lg:pb-3">
        <CRMHeader onNewLead={openNewLeadModal} />

        <section className="rounded-2xl border border-blue-100 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-black uppercase text-blue-700">
                CRM connecté
              </p>
              <p className="mt-1 text-sm font-semibold text-slate-600">
                Les prospects, statuts, rappels, montants et commentaires sont
                maintenant synchronisés avec la base Bookea.
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={refreshCrmLeads}
              disabled={isLoadingCrm}
            >
              {isLoadingCrm ? "Chargement..." : "Rafraîchir"}
            </Button>
          </div>

          {crmError ? (
            <p className="mt-3 rounded-xl border border-rose-100 bg-rose-50 px-4 py-3 text-sm font-bold text-rose-700">
              {crmError}
            </p>
          ) : null}

          {crmNotice ? (
            <p className="mt-3 rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-700">
              {crmNotice}
            </p>
          ) : null}
        </section>

        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200">
          <CRMTabButton
            active={activeTab === "prospects"}
            onClick={() => {
              setActiveTab("prospects");
              setIsLeadDetailsOpen(false);
            }}
          >
            Prospects
          </CRMTabButton>
          <CRMTabButton
            active={activeTab === "imports"}
            onClick={() => {
              setActiveTab("imports");
              setIsLeadDetailsOpen(false);
            }}
          >
            CRM Imports
            {remoteCrm
              ? remoteCrm.importedCount > 0
                ? ` (${remoteCrm.importedCount})`
                : ""
              : importedLeads.length > 0
                ? ` (${importedLeads.length})`
                : ""}
          </CRMTabButton>
          <CRMTabButton
            active={activeTab === "deposits"}
            onClick={() => {
              setActiveTab("deposits");
              setIsLeadDetailsOpen(false);
            }}
          >
            Gestion des acomptes
            {depositTabCount(
              remoteCrm ? remoteCrm.depositCount : null,
              depositLeads.length,
            ) > 0
              ? ` (${depositTabCount(
                  remoteCrm ? remoteCrm.depositCount : null,
                  depositLeads.length,
                )})`
              : ""}
          </CRMTabButton>
          <CRMTabButton
            active={activeTab === "kpi"}
            onClick={() => setActiveTab("kpi")}
          >
            KPI
          </CRMTabButton>
        </div>

        {activeTab === "prospects" && !remoteProspects && importCandidates.length > 0 ? (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-800">
            {importCandidates.length} prospect{importCandidates.length > 1 ? "s" : ""} ressemble{importCandidates.length > 1 ? "nt" : ""} à d’anciens imports, sans origine d’import enregistrée.{" "}
            <button
              type="button"
              className="font-black underline"
              onClick={() => {
                setActiveTab("imports");
                setIsLeadDetailsOpen(false);
              }}
            >
              Les vérifier dans CRM Imports
            </button>
          </p>
        ) : null}

        {activeTab === "imports" && importCandidates.length > 0 ? (
          <ImportCandidatesPanel
            leads={importCandidates}
            onClassify={handleImportOrigin}
          />
        ) : null}

        {activeTab === "prospects" ||
        activeTab === "imports" ||
        activeTab === "deposits" ? (
          <>
            <DashboardCards
              leads={scopeLeads}
              counts={remoteProspects ? remoteCrm?.counts : undefined}
              activeStatus={filters.status}
              activeQuickFilter={quickDateFilter}
              onQuickFilter={(quickFilter) => {
                const sameCategory =
                  quickDateFilter === quickFilter && filters.status === "Tous";
                setQuickDateFilter(quickFilter);
                setFilters((currentFilters) => ({
                  ...currentFilters,
                  status: "Tous",
                  search: sameCategory ? currentFilters.search : "",
                }));
                scrollToLeadList();
              }}
              onStatusFilter={(status) => {
                const sameCategory =
                  filters.status === status && quickDateFilter === "Tous";
                setQuickDateFilter("Tous");
                setFilters((currentFilters) => ({
                  ...currentFilters,
                  status,
                  search: sameCategory ? currentFilters.search : "",
                }));
                scrollToLeadList();
              }}
            />

            <Filters
              filters={filters}
              commercialOptions={commercialNames}
              sourceOptions={filterSourceOptions}
              campaignOptions={filterCampaignOptions}
              onFiltersChange={(nextFilters) => {
                setFilters((currentFilters) => {
                  const resolved =
                    typeof nextFilters === "function"
                      ? nextFilters(currentFilters)
                      : nextFilters;
                  if (resolved.status === currentFilters.status) {
                    return resolved;
                  }
                  return { ...resolved, search: "" };
                });
              }}
              onReset={() => setQuickDateFilter("Tous")}
              onNewLead={openNewLeadModal}
              statusOptions={statusOptions}
            />

            {activeTab === "deposits" ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-slate-600">
                  Phase acompte
                </span>
                {(
                  [
                    "Tous",
                    "En attente",
                    "Reçus",
                  ] as DepositPhaseFilter[]
                ).map((phase) => (
                  <button
                    key={phase}
                    type="button"
                    onClick={() => setDepositPhaseFilter(phase)}
                    className={
                      depositPhaseFilter === phase
                        ? "rounded-full bg-slate-900 px-3 py-1.5 text-xs font-bold text-white"
                        : "rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-600 hover:border-slate-300"
                    }
                  >
                    {phase}
                  </button>
                ))}
              </div>
            ) : null}

            {isLoadingCrm ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
                <p className="text-lg font-black text-slate-950">
                  Chargement du CRM...
                </p>
                <p className="mt-2 text-sm font-semibold text-slate-500">
                  Bookea récupère les prospects du centre.
                </p>
              </div>
            ) : activeTab === "imports" && importedLeads.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
                <p className="text-lg font-black text-slate-950">
                  Aucun prospect importé pour le moment
                </p>
                <p className="mt-2 text-sm font-semibold text-slate-500">
                  Les prospects ajoutés par import de fichier apparaîtront ici,
                  séparés des prospects des campagnes.
                </p>
              </div>
            ) : activeTab === "deposits" &&
              remoteCrm &&
              !depositListReady ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
                <p className="text-lg font-black text-slate-950">
                  Chargement des acomptes...
                </p>
                <p className="mt-2 text-sm font-semibold text-slate-500">
                  Bookea récupère les dossiers acompte du centre.
                </p>
              </div>
            ) : activeTab === "deposits" && depositLeads.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
                <p className="text-lg font-black text-slate-950">
                  Aucun acompte à suivre
                </p>
                <p className="mt-2 text-sm font-semibold text-slate-500">
                  Les prospects passés en « Acompte envoyé » apparaissent ici
                  automatiquement, sans doublon avec le CRM.
                </p>
              </div>
            ) : listIsEmpty ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
                <p className="text-lg font-black text-slate-950">
                  Aucun prospect pour le moment
                </p>
                <p className="mt-2 text-sm font-semibold text-slate-500">
                  Créez le premier prospect pour tester le CRM en conditions
                  réelles.
                </p>
                <Button type="button" className="mt-5" onClick={openNewLeadModal}>
                  Ajouter un prospect
                </Button>
              </div>
            ) : (
              <>
            {visibleDuplicateGroups.length > 0 && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-slate-900 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-black uppercase text-amber-700">
                      Doublons confirmés
                    </p>
                    <p className="mt-1 text-sm font-semibold text-slate-600">
                      La fiche la plus récente reste en haut, avec son statut.
                      L’ancienne s’y relie : ses statuts restent dans l’historique.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {visibleDuplicateGroups[0].map((lead, index) => (
                      <span
                        key={lead.id}
                        className="rounded-full bg-white px-3 py-2 text-sm font-bold text-slate-700"
                      >
                        {index + 1}. {lead.firstName} {lead.lastName}
                        {lead.treatment ? ` · ${lead.treatment}` : ""}
                        {lead.campaign && lead.campaign !== lead.treatment
                          ? ` · ${lead.campaign}`
                          : ""}
                        {lead.createdAt ? ` · ${lead.createdAt}` : ""}
                      </span>
                    ))}
                    <Button
                      type="button"
                      disabled={isMergingDuplicates}
                      onClick={() =>
                        handleMergeDuplicate(visibleDuplicateGroups[0])
                      }
                    >
                      {isMergingDuplicates
                        ? "Fusion en cours..."
                        : "Relier la fiche 1 à la plus récente"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isMergingDuplicates}
                      onClick={() =>
                        handleDismissDuplicate(visibleDuplicateGroups[0])
                      }
                    >
                      Non merci
                    </Button>
                  </div>
                </div>
              </div>
            )}

            <div
              id="crm-leads-results"
              className={
                isLeadDetailsOpen
                  ? "grid grid-cols-[minmax(0,1fr)_24rem] items-start gap-3"
                  : ""
              }
            >
              <section className="min-w-0">
                <ProspectsTable
                  leads={tableLeads}
                  remotePage={
                    remoteProspects && remoteCrm
                      ? {
                          total: remoteCrm.total,
                          page: remoteCrm.page,
                          pageSize: remoteCrm.pageSize,
                          onPage: (page) => {
                            remotePageRef.current = page;
                            void refreshCrmLeads();
                          },
                          onPageSize: () => {
                            remotePageRef.current = 0;
                            void refreshCrmLeads();
                          },
                        }
                      : undefined
                  }
                  sortBy={crmProspectListSort(filters)}
                  selectedLead={selectedLead}
                  isLeadDetailsOpen={isLeadDetailsOpen}
                  onSelectLead={(lead) => {
                    if (isLeadDetailsOpen && selectedLeadId === lead.id) {
                      setIsLeadDetailsOpen(false);
                      return;
                    }

                    setSelectedLeadId(lead.id);
                    setIsLeadDetailsOpen(true);
                  }}
                  onStatusChange={handleStatusChange}
                  onStatusDelete={handleDeleteStatus}
                  onCommentAdd={handleQuickComment}
                  onCommentDelete={handleDeleteActivity}
                  onEditQuote={(lead) => setQuoteLead(lead)}
                  onDealAmountChange={handleDealAmountChange}
                  onReminderDateChange={handleReminderDateChange}
                  onReminderTimeChange={handleReminderTimeChange}
                  onCommercialChange={handleCommercialChange}
                  commercialOptions={commercialOptions}
                  statusOptions={statusOptions}
                  showDepositReminders={activeTab === "deposits"}
                  onDepositReminderChange={handleDepositReminderChange}
                  showVisitDate={activeTab === "prospects"}
                  onVisitDateChange={handleVisitDateChange}
                  onVisitTimeChange={handleVisitTimeChange}
                  whatsApp={
                    isRecontactCategory
                      ? { state: whatsAppState, byLead: whatsAppByLead }
                      : undefined
                  }
                  resetKey={tablePageResetKey}
                />
              </section>

              {isLeadDetailsOpen && (
              <div ref={ficheColumnRef} className="relative min-h-[50vh] min-w-0">
                <aside
                  ref={ficheRef}
                  data-lead-fiche="true"
                  className="z-30 overflow-y-auto overscroll-contain"
                  style={
                    ficheBox
                      ? {
                          position: "fixed",
                          top: ficheBox.top,
                          left: ficheBox.left,
                          width: ficheBox.width,
                          bottom: FICHE_BOTTOM_GAP,
                        }
                      : undefined
                  }
                >
                  <LeadDetails
                    lead={selectedLead}
                    onAddActivity={handleAddActivity}
                    onDeleteActivity={handleDeleteActivity}
                    onUpdateLead={handleUpdateLead}
                    onClose={() => setIsLeadDetailsOpen(false)}
                    commercialOptions={commercialOptions}
                    statusOptions={statusOptions}
                    whatsAppMessages={
                      whatsAppState === "ready"
                        ? whatsAppByLead.get(selectedLead.id)?.messages ?? []
                        : whatsAppState
                    }
                    quoteRights={quoteRights}
                    quoteReloadKey={quoteReloadKey}
                    onEditQuote={() => setQuoteLead(selectedLead)}
                  />
                </aside>
              </div>
              )}
            </div>
              </>
            )}
          </>
        ) : (
          <div className="space-y-4">
            <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
              {(
                [
                  ["campaigns", "Campagnes"],
                  ["imports", "Imports"],
                ] as const
              ).map(([scope, label]) => (
                <button
                  key={scope}
                  type="button"
                  onClick={() => setKpiScope(scope)}
                  className={
                    kpiScope === scope
                      ? "rounded-lg bg-violet-600 px-3 py-1.5 text-sm font-bold text-white"
                      : "rounded-lg px-3 py-1.5 text-sm font-bold text-slate-500 hover:text-slate-900"
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            {!crmLoadSettled ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
                <p className="text-lg font-black text-slate-950">
                  Chargement des statistiques...
                </p>
                <p className="mt-2 text-sm font-semibold text-slate-500">
                  Bookea lit les totaux du centre.
                </p>
              </div>
            ) : (
            <KPIDashboard
              key={kpiScope}
              leads={
                remoteCrm
                  ? []
                  : kpiScope === "imports"
                    ? importedLeads
                    : campaignLeads
              }
              sqlStats={
                remoteCrm && leadsCenterId
                  ? {
                      centerId: leadsCenterId,
                      timeZone:
                        timezoneForCenter({ name: leadsCenterName }) ||
                        "Europe/Paris",
                      scope: kpiScope,
                      reloadKey: kpiReloadKey,
                    }
                  : null
              }
            />
            )}
          </div>
        )}
      </div>

      {isNewLeadOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-6 backdrop-blur-sm"
          data-lead-form="true"
        >
          <form
            onSubmit={handleNewLeadSubmit}
            className="w-full max-w-2xl rounded-2xl bg-white p-6 shadow-2xl"
          >
            <div className="mb-6">
              <h2 className="text-2xl font-bold text-slate-950">
                Nouveau prospect
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Ajoutez un lead dans Bookea. Il apparaîtra directement dans la
                liste.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Prénom">
                <Input
                  required
                  value={newLeadForm.firstName}
                  onChange={(event) =>
                    setNewLeadForm((form) => ({
                      ...form,
                      firstName: event.target.value,
                    }))
                  }
                />
              </FormField>

              <FormField label="Nom">
                <Input
                  required
                  value={newLeadForm.lastName}
                  onChange={(event) =>
                    setNewLeadForm((form) => ({
                      ...form,
                      lastName: event.target.value,
                    }))
                  }
                />
              </FormField>

              <FormField label="Téléphone">
                <Input
                  required
                  value={newLeadForm.phone}
                  onChange={(event) =>
                    setNewLeadForm((form) => ({
                      ...form,
                      phone: event.target.value,
                    }))
                  }
                />
              </FormField>

              <FormField label="Email">
                <Input
                  type="email"
                  value={newLeadForm.email}
                  onChange={(event) =>
                    setNewLeadForm((form) => ({
                      ...form,
                      email: event.target.value,
                    }))
                  }
                />
              </FormField>

              <FormField label="Soin demandé">
                <Input
                  required
                  value={newLeadForm.treatment}
                  onChange={(event) =>
                    setNewLeadForm((form) => ({
                      ...form,
                      treatment: event.target.value,
                    }))
                  }
                />
              </FormField>

              <FormField label="Prochaine action">
                <Input
                  value={newLeadForm.nextAction}
                  onChange={(event) =>
                    setNewLeadForm((form) => ({
                      ...form,
                      nextAction: event.target.value,
                    }))
                  }
                />
              </FormField>

              <FormField label="Date de rappel">
                <div className="flex gap-2">
                  <Input
                    type="date"
                    aria-label="Date de relance"
                    value={newLeadForm.reminderDate}
                    onChange={(event) =>
                      setNewLeadForm((form) => ({
                        ...form,
                        reminderDate: event.target.value,
                        reminderTime: event.target.value ? form.reminderTime : "",
                      }))
                    }
                  />
                  <Input
                    type="time"
                    aria-label="Heure de relance"
                    value={newLeadForm.reminderTime}
                    onChange={(event) =>
                      setNewLeadForm((form) => ({
                        ...form,
                        reminderTime: event.target.value,
                      }))
                    }
                    className="w-[7.5rem] shrink-0"
                  />
                </div>
              </FormField>

              <FormField label="Source">
                <Select
                  value={newLeadForm.source}
                  onChange={(value) =>
                    setNewLeadForm((form) => ({
                      ...form,
                      source: value,
                    }))
                  }
                  options={newLeadSourceOptions}
                />
              </FormField>

              <FormField label="Campagne">
                <Input
                  value={newLeadForm.campaign}
                  placeholder="Nom de la campagne"
                  list="new-lead-campaigns"
                  onChange={(event) =>
                    setNewLeadForm((form) => ({
                      ...form,
                      campaign: event.target.value,
                    }))
                  }
                />
                <datalist id="new-lead-campaigns">
                  {newLeadCampaignOptions.map((campaign) => (
                    <option key={campaign} value={campaign} />
                  ))}
                </datalist>
              </FormField>

              <FormField label="Commercial">
                <Select
                  value={newLeadForm.commercial}
                  onChange={(value) =>
                    setNewLeadForm((form) => ({ ...form, commercial: value }))
                  }
                  options={commercialSelectOptions(
                    commercialNames,
                    newLeadForm.commercial,
                  )}
                />
              </FormField>

              <FormField label="Statut">
                <Select
                  value={newLeadForm.status}
                  onChange={(value) =>
                    setNewLeadForm((form) => ({
                      ...form,
                      status: value as LeadStatus,
                    }))
                  }
                  options={statusOptions}
                />
              </FormField>

              <FormField label="Montant de la cure (€)">
                <Input
                  min="0"
                  placeholder="0"
                  type="number"
                  value={newLeadForm.dealAmount || ""}
                  onChange={(event) =>
                    setNewLeadForm((form) => ({
                      ...form,
                      dealAmount: Number(event.target.value),
                    }))
                  }
                />
              </FormField>
            </div>

            <div className="mt-6 flex justify-end gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsNewLeadOpen(false)}
              >
                Annuler
              </Button>
              <Button type="submit">Ajouter le prospect</Button>
            </div>
          </form>
        </div>
      )}

      {statusSaveError ? (
        <div
          role="alert"
          className="fixed bottom-4 right-4 z-[300] flex max-w-sm items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-bold text-rose-700 shadow-xl"
        >
          <p className="flex-1">{statusSaveError}</p>
          <button
            type="button"
            aria-label="Fermer"
            onClick={() => setStatusSaveError(null)}
            className="shrink-0 text-rose-500 hover:text-rose-700"
          >
            ×
          </button>
        </div>
      ) : null}
    </main>
  );
}

function CRMTabButton({
  active,
  children,
  onClick,
}: {
  active: boolean;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`border-b-2 px-4 py-3 text-sm font-bold transition-colors ${
        active
          ? "border-violet-600 text-violet-700"
          : "border-transparent text-slate-500 hover:text-slate-900"
      }`}
    >
      {children}
    </button>
  );
}

function ImportCandidatesPanel({
  leads,
  onClassify,
}: {
  leads: Lead[];
  onClassify: (leadIds: string[], imported: boolean) => void;
}) {
  return (
    <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-slate-900 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-black uppercase text-amber-700">
            À vérifier avant classement
          </p>
          <p className="mt-1 max-w-2xl text-sm font-semibold text-slate-600">
            Ces prospects ressemblent à d’anciens imports, mais aucune origine
            d’import n’a été enregistrée pour eux. Ils restent dans CRM Leads
            tant que vous ne les avez pas classés.
          </p>
        </div>
        <Button
          type="button"
          onClick={() => onClassify(leads.map((lead) => lead.id), true)}
        >
          Tout classer dans Imports ({leads.length})
        </Button>
      </div>
      <ul className="mt-3 max-h-72 divide-y divide-amber-100 overflow-y-auto rounded-xl bg-white">
        {leads.map((lead) => (
          <li
            key={lead.id}
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
          >
            <span className="min-w-0">
              <span className="font-bold text-slate-900">
                {lead.firstName} {lead.lastName}
              </span>
              <span className="text-slate-500">
                {lead.phone ? ` · ${lead.phone}` : ""} · reçu le {lead.createdAt}
                {lead.campaign ? ` · ${lead.campaign}` : ""}
              </span>
              <span className="block text-xs font-semibold text-amber-700">
                {lead.importCandidate}
              </span>
            </span>
            <span className="flex shrink-0 gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => onClassify([lead.id], true)}
              >
                Classer dans Imports
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onClassify([lead.id], false)}
              >
                Laisser dans Leads
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function FormField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="space-y-1.5">
      <span className="text-sm font-semibold text-slate-700">{label}</span>
      {children}
    </label>
  );
}

function Select({
  value,
  options,
  onChange,
}: {
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  return (
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-8 w-full rounded-lg border border-input bg-white px-2.5 py-1 text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  );
}

function isLeadStatusFilter(value: string): value is ProspectFilters["status"] {
  return (
    value === "Tous" ||
    leadStatuses.includes(value as LeadStatus) ||
    sallanchesOnlyLeadStatuses.includes(value as LeadStatus) ||
    gaillardOnlyLeadStatuses.includes(value as LeadStatus)
  );
}

function isQuickDateFilter(value: string): value is QuickDateFilter {
  return (
    value === "Tous" ||
    value === "Aujourd'hui" ||
    value === "Hier" ||
    value === "7 derniers jours" ||
    value === "Ce mois" ||
    value === "RDV aujourd'hui" ||
    value === "RDV hier" ||
    value === "RDV 7 jours" ||
    value === "RDV ce mois" ||
    value === "Acompte reçu aujourd'hui"
  );
}

function formatActivityDate() {
  return `Aujourd'hui ${new Date().toLocaleTimeString("fr-FR", {
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

function isDateInRange(date: string, startDate: string, endDate: string) {
  if (!startDate && !endDate) {
    return true;
  }

  if (startDate && date < startDate) {
    return false;
  }

  if (endDate && date > endDate) {
    return false;
  }

  return true;
}

function getLeadUpdatedDate(lead: Lead) {
  if (lead.updatedDate) {
    return lead.updatedDate;
  }

  const latestActivityDate = lead.activityLog
    .map((activity) => activityDateToIso(activity.date))
    .find(Boolean);

  return latestActivityDate ?? lead.createdDate;
}

function activityDateToIso(date: string) {
  const normalizedDate = date.toLowerCase();

  if (normalizedDate.includes("aujourd")) {
    return todayIso();
  }

  if (normalizedDate.includes("hier")) {
    return addDaysIso(todayIso(), -1);
  }

  const shortDateMatch = date.match(/^(\d{1,2})\/(\d{1,2})/);

  if (!shortDateMatch) {
    return null;
  }

  const [, day, month] = shortDateMatch;
  const year = new Date().getFullYear();

  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}
