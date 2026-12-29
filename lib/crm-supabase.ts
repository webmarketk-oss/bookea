import { parseQuoteNote, QUOTE_EVENT, quotePublicSummary, quoteRights } from "@/api/seya/v2/quote-sheet";
import { getActiveCenterContext, readActiveCenterId } from "@/lib/center-access";
import { invoicePaymentAmounts } from "@/lib/client-balance";
import {
  isReminderDueOn,
  isRdvBookedStatus,
  reminderDateAfterStatusChange,
  statusAfterDeletedStatus,
  toDateOnlyIso,
  toLocalIsoDate,
} from "@/lib/crm-stats";
import { belongsOnClientFiche, isHiddenAgendaBlockClient } from "@/lib/appointment-position-status";
import { sanitizePersonName } from "@/lib/seya-person-name";
import {
  formatCenterLeadDateTime,
  timezoneForCenter,
} from "@/lib/center-timezone";
import { callConsentByLead, callConsentFromNotes } from "@/lib/call-consent";
import {
  joinOfferLabels,
  leadImportToolFromEvents,
  leadSourceFromStored,
  systemeIoCareLabel,
  visibleReceptionNote,
  OFFER_EVENT,
  offersFromEvents,
} from "@/lib/lead-offer";
import { duplicateEventIdError, withStoredComment } from "@/lib/lead-comment";
import {
  IMPORT_ORIGIN_EVENT,
  importOriginNote,
  leadImportOrigin,
} from "@/lib/lead-import-origin";
import {
  ACOMPTE_RELANCE_EVENT,
  ACOMPTE_SUIVI_EVENT,
  DEPOSIT_STATUSES,
  isAcompteDepositEvent,
  depositReminderComment,
  parseDepositReminderNotes,
  parseDepositReminders,
  parseDepositTracked,
  type DepositReminderIndex,
} from "@/lib/crm-deposit";
import { decideCrmStatusWrite } from "@/lib/crm-status-write";
import {
  closeSeyaThreadsForCrmStatus,
  enqueueSeyaSync,
} from "@/lib/seya-close-booking";
import { requestSeyaAutomation } from "@/lib/seya-automation-notify";
import { createClient } from "@/lib/supabase";
import { normalizeLeadStatus } from "@/lib/lead-statuses";
import {
  appointmentIdForVisitDate,
  bookedHistoryStatuses,
  isEverBookedLead,
  parseVisitDate,
  parseVisitTime,
  RDV_DATE_EVENT,
  visitEventValue,
} from "@/lib/crm-rdv";
import {
  authorFromStatusNote,
  COMMERCIAL_EVENT,
  latestAssignedPractitioner,
  normalizePractitionerName,
  practitionerLabel,
  practitionerNamesMatch,
  statusChangeNote,
  visibleStatusChangeText,
} from "@/lib/lead-practitioner";
import { threadWhatsAppMessages, type WhatsAppThread } from "@/lib/lead-whatsapp";
import {
  loadConversationList,
  loadTableConversations,
  readsFromTable,
  withConversationSource,
} from "@/api/seya/conversation-source";
import type {
  Lead,
  LeadActivity,
  LeadAppointment,
  LeadAppointmentOutcome,
  LeadStatus,
} from "@/types/lead";

type SupabaseClient = ReturnType<typeof createClient>;

type CrmCenterContext = {
  centerId: string;
  centerName: string;
  centerSlug: string;
};

type LeadSource = Lead["source"];

const clientLeadStatuses: LeadStatus[] = ["Vendu", "Client converti"];

type LeadRow = {
  id: string;
  center_id: string;
  client_id: string | null;
  source_id: string | null;
  campaign_id: string | null;
  service_id: string | null;
  status: string;
  recall_date: string | null;
  recall_time: string | null;
  next_action: string | null;
  latest_comment: string | null;
  amount_cure_ttc: number | string | null;
  created_at: string;
  updated_at: string;
  last_activity_at: string;
  clients: Relation<{
    first_name: string | null;
    last_name: string | null;
    phone: string | null;
    email: string | null;
    birthdate: string | null;
    gender: string | null;
    address_line1: string | null;
    postal_code: string | null;
    city: string | null;
  }>;
  lead_sources: Relation<{ name: string | null; slug: string | null }>;
  campaigns: Relation<{ name: string | null }>;
  services: Relation<{ name: string | null }>;
  profiles: Relation<{ full_name: string | null }>;
  centers?: Relation<{ name: string | null }>;
  lead_events:
    | Array<{
        id: string;
        event_type: string;
        from_value: string | null;
        to_value: string | null;
        note: string | null;
        created_at: string;
      }>
    | null;
};

type Relation<T> = T | T[] | null;

export type CrmClientStatus = "Actif" | "Cure en cours" | "À relancer" | "Inactif";

export type CrmClientNote = {
  id: string;
  author: string;
  date: string;
  text: string;
  visibility?: "private" | "shared";
};

export type CrmClientCare = {
  id: string;
  label: string;
  date: string;
  amount: number;
  paid: number;
  status: "Payé" | "Acompte" | "À encaisser";
};

export type CrmClientDocument = {
  id: string;
  label: string;
  date: string;
  status: "À signer" | "Signé" | "À envoyer" | "Validé";
  type: "Consentement" | "Devis" | "Facture" | "Fiche cure";
};

export type CrmClient = {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  birthDate: string;
  gender: string;
  address: string;
  postalCode: string;
  city: string;
  mainCare: string;
  category: string;
  source: string;
  campaign: string;
  status: CrmClientStatus;
  commercial: string;
  nextAppointment: string;
  lastVisit: string;
  createdDate: string;
  totalSpent: number;
  balanceDue: number;
  notes: CrmClientNote[];
  cares: CrmClientCare[];
  documents: CrmClientDocument[];
};

type ClientRow = {
  id: string;
  center_id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  birthdate: string | null;
  gender: string | null;
  address_line1: string | null;
  postal_code: string | null;
  city: string | null;
  private_note: string | null;
  shared_note: string | null;
  status: string | null;
  created_at: string;
  updated_at: string;
  lead_sources: Relation<{ name: string | null }>;
  campaigns: Relation<{ name: string | null }>;
  leads:
    | Array<{
        id: string;
        status: string | null;
        amount_cure_ttc: number | string | null;
        created_at: string;
        services: Relation<{ name: string | null }>;
      }>
    | null;
  appointments:
    | Array<{
        id: string;
        appointment_date: string;
        starts_at: string;
        duration_minutes: number;
        status: string;
        notes?: string | null;
        services: Relation<{ name: string | null }>;
        practitioners: Relation<{ first_name: string | null; last_name: string | null }>;
        rooms: Relation<{ name: string | null }>;
      }>
    | null;
  invoices:
    | Array<{
        id: string;
        type: string;
        status: string;
        total_ttc: number | string | null;
        paid_amount: number | string | null;
        balance_due: number | string | null;
        issued_on: string;
      }>
    | null;
  documents:
    | Array<{
        id: string;
        folder_name: string | null;
        name: string;
        status: string;
        file_type: string | null;
        created_at: string;
      }>
    | null;
};

export type CrmClientInput = Omit<
  CrmClient,
  "id" | "notes" | "cares" | "documents"
>;

export type NewCrmLeadInput = {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  birthDate?: string;
  gender?: string;
  address?: string;
  postalCode?: string;
  city?: string;
  treatment: string;
  source: LeadSource;
  campaign: string;
  commercial?: string;
  status: LeadStatus;
  dealAmount: number;
  nextAction: string;
  reminderDate?: string;
  reminderTime?: string;
  comment?: string;
  createdAt?: string;
  skipNotify?: boolean;
  skipReload?: boolean;
};

const sourceFallback: LeadSource = "Non renseignée";

let crmWriteQueue: Promise<unknown> = Promise.resolve();

function trackCrmWrite<T>(work: Promise<T>): Promise<T> {
  crmWriteQueue = Promise.allSettled([crmWriteQueue, work]).then(() => undefined);
  return work;
}

export function flushCrmWrites() {
  return crmWriteQueue;
}

type CrmLeadsSnapshot = {
  centerId: string;
  centerName: string;
  leads: Lead[];
};

let crmLeadsSnapshot: CrmLeadsSnapshot | null = null;
let crmLeadsSnapshotWatchesSignOut = false;

export function readCrmLeadsSnapshot() {
  if (!crmLeadsSnapshot || crmLeadsSnapshot.centerId !== readActiveCenterId()) {
    return null;
  }
  return crmLeadsSnapshot;
}

export function saveCrmLeadsSnapshot(snapshot: CrmLeadsSnapshot) {
  crmLeadsSnapshot = snapshot;
  if (!crmLeadsSnapshotWatchesSignOut) {
    crmLeadsSnapshotWatchesSignOut = true;
    createClient().auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        crmLeadsSnapshot = null;
      }
    });
  }
}

// Événements utiles à la liste (statuts, KPI, imports, acomptes, RDV, praticienne, offres).
// Les commentaires — le gros du volume — ne sont lus qu’à l’ouverture de la fiche.
const LIST_EVENT_TYPES = [
  "status",
  "system",
  "call_consent",
  IMPORT_ORIGIN_EVENT,
  OFFER_EVENT,
  RDV_DATE_EVENT,
  COMMERCIAL_EVENT,
  ACOMPTE_RELANCE_EVENT,
  ACOMPTE_SUIVI_EVENT,
];

type CrmLeadsResult = {
  center: CrmCenterContext;
  leads: Lead[];
};

let crmLeadsInFlight: { centerId: string; promise: Promise<CrmLeadsResult> } | null = null;

/** Liste CRM du centre ouvert. Deux écrans qui la demandent en même temps partagent la même lecture. */
export async function loadCrmLeads(): Promise<CrmLeadsResult> {
  const centerId = readActiveCenterId() || "";
  if (crmLeadsInFlight && crmLeadsInFlight.centerId === centerId) {
    return crmLeadsInFlight.promise;
  }
  const promise = readCrmLeads().finally(() => {
    if (crmLeadsInFlight?.promise === promise) {
      crmLeadsInFlight = null;
    }
  });
  crmLeadsInFlight = { centerId, promise };
  return promise;
}

let recallTimeSupported = true;

function leadsSelect(select: string) {
  return recallTimeSupported ? select : select.replace(/\n\s*recall_time,/g, "");
}

function missingRecallTime(message: string) {
  return /recall_time/i.test(message) && /does not exist|schema cache|could not find/i.test(message);
}

function withoutRecallTime(fields: Record<string, unknown>) {
  if (!("recall_time" in fields)) {
    return fields;
  }
  const next = { ...fields };
  delete next.recall_time;
  return next;
}

async function withRecallTimeSelect<T>(
  select: string,
  run: (select: string) => Promise<T>,
): Promise<T> {
  try {
    return await run(leadsSelect(select));
  } catch (error) {
    if (error instanceof Error && missingRecallTime(error.message) && recallTimeSupported) {
      recallTimeSupported = false;
      return run(leadsSelect(select));
    }
    throw error;
  }
}

async function readCrmLeads(): Promise<CrmLeadsResult> {
  const supabase = createClient();
  const context = await getCrmCenterContext(supabase);

  const appointmentsQuery = loadCenterAppointments(supabase, context.centerId);
  // Supabase renvoie au plus 1 000 lignes par requête : au-delà, les prospects arrivent par paquets.
  const rows = await withRecallTimeSelect(LEAD_LIST_SELECT, (select) =>
    fetchAllRows<LeadRow>((start, end) =>
      supabase
        .from("leads")
        .select(select)
        .eq("center_id", context.centerId)
        .in("lead_events.event_type", LIST_EVENT_TYPES)
        .order("last_activity_at", { ascending: false })
        .order("id", { ascending: true })
        .range(start, end) as unknown as PromiseLike<{
        data: LeadRow[] | null;
        error: { message: string } | null;
      }>,
    ),
  );
  const appointmentsByLead = groupLeadAppointments(
    await appointmentsQuery,
    rows,
  );
  const consentByLead = await loadStoredCallConsents(
    supabase,
    context.centerId,
    rows.map((row) => row.id),
  );

  return {
    center: context,
    leads: rows.map((row): Lead => {
      const lead = toLead(row, { name: context.centerName, slug: context.centerSlug });
      const callConsent = lead.callConsent || consentByLead.get(row.id);
      return {
        ...lead,
        ...(callConsent ? { callConsent } : {}),
        appointments: appointmentsByLead.get(row.id) ?? [],
      };
    }),
  };
}

export async function loadCrmLeadPage(input: {
  page: number;
  pageSize: number;
  statuses: string[] | null;
  imported: boolean | null;
  createdFrom?: string | null;
  createdTo?: string | null;
  rdvFrom?: string | null;
  rdvTo?: string | null;
  today: string;
  timeZone: string;
  sortBy?: "created" | "updated" | "followup";
}): Promise<{ center: CrmCenterContext; leads: Lead[]; total: number }> {
  const supabase = createClient();
  const context = await getCrmCenterContext(supabase);
  const pageSize = Math.min(100, Math.max(1, input.pageSize));
  const offset = Math.max(0, input.page) * pageSize;
  const { data, error } = await supabase.rpc("bookea_lead_page", {
    p_center_id: context.centerId,
    p_offset: offset,
    p_limit: pageSize,
    p_statuses: input.statuses,
    p_imported: input.imported,
    p_created_from: input.createdFrom || null,
    p_created_to: input.createdTo || null,
    p_rdv_from: input.rdvFrom || null,
    p_rdv_to: input.rdvTo || null,
    p_today: input.today,
    p_timezone: input.timeZone || "Europe/Paris",
    p_sort:
      input.sortBy === "updated"
        ? "updated"
        : input.sortBy === "followup"
          ? "followup"
          : "created",
  });
  if (error) {
    throw new Error(error.message);
  }
  const pageRows = (data || []) as Array<{ id: string; total: number | string }>;
  const total = Number(pageRows[0]?.total || 0);
  const ids = pageRows.map((row) => String(row.id)).filter(Boolean);
  const leads = await hydrateCrmLeadIds(supabase, context, ids);
  return { center: context, total, leads };
}

