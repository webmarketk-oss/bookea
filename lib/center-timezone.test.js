const test = require("node:test");
const assert = require("node:assert/strict");

const {
  clockHour,
  explicitZonedInstant,
  formatCenterLeadDateTime,
  leadWriteTimes,
  timezoneForCenter,
} = require("./center-timezone");

const RECEIVED = "2026-12-06T16:43:00.000Z";

test("Clinifit affiche 16h43 UTC à 20h43, même fuseau pour tout le monde", () => {
  const shown = formatCenterLeadDateTime(RECEIVED, "Indian/Reunion");
  assert.match(shown, /20:43|20 h 43/);
  assert.match(shown, /06\/12|6\/12/);
});

test("un autre centre garde le format actuel, sans fuseau imposé", () => {
  const shown = formatCenterLeadDateTime(RECEIVED, "");
  const current = new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(RECEIVED));
  assert.equal(shown, current);
  assert.equal(timezoneForCenter({ name: "JFG Clinic Gaillard" }), "");
  assert.equal(timezoneForCenter({ slug: "am-clinic-torcy" }), "");
});

test("seul Clinifit a Indian/Reunion", () => {
  assert.equal(timezoneForCenter({ name: "CLINIFIT" }), "Indian/Reunion");
  assert.equal(timezoneForCenter({ name: "Clinifit Réunion", slug: "clinifit" }), "Indian/Reunion");
  assert.equal(timezoneForCenter({ slug: "clinifit-saint-pierre" }), "Indian/Reunion");
  assert.equal(timezoneForCenter({ name: "L'Îlot du bien-être" }), "");
});

test("15h à La Réunion est 11h UTC, pas 15h UTC", () => {
  const at15 = new Date("2026-12-06T11:00:00.000Z");
  assert.equal(clockHour(at15, "Indian/Reunion"), 15);
  assert.equal(clockHour(at15, "Europe/Paris"), 12);
});

test("l'heure Systeme.io n'est gardée que si elle a un décalage, et reste distincte de la réception", () => {
  assert.equal(explicitZonedInstant("2026-12-06T16:43:00"), "");
  assert.equal(explicitZonedInstant("2026-12-06 16:43"), "");
  assert.equal(explicitZonedInstant("2026-12-06T16:43:00Z"), "2026-12-06T16:43:00.000Z");
  assert.equal(explicitZonedInstant("2026-12-06T16:43:00+04:00"), "2026-12-06T12:43:00.000Z");
  assert.match(
    formatCenterLeadDateTime("2026-12-06T12:43:00.000Z", "Indian/Reunion"),
    /16:43|16 h 43/,
  );

  const times = leadWriteTimes({
    now: RECEIVED,
    submittedAt: "2026-10-13T10:00:00+00:00",
  });
  assert.equal(times.receivedAt, RECEIVED);
  assert.equal(times.submittedAt, "2026-10-13T10:00:00.000Z");
  assert.notEqual(times.receivedAt, times.submittedAt);

  const naive = leadWriteTimes({
    now: RECEIVED,
    submittedAt: "2026-12-06T16:43:00",
  });
  assert.equal(naive.receivedAt, RECEIVED);
  assert.equal(naive.submittedAt, "");
});
