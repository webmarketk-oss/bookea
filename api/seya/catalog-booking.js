/**
 * Ressources de réservation lues dans le catalogue du centre.
 * Chaque établissement garde ses prestations, cabines, praticiennes et durées.
 */

function normalize(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "'");
}

function asList(value) {
  return Array.isArray(value) ? value : [];
}

function parseAssignedNames(value) {
  return String(value || "")
    .split(/[,/;]+/)
    .map((item) => item.trim())
    .filter((item) => item && !/^(toutes?|tous)$/i.test(item));
}

function namesMatch(left, right) {
  const a = normalize(left);
  const b = normalize(right);
  if (!a || !b) {
    return false;
  }
  return a === b || a.includes(b) || b.includes(a);
}

function tokensOf(value) {
  return normalize(value)
    .split(/[^a-z0-9]+/)
    .filter((item) => item.length >= 3 && !/^\d+$/.test(item));
}

function catalogServicesOf(source) {
  if (Array.isArray(source?.services) && source.services.length) {
    return source.services;
  }
  if (Array.isArray(source?.catalogServices) && source.catalogServices.length) {
    return source.catalogServices;
  }
  const publicSettings = source?.public && typeof source.public === "object" ? source.public : {};
  if (Array.isArray(publicSettings.services) && publicSettings.services.length) {
    return publicSettings.services;
  }
  const settings = source?.settings && typeof source.settings === "object" ? source.settings : {};
  const nestedPublic = settings.public && typeof settings.public === "object" ? settings.public : {};
  return asList(nestedPublic.services);
}

function offerNeedles(policy, offer) {
  const needle = String(offer || "").trim();
  const needles = [needle];
  const maps = asList(policy?.offerMaps);
  const folded = normalize(needle);
  for (const item of maps) {
    const match = normalize(item?.match);
    const label = String(item?.label || "").trim();
    if (folded && (match === folded || normalize(label) === folded) && label) {
      needles.push(label);
    }
  }
  for (const brief of asList(policy?.briefs || policy?.treatmentBriefs)) {
    const name = normalize(brief?.name);
    const title = String(brief?.title || "").trim();
    if (folded && name === folded && title) {
      needles.push(title);
    }
  }
  return needles.filter(Boolean);
}

function scoreCatalogMatch(service, needle) {
  const name = normalize(service?.name);
  const wanted = normalize(needle);
  if (!name || !wanted) {
    return 0;
  }
  if (name === wanted) {
    return 1000;
  }
  if (name.includes(wanted) || wanted.includes(name)) {
    return 400 + Math.min(name.length, wanted.length);
  }
  const wantedTokens = tokensOf(wanted);
  const nameTokens = new Set(tokensOf(name));
  if (!wantedTokens.length) {
    return 0;
  }
  const overlap = wantedTokens.filter((token) => nameTokens.has(token) || [...nameTokens].some((item) => item.includes(token) || token.includes(item)));
  if (!overlap.length) {
    return 0;
  }
  return overlap.length * 40 + overlap.join("").length;
}