let leadSearchState: "unknown" | "ready" | "missing" = "unknown";

export function leadSearchUnavailable() {
  return leadSearchState === "missing";
}

export function leadSearchReady() {
  return leadSearchState === "ready";
}

function rpcIsMissing(error: { code?: string; message?: string } | null) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return (
    code === "PGRST202" ||
    code === "42883" ||
    /could not find the function|schema cache|does not exist/i.test(message)
  );
}

function textList(values?: string[] | null) {
  const list = (values || []).map((item) => String(item || "").trim()).filter(Boolean);
  return list.length ? list : null;
}

/** Recherche serveur. Si la fonction n'est pas installée, l'appelant relit la liste complète. */
export async function loadCrmLeadSearch(input: {
  page: number;
  pageSize: number;
  statuses: string[] | null;
  imported: boolean | null;
  createdFrom?: string | null;
  createdTo?: string | null;
  rdvFrom?: string | null;
  rdvTo?: string | null;
  today: string;
  timeZone: string;
  sortBy?: "created" | "updated" | "followup";
  search?: string;
  sources?: string[];
  campaigns?: string[];
  commercials?: string[];
  updatedFrom?: string | null;
  updatedTo?: string | null;
}): Promise<{ center: CrmCenterContext; leads: Lead[]; total: number }> {
  if (leadSearchState === "missing") {
    throw new Error("bookea_lead_search indisponible");
  }
  const supabase = createClient();
  const context = await getCrmCenterContext(supabase);
  const pageSize = Math.min(100, Math.max(1, input.pageSize));
  const offset = Math.max(0, input.page) * pageSize;
  const { data, error } = await supabase.rpc("bookea_lead_search", {
    p_center_id: context.centerId,
    p_offset: offset,
    p_limit: pageSize,
    p_statuses: input.statuses,
    p_imported: input.imported,
    p_created_from: input.createdFrom || null,
    p_created_to: input.createdTo || null,
    p_rdv_from: input.rdvFrom || null,
    p_rdv_to: input.rdvTo || null,
    p_today: input.today,
    p_timezone: input.timeZone || "Europe/Paris",
    p_sort:
      input.sortBy === "updated"
        ? "updated"
        : input.sortBy === "followup"
          ? "followup"
          : "created",
    p_search: String(input.search || "").trim() || null,
    p_sources: textList(input.sources),
    p_campaigns: textList(input.campaigns),
    p_commercials: textList(input.commercials),
    p_updated_from: input.updatedFrom || null,
    p_updated_to: input.updatedTo || null,
  });
  if (error) {
    if (rpcIsMissing(error)) {
      leadSearchState = "missing";
    }
    throw new Error(error.message);
  }
  leadSearchState = "ready";
  const pageRows = (data || []) as Array<{ id: string; total: number | string }>;
  const total = Number(pageRows[0]?.total || 0);
  const ids = pageRows.map((row) => String(row.id)).filter(Boolean);
  const leads = await hydrateCrmLeadIds(supabase, context, ids);
  return { center: context, total, leads };
}

async function hydrateCrmLeadIds(
  supabase: SupabaseClient,
  context: CrmCenterContext,
  ids: string[],
) {
  const unique = [...new Set(ids.map((id) => String(id)).filter(Boolean))];
  if (!unique.length) {
    return [];
  }
  const loaded: LeadRow[] = [];
  for (let index = 0; index < unique.length; index += 80) {
    const slice = unique.slice(index, index + 80);
    const batch = await withRecallTimeSelect(LEAD_LIST_SELECT, async (select) => {
      const { data, error: leadError } = await supabase
        .from("leads")
        .select(select)
        .eq("center_id", context.centerId)
        .in("id", slice)
        .in("lead_events.event_type", LIST_EVENT_TYPES);
      if (leadError) {
        throw new Error(leadError.message);
      }
      return (data ?? []) as unknown as LeadRow[];
    });
    loaded.push(...batch);
  }
  const byId = new Map(loaded.map((row) => [row.id, row]));
  const ordered = unique.map((id) => byId.get(id)).filter((row): row is LeadRow => Boolean(row));
  const appointmentRows: CenterAppointmentRow[] = [];
  for (let index = 0; index < unique.length; index += 80) {
    const slice = unique.slice(index, index + 80);
    const { data } = await supabase
      .from("appointments")
      .select("id,lead_id,client_id,created_at,appointment_date,starts_at,duration_minutes,status,notes")
      .eq("center_id", context.centerId)
      .in("lead_id", slice);
    appointmentRows.push(...((data || []) as CenterAppointmentRow[]));
  }
  const appointmentsByLead = groupLeadAppointments(appointmentRows, ordered);
  const consentByLead = await loadStoredCallConsents(supabase, context.centerId, unique);
  return ordered.map((row) => {
    const lead = toLead(row, { name: context.centerName, slug: context.centerSlug });
    const callConsent = lead.callConsent || consentByLead.get(row.id);
    return {
      ...lead,
      ...(callConsent ? { callConsent } : {}),
      appointments: appointmentsByLead.get(row.id) ?? [],
    };
  });
}

/** Acomptes seulement : statuts d'acompte et fiches déjà suivies, pas toute la liste. */
export async function loadDepositLeads(): Promise<CrmLeadsResult> {
  const supabase = createClient();
  const context = await getCrmCenterContext(supabase);
  const statusRows = await fetchAllRows<{ id: string }>((start, end) =>
    supabase
      .from("leads")
      .select("id")
      .eq("center_id", context.centerId)
      .in("status", [...DEPOSIT_STATUSES])
      .order("id", { ascending: true })
      .range(start, end),
  );
  const eventRows = await fetchAllRows<{ lead_id: string }>((start, end) =>
    supabase
      .from("lead_events")
      .select("lead_id")
      .eq("center_id", context.centerId)
      .eq("event_type", ACOMPTE_SUIVI_EVENT)
      .order("lead_id", { ascending: true })
      .range(start, end),
  );
  const ids = [
    ...new Set([
      ...statusRows.map((row) => row.id),
      ...eventRows.map((row) => row.lead_id),
    ].filter(Boolean)),
  ];
  return {
    center: context,
    leads: await hydrateCrmLeadIds(supabase, context, ids),
  };
}

export async function loadLeadIdentities(centerId: string) {
  const supabase = createClient();
  const rows = await fetchAllRows<{
    id: string;
    created_at: string;
    status: string | null;
    clients:
      | { first_name?: string | null; last_name?: string | null; phone?: string | null; email?: string | null }
      | { first_name?: string | null; last_name?: string | null; phone?: string | null; email?: string | null }[]
      | null;
  }>((start, end) =>
    supabase
      .from("leads")
      .select("id,created_at,status,clients(first_name,last_name,phone,email)")
      .eq("center_id", centerId)
      .order("id", { ascending: true })
      .range(start, end) as PromiseLike<{
      data: Array<{
        id: string;
        created_at: string;
        status: string | null;
        clients:
          | { first_name?: string | null; last_name?: string | null; phone?: string | null; email?: string | null }
          | { first_name?: string | null; last_name?: string | null; phone?: string | null; email?: string | null }[]
          | null;
      }> | null;
      error: { message: string } | null;
    }>,
  );
  return rows.map((row) => {
    const client = Array.isArray(row.clients) ? row.clients[0] : row.clients;
    return {
      id: row.id,
      firstName: client?.first_name || "",
      lastName: client?.last_name || "",
      phone: client?.phone || "",
      email: client?.email || "",
      createdAt: row.created_at,
      createdDate: String(row.created_at || "").slice(0, 10),
      status: row.status || "",
    };
  });
}

/** Le oui/non peut être dans un ancien commentaire, pas seulement dans le dernier. */
async function loadStoredCallConsents(
  supabase: SupabaseClient,
  centerId: string,
  leadIds: string[],
) {
  const rows: Array<{
    lead_id: string;
    event_type: string;
    to_value: string | null;
    note: string | null;
  }> = [];
  for (let index = 0; index < leadIds.length; index += 80) {
    const slice = leadIds.slice(index, index + 80);
    if (slice.length === 0) {
      continue;
    }
    const { data, error } = await supabase
      .from("lead_events")
      .select("lead_id,event_type,to_value,note")
      .eq("center_id", centerId)
      .in("lead_id", slice)
      .or("event_type.eq.call_consent,note.ilike.%Consentement téléphone%");
    if (error) {
      throw new Error(error.message);
    }
    rows.push(...((data ?? []) as typeof rows));
  }
  return callConsentByLead(rows);
}

/** Une fiche, pour un lien qui pointe hors de la page affichée. */
export async function loadCrmLeadById(leadId: string): Promise<Lead | null> {
  const id = String(leadId || "").trim();
  if (!id) {
    return null;
  }
  const supabase = createClient();
  const context = await getCrmCenterContext(supabase);
  let { data, error } = await supabase
    .from("leads")
    .select(leadsSelect(LEAD_LIST_SELECT))
    .eq("id", id)
    .eq("center_id", context.centerId)
    .maybeSingle();
  if (error && missingRecallTime(error.message) && recallTimeSupported) {
    recallTimeSupported = false;
    ({ data, error } = await supabase
      .from("leads")
      .select(leadsSelect(LEAD_LIST_SELECT))
      .eq("id", id)
      .eq("center_id", context.centerId)
      .maybeSingle());
  }
  if (error) {
    throw new Error(error.message);
  }
  if (!data) {
    return null;
  }
  return toLead(data as unknown as LeadRow, {
    name: context.centerName,
    slug: context.centerSlug,
  });
}

/** Historique complet d’un prospect (commentaires compris), lu à l’ouverture de sa fiche. */
export async function loadCrmLeadHistory(leadId: string): Promise<LeadActivity[]> {
  const supabase = createClient();
  let { data, error } = await supabase
    .from("leads")
    .select(leadsSelect(LEAD_LIST_SELECT))
    .eq("id", leadId)
    .maybeSingle();
  if (error && missingRecallTime(error.message) && recallTimeSupported) {
    recallTimeSupported = false;
    ({ data, error } = await supabase
      .from("leads")
      .select(leadsSelect(LEAD_LIST_SELECT))
      .eq("id", leadId)
      .maybeSingle());
  }
  if (error) {
    throw new Error(error.message);
  }
  if (!data) {
    return [];
  }
  const context = await getCrmCenterContext(supabase);
  return toLead(data as unknown as LeadRow, {
    name: context.centerName,
    slug: context.centerSlug,
  }).activityLog;
}

/**
 * Prospects utiles à la cloche : rappel du jour, nouveaux récents, activité récente.
 * Lecture courte, sans l’historique complet de tout le centre.
 */
export async function loadNotificationLeads(sinceIso: string, today: string): Promise<Lead[]> {
  const supabase = createClient();
  const context = await getCrmCenterContext(supabase);
  const since = sinceIso.slice(0, 10);
  let { data, error } = await supabase
    .from("leads")
    .select(leadsSelect(LEAD_LIST_SELECT))
    .eq("center_id", context.centerId)
    .or(`recall_date.eq.${today},created_at.gte.${since},last_activity_at.gte.${since}`)
    .eq("lead_events.event_type", "system")
    .gte("lead_events.created_at", since)
    .order("last_activity_at", { ascending: false })
    .limit(500);
  if (error && missingRecallTime(error.message) && recallTimeSupported) {
    recallTimeSupported = false;
    ({ data, error } = await supabase
      .from("leads")
      .select(leadsSelect(LEAD_LIST_SELECT))
      .eq("center_id", context.centerId)
      .or(`recall_date.eq.${today},created_at.gte.${since},last_activity_at.gte.${since}`)
      .eq("lead_events.event_type", "system")
      .gte("lead_events.created_at", since)
      .order("last_activity_at", { ascending: false })
      .limit(500));
  }
  if (error) {
    throw new Error(error.message);
  }
  return ((data ?? []) as unknown as LeadRow[]).map((row) =>
    toLead(row, { name: context.centerName, slug: context.centerSlug }),
  );
}

const LEAD_LIST_SELECT = `
  id,
  center_id,
  client_id,
  source_id,
  campaign_id,
  service_id,
  status,
  recall_date,
  recall_time,
  next_action,
  latest_comment,
  amount_cure_ttc,
  created_at,
  updated_at,
  last_activity_at,
  clients(first_name,last_name,phone,email,birthdate,gender,address_line1,postal_code,city),
  lead_sources(name,slug),
  campaigns(name),
  services(name),
  profiles(full_name),
  lead_events(
    id,
    event_type,
    from_value,
    to_value,
    note,
    created_at
  )
`;

function isStatementTimeout(message: string) {
  return /statement timeout|canceling statement/i.test(message);
}

async function fetchAllRows<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) {
  // Pages courtes : chaque requête reste sous le délai maximal de la base, même avec l’historique.
  const pageSize = 250;
  const rows: T[] = [];
  for (let page = 0; page < 120; page += 1) {
    const start = page * pageSize;
    let { data, error } = await build(start, start + pageSize - 1);
    if (error && isStatementTimeout(error.message)) {
      ({ data, error } = await build(start, start + pageSize - 1));
    }
    if (error) {
      throw new Error(
        isStatementTimeout(error.message)
          ? "La base met trop de temps à répondre. Réessayez dans quelques secondes."
          : error.message,
      );
    }
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < pageSize) {
      break;
    }
  }
  return rows;
}

