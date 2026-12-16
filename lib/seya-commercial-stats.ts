export type SeyaCommercialMetrics = {
  quotesFollowed: number;
  quotesConverted: number;
  conversionRate: number;
  signedAttributable: number;
  signedAccompanied: number;
  collectedAttributable: number;
  collectedAccompanied: number;
  discounts: number;
  freeSessions: number;
  recoveredAppointments: number;
  cancellationsFollowed: number;
  noShowsFollowed: number;
  recoveredAfterCancel: number;
  recoveredAfterNoShow: number;
  recoveryRate: number;
  recoveredRevenue: number;
};

export type SeyaCommercialComparison = {
  ready: boolean;
  currentLabel: string;
  previousLabel: string;
  current: SeyaCommercialMetrics;
  previous: SeyaCommercialMetrics;
};

export function emptyCommercialMetrics(): SeyaCommercialMetrics {
  return {
    quotesFollowed: 0,
    quotesConverted: 0,
    conversionRate: 0,
    signedAttributable: 0,
    signedAccompanied: 0,
    collectedAttributable: 0,
    collectedAccompanied: 0,
    discounts: 0,
    freeSessions: 0,
    recoveredAppointments: 0,
    cancellationsFollowed: 0,
    noShowsFollowed: 0,
    recoveredAfterCancel: 0,
    recoveredAfterNoShow: 0,
    recoveryRate: 0,
    recoveredRevenue: 0,
  };
}

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parisYmd(now: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { year: pick("year"), month: pick("month"), day: pick("day") };
}

function frenchMonthName(month: number) {
  return new Intl.DateTimeFormat("fr-FR", { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2026, month - 1, 1)),
  );
}

function monthRangeLabel(day: number, month: number) {
  const name = frenchMonthName(month);
  return day <= 1 ? `1 ${name}` : `1–${day} ${name}`;
}

export function commercialMonthPeriod(now: Date) {
  const { year, month, day } = parisYmd(now);
  const previous = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
  const previousDay = Math.min(day, daysInMonth(previous.year, previous.month));
  return {
    currentLabel: monthRangeLabel(day, month),
    previousLabel: monthRangeLabel(previousDay, previous.month),
  };
}

function asNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function metricsFrom(value: unknown): SeyaCommercialMetrics {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const metrics = emptyCommercialMetrics();
  (Object.keys(metrics) as Array<keyof SeyaCommercialMetrics>).forEach((key) => {
    metrics[key] = asNumber(row[key]);
  });
  return metrics;
}

export function commercialComparisonFrom(
  payload: unknown,
  now = new Date(),
): SeyaCommercialComparison {
  const period = commercialMonthPeriod(now);
  const row = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  return {
    ready: row.ready !== false && (row.current != null || row.previous != null),
    currentLabel: period.currentLabel,
    previousLabel: period.previousLabel,
    current: metricsFrom(row.current),
    previous: metricsFrom(row.previous),
  };
}

export function isRecordedSale(invoice: { type?: string | null; status?: string | null }) {
  const type = String(invoice.type || "");
  const status = String(invoice.status || "");
  return (type === "finale" || type === "avoir") && status !== "draft" && status !== "cancelled";
}

export function isConfirmedPayment(invoice: { type?: string | null; status?: string | null }, paidAt?: string | null) {
  if (!paidAt) {
    return false;
  }
  const status = String(invoice.status || "");
  if (status === "draft" || status === "cancelled") {
    return false;
  }
  const type = String(invoice.type || "");
  return type === "acompte" || type === "finale" || type === "avoir";
}

export function saleIsAttributableToSeya(
  origin?:
    | string
    | null
    | {
        appointmentOrigin?: string | null;
        quoteFollowedBySeya?: boolean | null;
        negotiatedBySeya?: boolean | null;
      },
) {
  if (origin && typeof origin === "object") {
    return (
      origin.appointmentOrigin === "seya" ||
      origin.quoteFollowedBySeya === true ||
      origin.negotiatedBySeya === true
    );
  }
  return origin === "seya";
}

type CashInvoice = {
  id?: string;
  type?: string | null;
  status?: string | null;
  total?: number | null;
  clientId?: string | null;
};

type CashPayment = {
  amount?: number | null;
  paidAt?: string | null;
  externalReference?: string | null;
};

export function collectedCash(
  entries: Array<{ invoice: CashInvoice; payment?: CashPayment | null }>,
) {
  const rows: Array<{ clientId: string; type: string; amount: number; day: string; effect: number }> = [];
  const seenReference = new Set<string>();
  const credited = new Set<string>();
  for (const entry of entries) {
    const invoice = entry.invoice;
    const payment = entry.payment;
    if (!payment?.paidAt || !isConfirmedPayment(invoice, payment.paidAt)) {
      continue;
    }
    const reference = String(payment.externalReference || "").trim();
    if (reference) {
      if (seenReference.has(reference)) {
        continue;
      }
      seenReference.add(reference);
    }
    const type = String(invoice.type || "");
    const amount = Number(payment.amount);
    if (!Number.isFinite(amount) || amount === 0) {
      continue;
    }
    rows.push({
      clientId: String(invoice.clientId || ""),
      type,
      amount,
      day: String(payment.paidAt).slice(0, 10),
      effect: type === "avoir" ? -Math.abs(amount) : amount,
    });
    if (invoice.id && type === "avoir") {
      credited.add(invoice.id);
    }
  }
  const paired = new Set<number>();
  const dropped = new Set<number>();
  rows.forEach((row, index) => {
    if (row.type !== "finale" || row.effect <= 0 || !row.clientId) {
      return;
    }
    const match = rows.findIndex(
      (other, otherIndex) =>
        other.type === "acompte" &&
        other.effect > 0 &&
        other.clientId === row.clientId &&
        other.day === row.day &&
        Math.abs(other.amount - row.amount) < 0.001 &&
        !paired.has(otherIndex),
    );
    if (match >= 0) {
      paired.add(match);
      dropped.add(index);
    }
  });
  let total = rows.reduce((sum, row, index) => (dropped.has(index) ? sum : sum + row.effect), 0);
  const seenInvoice = new Set<string>();
  for (const entry of entries) {
    const invoice = entry.invoice;
    if (!invoice.id || seenInvoice.has(invoice.id) || String(invoice.type || "") !== "avoir") {
      continue;
    }
    seenInvoice.add(invoice.id);
    const status = String(invoice.status || "");
    if (status === "draft" || status === "cancelled" || credited.has(invoice.id)) {
      continue;
    }
    total -= Math.abs(Number(invoice.total) || 0);
  }
  return Math.round(total * 100) / 100;
}

export function commercialDelta(current: number, previous: number) {
  const diff = Math.round((current - previous) * 100) / 100;
  if (diff > 0) {
    return `+${diff}`;
  }
  return String(diff);
}
