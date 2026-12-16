const { wallTimeToUtcIso } = require("../../lib/center-timezone");

const QUIET_END_HOUR = 7;

function quietEndIso(now, timeZone) {
  const zone = timeZone || "Europe/Paris";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const read = (type) => parts.find((part) => part.type === type)?.value;
  let year = Number(read("year"));
  let month = Number(read("month"));
  let day = Number(read("day"));
  const hour = Number(read("hour"));
  if (hour >= 20) {
    const next = new Date(Date.UTC(year, month - 1, day));
    next.setUTCDate(next.getUTCDate() + 1);
    year = next.getUTCFullYear();
    month = next.getUTCMonth() + 1;
    day = next.getUTCDate();
  }
  const local = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(QUIET_END_HOUR).padStart(2, "0")}:00:00`;
  return wallTimeToUtcIso(local, zone) || new Date(now.getTime() + 60 * 60 * 1000).toISOString();
}

module.exports = {
  QUIET_END_HOUR,
  quietEndIso,
};