function matchCatalogService(services, offer, policy) {
  const list = asList(services).filter((item) => item && String(item.name || "").trim());
  if (!list.length) {
    return null;
  }
  const needles = offerNeedles(policy, offer);
  if (!needles.length) {
    return null;
  }
  let best = null;
  let bestScore = 0;
  let tied = false;
  for (const service of list) {
    let score = 0;
    for (const needle of needles) {
      score = Math.max(score, scoreCatalogMatch(service, needle));
    }
    if (score > bestScore) {
      best = service;
      bestScore = score;
      tied = false;
    } else if (score > 0 && score === bestScore) {
      tied = true;
    }
  }
  if (!best || bestScore < 40) {
    return null;
  }
  if (tied) {
    const ranked = list
      .map((service) => ({
        service,
        score: needles.reduce((sum, needle) => sum + scoreCatalogMatch(service, needle), 0),
        tokens: needles.reduce((sum, needle) => {
          const wantedTokens = tokensOf(needle);
          const nameTokens = tokensOf(service.name);
          return sum + wantedTokens.filter((token) => nameTokens.some((item) => item.includes(token) || token.includes(item))).length;
        }, 0),
      }))
      .sort((left, right) => right.tokens - left.tokens || right.score - left.score);
    if (ranked[0] && (!ranked[1] || ranked[0].tokens > ranked[1].tokens || ranked[0].score > ranked[1].score)) {
      return ranked[0].service;
    }
    const distinctive = needles
      .flatMap((needle) => tokensOf(needle))
      .filter((token) => list.filter((service) => tokensOf(service.name).some((item) => item.includes(token) || token.includes(item))).length === 1);
    if (distinctive.length) {
      const unique = list.find((service) =>
        distinctive.some((token) => tokensOf(service.name).some((item) => item.includes(token) || token.includes(item))),
      );
      if (unique) {
        return unique;
      }
    }
  }
  return best;
}

function authorizedRooms(rooms, service) {
  const list = asList(rooms).filter((room) => room && (room.id || room.name));
  if (!service) {
    return [];
  }
  const listed = parseAssignedNames(service?.cabins);
  if (!listed.length) {
    return list;
  }
  return list.filter((room) => listed.some((name) => namesMatch(room?.name, name)));
}

function practitionerLabel(item) {
  const full = `${item?.first_name || ""} ${item?.last_name || ""}`.trim();
  return full || String(item?.name || "").trim();
}

function planningPeople(planning) {
  return asList(planning?.practitioners).map((item) => ({
    id: item?.id || "",
    name: String(item?.name || "").trim(),
    first_name: String(item?.name || "").trim(),
    last_name: "",
  }));
}

function authorizedPractitioners(practitioners, planning, service) {
  const table = asList(practitioners).filter((item) => item && (item.id || practitionerLabel(item)));
  const people = table.length ? table : planningPeople(planning);
  const listed = parseAssignedNames(service?.practitioners);
  if (!listed.length) {
    return people;
  }
  return people.filter((item) =>
    listed.some((name) => namesMatch(practitionerLabel(item), name) || namesMatch(item?.id, name)),
  );
}

function appointmentCabinId(appointment) {
  return String(appointment?.cabinId || appointment?.room_id || appointment?.roomId || "").trim();
}

function appointmentPractitionerId(appointment) {
  return String(
    appointment?.practitionerId || appointment?.practitioner_id || appointment?.practitioner || "",
  ).trim();
}

function rangesOverlap(start, end, otherStart, otherEnd) {
  return start < otherEnd && otherStart < end;
}

function timeToMinutes(value) {
  const [hour, minute] = String(value || "00:00").slice(0, 5).split(":");
  return Number(hour) * 60 + Number(minute || 0);
}

function appointmentDuration(appointment) {
  const duration = Number(appointment?.duration || appointment?.duration_minutes || appointment?.durationMinutes);
  return duration > 0 ? duration : 45;
}

function isBlockingAppointment(appointment, date) {
  const appointmentDate = String(appointment?.date || appointment?.appointment_date || "").slice(0, 10);
  if (appointmentDate && appointmentDate !== String(date || "").slice(0, 10)) {
    return false;
  }
  if (/annul|cancel/i.test(String(appointment?.status || ""))) {
    return false;
  }
  return true;
}

function cabinOccupied(appointments, date, time, duration, cabinId) {
  const start = timeToMinutes(time);
  const end = start + (Number(duration) > 0 ? Number(duration) : 45);
  const target = String(cabinId || "").trim();
  return asList(appointments).some((appointment) => {
    if (!isBlockingAppointment(appointment, date)) {
      return false;
    }
    const otherCabin = appointmentCabinId(appointment);
    if (target && otherCabin && otherCabin !== target) {
      return false;
    }
    const otherStart = timeToMinutes(appointment.start || appointment.starts_at || appointment.time);
    const otherEnd = otherStart + appointmentDuration(appointment);
    return rangesOverlap(start, end, otherStart, otherEnd);
  });
}

