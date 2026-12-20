export type KpiSqlPeriod =
  | "all"
  | "month"
  | "last15"
  | "last30"
  | "previousMonth"
  | "custom";

export type KpiSqlScope = "campaigns" | "imports";

export type KpiSqlCampaignRow = {
  name: string;
  count: number;
  percent: number;
  revenue: number;
};

export type KpiSqlSourceRow = {
  source: string;
  total: number;
  sold: number;
  rate: number;
  revenue: number;
};

export type KpiSqlCampaignStat = {
  name: string;
  leads: number;
  rdv: number;
  devis: number;
  invoices: number;
};

export type KpiSqlAxisRow = {
  axis: string;
  label: string;
  prospects: number;
  rdv: number;
  sold: number;
  cancelled: number;
  noShow: number;
  revenue: number;
  remaining: number;
};

export type KpiSqlAxisRateRow = KpiSqlRates & {
  axis: string;
  label: string;
};

export type KpiSqlYearSeries = {
  year: number;
  leads: number[];
  rdv: number[];
};

export type KpiSqlRates = {
  prospects: number;
  conversion: number;
  attendance: number;
  rdv: number;
  deposit: number;
  red: number;
  outOfZone: number;
  remaining: number;
};

export type KpiSqlView = {
  prospects: number;
  rdv: number;
  devis: number;
  invoices: number;
  sold: number;
  cancelled: number;
  pvpp: number;
  depositsValidated: number;
  depositsWaiting: number;
  lost: number;
  remaining: number;
  revenue: number;
  rates: KpiSqlRates;
  campaignRows: KpiSqlCampaignRow[];
  sourceRows: KpiSqlSourceRow[];
  campaignStats: KpiSqlCampaignStat[];
  axes: KpiSqlAxisRow[];
  axisRates: KpiSqlAxisRateRow[];
  yearly: KpiSqlYearSeries[];
  showCampaignBreakdown: boolean;
};

const axisLabels: Record<string, string> = {
  minceur: "Minceur",
  epilation: "Épilation définitive",
  diet: "Diététique",
  visage: "Visage",
  autre: "Autre",
};

function monthStartIso(date: string) {
  return `${date.slice(0, 7)}-01`;
}

function monthEndIso(date: string) {
  const [year, month] = date.split("-").map(Number);
  const end = new Date(year, month, 0);
  const day = String(end.getDate()).padStart(2, "0");
  return `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${day}`;
}

function addDaysIso(date: string, days: number) {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(year, month - 1, day + days);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
}

function asNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function ratio(value: number, total: number) {
  if (total === 0) {
    return 0;
  }
  return (value / total) * 100;
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function asMonths(value: unknown) {
  const months = asArray(value).map(asNumber);
  return Array.from({ length: 12 }, (_, index) => months[index] || 0);
}

function ratesFromCounts(row: Record<string, unknown>): KpiSqlRates {
  const prospects = asNumber(row.prospects);
  const quoted = asNumber(row.quoted);
  const soldForRate = asNumber(row.soldForRate);
  const attended = asNumber(row.attended);
  const missed = asNumber(row.missed);
  const rdv = asNumber(row.rdv);
  const depositReceived = asNumber(row.depositReceived);
  const depositFunnel = asNumber(row.depositFunnel);
  const lost = asNumber(row.lost);
  const remaining = asNumber(row.remaining);
  const horsZone = asNumber(row.horsZone);
  return {
    prospects,
    conversion: ratio(soldForRate, quoted + soldForRate),
    attendance: ratio(attended, attended + missed),
    rdv: Math.min(100, ratio(rdv, prospects)),
    deposit: ratio(depositReceived, depositFunnel),
    red: ratio(lost, prospects),
    outOfZone: ratio(horsZone, prospects),
    remaining: ratio(remaining, prospects),
  };
}

/** Bornes de période KPI, alignées sur bookea_crm_kpi(p_from, p_to). */
export function kpiSqlPeriodBounds(
  period: KpiSqlPeriod,
  customStartDate: string,
  customEndDate: string,
  today: string,
): { from: string | null; to: string | null } {
  if (period === "all") {
    return { from: null, to: null };
  }
  if (period === "month") {
    return { from: monthStartIso(today), to: monthEndIso(today) };
  }
  if (period === "previousMonth") {
    const previous = addDaysIso(monthStartIso(today), -1);
    return { from: monthStartIso(previous), to: monthEndIso(previous) };
  }
  if (period === "last15") {
    return { from: addDaysIso(today, -14), to: today };
  }
  if (period === "last30") {
    return { from: addDaysIso(today, -29), to: today };
  }
  const from = customStartDate || monthStartIso(today);
  const to = customEndDate || today;
  return from <= to ? { from, to } : { from: to, to: from };
}

/** Vue KPI à partir de l'agrégation SQL, sans relire les prospects. */
export function kpiViewFromCrmKpi(payload: unknown): KpiSqlView {
  const row = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const prospects = asNumber(row.prospects);
  const rdv = asNumber(row.rdv);
  const quoted = asNumber(row.quoted);
  const soldForRate = asNumber(row.soldForRate);
  const attended = asNumber(row.attended);
  const missed = asNumber(row.missed);
  const depositReceived = asNumber(row.depositReceived);
  const depositFunnel = asNumber(row.depositFunnel);
  const lost = asNumber(row.lost);
  const remaining = asNumber(row.remaining);
  const horsZone = asNumber(row.horsZone);
  const campaignRows = asArray(row.campaignRows).map((item) => {
    const campaign = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const count = asNumber(campaign.count);
    return {
      name: String(campaign.name || "Sans campagne"),
      count,
      percent: Math.round((count / Math.max(prospects, 1)) * 100),
      revenue: asNumber(campaign.revenue),
    };
  });
  const sourceRows = asArray(row.sourceRows).map((item) => {
    const source = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const total = asNumber(source.total);
    const sold = asNumber(source.sold);
    return {
      source: String(source.source || "Non renseignée"),
      total,
      sold,
      rate: Math.round(ratio(sold, total)),
      revenue: asNumber(source.revenue),
    };
  });
  const campaignStats = asArray(row.campaignStats).map((item) => {
    const campaign = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    return {
      name: String(campaign.name || "Sans campagne"),
      leads: asNumber(campaign.leads),
      rdv: asNumber(campaign.rdv),
      devis: asNumber(campaign.devis),
      invoices: asNumber(campaign.invoices),
    };
  });
  const axes = asArray(row.axes).map((item) => {
    const axis = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const key = String(axis.axis || "autre");
    return {
      axis: key,
      label: axisLabels[key] || "Autre",
      prospects: asNumber(axis.prospects),
      rdv: asNumber(axis.rdv),
      sold: asNumber(axis.sold),
      cancelled: asNumber(axis.cancelled),
      noShow: asNumber(axis.noShow),
      revenue: asNumber(axis.revenue),
      remaining: asNumber(axis.remaining),
    };
  });
  const axisRates = asArray(row.axisRates).map((item) => {
    const axis = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const key = String(axis.axis || "autre");
    return {
      axis: key,
      label: axisLabels[key] || "Autre",
      ...ratesFromCounts(axis),
    };
  });
  const yearly = asArray(row.yearly).map((item) => {
    const year = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    return {
      year: asNumber(year.year),
      leads: asMonths(year.leads),
      rdv: asMonths(year.rdv),
    };
  });

  return {
    prospects,
    rdv,
    devis: asNumber(row.devis),
    invoices: asNumber(row.invoices),
    sold: asNumber(row.sold),
    cancelled: asNumber(row.cancelled),
    pvpp: asNumber(row.pvpp),
    depositsValidated: asNumber(row.depositsValidated),
    depositsWaiting: asNumber(row.depositsWaiting),
    lost,
    remaining,
    revenue: asNumber(row.revenue),
    rates: ratesFromCounts({
      prospects,
      quoted,
      soldForRate,
      attended,
      missed,
      rdv,
      depositReceived,
      depositFunnel,
      lost,
      remaining,
      horsZone,
    }),
    campaignRows,
    sourceRows,
    campaignStats,
    axes,
    axisRates,
    yearly,
    showCampaignBreakdown: true,
  };
}