const BOOKED_LEAD_SELECT = `
  id,
  center_id,
  client_id,
  status,
  recall_date,
  recall_time,
  next_action,
  latest_comment,
  amount_cure_ttc,
  created_at,
  updated_at,
  last_activity_at,
  clients(first_name,last_name,phone,email),
  services(name),
  centers(name)
`;

async function fetchLeadsByIds(
  supabase: SupabaseClient,
  centerId: string,
  ids: string[],
) {
  const rows: LeadRow[] = [];
  for (let index = 0; index < ids.length; index += 80) {
    const slice = ids.slice(index, index + 80);
    let { data, error } = await supabase
      .from("leads")
      .select(leadsSelect(BOOKED_LEAD_SELECT))
      .eq("center_id", centerId)
      .in("id", slice);
    if (error && missingRecallTime(error.message) && recallTimeSupported) {
      recallTimeSupported = false;
      ({ data, error } = await supabase
        .from("leads")
        .select(leadsSelect(BOOKED_LEAD_SELECT))
        .eq("center_id", centerId)
        .in("id", slice));
    }
    if (error) {
      throw new Error(error.message);
    }
    rows.push(...((data ?? []) as unknown as LeadRow[]));
  }
  return rows;
}

/** Rendez-vous pris du centre ouvert, sans filtre de mois. */
export async function loadBookedCrmLeads(): Promise<{
  centerId: string;
  leads: Lead[];
}> {
  const supabase = createClient();
  const context = await getCrmCenterContext(supabase);
  const centerId = context.centerId;
  const statuses = bookedHistoryStatuses();
  const [statusRows, appointments, visitEvents] = await Promise.all([
    withRecallTimeSelect(BOOKED_LEAD_SELECT, (select) =>
      fetchAllRows<LeadRow>((start, end) =>
        supabase
          .from("leads")
          .select(select)
          .eq("center_id", centerId)
          .in("status", statuses)
          .order("last_activity_at", { ascending: false })
          .range(start, end) as PromiseLike<{
          data: LeadRow[] | null;
          error: { message: string } | null;
        }>,
      ),
    ),
    fetchAllRows<CenterAppointmentRow>((start, end) =>
      supabase
        .from("appointments")
        .select("id,lead_id,client_id,created_at,appointment_date,starts_at,duration_minutes,status,notes")
        .eq("center_id", centerId)
        .order("appointment_date", { ascending: false })
        .range(start, end) as PromiseLike<{
        data: CenterAppointmentRow[] | null;
        error: { message: string } | null;
      }>,
    ),
    fetchAllRows<{
      lead_id: string;
      event_type: string;
      to_value: string | null;
      created_at: string;
    }>((start, end) =>
      supabase
        .from("lead_events")
        .select("lead_id,event_type,to_value,created_at")
        .eq("center_id", centerId)
        .eq("event_type", RDV_DATE_EVENT)
        .order("created_at", { ascending: false })
        .range(start, end) as PromiseLike<{
        data: Array<{
          lead_id: string;
          event_type: string;
          to_value: string | null;
          created_at: string;
        }> | null;
        error: { message: string } | null;
      }>,
    ),
  ]);

  const known = new Set(statusRows.map((row) => row.id));
  const extraIds = [
    ...new Set(
      [
        ...appointments.map((row) => String(row.lead_id || "")),
        ...visitEvents.map((row) => String(row.lead_id || "")),
      ].filter((id) => id && !known.has(id)),
    ),
  ];
  const extraRows = extraIds.length
    ? await fetchLeadsByIds(supabase, centerId, extraIds)
    : [];
  const rows = [...statusRows, ...extraRows];
  const eventsByLead = new Map<string, LeadRow["lead_events"]>();
  for (const event of visitEvents) {
    const leadId = String(event.lead_id || "");
    if (!leadId) {
      continue;
    }
    const current = eventsByLead.get(leadId) ?? [];
    current.push({
      id: `${leadId}-rdv-${event.created_at}`,
      event_type: event.event_type,
      from_value: null,
      to_value: event.to_value,
      note: null,
      created_at: event.created_at,
    });
    eventsByLead.set(leadId, current);
  }
  const withEvents = rows.filter((row) => row.center_id === centerId).map((row) => ({
    ...row,
    lead_events: eventsByLead.get(row.id) ?? [],
  }));
  const appointmentsByLead = groupLeadAppointments(appointments, withEvents);
  return {
    centerId,
    leads: withEvents
      .map(
        (row): Lead => ({
          ...toLead(row),
          appointments: appointmentsByLead.get(row.id) ?? [],
        }),
      )
      .filter((lead) => lead.centerId === centerId && isEverBookedLead(lead)),
  };
}

export async function loadCrmWhatsAppThreads(): Promise<{
  centerId: string;
  threads: WhatsAppThread[];
}> {
  const supabase = createClient();
  const context = await getCrmCenterContext(supabase);
  // Centre basculé sur la table : on ne relit pas tout le bloc des réglages pour rien.
  if (await readsFromTable(supabase, context.centerId)) {
    const { count, error: uncheckedError } = await supabase
        .from("seya_conversations")
        .select("id", { count: "exact", head: true })
        .eq("center_id", context.centerId)
        .is("schedule_checked_at", null);
      if (!uncheckedError && count === 0) {
        const list = await loadConversationList(supabase, context.centerId);
        if (list) {
          return { centerId: context.centerId, threads: list as WhatsAppThread[] };
        }
      }
    const fromTable = await loadTableConversations(supabase, context.centerId);
    if (fromTable) {
      return {
        centerId: context.centerId,
        threads: fromTable as WhatsAppThread[],
      };
    }
  }
  const { data, error } = await supabase
    .from("centers")
    .select("conversations:settings->seya->conversations")
    .eq("id", context.centerId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  const stored = (data as { conversations?: unknown } | null)?.conversations;
  const sourced = (await withConversationSource(supabase, context.centerId, {
    conversations: Array.isArray(stored) ? stored : [],
  })) as { conversations?: unknown };
  const threads = sourced.conversations;
  return {
    centerId: context.centerId,
    threads: Array.isArray(threads) ? (threads as WhatsAppThread[]) : [],
  };
}

/** Une seule conversation, lue au clic. Ne charge pas la boîte Seya. */
export async function loadLeadWhatsAppMessages(leadId: string, phone = "") {
  const supabase = createClient();
  const centerId = readActiveCenterId();
  if (!centerId) {
    throw new Error("Centre introuvable.");
  }
  const safeLead = String(leadId || "").replace(/[^a-zA-Z0-9-]/g, "");
  const digits = String(phone || "").replace(/\D/g, "").slice(-9);
  const filters = [
    safeLead ? `lead_id.eq.${safeLead}` : "",
    digits.length === 9 ? `phone_last9.eq.${digits}` : "",
  ].filter(Boolean);
  if (!filters.length) {
    return [];
  }
  const { data, error } = await supabase
    .from("seya_conversations")
    .select("data")
    .eq("center_id", centerId)
    .or(filters.join(","))
    .order("last_activity_at", { ascending: false })
    .limit(8);
  if (error) {
    throw new Error(error.message);
  }
  const threads = (data || [])
    .map((row) => (row as { data?: WhatsAppThread }).data)
    .filter((item): item is WhatsAppThread => Boolean(item));
  return threads
    .flatMap(threadWhatsAppMessages)
    .sort((left, right) => (Date.parse(left.at) || 0) - (Date.parse(right.at) || 0));
}

const appointmentOutcomeByStatus: Record<string, LeadAppointmentOutcome> = {
  quote: "Devis",
  sold: "Vendu",
  cancelled: "Annulation",
  no_show: "PVPP",
};

type CenterAppointmentRow = {
  id: string;
  lead_id: string | null;
  client_id: string | null;
  created_at: string;
  appointment_date: string | null;
  starts_at?: string | null;
  duration_minutes?: number | null;
  status: string | null;
  notes: string | null;
};

async function loadCenterAppointments(
  supabase: SupabaseClient,
  centerId: string,
): Promise<CenterAppointmentRow[]> {
  try {
    return await fetchAllRows<CenterAppointmentRow>((start, end) =>
      supabase
        .from("appointments")
        .select("id,lead_id,client_id,created_at,appointment_date,starts_at,duration_minutes,status,notes")
        .eq("center_id", centerId)
        .order("appointment_date", { ascending: false })
        .order("id", { ascending: true })
        .range(start, end) as PromiseLike<{
        data: CenterAppointmentRow[] | null;
        error: { message: string } | null;
      }>,
    );
  } catch {
    return [];
  }
}

function groupLeadAppointments(
  appointments: CenterAppointmentRow[],
  leads: LeadRow[],
) {
  const byLead = new Map<string, LeadAppointment[]>();
  const leadsByClient = new Map<string, string[]>();
  for (const lead of leads) {
    if (lead.client_id) {
      leadsByClient.set(lead.client_id, [
        ...(leadsByClient.get(lead.client_id) ?? []),
        lead.id,
      ]);
    }
  }

  for (const row of appointments) {
    if (!belongsOnClientFiche({ notes: row.notes })) {
      continue;
    }
    const ownerIds = row.lead_id
      ? [String(row.lead_id)]
      : leadsByClient.get(String(row.client_id || "")) ?? [];
    if (ownerIds.length !== 1) {
      continue;
    }
    const start = String(row.starts_at || "").slice(0, 5);
    const appointment: LeadAppointment = {
      id: String(row.id),
      bookedOn: toLocalIsoDate(String(row.created_at)),
      date: String(row.appointment_date || "").slice(0, 10),
      ...(/^\d{2}:\d{2}$/.test(start) ? { start } : {}),
      ...(Number(row.duration_minutes) > 0
        ? { duration: Number(row.duration_minutes) }
        : {}),
      outcome: appointmentOutcomeByStatus[String(row.status || "")],
    };
    byLead.set(ownerIds[0], [...(byLead.get(ownerIds[0]) ?? []), appointment]);
  }

  return byLead;
}

export async function createCrmLead(input: NewCrmLeadInput) {
  return trackCrmWrite(createCrmLeadRecord(input));
}

async function createCrmLeadRecord(input: NewCrmLeadInput) {
  const supabase = createClient();
  const context = await getCrmCenterContext(supabase);

  const [sourceId, campaignId, serviceId] = await Promise.all([
    ensureLeadSource(supabase, context.centerId, input.source),
    ensureCampaign(supabase, context.centerId, input.campaign),
    ensureService(supabase, context.centerId, input.treatment),
  ]);

  const { data: client, error: clientError } = await supabase
    .from("clients")
    .insert({
      center_id: context.centerId,
      first_name: input.firstName.trim(),
      last_name: input.lastName.trim(),
      phone: input.phone.trim() || null,
      email: input.email.trim() || null,
      birthdate: toIsoDate(input.birthDate || ""),
      source_id: sourceId,
      campaign_id: campaignId,
      status: "prospect",
    })
    .select("id")
    .single();

  if (clientError) {
    throw new Error(clientError.message);
  }

  const now = input.createdAt || new Date().toISOString();
  const comment =
    input.comment?.trim() || `Lead créé avec le statut ${input.status}.`;
  const leadInsert = {
    center_id: context.centerId,
    client_id: client.id,
    source_id: sourceId,
    campaign_id: campaignId,
    service_id: serviceId,
    status: input.status,
    recall_date: toDateOnlyIso(input.reminderDate) || null,
    recall_time: toDateOnlyIso(input.reminderDate)
      ? toReminderTime(input.reminderTime)
      : null,
    next_action: input.nextAction.trim() || "À contacter",
    latest_comment: comment,
    amount_cure_ttc: input.dealAmount || 0,
    created_at: now,
    updated_at: now,
    last_activity_at: now,
  };
  let { data: lead, error: leadError } = await supabase
    .from("leads")
    .insert(recallTimeSupported ? leadInsert : withoutRecallTime(leadInsert))
    .select("id")
    .single();
  if (leadError && missingRecallTime(leadError.message) && recallTimeSupported) {
    recallTimeSupported = false;
    ({ data: lead, error: leadError } = await supabase
      .from("leads")
      .insert(withoutRecallTime(leadInsert))
      .select("id")
      .single());
  }

  if (leadError || !lead) {
    throw new Error(leadError?.message || "Le prospect n'a pas pu être créé.");
  }

  await insertLeadEvent(supabase, context.centerId, lead.id, {
    event_type: "system",
    note: comment,
    createdAt: now,
  });
  if (isRdvBookedStatus(input.status)) {
    await insertLeadEvent(supabase, context.centerId, lead.id, {
      event_type: "status",
      from_value: "Nouveau",
      to_value: input.status,
      note: statusChangeNote("Équipe", "Nouveau", input.status),
      createdAt: now,
    });
  }
  if (!input.skipNotify) {
    await requestNewLeadNotification(supabase, lead.id);
  }
  if (input.skipReload) {
    return {
      id: lead.id,
      firstName: input.firstName.trim(),
      lastName: input.lastName.trim(),
      phone: input.phone.trim(),
      email: input.email.trim(),
      status: input.status,
      source: input.source.trim(),
      campaign: input.campaign.trim(),
    } as Lead;
  }

  const { leads } = await loadCrmLeads();
  const createdLead = leads.find((item) => item.id === lead.id);

  if (!createdLead) {
    throw new Error("Le prospect a été créé, mais la fiche n'a pas pu être relue.");
  }

  return {
    ...createdLead,
    source: input.source.trim() || createdLead.source,
    campaign: input.campaign.trim() || createdLead.campaign,
  };
}

// L’e-mail « Nouveau prospect » et l’accueil Seya partent côté serveur ; un échec ne doit jamais bloquer la création.
async function requestNewLeadNotification(supabase: SupabaseClient, leadId: string) {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) {
      return;
    }
    await fetch("/api/center/lead-notify", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ action: "lead", leadId }),
    });
  } catch {
    // Notification facultative.
  }
}

