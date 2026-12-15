/**
 * Fuseau du centre. Seul Clinifit est configuré (La Réunion).
 * Un centre sans fuseau garde l'affichage et les relances actuels.
 */

const CLINIFIT_TIMEZONE = "Indian/Reunion";

function centerKey(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function timezoneForCenter(center) {
  const key = centerKey(`${center?.slug || ""} ${center?.name || ""}`);
  if (key.includes("clinifit")) {
    return CLINIFIT_TIMEZONE;
  }
  return "";
}

function formatCenterLeadDateTime(value, timeZone = "") {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value ?? "");
  }
  const options = {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  };
  if (timeZone) {
    options.timeZone = timeZone;
  }
  return new Intl.DateTimeFormat("fr-FR", options).format(date);
}

function clockHour(now = new Date(), timeZone = "Europe/Paris") {
  const parts = new Intl.DateTimeFormat("fr-FR", {
    timeZone: timeZone || "Europe/Paris",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(now);
  return Number(parts.find((item) => item.type === "hour")?.value || 0);
}

/** Instant absolu seulement si la valeur porte un décalage ou un fuseau nommé. */
function explicitZonedInstant(value) {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }
  const named = text.match(
    /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?)(?:\s+|\[)([A-Za-z]+\/[A-Za-z_+-]+)\]?$/,
  );
  if (named) {
    return wallTimeToUtcIso(named[1], named[2]);
  }
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    return "";
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function offsetMinutes(timeZone, instant) {
  const raw =
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "longOffset",
      hour: "2-digit",
    })
      .formatToParts(instant)
      .find((part) => part.type === "timeZoneName")?.value || "GMT";
  const match = raw.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  if (!match) {
    return 0;
  }
  const sign = match[1] === "-" ? -1 : 1;
  return sign * (Number(match[2]) * 60 + Number(match[3] || 0));
}

function wallTimeToUtcIso(local, timeZone) {
  const match = String(local || "")
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match || !timeZone) {
    return "";
  }
  const utcGuess = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6] || 0),
  );
  let offset = offsetMinutes(timeZone, new Date(utcGuess));
  let instant = utcGuess - offset * 60000;
  offset = offsetMinutes(timeZone, new Date(instant));
  instant = utcGuess - offset * 60000;
  const date = new Date(instant);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

/** Réception en UTC. L'heure du formulaire, si elle est datée, reste à part. */
function leadWriteTimes({ now, submittedAt } = {}) {
  const received = now ? new Date(now) : new Date();
  const receivedAt = Number.isNaN(received.getTime())
    ? new Date().toISOString()
    : received.toISOString();
  return {
    receivedAt,
    submittedAt: explicitZonedInstant(submittedAt),
  };
}

module.exports = {
  CLINIFIT_TIMEZONE,
  timezoneForCenter,
  formatCenterLeadDateTime,
  clockHour,
  explicitZonedInstant,
  wallTimeToUtcIso,
  leadWriteTimes,
};