function practitionerBusy(appointments, date, time, duration, practitioner) {
  const start = timeToMinutes(time);
  const end = start + (Number(duration) > 0 ? Number(duration) : 45);
  const ids = [practitioner?.id, practitionerLabel(practitioner)].map((item) => normalize(item)).filter(Boolean);
  if (!ids.length) {
    return false;
  }
  return asList(appointments).some((appointment) => {
    if (!isBlockingAppointment(appointment, date)) {
      return false;
    }
    const other = normalize(appointmentPractitionerId(appointment) || appointment?.practitionerName || "");
    if (!other || !ids.some((id) => id === other || id.includes(other) || other.includes(id))) {
      return false;
    }
    const otherStart = timeToMinutes(appointment.start || appointment.starts_at || appointment.time);
    const otherEnd = otherStart + appointmentDuration(appointment);
    return rangesOverlap(start, end, otherStart, otherEnd);
  });
}

function parisWeekday(date) {
  const weekday = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    timeZone: "Europe/Paris",
  }).format(new Date(`${date}T12:00:00Z`));
  return { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[weekday];
}

function scheduleCovers(planning, date, person, startMinutes, duration) {
  const schedules = asList(planning?.schedules);
  if (!schedules.length) {
    return true;
  }
  const weekday = parisWeekday(date);
  const wantedId = String(person?.id || "").trim();
  const wantedName = normalize(practitionerLabel(person));
  return schedules.some((schedule) => {
    const scheduleId = String(schedule?.practitionerId || "").trim();
    const schedulePerson = asList(planning?.practitioners).find((item) => item.id === scheduleId);
    const label = normalize(schedulePerson?.name || scheduleId);
    const idMatch = Boolean(wantedId && scheduleId && scheduleId === wantedId);
    const nameMatch = Boolean(wantedName && label && (label === wantedName || label.includes(wantedName) || wantedName.includes(label)));
    if ((wantedId || wantedName) && !idMatch && !nameMatch) {
      return false;
    }
    const days = asList(schedule.workingDays).map(Number);
    if (days.length && !days.includes(weekday)) {
      return false;
    }
    const absences = [
      ...asList(schedule.absences),
      schedule.absenceStartDate
        ? { start: schedule.absenceStartDate, end: schedule.absenceEndDate || schedule.absenceStartDate }
        : null,
    ].filter(Boolean);
    const absent = absences.some((absence) => {
      const start = String(absence.start || absence.startDate || absence.absenceStartDate || "").slice(0, 10);
      const end = String(absence.end || absence.endDate || absence.absenceEndDate || start).slice(0, 10);
      return start && date >= start && date <= end;
    });
    if (absent) {
      return false;
    }
    const start = schedule.startTime ? timeToMinutes(schedule.startTime) : 0;
    const end = schedule.endTime ? timeToMinutes(schedule.endTime) : 24 * 60;
    return startMinutes >= start && startMinutes + duration <= end;
  });
}

function pickFreeCabin(rooms, appointments, date, time, duration) {
  return asList(rooms).find((room) => !cabinOccupied(appointments, date, time, duration, room.id)) || null;
}

function pickFreePractitioner(people, planning, appointments, date, time, duration) {
  const startMinutes = timeToMinutes(time);
  const list = asList(people);
  if (!list.length) {
    return planning?.schedules?.length ? null : { id: "", name: "" };
  }
  return (
    list.find((person) => {
      if (planning && !scheduleCovers(planning, date, person, startMinutes, duration)) {
        return false;
      }
      return !practitionerBusy(appointments, date, time, duration, person);
    }) || null
  );
}

function resolveOfferService(policy, seya, offer) {
  const fromPolicy = matchCatalogService(policy?.services, offer, policy);
  if (fromPolicy) {
    return fromPolicy;
  }
  return matchCatalogService(catalogServicesOf(seya), offer, policy);
}