const leadWriteQueues = new Map<string, Promise<unknown>>();

// Deux changements rapprochés sur une fiche doivent arriver en base dans l’ordre choisi.
function queueLeadWrite<T>(leadId: string, work: () => Promise<T>): Promise<T> {
  const previous = leadWriteQueues.get(leadId) ?? Promise.resolve();
  const next = previous.then(work);
  const settled = next.catch(() => undefined);
  leadWriteQueues.set(leadId, settled);
  void settled.then(() => {
    if (leadWriteQueues.get(leadId) === settled) {
      leadWriteQueues.delete(leadId);
    }
  });
  return trackCrmWrite(next);
}

export function updateCrmLeadStatus(lead: Lead, status: LeadStatus) {
  return queueLeadWrite(lead.id, () => writeCrmLeadStatus(lead, status));
}

export function updateCrmLeadCommercial(lead: Lead, commercial: string) {
  return queueLeadWrite(lead.id, () => writeCrmLeadCommercial(lead, commercial));
}

async function writeCrmLeadStatus(
  lead: Lead,
  status: LeadStatus,
) {
  const supabase = createClient();
  const { data: stored, error: storedError } = await supabase
    .from("leads")
    .select("center_id,status,updated_at,recall_date")
    .eq("id", lead.id)
    .single();
  if (storedError) {
    throw new Error(storedError.message);
  }
  const centerId = String(stored.center_id || "");
  const storedStatus = String(stored.status || "");
  const decision = decideCrmStatusWrite({
    snapshotStatus: lead.status,
    storedStatus,
    requestedStatus: status,
  });
  if (decision === "stale") {
    await closeSeyaThreadsForCrmStatus(
      supabase,
      centerId,
      { leadId: lead.id, phone: lead.phone },
      storedStatus,
      toDateOnlyIso(stored.recall_date) || null,
    );
    throw new Error(
      "Le statut a déjà été modifié. Rechargez la fiche avant de réessayer.",
    );
  }

  const reminderSource = stored.recall_date || lead.reminderDate;
  const nextReminder = reminderDateAfterStatusChange(
    reminderSource,
    reminderSource,
  );
  const consumedDueReminder = isReminderDueOn(reminderSource) && !nextReminder;

  if (decision === "write") {
    const now = new Date().toISOString();
    const payload = {
      status,
      updated_at: now,
      ...(consumedDueReminder ? { recall_date: null, recall_time: null } : {}),
    };
    const writeStatus = async (body: Record<string, unknown>) =>
      supabase
        .from("leads")
        .update(body)
        .eq("id", lead.id)
        .eq("center_id", centerId)
        .eq("updated_at", stored.updated_at)
        .select("id,status,updated_at,recall_date");
    let { data: written, error: writeError } = await writeStatus(
      recallTimeSupported ? payload : withoutRecallTime(payload),
    );
    if (writeError && missingRecallTime(writeError.message) && "recall_time" in payload) {
      recallTimeSupported = false;
      ({ data: written, error: writeError } = await writeStatus(withoutRecallTime(payload)));
    }
    if (writeError) {
      throw new Error(writeError.message);
    }
    if (!written?.length) {
      const { data: latest, error: latestError } = await supabase
        .from("leads")
        .select("status,recall_date")
        .eq("id", lead.id)
        .eq("center_id", centerId)
        .single();
      if (latestError) {
        throw new Error(latestError.message);
      }
      if (String(latest.status || "") !== status) {
        await closeSeyaThreadsForCrmStatus(
          supabase,
          centerId,
          { leadId: lead.id, phone: lead.phone },
          String(latest.status || storedStatus),
          toDateOnlyIso(latest.recall_date) || null,
        );
        throw new Error(
          "Le statut a déjà été modifié. Rechargez la fiche avant de réessayer.",
        );
      }
    } else {
      await insertLeadEvent(supabase, centerId, lead.id, {
        event_type: "status",
        from_value: storedStatus,
        to_value: status,
        note: statusChangeNote(lead.commercial, storedStatus, status),
      });
    }
  }

  const { data: latestLead, error: latestLeadError } = await supabase
    .from("leads")
    .select("status,recall_date")
    .eq("id", lead.id)
    .eq("center_id", centerId)
    .single();
  if (latestLeadError) {
    throw new Error(latestLeadError.message);
  }
  const liveStatus = normalizeLeadStatus(String(latestLead.status || status));
  const liveReminder = consumedDueReminder && liveStatus === status
    ? null
    : toDateOnlyIso(latestLead.recall_date) || null;

  await ensureAcompteSuiviEvent(supabase, centerId, lead, liveStatus);

  if (clientLeadStatuses.includes(liveStatus)) {
    await ensureClientForConvertedLead(supabase, centerId, lead.id, {
      ...lead,
      status: liveStatus,
    });
  }

  await closeSeyaThreadsForCrmStatus(
    supabase,
    centerId,
    { leadId: lead.id, phone: lead.phone },
    liveStatus,
    liveReminder,
  );
  if (
    decision === "write" &&
    (liveStatus === "Annulation" ||
      liveStatus === "No show" ||
      liveStatus === "RDV pris" ||
      liveStatus === "RDV confirmé")
  ) {
    enqueueSeyaSync(centerId, "automation", () =>
      requestSeyaAutomation(supabase, { centerId, leadId: lead.id }),
    );
  }
}

export async function addCrmLeadActivity(
  leadId: string,
  text: string,
  options: { eventId?: string } = {},
) {
  const supabase = createClient();
  const centerId = await getLeadCenterId(supabase, leadId);
  const { data: leadRow, error: leadError } = await supabase
    .from("leads")
    .select("status")
    .eq("id", leadId)
    .single();

  if (leadError) {
    throw new Error(leadError.message);
  }

  const now = new Date().toISOString();
  const status = normalizeLeadStatus(leadRow?.status);

  await updateLeadFields(supabase, leadId, {
    latest_comment: text,
    updated_at: now,
    ...(status === "Nouveau" ? {} : { last_activity_at: now }),
  });

  await insertLeadEvent(supabase, centerId, leadId, {
    id: options.eventId,
    event_type: "comment",
    note: text,
  });
}

export async function setCrmLeadImportOrigin(leadId: string, imported: boolean) {
  const supabase = createClient();
  const centerId = await getLeadCenterId(supabase, leadId);
  await insertLeadEvent(supabase, centerId, leadId, {
    event_type: IMPORT_ORIGIN_EVENT,
    to_value: imported ? "import" : "campaign",
    note: importOriginNote(imported),
  });
}

// Le dernier commentaire est aussi stocké sur la fiche : sans mise à jour, il réapparaît au rechargement.
export async function deleteCrmLeadComment(leadId: string, activityId: string) {
  const supabase = createClient();

  if (!activityId.endsWith("-latest-comment")) {
    const { error } = await supabase
      .from("lead_events")
      .delete()
      .eq("id", activityId)
      .eq("lead_id", leadId);

    if (error) {
      throw new Error(error.message);
    }
  }

  const { data, error } = await supabase
    .from("lead_events")
    .select("note")
    .eq("lead_id", leadId)
    .in("event_type", ["comment", "commentaire", "note", "notes"])
    .order("created_at", { ascending: false })
    .limit(1);

  if (error) {
    throw new Error(error.message);
  }

  const previous = String(data?.[0]?.note || "").trim();
  await updateLeadFields(supabase, leadId, {
    latest_comment: previous || null,
  });
}

export async function deleteCrmLeadActivity(activityId: string) {
  const supabase = createClient();
  const { error } = await supabase.from("lead_events").delete().eq("id", activityId);

  if (error) {
    throw new Error(error.message);
  }
}

export function deleteCrmLeadStatus(leadId: string, activityId: string) {
  return queueLeadWrite(leadId, () => writeDeleteCrmLeadStatus(leadId, activityId));
}

