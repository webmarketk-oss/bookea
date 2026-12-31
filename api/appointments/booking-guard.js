/**
 * Même verrou que Seya pour toute écriture d'agenda d'un centre.
 * Cabine et praticienne, indépendamment du canal. Une seule journée du centre est relue.
 */
const { guardBooking } = require("../seya/slot-claim");
const { resourcesConflict } = require("../seya/catalog-booking");

const DAY_COLUMNS =
  "id,appointment_date,starts_at,duration_minutes,status,cancelled_at,room_id,practitioner_id,origin,created_at";

function slotTakenError(takenKey) {
  const error = new Error("slot_taken");
  error.code = "slot_taken";
  error.takenKey = takenKey || "";
  return error;
}

function candidateOf(input) {
  return {
    id: String(input?.id || input?.ignoreId || ""),
    date: String(input?.date || input?.appointment_date || "").slice(0, 10),
    time: String(input?.time || input?.start || input?.starts_at || "").slice(0, 5),
    duration: Number(input?.duration || input?.duration_minutes) > 0
      ? Number(input.duration || input.duration_minutes)
      : 45,
    cabinId: String(input?.cabinId || input?.roomId || input?.room_id || "").trim(),
    practitionerId: String(input?.practitionerId || input?.practitioner_id || "").trim(),
  };
}

async function readCenterDayAppointments(supabase, centerId, date) {
  const { data, error } = await supabase
    .from("appointments")
    .select(DAY_COLUMNS)
    .eq("center_id", centerId)
    .eq("appointment_date", String(date || "").slice(0, 10));
  if (error) {
    throw new Error(error.message);
  }
  return data || [];
}

function occupancyConflict(candidate, appointments) {
  return (appointments || []).some((row) => resourcesConflict(candidate, row));
}

function appointmentStamp(appointment) {
  return String(appointment?.created_at || appointment?.createdAt || appointment?.id || "");
}

function losingSharedConflict(saved, appointments, candidate) {
  const others = (appointments || []).filter((row) => resourcesConflict({ ...candidate, id: saved?.id }, row));
  if (!others.length) {
    return false;
  }
  const ranked = [saved, ...others]
    .filter((row) => row?.id)
    .sort((left, right) => appointmentStamp(left).localeCompare(appointmentStamp(right))
      || String(left.id).localeCompare(String(right.id)));
  return String(ranked[0]?.id || "") !== String(saved?.id || "");
}

async function protectAppointmentWrite({
  supabase,
  centerId,
  candidate,
  write,
  rollback,
} = {}) {
  const slot = candidateOf(candidate);
  const center = String(centerId || candidate?.centerId || "").trim();
  if (!center || !slot.date || !slot.time || typeof write !== "function") {
    throw new Error("booking_guard_invalid");
  }
  let saved = null;
  await guardBooking(
    supabase,
    true,
    {
      centerId: center,
      roomKey: slot.cabinId || "none",
      practitionerKey: slot.practitionerId,
      date: slot.date,
      start: slot.time,
    },
    async () => {
      const before = await readCenterDayAppointments(supabase, center, slot.date);
      if (occupancyConflict(slot, before)) {
        throw slotTakenError(slot.cabinId || (slot.practitionerId ? `practitioner:${slot.practitionerId}` : "none"));
      }
      saved = await write();
      if (!saved) {
        throw new Error("slot_not_saved");
      }
      const after = await readCenterDayAppointments(supabase, center, slot.date);
      const savedRow = after.find((row) => row.id === saved.id) || {
        ...saved,
        appointment_date: slot.date,
        starts_at: slot.time,
        duration_minutes: slot.duration,
        room_id: slot.cabinId || null,
        practitioner_id: slot.practitionerId || null,
      };
      if (
        losingSharedConflict(savedRow, after, {
          ...slot,
          id: saved.id || slot.id,
        })
      ) {
        if (typeof rollback === "function") {
          await rollback(saved);
        }
        throw slotTakenError(slot.cabinId || "");
      }
      return true;
    },
  );
  return saved;
}

module.exports = {
  candidateOf,
  losingSharedConflict,
  occupancyConflict,
  protectAppointmentWrite,
  readCenterDayAppointments,
  slotTakenError,
};