function bookingDuration(service, fallback) {
  const duration = Number(service?.duration || service?.duration_minutes || service?.durationMinutes);
  if (Number.isFinite(duration) && duration > 0) {
    return duration;
  }
  const next = Number(fallback);
  return Number.isFinite(next) && next > 0 ? next : 45;
}

function pickBookingAssignment({
  policy,
  seya,
  offer,
  rooms,
  practitioners,
  appointments,
  date,
  time,
  duration,
  preferredCabinId,
} = {}) {
  const service = resolveOfferService(policy, seya, offer);
  const catalog = asList(policy?.services).length ? policy.services : catalogServicesOf(seya);
  if (!service && catalog.length) {
    return null;
  }
  const catalogRooms = authorizedRooms(rooms, service);
  const listed = parseAssignedNames(service?.cabins);
  if (listed.length && !catalogRooms.length && asList(rooms).length) {
    return null;
  }
  const pool = catalogRooms.length ? catalogRooms : asList(rooms);
  const minutes = bookingDuration(service, duration);
  let room = null;
  if (preferredCabinId) {
    room = pool.find((item) => String(item.id) === String(preferredCabinId)) || null;
    if (room && cabinOccupied(appointments, date, time, minutes, room.id)) {
      room = null;
    }
  }
  if (!room) {
    room = pool.length ? pickFreeCabin(pool, appointments, date, time, minutes) : null;
  }
  if (pool.length && !room) {
    return null;
  }
  if (!pool.length && cabinOccupied(appointments, date, time, minutes, "")) {
    return null;
  }
  const people = authorizedPractitioners(practitioners, policy?.planning || seya?.agendaPlanning, service);
  const practitioner = pickFreePractitioner(
    people,
    policy?.planning || seya?.agendaPlanning,
    appointments,
    date,
    time,
    minutes,
  );
  if (people.length && !practitioner) {
    return null;
  }
  return {
    service,
    room,
    practitioner,
    duration: minutes,
    cabinId: room?.id || "",
    cabinName: room?.name || String(service?.cabins || "").trim(),
    practitionerId: practitioner?.id || "",
    practitionerName: practitionerLabel(practitioner) || String(service?.practitioners || "").trim(),
    serviceName: service?.name || String(offer || "").trim(),
  };
}

function slotAssignable(args) {
  return Boolean(pickBookingAssignment(args));
}

function appointmentStamp(appointment) {
  return String(appointment?.created_at || appointment?.createdAt || appointment?.id || "");
}

function resourcesConflict(candidate, appointment) {
  if (!candidate || !appointment) {
    return false;
  }
  if (candidate.id && appointment.id && String(candidate.id) === String(appointment.id)) {
    return false;
  }
  const date = String(candidate.date || candidate.appointment_date || "").slice(0, 10);
  if (!isBlockingAppointment(appointment, date)) {
    return false;
  }
  const start = timeToMinutes(candidate.time || candidate.start || candidate.starts_at);
  const duration = Number(candidate.duration || candidate.duration_minutes) > 0
    ? Number(candidate.duration || candidate.duration_minutes)
    : 45;
  const otherStart = timeToMinutes(appointment.start || appointment.starts_at || appointment.time);
  const otherEnd = otherStart + appointmentDuration(appointment);
  if (!rangesOverlap(start, start + duration, otherStart, otherEnd)) {
    return false;
  }
  const cabin = String(candidate.cabinId || candidate.room_id || "").trim();
  const otherCabin = appointmentCabinId(appointment);
  const sameCabin = !cabin || !otherCabin || cabin === otherCabin;
  const practitioner = normalize(
    candidate.practitionerId || candidate.practitioner_id || candidate.practitionerName || "",
  );
  const otherPractitioner = normalize(
    appointmentPractitionerId(appointment) || appointment?.practitionerName || "",
  );
  const samePractitioner = Boolean(practitioner && otherPractitioner && practitioner === otherPractitioner);
  return sameCabin || samePractitioner;
}

