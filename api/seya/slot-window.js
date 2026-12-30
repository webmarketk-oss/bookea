const MONTHS = {
  janvier: 1,
  fevrier: 2,
  mars: 3,
  avril: 4,
  mai: 5,
  juin: 6,
  juillet: 7,
  aout: 8,
  septembre: 9,
  octobre: 10,
  novembre: 11,
  decembre: 12,
};

function plain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "'");
}

function parisToday(now) {
  const date = now instanceof Date ? now : new Date();
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function isoDate(year, month, day) {
  return `${year}-${pad(month)}-${pad(day)}`;
}

function validIso(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addDays(iso, days) {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function daysBetween(fromIso, toIso) {
  const start = new Date(`${fromIso}T12:00:00Z`).getTime();
  const end = new Date(`${toIso}T12:00:00Z`).getTime();
  return Math.round((end - start) / 86400000);
}

function rollYear(day, month, year, today) {
  let nextYear = year;
  let iso = isoDate(nextYear, month, day);
  if (iso < today) {
    nextYear += 1;
    iso = isoDate(nextYear, month, day);
  }
  return iso;
}

function parseSlash(text, today) {
  const match = String(text || "").match(/\b(\d{1,2})\s*\/\s*(\d{1,2})(?:\s*\/\s*(\d{2,4}))?\b/);
  if (!match) {
    return "";
  }
  const day = Number(match[1]);
  const month = Number(match[2]);
  if (day < 1 || day > 31 || month < 1 || month > 12) {
    return "";
  }
  if (match[3]) {
    const year = Number(match[3].length === 2 ? `20${match[3]}` : match[3]);
    return isoDate(year, month, day);
  }
  return rollYear(day, month, Number(today.slice(0, 4)), today);
}

function parseNamedDay(text, today) {
  const match = plain(text).match(
    /\b(\d{1,2})(?:er|e)?\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\b/,
  );
  if (!match) {
    return "";
  }
  return rollYear(Number(match[1]), MONTHS[match[2]], Number(today.slice(0, 4)), today);
}

function parseMonth(text, today) {
  const match = plain(text).match(
    /\b(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\b/,
  );
  if (!match) {
    return null;
  }
  const month = MONTHS[match[1]];
  const currentMonth = Number(today.slice(5, 7));
  const currentYear = Number(today.slice(0, 4));
  const year = month < currentMonth ? currentYear + 1 : currentYear;
  const start = isoDate(year, month, 1);
  const end = isoDate(year, month, daysInMonth(year, month));
  return {
    fromDate: start < today ? today : start,
    untilDate: end,
    monthStart: start,
  };
}

function horizonEnd(today, horizonDays) {
  return addDays(today, Math.max(1, Number(horizonDays) || 93));
}

function resolveSearchWindow({
  date = "",
  fromDate = "",
  untilDate = "",
  month = "",
  text = "",
  now = new Date(),
  horizonDays = 93,
} = {}) {
  const today = parisToday(now);
  const horizon = horizonEnd(today, horizonDays);
  const spoken = `${date || ""} ${fromDate || ""} ${untilDate || ""} ${month || ""} ${text || ""}`;
  const value = plain(spoken);
  const fromCue = /a partir|partir du|des le|apres le|disponible a partir|pour janvier|pour fevrier|en janvier|en fevrier|courant/.test(value);
  const isoDateArg = validIso(date) ? String(date).slice(0, 10) : "";
  const isoFromArg = validIso(fromDate) ? String(fromDate).slice(0, 10) : "";
  const isoUntilArg = validIso(untilDate) ? String(untilDate).slice(0, 10) : "";
  const slash = parseSlash(spoken, today);
  const named = parseNamedDay(spoken, today);
  const monthWindow = parseMonth(month || spoken, today);
  const explicitDay = isoDateArg || slash || named;

  let onlyDate = "";
  let start = isoFromArg || "";
  let end = isoUntilArg || "";

  if (explicitDay && !fromCue) {
    onlyDate = explicitDay < today ? "" : explicitDay;
    start = onlyDate;
    end = onlyDate;
  } else if (explicitDay && fromCue) {
    start = explicitDay < today ? today : explicitDay;
    end = horizon;
  } else if (monthWindow) {
    start = monthWindow.fromDate;
    end = monthWindow.untilDate;
  } else if (isoFromArg) {
    start = isoFromArg < today ? today : isoFromArg;
    end = isoUntilArg || horizon;
  }

  if (start && start > horizon) {
    return {
      today,
      onlyDate: "",
      fromDate: start,
      untilDate: end || start,
      horizon,
      constrained: true,
      covered: false,
      spanDays: 1,
      reason: "beyond_horizon",
    };
  }
  if (end && end > horizon) {
    end = horizon;
  }
  if (start && end && end < start) {
    end = start;
  }

  const constrained = Boolean(onlyDate || start || end || monthWindow || fromCue);
  const spanStart = start || today;
  const spanEnd = end || addDays(today, Math.min(21, Number(horizonDays) || 21));
  const spanDays = Math.max(1, daysBetween(spanStart, spanEnd) + 1);

  return {
    today,
    onlyDate,
    fromDate: start,
    untilDate: end,
    horizon,
    constrained,
    covered: constrained ? Boolean(start && end && end <= horizon) : true,
    spanDays,
    reason: "",
  };
}

module.exports = {
  addDays,
  daysBetween,
  parisToday,
  resolveSearchWindow,
  validIso,
};
