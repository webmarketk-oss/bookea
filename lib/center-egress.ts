import { flagsFromSettings } from "@/api/seya/egress-flags";
import { createClient } from "@/lib/supabase";

export type EgressFlags = {
  dueQueue: boolean;
  singleThread: boolean;
  inboxList: boolean;
  crmPage: boolean;
  sqlStats: boolean;
};

export type CenterStatGroup = {
  label: string;
  count: number;
  sold: number;
  devis: number;
  revenue: number;
};

export type CenterStats = {
  leadCount: number;
  booked: number;
  sold: number;
  red: number;
  revenue: number;
  importedCount: number;
  importedBooked: number;
  reminderCount: number;
  overdueReminderCount: number;
  depositCount: number;
  sources: CenterStatGroup[];
  campaigns: CenterStatGroup[];
  services: Array<{
    name: string;
    revenue: number;
    count: number;
    sold: number;
    devis: number;
  }>;
  cards: Record<string, number>;
  practitioners?: Array<{
    name: string;
    leads: number;
    rdvLeads: number;
    sold: number;
    devis: number;
    invoices: number;
    appointments: number;
    pastAppointments: number;
    honored: number;
    revenue: number;
  }>;
};

const cache = new Map<string, { at: number; flags: EgressFlags }>();
const CACHE_MS = 60 * 1000;

export function emptyEgressFlags(): EgressFlags {
  return {
    dueQueue: false,
    singleThread: false,
    inboxList: false,
    crmPage: false,
    sqlStats: false,
  };
}

export function egressFlagsFrom(value: unknown): EgressFlags {
  return flagsFromSettings({ seya: { egress: value } }) as EgressFlags;
}

export async function readCenterEgressFlags(centerId: string): Promise<EgressFlags> {
  const id = String(centerId || "");
  if (!id) {
    return emptyEgressFlags();
  }
  const cached = cache.get(id);
  if (cached && Date.now() - cached.at < CACHE_MS) {
    return cached.flags;
  }
  try {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("centers")
      .select("egress:settings->seya->egress")
      .eq("id", id)
      .maybeSingle();
    if (error) {
      return emptyEgressFlags();
    }
    const flags = egressFlagsFrom((data as { egress?: unknown } | null)?.egress);
    cache.set(id, { at: Date.now(), flags });
    return flags;
  } catch {
    return emptyEgressFlags();
  }
}

export function clearEgressFlagCache() {
  cache.clear();
}

function asNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function asGroups(value: unknown): CenterStatGroup[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((item) => {
    const row = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    return {
      label: String(row.label || ""),
      count: asNumber(row.count),
      sold: asNumber(row.sold),
      devis: asNumber(row.devis),
      revenue: asNumber(row.revenue),
    };
  });
}

export async function loadCenterStats(
  centerId: string,
  today: string,
  timeZone: string,
  period?: { from?: string | null; to?: string | null },
): Promise<CenterStats> {
  const supabase = createClient();
  const baseArgs = {
    p_center_id: centerId,
    p_today: today,
    p_timezone: timeZone || "Europe/Paris",
  };
  const periodArgs =
    period?.from || period?.to
      ? { p_from: period.from || null, p_to: period.to || null }
      : {};
  let { data, error } = await supabase.rpc("bookea_center_stats", {
    ...baseArgs,
    ...periodArgs,
  });
  if (error && Object.keys(periodArgs).length > 0) {
    ({ data, error } = await supabase.rpc("bookea_center_stats", baseArgs));
  }
  if (error) {
    throw new Error(error.message);
  }
  const row = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const cards =
    row.cards && typeof row.cards === "object" ? (row.cards as Record<string, unknown>) : {};
  const cardNumbers: Record<string, number> = {};
  for (const [key, value] of Object.entries(cards)) {
    cardNumbers[key] = asNumber(value);
  }
  const services = Array.isArray(row.services)
    ? row.services.map((item) => {
        const service = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
        return {
          name: String(service.name || ""),
          revenue: asNumber(service.revenue),
          count: asNumber(service.count),
          sold: asNumber(service.sold),
          devis: asNumber(service.devis),
        };
      })
    : [];
  return {
    leadCount: asNumber(row.leadCount),
    booked: asNumber(row.booked),
    sold: asNumber(row.sold),
    red: asNumber(row.red),
    revenue: asNumber(row.revenue),
    importedCount: asNumber(row.importedCount),
    importedBooked: asNumber(row.importedBooked),
    reminderCount: asNumber(row.reminderCount),
    overdueReminderCount: asNumber(row.overdueReminderCount),
    depositCount: asNumber(row.depositCount),
    sources: asGroups(row.sources),
    campaigns: asGroups(row.campaigns),
    services,
    cards: cardNumbers,
  };
}

export async function loadCrmKpi(
  centerId: string,
  today: string,
  timeZone: string,
  period?: { from?: string | null; to?: string | null },
  imported = false,
) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("bookea_crm_kpi", {
    p_center_id: centerId,
    p_today: today,
    p_timezone: timeZone || "Europe/Paris",
    p_from: period?.from || null,
    p_to: period?.to || null,
    p_imported: imported,
  });
  if (error) {
    throw new Error(error.message);
  }
  return data;
}

/** null si la fonction n'est pas encore installée. N'est appelée que pour les statistiques. */
export async function loadPractitionerStats(
  centerId: string,
  timeZone: string,
  period?: { from?: string | null; to?: string | null },
) {
  const supabase = createClient();
  const baseArgs = {
    p_center_id: centerId,
    p_timezone: timeZone || "Europe/Paris",
  };
  const periodArgs =
    period?.from || period?.to
      ? { p_from: period.from || null, p_to: period.to || null }
      : {};
  let { data, error } = await supabase.rpc("bookea_practitioner_stats", {
    ...baseArgs,
    ...periodArgs,
  });
  if ((error || !Array.isArray(data)) && Object.keys(periodArgs).length > 0) {
    ({ data, error } = await supabase.rpc("bookea_practitioner_stats", baseArgs));
  }
  if (error || !Array.isArray(data)) {
    return null;
  }
  return data.map((item) => {
    const person = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    return {
      name: String(person.name || "Non attribué"),
      leads: asNumber(person.leads),
      rdvLeads: asNumber(person.rdvLeads),
      sold: asNumber(person.sold),
      devis: asNumber(person.devis),
      invoices: asNumber(person.invoices),
      appointments: asNumber(person.appointments),
      pastAppointments: asNumber(person.pastAppointments),
      honored: asNumber(person.honored),
      revenue: asNumber(person.revenue),
    };
  });
}
