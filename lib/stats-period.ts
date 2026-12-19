function todayIso(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function monthStartIso(date = todayIso()) {
  return `${date.slice(0, 7)}-01`;
}

function monthEndIso(date = todayIso()) {
  const [year, month] = date.split("-").map(Number);
  const end = new Date(year, month, 0);
  return todayIso(end);
}

function addDaysIso(date: string, days: number) {
  const [year, month, day] = date.split("-").map(Number);
  return todayIso(new Date(year, month - 1, day + days));
}

export type StatsPeriodPreset = "month" | "previousMonth" | "last15" | "last30" | "custom";

export type StatsPeriod = {
  preset: StatsPeriodPreset;
  from: string;
  to: string;
};

export function currentMonthPeriod(today = todayIso()): StatsPeriod {
  return {
    preset: "month",
    from: monthStartIso(today),
    to: monthEndIso(today),
  };
}

export function periodFromPreset(
  preset: StatsPeriodPreset,
  today = todayIso(),
  customFrom?: string,
  customTo?: string,
): StatsPeriod {
  if (preset === "previousMonth") {
    const previous = addDaysIso(monthStartIso(today), -1);
    return {
      preset,
      from: monthStartIso(previous),
      to: monthEndIso(previous),
    };
  }
  if (preset === "last15") {
    return { preset, from: addDaysIso(today, -14), to: today };
  }
  if (preset === "last30") {
    return { preset, from: addDaysIso(today, -29), to: today };
  }
  if (preset === "custom") {
    const from = customFrom || monthStartIso(today);
    const to = customTo || today;
    return from <= to ? { preset, from, to } : { preset, from: to, to: from };
  }
  return currentMonthPeriod(today);
}

export function periodFromMonth(month: string): StatsPeriod {
  const from = `${String(month || "").slice(0, 7)}-01`;
  if (!/^\d{4}-\d{2}-01$/.test(from)) {
    return currentMonthPeriod();
  }
  return {
    preset: "custom",
    from,
    to: monthEndIso(from),
  };
}

export function isoDayInPeriod(value: string | undefined, period: StatsPeriod) {
  const day = String(value || "").slice(0, 10);
  return Boolean(day) && day >= period.from && day <= period.to;
}

export function formatRate(value: number, total: number) {
  if (!total) {
    return "Non disponible";
  }
  return `${Math.min(100, Math.round((value / total) * 100))}%`;
}

export function rateOrNull(value: number, total: number) {
  if (!total) {
    return null;
  }
  return Math.min(100, Math.round((value / total) * 100));
}