async function writeDeleteCrmLeadStatus(leadId: string, activityId: string) {
  const supabase = createClient();
  const { data: event, error } = await supabase
    .from("lead_events")
    .select("id,event_type,from_value,to_value,note,created_at")
    .eq("id", activityId)
    .eq("lead_id", leadId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  if (!event || event.event_type !== "status") {
    throw new Error("Ce statut n'est plus dans l'historique.");
  }

  const { error: deleteError } = await supabase
    .from("lead_events")
    .delete()
    .eq("id", activityId)
    .eq("lead_id", leadId)
    .eq("event_type", "status");

  if (deleteError) {
    throw new Error(deleteError.message);
  }

  const { data: lead, error: leadError } = await supabase
    .from("leads")
    .select("status")
    .eq("id", leadId)
    .single();

  if (leadError) {
    throw new Error(leadError.message);
  }

  const { data: remaining, error: remainingError } = await supabase
    .from("lead_events")
    .select("id,from_value,to_value,note,created_at")
    .eq("lead_id", leadId)
    .eq("event_type", "status");

  if (remainingError) {
    throw new Error(remainingError.message);
  }

  const activities: LeadActivity[] = [event, ...(remaining ?? [])].map((row) => ({
    id: row.id,
    author: "",
    date: "",
    text:
      row.note && /→/.test(row.note)
        ? row.note
        : `Statut changé : ${row.from_value || "Nouveau"} → ${row.to_value || ""}.`,
    type: "status",
    occurredAt: row.created_at,
  }));
  const nextStatus = statusAfterDeletedStatus(lead.status, activities, activityId);
  const status = nextStatus || normalizeLeadStatus(lead.status);

  if (nextStatus && nextStatus !== normalizeLeadStatus(lead.status)) {
    await updateLeadFields(supabase, leadId, { status: nextStatus }, { requireRow: true });
  }

  return { status };
}

export async function mergeCrmDuplicateLeads(
  primaryLeadId: string,
  duplicateLeadIds: string[],
) {
  const supabase = createClient();
  const uniqueDuplicateIds = [...new Set(duplicateLeadIds)].filter(
    (id) => id && id !== primaryLeadId,
  );

  if (uniqueDuplicateIds.length === 0) {
    return;
  }

  const { data: primary, error: primaryError } = await supabase
    .from("leads")
    .select(
      "id,center_id,client_id,status,latest_comment,amount_cure_ttc,next_action,recall_date,created_at,campaign_id,service_id,campaigns(name),services(name)",
    )
    .eq("id", primaryLeadId)
    .single();

  if (primaryError) {
    throw new Error(primaryError.message);
  }

  const { data: duplicates, error: duplicatesError } = await supabase
    .from("leads")
    .select(
      "id,client_id,status,latest_comment,amount_cure_ttc,next_action,recall_date,created_at,campaign_id,service_id,campaigns(name),services(name)",
    )
    .in("id", uniqueDuplicateIds);

  if (duplicatesError) {
    throw new Error(duplicatesError.message);
  }

  const primaryClientId = (primary.client_id as string | null) ?? null;
  let maxAmount = Number(primary.amount_cure_ttc || 0);
  const comments = [String(primary.latest_comment || "").trim()].filter(Boolean);
  let nextAction = String(primary.next_action || "");
  let recallDate = (primary.recall_date as string | null) ?? null;
  let newestOffer = {
    at: String(primary.created_at || ""),
    campaignId: primary.campaign_id as string | null,
    serviceId: primary.service_id as string | null,
  };
  const offerRows = [primary, ...(duplicates ?? [])];

  for (const duplicate of duplicates ?? []) {
    const duplicateId = String(duplicate.id);
    const duplicateClientId = (duplicate.client_id as string | null) ?? null;
    maxAmount = Math.max(maxAmount, Number(duplicate.amount_cure_ttc || 0));

    const extraComment = String(duplicate.latest_comment || "").trim();
    if (extraComment && !comments.includes(extraComment)) {
      comments.push(extraComment);
    }
    const createdAt = String(duplicate.created_at || "");
    const previousStatus = String(duplicate.status || "").trim();
    if (createdAt && createdAt > newestOffer.at) {
      newestOffer = {
        at: createdAt,
        campaignId: duplicate.campaign_id as string | null,
        serviceId: duplicate.service_id as string | null,
      };
    }

    if (!nextAction && duplicate.next_action) {
      nextAction = String(duplicate.next_action);
    }

    if (!recallDate && duplicate.recall_date) {
      recallDate = String(duplicate.recall_date);
    }

    const { error: eventsError } = await supabase
      .from("lead_events")
      .update({ lead_id: primaryLeadId })
      .eq("lead_id", duplicateId);

    if (eventsError) {
      throw new Error(eventsError.message);
    }

    if (previousStatus) {
      await insertLeadEvent(supabase, primary.center_id as string, primaryLeadId, {
        event_type: "status",
        to_value: previousStatus,
        note: `Ancienne fiche · Statut changé : fiche reliée → ${previousStatus}.`,
        createdAt,
      });
    }

    const appointmentPatch: Record<string, string> = { lead_id: primaryLeadId };

    if (primaryClientId) {
      appointmentPatch.client_id = primaryClientId;
    }

    const { error: appointmentLeadError } = await supabase
      .from("appointments")
      .update(appointmentPatch)
      .eq("lead_id", duplicateId);

    if (appointmentLeadError) {
      throw new Error(appointmentLeadError.message);
    }

    if (duplicateClientId && primaryClientId && duplicateClientId !== primaryClientId) {
      await supabase
        .from("appointments")
        .update({ client_id: primaryClientId })
        .eq("client_id", duplicateClientId);
      await supabase
        .from("invoices")
        .update({ client_id: primaryClientId })
        .eq("client_id", duplicateClientId);
      await supabase
        .from("documents")
        .update({ client_id: primaryClientId })
        .eq("client_id", duplicateClientId);
      await supabase
        .from("conversations")
        .update({ client_id: primaryClientId })
        .eq("client_id", duplicateClientId);
      await supabase
        .from("clients")
        .update({
          merged_into_client_id: primaryClientId,
          updated_at: new Date().toISOString(),
        })
        .eq("id", duplicateClientId);
    }

    const { error: deleteError } = await supabase
      .from("leads")
      .delete()
      .eq("id", duplicateId);

    if (deleteError) {
      throw new Error(deleteError.message);
    }
  }

  await updateLeadFields(supabase, primaryLeadId, {
    amount_cure_ttc: maxAmount,
    latest_comment: comments.join("\n") || null,
    next_action: nextAction || primary.next_action,
    recall_date: recallDate,
    ...(newestOffer.campaignId ? { campaign_id: newestOffer.campaignId } : {}),
    ...(newestOffer.serviceId ? { service_id: newestOffer.serviceId } : {}),
    updated_at: new Date().toISOString(),
    last_activity_at: new Date().toISOString(),
  });

  for (const row of offerRows) {
    const campaign = relationObject(row.campaigns)?.name;
    const treatment = relationObject(row.services)?.name;
    if (!campaign && !treatment) {
      continue;
    }
    await insertLeadEvent(supabase, primary.center_id as string, primaryLeadId, {
      event_type: OFFER_EVENT,
      from_value: campaign || null,
      to_value: treatment || campaign || null,
      note: `Inscription : ${joinOfferLabels(campaign, treatment) || treatment || campaign}.`,
    });
  }

  await insertLeadEvent(supabase, primary.center_id as string, primaryLeadId, {
    event_type: "system",
    note: `Ancienne fiche reliée ici. Le statut de cette fiche est conservé, les anciens statuts restent dans l'historique.`,
  });
}

const MERGE_CLIENT_SELECT =
  "id,center_id,profile_user_id,email,phone,birthdate,gender,address_line1,postal_code,city,source_id,campaign_id,private_note,shared_note,merged_into_client_id";

const MERGE_CLIENT_GAP_FIELDS = [
  "profile_user_id",
  "email",
  "phone",
  "birthdate",
  "gender",
  "address_line1",
  "postal_code",
  "city",
  "source_id",
  "campaign_id",
] as const;

function joinedNotes(primary: unknown, duplicate: unknown) {
  const kept = String(primary || "").trim();
  const extra = String(duplicate || "").trim();
  if (!extra || kept.includes(extra)) {
    return kept || null;
  }
  return kept ? `${kept}\n${extra}` : extra;
}

async function moveClientRows(
  supabase: SupabaseClient,
  table: string,
  column: string,
  fromClientId: string,
  toClientId: string,
) {
  const { error } = await supabase
    .from(table)
    .update({ [column]: toClientId })
    .eq(column, fromClientId);
  if (error) {
    throw new Error(error.message);
  }
}

// Une seule conversation par cliente et par centre : les messages du doublon rejoignent celle de la fiche gardée.
async function moveClientConversation(
  supabase: SupabaseClient,
  centerId: string,
  fromClientId: string,
  toClientId: string,
) {
  const { data, error } = await supabase
    .from("conversations")
    .select("id,client_id")
    .eq("center_id", centerId)
    .in("client_id", [fromClientId, toClientId]);
  if (error) {
    throw new Error(error.message);
  }
  const from = (data ?? []).find((row) => row.client_id === fromClientId);
  const to = (data ?? []).find((row) => row.client_id === toClientId);
  if (!from) {
    return;
  }
  if (!to) {
    await moveClientRows(supabase, "conversations", "client_id", fromClientId, toClientId);
    return;
  }
  const { error: messagesError } = await supabase
    .from("messages")
    .update({ conversation_id: to.id })
    .eq("conversation_id", from.id);
  if (messagesError) {
    throw new Error(messagesError.message);
  }
  const { error: deleteError } = await supabase
    .from("conversations")
    .delete()
    .eq("id", from.id);
  if (deleteError) {
    throw new Error(deleteError.message);
  }
}

/** Fusion de fiches clientes du même centre : tout l’historique rejoint la fiche gardée, le doublon est masqué. */
export async function mergeCrmDuplicateClients(
  primaryClientId: string,
  duplicateClientIds: string[],
) {
  const supabase = createClient();
  const uniqueDuplicateIds = [...new Set(duplicateClientIds)].filter(
    (id) => id && id !== primaryClientId,
  );
  if (uniqueDuplicateIds.length === 0) {
    return;
  }

  const { data: primary, error: primaryError } = await supabase
    .from("clients")
    .select(MERGE_CLIENT_SELECT)
    .eq("id", primaryClientId)
    .single();
  if (primaryError) {
    throw new Error(primaryError.message);
  }
  if (primary.merged_into_client_id) {
    throw new Error("La fiche à garder a déjà été fusionnée dans une autre fiche.");
  }

  const { data: duplicates, error: duplicatesError } = await supabase
    .from("clients")
    .select(MERGE_CLIENT_SELECT)
    .in("id", uniqueDuplicateIds);
  if (duplicatesError) {
    throw new Error(duplicatesError.message);
  }
  const centerId = String(primary.center_id);
  if ((duplicates ?? []).some((row) => String(row.center_id) !== centerId)) {
    throw new Error("Fusion refusée : ces fiches n'appartiennent pas au même centre.");
  }

  const patch: Record<string, unknown> = {};
  let privateNote: unknown = primary.private_note;
  let sharedNote: unknown = primary.shared_note;

  for (const duplicate of duplicates ?? []) {
    const duplicateId = String(duplicate.id);
    if (duplicate.merged_into_client_id) {
      continue;
    }

    for (const field of MERGE_CLIENT_GAP_FIELDS) {
      const current = patch[field] ?? primary[field];
      if (!current && duplicate[field]) {
        patch[field] = duplicate[field];
      }
    }
    privateNote = joinedNotes(privateNote, duplicate.private_note);
    sharedNote = joinedNotes(sharedNote, duplicate.shared_note);

    for (const table of [
      "leads",
      "appointments",
      "invoices",
      "documents",
      "reviews",
      "loyalty_events",
      "client_identities",
    ]) {
      await moveClientRows(supabase, table, "client_id", duplicateId, primaryClientId);
    }
    await moveClientRows(supabase, "messages", "sender_client_id", duplicateId, primaryClientId);
    await moveClientConversation(supabase, centerId, duplicateId, primaryClientId);

    // Le compte client en ligne suit la fiche gardée : on le retire du doublon seulement s’il y est reporté.
    const transfersAccount =
      Boolean(duplicate.profile_user_id) &&
      patch.profile_user_id === duplicate.profile_user_id;
    const { error: hideError } = await supabase
      .from("clients")
      .update({
        merged_into_client_id: primaryClientId,
        ...(transfersAccount ? { profile_user_id: null } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq("id", duplicateId);
    if (hideError) {
      throw new Error(hideError.message);
    }
  }

  const { error: updateError } = await supabase
    .from("clients")
    .update({
      ...patch,
      private_note: privateNote || null,
      shared_note: sharedNote || null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", primaryClientId);
  if (updateError) {
    throw new Error(updateError.message);
  }
}

export async function updateCrmLeadAmount(leadId: string, amount: number) {
  await updateLeadFields(createClient(), leadId, {
    amount_cure_ttc: amount,
    updated_at: new Date().toISOString(),
  });
}

function clockPlusMinutes(time: string, minutes: number) {
  const [hours, mins] = time.split(":").map(Number);
  const total = (hours * 60 + mins + minutes) % (24 * 60);
  const wrapped = total < 0 ? total + 24 * 60 : total;
  return `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}:00`;
}

export function updateCrmLeadVisitDate(
  leadId: string,
  date: string,
  previousDate = "",
  appointments?: LeadAppointment[],
  time = "",
) {
  const value = date.trim() ? toDateOnlyIso(date) || "" : "";
  if (date.trim() && !value) {
    return Promise.reject(new Error("Date de rendez-vous invalide."));
  }
  const stored = visitEventValue(value, time);
  const clock = stored.includes("T") ? stored.slice(11, 16) : "";
  return queueLeadWrite(leadId, async () => {
    const supabase = createClient();
    const centerId = await getLeadCenterId(supabase, leadId);
    await insertLeadEvent(supabase, centerId, leadId, {
      event_type: RDV_DATE_EVENT,
      to_value: stored || null,
    });
    await updateLeadFields(supabase, leadId, {
      updated_at: new Date().toISOString(),
    });
    if (!value) {
      return;
    }
    const appointmentId = appointmentIdForVisitDate(appointments, previousDate);
    if (!appointmentId) {
      return;
    }
    const appointment = appointments?.find((item) => item.id === appointmentId);
    const patch: {
      appointment_date: string;
      updated_at: string;
      starts_at?: string;
      ends_at?: string;
    } = {
      appointment_date: value,
      updated_at: new Date().toISOString(),
    };
    if (clock) {
      patch.starts_at = `${clock}:00`;
      patch.ends_at = clockPlusMinutes(clock, appointment?.duration || 30);
    }
    const { error } = await supabase
      .from("appointments")
      .update(patch)
      .eq("id", appointmentId)
      .eq("center_id", centerId);
    if (error) {
      throw new Error(error.message);
    }
  });
}

export async function loadCenterQuoteRights(centerId: string) {
  if (!centerId) {
    return quoteRights({});
  }
  const supabase = createClient();
  const { data, error } = await supabase
    .from("centers")
    .select("modules:settings->seya->modules,negotiation:settings->seya->negotiation")
    .eq("id", centerId)
    .maybeSingle();
  if (error || !data) {
    return quoteRights({});
  }
  return quoteRights({
    modules: data.modules,
    negotiation: data.negotiation,
  });
}

export async function loadCrmLeadQuote(leadId: string) {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("lead_events")
    .select("note")
    .eq("lead_id", leadId)
    .eq("event_type", QUOTE_EVENT)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data?.note) {
    return null;
  }
  return parseQuoteNote(data.note);
}

export function saveCrmLeadQuote(
  leadId: string,
  sheet: { note: string; nextDueOn?: string; amount?: number | null },
) {
  return queueLeadWrite(leadId, async () => {
    const supabase = createClient();
    const centerId = await getLeadCenterId(supabase, leadId);
    const { error: clearError } = await supabase
      .from("lead_events")
      .update({ to_value: null })
      .eq("lead_id", leadId)
      .eq("center_id", centerId)
      .eq("event_type", QUOTE_EVENT)
      .not("to_value", "is", null);
    if (clearError) {
      throw new Error(clearError.message);
    }
    await insertLeadEvent(supabase, centerId, leadId, {
      event_type: QUOTE_EVENT,
      to_value: sheet.nextDueOn || null,
      note: sheet.note,
    });
    const fields: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (typeof sheet.amount === "number") {
      fields.amount_cure_ttc = sheet.amount;
    }
    await updateLeadFields(supabase, leadId, fields);
  });
}

export function updateCrmLeadDepositReminder(
  leadId: string,
  index: DepositReminderIndex,
  isoDatetime: string,
  comment = "",
) {
  return queueLeadWrite(leadId, async () => {
    const supabase = createClient();
    const centerId = await getLeadCenterId(supabase, leadId);
    const value = isoDatetime.trim();
    const note = depositReminderComment(comment);
    await insertLeadEvent(supabase, centerId, leadId, {
      event_type: ACOMPTE_SUIVI_EVENT,
      to_value: "1",
      note: "Suivi acomptes activé.",
    });
    await insertLeadEvent(supabase, centerId, leadId, {
      event_type: ACOMPTE_RELANCE_EVENT,
      from_value: String(index),
      to_value: value || null,
      note: note || null,
    });
    await updateLeadFields(supabase, leadId, {
      updated_at: new Date().toISOString(),
    });
  });
}

async function ensureAcompteSuiviEvent(
  supabase: SupabaseClient,
  centerId: string,
  lead: Lead,
  nextStatus: LeadStatus,
) {
  const touchesDeposit =
    DEPOSIT_STATUSES.includes(nextStatus) ||
    DEPOSIT_STATUSES.includes(lead.status);
  if (!touchesDeposit || lead.depositTracked) {
    return;
  }
  await insertLeadEvent(supabase, centerId, lead.id, {
    event_type: ACOMPTE_SUIVI_EVENT,
    to_value: "1",
    note: "Suivi acomptes activé.",
  });
}

function toReminderTime(value: string | null | undefined) {
  const match = String(value || "").trim().match(/^(\d{2}):(\d{2})/);
  if (!match) {
    return null;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) {
    return null;
  }
  return `${match[1]}:${match[2]}`;
}

export async function updateCrmLeadReminder(leadId: string, reminderDate: string) {
  const supabase = createClient();
  const recallDate = toDateOnlyIso(reminderDate) || null;
  await updateLeadFields(supabase, leadId, {
    recall_date: recallDate,
    ...(recallDate ? {} : { recall_time: null }),
    updated_at: new Date().toISOString(),
  });
  const { data: lead } = await supabase
    .from("leads")
    .select("center_id,status,clients(phone)")
    .eq("id", leadId)
    .maybeSingle();
  if (!lead?.center_id) {
    return;
  }
  const client = Array.isArray(lead.clients) ? lead.clients[0] : lead.clients;
  await closeSeyaThreadsForCrmStatus(
    supabase,
    lead.center_id,
    { leadId, phone: client?.phone || "" },
    lead.status || "",
    toDateOnlyIso(reminderDate) || null,
  );
}

export async function updateCrmLeadReminderTime(leadId: string, reminderTime: string) {
  const supabase = createClient();
  await updateLeadFields(supabase, leadId, {
    recall_time: toReminderTime(reminderTime),
    updated_at: new Date().toISOString(),
  });
}

export async function updateCrmLeadNextAction(leadId: string, nextAction: string) {
  await updateLeadFields(createClient(), leadId, {
    next_action: nextAction.trim() || "À contacter",
    updated_at: new Date().toISOString(),
    last_activity_at: new Date().toISOString(),
  });
}

export function updateCrmLeadDetails(lead: Lead, input: NewCrmLeadInput) {
  return queueLeadWrite(lead.id, () => writeCrmLeadDetails(lead, input));
}

async function writeCrmLeadCommercial(lead: Lead, commercial: string) {
  if (!isPersistedLeadId(lead.id)) {
    return;
  }
  const nextCommercial = practitionerLabel(commercial);
  if (practitionerNamesMatch(nextCommercial, lead.commercial)) {
    return;
  }
  const supabase = createClient();
  const centerId = await getLeadCenterId(supabase, lead.id);
  await persistLeadCommercial(supabase, centerId, lead.id, nextCommercial);
}

async function persistLeadCommercial(
  supabase: SupabaseClient,
  centerId: string,
  leadId: string,
  commercial: string,
) {
  const assignedToProfileId = await findAssignedProfileId(
    supabase,
    centerId,
    commercial,
  );
  await updateLeadFields(supabase, leadId, {
    assigned_to_profile_id: assignedToProfileId,
    updated_at: new Date().toISOString(),
    last_activity_at: new Date().toISOString(),
  });
  await insertLeadEvent(supabase, centerId, leadId, {
    event_type: COMMERCIAL_EVENT,
    to_value: commercial,
    note: `Praticienne : ${commercial}`,
  });
}

async function writeCrmLeadDetails(lead: Lead, input: NewCrmLeadInput) {
  if (!isPersistedLeadId(lead.id)) {
    return;
  }

  const supabase = createClient();
  const centerId = await getLeadCenterId(supabase, lead.id);
  const { data: currentLead, error: leadError } = await supabase
    .from("leads")
    .select("client_id,status,updated_at")
    .eq("id", lead.id)
    .single();

  if (leadError) {
    throw new Error(leadError.message);
  }

  const [sourceId, campaignId, serviceId] = await Promise.all([
    ensureLeadSource(supabase, centerId, input.source),
    ensureCampaign(supabase, centerId, input.campaign),
    ensureService(supabase, centerId, input.treatment),
  ]);

  const clientId = (currentLead.client_id as string | null) ?? null;

  if (clientId) {
    const { error: clientError } = await supabase
      .from("clients")
      .update({
        first_name: input.firstName.trim() || "Prospect",
        last_name: input.lastName.trim() || lead.lastName.trim() || "",
        phone: input.phone.trim() || null,
        email: input.email.trim() || null,
        birthdate: toIsoDate(input.birthDate || ""),
        gender:
          input.gender && input.gender !== "À compléter"
            ? input.gender
            : null,
        address_line1: input.address?.trim() || null,
        postal_code: input.postalCode?.trim() || null,
        city: input.city?.trim() || null,
        source_id: sourceId,
        campaign_id: campaignId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", clientId);

    if (clientError) {
      throw new Error(clientError.message);
    }
  }

  const now = new Date().toISOString();
  const nextStatus = normalizeLeadStatus(input.status);
  const storedStatus = String(currentLead.status || lead.status);
  const statusDecision = decideCrmStatusWrite({
    snapshotStatus: lead.status,
    storedStatus,
    requestedStatus: nextStatus,
  });
  if (statusDecision === "stale") {
    throw new Error(
      "Le statut a déjà été modifié. Rechargez la fiche avant de réessayer.",
    );
  }
  const statusChanged = statusDecision === "write";
  const nextReminder = statusChanged
    ? reminderDateAfterStatusChange(lead.reminderDate, input.reminderDate)
    : input.reminderDate;
  const consumedDueReminder =
    statusChanged &&
    isReminderDueOn(lead.reminderDate) &&
    !toDateOnlyIso(nextReminder);
  const nextCommercial = practitionerLabel(input.commercial);
  const commercialChanged = !practitionerNamesMatch(nextCommercial, lead.commercial);

  await updateLeadFields(
    supabase,
    lead.id,
    {
      source_id: sourceId,
      campaign_id: campaignId,
      service_id: serviceId,
      ...(statusChanged ? { status: nextStatus } : {}),
      recall_date: toDateOnlyIso(nextReminder) || null,
      recall_time: toDateOnlyIso(nextReminder)
        ? toReminderTime(input.reminderTime)
        : null,
      next_action: input.nextAction.trim() || "À contacter",
      amount_cure_ttc: input.dealAmount || 0,
      ...(consumedDueReminder
        ? {}
        : { updated_at: now, last_activity_at: now }),
    },
    { requireRow: statusChanged },
  );

  if (commercialChanged) {
    await persistLeadCommercial(supabase, centerId, lead.id, nextCommercial);
  }

  if (statusChanged) {
    await insertLeadEvent(supabase, centerId, lead.id, {
      event_type: "status",
      from_value: storedStatus,
      to_value: nextStatus,
      note: statusChangeNote(nextCommercial, storedStatus, nextStatus),
    });

    await ensureAcompteSuiviEvent(supabase, centerId, lead, nextStatus);

    if (clientLeadStatuses.includes(nextStatus)) {
      await ensureClientForConvertedLead(supabase, centerId, lead.id, {
        ...lead,
        ...input,
        status: nextStatus,
      });
    }

  }
  if (
    statusChanged ||
    (toDateOnlyIso(nextReminder) || null) !== (toDateOnlyIso(lead.reminderDate || "") || null)
  ) {
    await closeSeyaThreadsForCrmStatus(
      supabase,
      centerId,
      { leadId: lead.id, phone: input.phone || lead.phone },
      nextStatus,
      toDateOnlyIso(nextReminder) || null,
    );
  }
}

function isPersistedLeadId(id: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    id,
  );
}

async function findAssignedProfileId(
  supabase: SupabaseClient,
  centerId: string,
  name?: string,
) {
  const commercial = practitionerLabel(name);

  if (commercial === "Équipe") {
    return null;
  }

  const { data, error } = await supabase
    .from("center_members")
    .select("profile_id, profiles(full_name)")
    .eq("center_id", centerId)
    .eq("is_active", true);

  if (error) {
    throw new Error(error.message);
  }

  const rows = data ?? [];
  const exact = rows.find((row) => {
    const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
    return normalizePractitionerName(profile?.full_name) ===
      normalizePractitionerName(commercial);
  });
  const fuzzy = rows.find((row) => {
    const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
    return practitionerNamesMatch(profile?.full_name, commercial);
  });
  const match = exact || fuzzy;

  return (match?.profile_id as string | undefined) ?? null;
}

export async function loadCrmClients(options?: { includeClientId?: string | null }) {
  const supabase = createClient();
  const context = await getCrmCenterContext(supabase);

  const { data, error } = await supabase
    .from("clients")
    .select(
      `
        id,
        center_id,
        first_name,
        last_name,
        email,
        phone,
        birthdate,
        gender,
        address_line1,
        postal_code,
        city,
        private_note,
        shared_note,
        status,
        created_at,
        updated_at,
        lead_sources(name),
        campaigns(name),
        leads(id,status,amount_cure_ttc,created_at,services(name)),
        appointments(
          id,
          appointment_date,
          starts_at,
          duration_minutes,
          status,
          notes,
          services(name),
          practitioners(first_name,last_name),
          rooms(name)
        ),
        invoices(id,type,status,total_ttc,paid_amount,balance_due,issued_on),
        documents(id,folder_name,name,status,file_type,created_at)
      `,
    )
    .eq("center_id", context.centerId)
    .is("merged_into_client_id", null)
    .order("updated_at", { ascending: false });

  if (error) {
    throw new Error(error.message);
  }

  return {
    center: context,
    clients: ((data ?? []) as unknown as ClientRow[])
      .filter(
        (row) =>
          isVisibleCrmClientRow(row) ||
          Boolean(options?.includeClientId && row.id === options.includeClientId),
      )
      .map(toCrmClient),
  };
}

export type CrmAgendaContact = {
  id: string;
  name: string;
  phone: string;
  email: string;
  treatment: string;
  type: "Prospect" | "Client";
  birthDate: string;
};

export async function loadCrmAgendaContacts(): Promise<CrmAgendaContact[]> {
  const supabase = createClient();
  const context = await getCrmCenterContext(supabase);
  const [leadsResult, clientsResult] = await Promise.all([
    loadCrmLeads().catch(() => ({ leads: [] as Lead[] })),
    supabase
      .from("clients")
      .select("id,first_name,last_name,phone,email,status,birthdate,private_note")
      .eq("center_id", context.centerId)
      .is("merged_into_client_id", null),
  ]);

  const leads = leadsResult.leads;
  let clientRows = clientsResult.data ?? [];

  if (clientsResult.error) {
    const fallback = await supabase
      .from("clients")
      .select("id,first_name,last_name,phone,email,status,birthdate,private_note")
      .eq("center_id", context.centerId);

    if (fallback.error) {
      clientRows = [];
    } else {
      clientRows = fallback.data ?? [];
    }
  }

  const contacts: CrmAgendaContact[] = [];
  const seenPhones = new Set<string>();
  const seenEmails = new Set<string>();

  for (const lead of leads) {
    const phoneKey = lastPhoneDigits(lead.phone);
    const emailKey = lead.email.trim().toLowerCase();

    contacts.push({
      id: `lead:${lead.id}`,
      name: `${lead.firstName} ${lead.lastName}`.trim(),
      phone: lead.phone,
      email: lead.email,
      treatment: lead.treatment,
      type: ["Vendu", "Client converti", "Client"].includes(lead.status)
        ? "Client"
        : "Prospect",
      birthDate: lead.birthDate || "",
    });

    if (phoneKey) seenPhones.add(phoneKey);
    if (emailKey) seenEmails.add(emailKey);
  }

  for (const client of clientRows) {
    if (
      isHiddenAgendaBlockClient({
        firstName: client.first_name,
        lastName: client.last_name,
        email: client.email,
        phone: client.phone,
        privateNote: client.private_note,
      })
    ) {
      continue;
    }

    const phoneKey = lastPhoneDigits(String(client.phone || ""));
    const emailKey = String(client.email || "").trim().toLowerCase();

    if ((phoneKey && seenPhones.has(phoneKey)) || (emailKey && seenEmails.has(emailKey))) {
      continue;
    }

    contacts.push({
      id: `client:${client.id}`,
      name: `${client.first_name || ""} ${client.last_name || ""}`.trim(),
      phone: client.phone || "",
      email: client.email || "",
      treatment: "",
      type: client.status === "prospect" ? "Prospect" : "Client",
      birthDate: client.birthdate ? String(client.birthdate).slice(0, 10) : "",
    });
  }

  return contacts;
}

export async function createCrmClient(input: CrmClientInput) {
  const supabase = createClient();
  const context = await getCrmCenterContext(supabase);
  const [sourceId, campaignId] = await Promise.all([
    input.source ? ensureLeadSource(supabase, context.centerId, input.source) : null,
    input.campaign ? ensureCampaign(supabase, context.centerId, input.campaign) : null,
  ]);

  const { data, error } = await supabase
    .from("clients")
    .insert(toClientFields(context.centerId, input, sourceId, campaignId))
    .select(
      `
        id,
        center_id,
        first_name,
        last_name,
        email,
        phone,
        birthdate,
        gender,
        address_line1,
        postal_code,
        city,
        private_note,
        shared_note,
        status,
        created_at,
        updated_at,
        lead_sources(name),
        campaigns(name),
        leads(id,status,amount_cure_ttc,created_at,services(name)),
        appointments(id,appointment_date,starts_at,duration_minutes,status,services(name),practitioners(first_name,last_name),rooms(name)),
        invoices(id,type,status,total_ttc,paid_amount,balance_due,issued_on),
        documents(id,folder_name,name,status,file_type,created_at)
      `,
    )
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return toCrmClient(data as unknown as ClientRow);
}

export async function updateCrmClient(input: CrmClient) {
  const supabase = createClient();
  const centerId = await getClientCenterId(supabase, input.id);
  const [sourceId, campaignId] = await Promise.all([
    input.source ? ensureLeadSource(supabase, centerId, input.source) : null,
    input.campaign ? ensureCampaign(supabase, centerId, input.campaign) : null,
  ]);

  const { error } = await supabase
    .from("clients")
    .update(toClientFields(centerId, input, sourceId, campaignId))
    .eq("id", input.id);

  if (error) {
    throw new Error(error.message);
  }
}

export async function addCrmClientNote(
  client: CrmClient,
  text: string,
  visibility: "private" | "shared",
) {
  const supabase = createClient();
  const currentNotes = client.notes
    .filter((note) => note.visibility === visibility)
    .map((note) => `${note.date} - ${note.text}`);
  const nextValue = [`${formatActivityDateForStorage()} - ${text.trim()}`, ...currentNotes]
    .filter(Boolean)
    .join("\n");
  const field = visibility === "shared" ? "shared_note" : "private_note";

  const { error } = await supabase
    .from("clients")
    .update({
      [field]: nextValue,
      updated_at: new Date().toISOString(),
    })
    .eq("id", client.id);

  if (error) {
    throw new Error(error.message);
  }
}

export async function addCrmClientDocument(
  clientId: string,
  document: Omit<CrmClientDocument, "id">,
) {
  const supabase = createClient();
  const centerId = await getClientCenterId(supabase, clientId);
  const { data, error } = await supabase
    .from("documents")
    .insert({
      center_id: centerId,
      client_id: clientId,
      folder_name: document.type,
      name: document.label.trim(),
      file_type: document.type,
      status: toDocumentStatusValue(document.status),
      updated_at: new Date().toISOString(),
    })
    .select("id,folder_name,name,status,file_type,created_at")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return toClientDocument(data);
}

async function getCrmCenterContext(supabase: SupabaseClient): Promise<CrmCenterContext> {
  const context = await getActiveCenterContext(supabase);

  return {
    centerId: context.centerId,
    centerName: context.centerName,
    centerSlug: context.centerSlug,
  };
}

async function getLeadCenterId(supabase: SupabaseClient, leadId: string) {
  const { data, error } = await supabase
    .from("leads")
    .select("center_id")
    .eq("id", leadId)
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return data.center_id as string;
}

async function getClientCenterId(supabase: SupabaseClient, clientId: string) {
  const { data, error } = await supabase
    .from("clients")
    .select("center_id")
    .eq("id", clientId)
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return data.center_id as string;
}

async function updateLeadFields(
  supabase: SupabaseClient,
  leadId: string,
  fields: Record<string, unknown>,
  options: { requireRow?: boolean } = {},
) {
  return trackCrmWrite(
    (async () => {
      const write = async (body: Record<string, unknown>) => {
        const query = supabase.from("leads").update(body).eq("id", leadId);

        if (!options.requireRow) {
          const { error } = await query;
          if (error) {
            throw new Error(error.message);
          }
          return;
        }

        // Sans ligne renvoyée, la base a refusé la modification sans erreur (droits ou fiche supprimée).
        const { data, error } = await query.select("id");
        if (error) {
          throw new Error(error.message);
        }
        if (!data?.length) {
          throw new Error(
            "Le statut n'a pas été enregistré : fiche introuvable ou accès refusé.",
          );
        }
      };

      const payload = recallTimeSupported ? fields : withoutRecallTime(fields);
      try {
        await write(payload);
      } catch (error) {
        if (
          error instanceof Error &&
          missingRecallTime(error.message) &&
          "recall_time" in payload &&
          recallTimeSupported
        ) {
          recallTimeSupported = false;
          const rest = withoutRecallTime(payload);
          const onlyTime = Object.keys(payload).every(
            (key) => key === "recall_time" || key === "updated_at",
          );
          if (onlyTime) {
            throw new Error(
              "L'heure de relance n'est pas encore disponible. Lance la requête recall_time dans Supabase.",
            );
          }
          await write(rest);
          return;
        }
        throw error;
      }
    })(),
  );
}

async function ensureClientForConvertedLead(
  supabase: SupabaseClient,
  centerId: string,
  leadId: string,
  lead: Lead,
) {
  const { data: currentLead, error: leadError } = await supabase
    .from("leads")
    .select("client_id,source_id,campaign_id,service_id")
    .eq("id", leadId)
    .single();

  if (leadError) {
    throw new Error(leadError.message);
  }

  const matchedClientId =
    (currentLead.client_id as string | null) ??
    (await findExistingClientId(supabase, centerId, lead));

  if (matchedClientId) {
    await updateConvertedClient(supabase, matchedClientId, lead, {
      sourceId: currentLead.source_id as string | null,
      campaignId: currentLead.campaign_id as string | null,
    });

    if (!currentLead.client_id) {
      await updateLeadFields(supabase, leadId, {
        client_id: matchedClientId,
        updated_at: new Date().toISOString(),
      });
    }

    return matchedClientId;
  }

  const { data: createdClient, error: clientError } = await supabase
    .from("clients")
    .insert({
      center_id: centerId,
      first_name: lead.firstName.trim() || "Cliente",
      last_name: lead.lastName.trim() || "Bookea",
      email: lead.email.trim() || null,
      phone: lead.phone.trim() || null,
      birthdate: toIsoDate(lead.birthDate || ""),
      source_id: currentLead.source_id,
      campaign_id: currentLead.campaign_id,
      status: "in_care",
      private_note: [
        `Converti depuis le prospect le ${formatActivityDateForStorage()}.`,
        lead.treatment ? `Soin : ${lead.treatment}.` : "",
      ]
        .filter(Boolean)
        .join(" "),
      updated_at: new Date().toISOString(),
    })
    .select("id")
    .single();

  if (clientError) {
    throw new Error(clientError.message);
  }

  await updateLeadFields(supabase, leadId, {
    client_id: createdClient.id,
    updated_at: new Date().toISOString(),
  });

  return createdClient.id as string;
}

async function findExistingClientId(
  supabase: SupabaseClient,
  centerId: string,
  lead: Lead,
) {
  const email = lead.email.trim();

  if (email) {
    const { data, error } = await supabase
      .from("clients")
      .select("id")
      .eq("center_id", centerId)
      .is("merged_into_client_id", null)
      .ilike("email", email)
      .maybeSingle();

    if (error) {
      throw new Error(error.message);
    }

    if (data?.id) {
      return data.id as string;
    }
  }

  const phoneKey = lastPhoneDigits(lead.phone);

  if (!phoneKey) {
    return null;
  }

  const { data, error } = await supabase
    .from("clients")
    .select("id,phone")
    .eq("center_id", centerId)
    .is("merged_into_client_id", null)
    .order("created_at", { ascending: false })
    .limit(400);

  if (error) {
    throw new Error(error.message);
  }

  return (
    (data ?? []).find(
      (row) => lastPhoneDigits(String(row.phone || "")) === phoneKey,
    )?.id ?? null
  );
}

async function updateConvertedClient(
  supabase: SupabaseClient,
  clientId: string,
  lead: Lead,
  links: { sourceId: string | null; campaignId: string | null },
) {
  const { data, error } = await supabase
    .from("clients")
    .update({
      first_name: lead.firstName.trim() || "Cliente",
      last_name: lead.lastName.trim() || "Bookea",
      email: lead.email.trim() || null,
      phone: lead.phone.trim() || null,
      ...(lead.birthDate
        ? { birthdate: toIsoDate(lead.birthDate) }
        : {}),
      source_id: links.sourceId,
      campaign_id: links.campaignId,
      status: "in_care",
      updated_at: new Date().toISOString(),
    })
    .eq("id", clientId)
    .select("id")
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  if (!data?.id) {
    throw new Error("La fiche client n'a pas pu être mise à jour.");
  }
}

async function insertLeadEvent(
  supabase: SupabaseClient,
  centerId: string,
  leadId: string,
  event: {
    id?: string;
    event_type: string;
    from_value?: string | null;
    to_value?: string | null;
    note?: string | null;
    createdAt?: string;
  },
) {
  return trackCrmWrite(
    (async () => {
      const { error } = await supabase.from("lead_events").insert({
        ...(event.id ? { id: event.id } : {}),
        center_id: centerId,
        lead_id: leadId,
        event_type: event.event_type,
        from_value: event.from_value ?? null,
        to_value: event.to_value ?? null,
        note: event.note ?? null,
        ...(event.createdAt ? { created_at: event.createdAt } : {}),
      });

      if (error) {
        // La reprise du même enregistrement, après une erreur ou un rechargement, ne crée pas un second commentaire.
        if (event.id && duplicateEventIdError(error)) {
          return;
        }
        throw new Error(error.message);
      }
    })(),
  );
}

async function ensureLeadSource(
  supabase: SupabaseClient,
  centerId: string,
  name: string,
) {
  const sourceName = name.trim() || sourceFallback;
  const slug = slugify(sourceName);
  const { data: existing, error: existingError } = await supabase
    .from("lead_sources")
    .select("id")
    .eq("center_id", centerId)
    .eq("slug", slug)
    .maybeSingle();

  if (existingError) {
    throw new Error(existingError.message);
  }

  if (existing?.id) {
    return existing.id as string;
  }

  const { data, error } = await supabase
    .from("lead_sources")
    .insert({
      center_id: centerId,
      name: sourceName,
      slug,
      is_organic: slug === "organique",
    })
    .select("id")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return data.id as string;
}

async function ensureCampaign(
  supabase: SupabaseClient,
  centerId: string,
  name: string,
) {
  const normalizedName = name.trim();

  if (!normalizedName) {
    return null;
  }

  const { data: existing, error: existingError } = await supabase
    .from("campaigns")
    .select("id")
    .eq("center_id", centerId)
    .ilike("name", normalizedName)
    .limit(1)
    .maybeSingle();

  if (existingError) {
    throw new Error(existingError.message);
  }

  if (existing?.id) {
    return existing.id as string;
  }

  const { data, error } = await supabase
    .from("campaigns")
    .insert({
      center_id: centerId,
      name: normalizedName,
      is_active: true,
    })
    .select("id")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return data.id as string;
}

async function findServiceId(
  supabase: SupabaseClient,
  centerId: string,
  name: string,
) {
  const { data, error } = await supabase
    .from("services")
    .select("id")
    .eq("center_id", centerId)
    .eq("name", name)
    .limit(1);

  if (error) {
    throw new Error(error.message);
  }

  const row = Array.isArray(data) ? data[0] : data;
  return (row?.id as string | undefined) ?? null;
}

async function ensureService(
  supabase: SupabaseClient,
  centerId: string,
  name: string,
) {
  const normalizedName = name.trim() || "Soin à préciser";
  const existingId = await findServiceId(supabase, centerId, normalizedName);

  if (existingId) {
    return existingId;
  }

  const { data, error } = await supabase
    .from("services")
    .insert({
      center_id: centerId,
      name: normalizedName,
      duration_minutes: 60,
      price_ttc: 0,
      is_public: false,
      requires_room: false,
    })
    .select("id")
    .single();

  if (!error && data?.id) {
    return data.id as string;
  }

  const retryId = await findServiceId(supabase, centerId, normalizedName);

  if (retryId) {
    return retryId;
  }

  const message = error?.message || "Le soin n'a pas pu être enregistré.";
  if (/row-level security|rls/i.test(message)) {
    throw new Error(
      "Ce soin n'existe pas encore dans le catalogue. Choisis un soin déjà proposé, ou demande à un responsable de l'ajouter.",
    );
  }

  throw new Error(message);
}

function toLead(
  row: LeadRow,
  center?: { name?: string | null; slug?: string | null },
): Lead {
  const client = relationObject(row.clients);
  const leadSource = relationObject(row.lead_sources);
  const campaign = relationObject(row.campaigns);
  const service = relationObject(row.services);
  const assignee = relationObject(row.profiles);
  const source = readLeadSource(leadSource?.name);
  const events = row.lead_events ?? [];
  const timeZone = timezoneForCenter({
    name: center?.name || relationObject(row.centers)?.name,
    slug: center?.slug,
  });
  const importTool = leadImportToolFromEvents(
    leadSource?.name,
    events.filter((event) => event.event_type === "system").map((event) => event.note),
  );
  const importOrigin = leadImportOrigin(leadSource?.name, events);
  const depositReminders = parseDepositReminders(events);
  const depositReminderNotes = parseDepositReminderNotes(events);
  const depositTracked = parseDepositTracked(events);
  const visitDate = parseVisitDate(events);
  const visitTime = parseVisitTime(events);
  const assignedName = latestAssignedPractitioner(events);
  const recordedOffers = offersFromEvents(events);

  let quoteKept = false;
  let activityLog: LeadActivity[] = events
    .slice()
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .filter(
        (event) =>
          !isAcompteDepositEvent(event.event_type) &&
          event.event_type !== RDV_DATE_EVENT,
      )
    .map((event) => {
      const isCommercial = event.event_type === COMMERCIAL_EVENT;
      const commercialName = isCommercial
        ? practitionerLabel(event.to_value || event.note)
        : "";
      const parsedSummary = quotePublicSummary(event.note);
      const isQuote = event.event_type === QUOTE_EVENT || Boolean(parsedSummary);
      const quoteSummary = event.event_type === QUOTE_EVENT
        ? parsedSummary || "Devis enregistré"
        : parsedSummary;
      const rawText = isCommercial
        ? `Praticienne : ${commercialName}`
        : quoteSummary || (event.note || event.to_value || "Activité CRM").trim();
      const type = normalizeEventType(event.event_type);
      const isComment =
        !isQuote &&
        (type === "comment" ||
          (type === "system" &&
            event.event_type !== IMPORT_ORIGIN_EVENT &&
            !isCommercial &&
            isUserFacingComment(event.note) &&
            !event.from_value));
      const statusAuthor =
        type === "status" ? authorFromStatusNote(event.note) : "";

      return {
        id: event.id,
        author: isCommercial
          ? commercialName
          : statusAuthor || authorFromEvent(event.event_type),
        date: formatLeadDateTime(event.created_at, timeZone),
        text: quoteSummary
          ? quoteSummary
          : type === "status"
            ? visibleStatusChangeText(rawText)
            : visibleReceptionNote(rawText),
        type: isQuote ? ("system" as const) : isComment ? ("comment" as const) : type,
        ...(quoteSummary ? { kind: "quote" as const } : {}),
        occurredAt: event.created_at,
      };
    })
    .filter((activity) => {
      if (activity.kind !== "quote") {
        return true;
      }
      if (quoteKept) {
        return false;
      }
      quoteKept = true;
      return true;
    });
  const storedComment = (row.latest_comment || "").trim();
  const storedQuote = quotePublicSummary(storedComment);
  const latestComment = storedQuote || !isUserFacingComment(storedComment) ? "" : storedComment;
  if (storedQuote && !activityLog.some((activity) => activity.kind === "quote")) {
    activityLog.unshift({
      id: `${row.id}-quote`,
      author: "Équipe",
      date: formatLeadDateTime(row.updated_at || row.created_at, timeZone),
      text: storedQuote,
      type: "system",
      kind: "quote",
    });
  }

  activityLog = withStoredComment(activityLog, {
    leadId: row.id,
    latestComment,
    createdAt: row.created_at,
    formatDate: (iso) => formatLeadDateTime(iso, timeZone),
  });

  if (activityLog.length === 0) {
    activityLog.push({
      id: `${row.id}-created`,
      author: "Système",
      date: formatLeadDateTime(row.created_at, timeZone),
      text: `Lead reçu via ${source}.`,
      type: "system",
    });
  }

  const person = sanitizePersonName(client?.first_name, client?.last_name);
  return {
    id: row.id,
    firstName: person.firstName || "Prospect",
    lastName: person.lastName,
    phone: client?.phone || "",
    email: client?.email || "",
    birthDate: client?.birthdate ? client.birthdate.slice(0, 10) : "",
    gender: client?.gender || "",
    address: client?.address_line1 || "",
    postalCode: client?.postal_code || "",
    city: client?.city || "",
    treatment: systemeIoCareLabel(
      source,
      joinOfferLabels(service?.name, recordedOffers.treatment) ||
        service?.name ||
        "Soin à préciser",
    ),
    source,
    importTool: importTool || undefined,
    imported: importOrigin.imported,
    importCandidate: importOrigin.candidate || undefined,
    campaign:
      joinOfferLabels(campaign?.name, recordedOffers.campaign) ||
      campaign?.name?.trim() ||
      "",
    status: normalizeLeadStatus(row.status),
    dealAmount: Number(row.amount_cure_ttc ?? 0),
    commercial: assignedName || assignee?.full_name || "Équipe",
    createdAt: formatLeadDateTime(row.created_at, timeZone),
    createdAtIso: row.created_at,
    createdDate: toLocalIsoDate(row.created_at),
    lastActivityAt: row.last_activity_at,
    updatedDate: row.updated_at?.slice(0, 10),
    nextAction: row.next_action || "À contacter",
    reminderDate: toDateOnlyIso(row.recall_date) ?? undefined,
    reminderTime: toReminderTime(row.recall_time) ?? undefined,
    ...(visitDate !== undefined ? { visitDate } : {}),
    ...(visitTime !== undefined ? { visitTime } : {}),
    centerId: row.center_id,
    centerName: relationObject(row.centers)?.name?.trim() || undefined,
    depositReminders,
    depositReminderNotes,
    ...(depositTracked ? { depositTracked: true } : {}),
    latestComment: latestComment || undefined,
    ...(() => {
      const callConsent = callConsentFromNotes([
        ...events.map((event) => ({
          event_type: event.event_type,
          to_value: event.to_value,
          note: event.note,
        })),
        latestComment,
        storedComment,
      ]);
      return callConsent === "oui" || callConsent === "non"
        ? { callConsent }
        : {};
    })(),
    activityLog,
  };
}

function isVisibleCrmClientRow(row: ClientRow) {
  if (
    isHiddenAgendaBlockClient({
      firstName: row.first_name,
      lastName: row.last_name,
      email: row.email,
      phone: row.phone,
      privateNote: row.private_note,
    })
  ) {
    return false;
  }

  const status = (row.status || "").trim().toLowerCase();

  if (status && status !== "prospect") {
    return true;
  }

  const leads = row.leads ?? [];
  const appointments = (row.appointments ?? []).filter((appointment) =>
    belongsOnClientFiche({
      treatment: relationObject(appointment.services)?.name,
      notes: appointment.notes,
    }),
  );
  const invoices = row.invoices ?? [];
  const documents = row.documents ?? [];

  if (leads.length === 0) {
    return true;
  }

  if (
    leads.some((lead) =>
      ["Vendu", "Client converti", "Client"].includes(lead.status ?? ""),
    )
  ) {
    return true;
  }

  // Une vraie fiche client reste visible même si le statut CRM a été corrigé.
  if (/Converti depuis le prospect/i.test(row.private_note || "")) {
    return true;
  }

  return appointments.length > 0 || invoices.length > 0 || documents.length > 0;
}

function lastPhoneDigits(value: string) {
  return value.replace(/[^\d]/g, "").slice(-9);
}

function toCrmClient(row: ClientRow): CrmClient {
  const source = relationObject(row.lead_sources)?.name ?? "À compléter";
  const campaign = relationObject(row.campaigns)?.name ?? "À compléter";
  const leads = row.leads ?? [];
  const appointments = row.appointments ?? [];
  const invoices = row.invoices ?? [];
  const documents = row.documents ?? [];
  const latestLead = leads
    .slice()
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  const nextAppointment = appointments
    .filter(
      (appointment) =>
        ["confirmed", "to_confirm", "in_progress"].includes(appointment.status) &&
        belongsOnClientFiche({
          treatment: relationObject(appointment.services)?.name,
          notes: appointment.notes,
        }),
    )
    .sort((a, b) =>
      `${a.appointment_date} ${a.starts_at}`.localeCompare(
        `${b.appointment_date} ${b.starts_at}`,
      ),
    )[0];
  const paidTotal = invoices.reduce((total, invoice) => {
    const amounts = invoicePaymentAmounts(invoice);
    return total + (amounts?.paid ?? 0);
  }, 0);
  const balanceDue = invoices.reduce((total, invoice) => {
    const amounts = invoicePaymentAmounts(invoice);
    return total + (amounts?.due ?? 0);
  }, 0);
  const leadAmount = leads.reduce(
    (total, lead) => total + Number(lead.amount_cure_ttc ?? 0),
    0,
  );
  const mainCare =
    relationObject(nextAppointment?.services)?.name ??
    relationObject(latestLead?.services)?.name ??
    "À compléter";

  const person = sanitizePersonName(row.first_name, row.last_name);
  return {
    id: row.id,
    firstName: person.firstName || "Cliente",
    lastName: person.lastName,
    phone: row.phone || "",
    email: row.email || "",
    birthDate: row.birthdate ? formatDisplayDateForCrm(row.birthdate) : "À compléter",
    gender: row.gender || "À compléter",
    address: row.address_line1 || "À compléter",
    postalCode: row.postal_code || "",
    city: row.city || "",
    mainCare,
    category: getClientCategoryFromCareName(mainCare),
    source,
    campaign,
    status: normalizeClientStatus(row.status, latestLead?.status),
    commercial: "Équipe",
    nextAppointment: nextAppointment
      ? `${formatDisplayDateForCrm(nextAppointment.appointment_date)} ${nextAppointment.starts_at.slice(0, 5)}`
      : "Aucun RDV",
    lastVisit: formatDisplayDateForCrm(row.updated_at.slice(0, 10)),
    createdDate: row.created_at.slice(0, 10),
    totalSpent: paidTotal || leadAmount,
    balanceDue,
    notes: [
      ...toClientNotes(row.private_note, "private"),
      ...toClientNotes(row.shared_note, "shared"),
    ],
    cares: toClientCares(leads, invoices),
    documents: documents.map(toClientDocument),
  };
}

function toClientFields(
  centerId: string,
  input: CrmClientInput,
  sourceId: string | null,
  campaignId: string | null,
) {
  return {
    center_id: centerId,
    first_name: input.firstName.trim(),
    last_name: input.lastName.trim(),
    email: input.email.trim() || null,
    phone: input.phone.trim() || null,
    birthdate: toIsoDate(input.birthDate),
    gender: input.gender && input.gender !== "À compléter" ? input.gender : null,
    address_line1:
      input.address && input.address !== "À compléter" ? input.address.trim() : null,
    postal_code: input.postalCode.trim() || null,
    city: input.city.trim() || null,
    source_id: sourceId,
    campaign_id: campaignId,
    status: toClientStatusValue(input.status),
    updated_at: new Date().toISOString(),
  };
}

function toClientNotes(
  value: string | null,
  visibility: "private" | "shared",
): CrmClientNote[] {
  if (!value) {
    return [];
  }

  return value
    .split("\n")
    .map((line, index) => {
      const [date, ...textParts] = line.split(" - ");

      return {
        id: `${visibility}-${index}`,
        author: visibility === "shared" ? "Équipe" : "Samantha",
        date: textParts.length > 0 ? date : "Note",
        text: textParts.length > 0 ? textParts.join(" - ") : line,
        visibility,
      };
    })
    .filter((note) => note.text.trim().length > 0);
}

function toClientCares(
  leads: NonNullable<ClientRow["leads"]>,
  invoices: NonNullable<ClientRow["invoices"]>,
): CrmClientCare[] {
  const invoiceCares = invoices.flatMap((invoice) => {
    const amounts = invoicePaymentAmounts(invoice);
    if (!amounts) {
      return [];
    }

    return [
      {
        id: invoice.id,
        label: invoice.type === "devis" ? "Devis client" : "Facture client",
        date: formatDisplayDateForCrm(invoice.issued_on),
        amount: Number(invoice.total_ttc ?? 0) || amounts.paid + amounts.due,
        paid: amounts.paid,
        status: normalizeCareStatus(invoice.status, amounts.due),
      },
    ];
  });

  if (invoiceCares.length > 0) {
    return invoiceCares;
  }

  return leads.map((lead) => {
    const amount = Number(lead.amount_cure_ttc ?? 0);

    return {
      id: lead.id,
      label: relationObject(lead.services)?.name ?? "Soin à préciser",
      date: formatDisplayDateForCrm(lead.created_at.slice(0, 10)),
      amount,
      paid: ["Vendu", "Client", "Client converti"].includes(lead.status ?? "")
        ? amount
        : 0,
      status: ["Vendu", "Client", "Client converti"].includes(lead.status ?? "")
        ? "Payé"
        : "À encaisser",
    };
  });
}

function toClientDocument(row: {
  id: string;
  folder_name: string | null;
  name: string;
  status: string;
  file_type: string | null;
  created_at: string;
}): CrmClientDocument {
  return {
    id: row.id,
    label: row.name,
    date: formatDisplayDateForCrm(row.created_at.slice(0, 10)),
    status: normalizeDocumentStatus(row.status),
    type: normalizeDocumentType(row.file_type ?? row.folder_name),
  };
}

function normalizeClientStatus(
  value?: string | null,
  leadStatus?: string | null,
): CrmClientStatus {
  if (value === "in_care") return "Cure en cours";
  if (value === "to_recall") return "À relancer";
  if (value === "inactive") return "Inactif";
  if (["Vendu", "Client", "Client converti"].includes(leadStatus ?? "")) {
    return "Cure en cours";
  }

  return "Actif";
}

function toClientStatusValue(status: CrmClientStatus) {
  if (status === "Cure en cours") return "in_care";
  if (status === "À relancer") return "to_recall";
  if (status === "Inactif") return "inactive";
  return "active";
}

function normalizeCareStatus(
  status: string,
  balanceDue: number,
): CrmClientCare["status"] {
  const normalized = (status || "").toLowerCase();
  if (normalized === "paid" || normalized === "credit_note" || balanceDue <= 0) {
    return "Payé";
  }
  if (normalized === "pending_payment") return "Acompte";
  return "À encaisser";
}

function normalizeDocumentStatus(status: string): CrmClientDocument["status"] {
  if (status === "signed") return "Signé";
  if (status === "validated") return "Validé";
  if (status === "sent") return "À signer";
  return "À envoyer";
}

function toDocumentStatusValue(status: CrmClientDocument["status"]) {
  if (status === "Signé") return "signed";
  if (status === "Validé") return "validated";
  if (status === "À signer") return "sent";
  return "draft";
}

function normalizeDocumentType(value?: string | null): CrmClientDocument["type"] {
  const normalized = (value ?? "").toLowerCase();

  if (normalized.includes("devis")) return "Devis";
  if (normalized.includes("facture")) return "Facture";
  if (normalized.includes("fiche")) return "Fiche cure";
  return "Consentement";
}

function getClientCategoryFromCareName(care: string) {
  const normalizedCare = care
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  if (normalizedCare.includes("cryo") || normalizedCare.includes("minceur")) {
    return "Minceur";
  }

  if (
    normalizedCare.includes("hydra") ||
    normalizedCare.includes("visage") ||
    normalizedCare.includes("facial")
  ) {
    return "Soin du visage";
  }

  if (normalizedCare.includes("ongle") || normalizedCare.includes("gel")) {
    return "Beauté des ongles";
  }

  if (
    normalizedCare.includes("regard") ||
    normalizedCare.includes("cil") ||
    normalizedCare.includes("sourcil")
  ) {
    return "Beauté du regard";
  }

  return "Institut beauté";
}

function toIsoDate(value: string) {
  if (!value || value === "À compléter") return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;

  const [day, month, year] = value.split("/");

  if (!day || !month || !year) return null;

  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function formatDisplayDateForCrm(value: string) {
  if (!value) return "À compléter";

  const [year, month, day] = value.split("-");

  if (!year || !month || !day) {
    return value;
  }

  return `${day}/${month}/${year}`;
}

function formatActivityDateForStorage() {
  return `Aujourd'hui ${new Date().toLocaleTimeString("fr-FR", {
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}


function normalizeSource(value?: string | null): LeadSource {
  return readLeadSource(value);
}

function readLeadSource(value?: string | null): string {
  const name = (value || "").trim();

  if (!name) {
    return sourceFallback;
  }

  const source = name.toLowerCase();

  if (source.includes("facebook")) return "Facebook";
  if (leadSourceFromStored(name)) return leadSourceFromStored(name);
  if (source.includes("instagram")) return "Instagram";
  if (source.includes("google")) return "Google";
  if (source.includes("site")) return "Site Web";
  if (source.includes("organique")) return "Organique";

  return name;
}

function normalizeEventType(value: string): LeadActivity["type"] {
  const type = (value || "").trim().toLowerCase();

  if (["comment", "commentaire", "note", "notes"].includes(type)) {
    return "comment";
  }

  if (type === "status") return "status";
  return "system";
}

function isUserFacingComment(value?: string | null) {
  const text = (value || "").trim();

  if (!text) {
    return false;
  }

  return !/^(Lead (créé|reçu)|Statut changé|Réservation publique|Inscription :|Praticienne :|Fiches fusionnées)\b/i.test(
    text,
  );
}

function authorFromEvent(value: string) {
  if (value === "comment") return "Équipe";
  if (value === "status") return "Système";
  return "Système";
}

function formatLeadDateTime(value: string, timeZone = "") {
  return formatCenterLeadDateTime(value, timeZone);
}

function slugify(value: string) {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "crm";
}

function relationObject<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}