function losingBookingConflict(saved, appointments, candidate) {
  const others = asList(appointments).filter((row) => resourcesConflict({ ...candidate, id: saved?.id }, row));
  if (!others.length) {
    return false;
  }
  if (others.some((row) => String(row.origin || "") !== "seya")) {
    return true;
  }
  const ranked = [saved, ...others]
    .filter((row) => row?.id)
    .sort((left, right) => appointmentStamp(left).localeCompare(appointmentStamp(right))
      || String(left.id).localeCompare(String(right.id)));
  return String(ranked[0]?.id || "") !== String(saved?.id || "");
}

function readClosedDates(settings) {
  const record = settings && typeof settings === "object" ? settings : {};
  const agenda = record.agenda && typeof record.agenda === "object" ? record.agenda : {};
  const raw = [
    ...asList(agenda.closedDates),
    ...asList(agenda.closures),
    ...asList(agenda.exceptionalClosures),
    ...asList(agenda.closedDays),
    ...asList(record.closedDates),
  ];
  const dates = new Set();
  for (const item of raw) {
    if (typeof item === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.slice(0, 10))) {
      dates.add(item.slice(0, 10));
      continue;
    }
    const start = String(item?.date || item?.start || item?.startDate || "").slice(0, 10);
    const end = String(item?.end || item?.endDate || start).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) {
      continue;
    }
    let cursor = start;
    while (cursor <= (end || start)) {
      dates.add(cursor);
      const next = new Date(`${cursor}T12:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      cursor = next.toISOString().slice(0, 10);
      if (dates.size > 400) {
        break;
      }
    }
  }
  return [...dates];
}

function slotSpokenIn(text, slot, list) {
  const value = String(text || "").toLowerCase();
  const time = String(slot?.time || "").slice(0, 5);
  const label = String(slot?.label || "").toLowerCase();
  const date = String(slot?.date || "").slice(0, 10);
  const [, month, day] = date.split("-");
  if (label && value.includes(label)) {
    return true;
  }
  const dateTokens = day && month ? [`${day}/${month}`, `${Number(day)}/${Number(month)}`, `${day}/${Number(month)}`, `${Number(day)}/${month}`] : [];
  const timeTokens = time ? [time, time.replace(":", "h"), time.replace(":", " h")] : [];
  const timeSpoken = timeTokens.some((token) => value.includes(token));
  if (timeSpoken && dateTokens.some((token) => nearTokens(value, token, timeTokens))) {
    return true;
  }
  if (!timeSpoken) {
    return false;
  }
  const sameTime = asList(list).filter((item) => String(item.time || "").slice(0, 5) === time);
  return sameTime.length === 1;
}

function nearTokens(value, anchor, others, span = 28) {
  let from = 0;
  while (from <= value.length) {
    const at = value.indexOf(anchor, from);
    if (at < 0) {
      return false;
    }
    const window = value.slice(Math.max(0, at - span), at + anchor.length + span);
    if (others.some((token) => window.includes(token))) {
      return true;
    }
    from = at + Math.max(anchor.length, 1);
  }
  return false;
}

function spokenSlots(reply, slots, previous) {
  const list = asList(slots).filter((slot) => slot && slot.date && slot.time);
  const mentioned = list.filter((slot) => slotSpokenIn(reply, slot, list));
  if (mentioned.length) {
    return mentioned;
  }
  return asList(previous).filter((slot) => slot && slot.date && slot.time);
}

module.exports = {
  authorizedPractitioners,
  authorizedRooms,
  bookingDuration,
  catalogServicesOf,
  matchCatalogService,
  parseAssignedNames,
  losingBookingConflict,
  pickBookingAssignment,
  readClosedDates,
  resolveOfferService,
  resourcesConflict,
  slotAssignable,
  slotSpokenIn,
  spokenSlots,
};
