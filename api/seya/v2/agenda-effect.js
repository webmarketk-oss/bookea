const { findOwnSeyaAppointment, slotDate, slotTime } = require("../own-appointment");

const PRESENCE_FROM = new Set(["", "En cours", "Qualifié", "RDV proposé", "RDV pris", "Nouveau"]);

async function cancelOwnedAppointment(supabase, { centerId, context, conversation }) {
  const { data, error } = await supabase
    .from("appointments")
    .select("id,lead_id,client_id,starts_at,status,appointment_date,cancelled_at,room_id")
    .eq("center_id", centerId);
  if (error) {
    return { cancelled: false, reason: "read" };
  }
  const own = findOwnSeyaAppointment(data, context, conversation);
  if (!own?.id) {
    return { cancelled: false, reason: "missing" };
  }
  const now = new Date().toISOString();
  const { data: updated, error: writeError } = await supabase
    .from("appointments")
    .update({ status: "cancelled", cancelled_at: now, updated_at: now })
    .eq("id", own.id)
    .eq("center_id", centerId)
    .select("id,status")
    .maybeSingle();
  if (writeError || !updated || updated.status !== "cancelled") {
    return { cancelled: false, reason: "write" };
  }
  return {
    cancelled: true,
    id: own.id,
    date: slotDate(own.appointment_date),
    time: slotTime(own.starts_at),
  };
}

async function notePresence(supabase, centerId, context, presence) {
  if (!context?.leadId || presence?.status !== "RDV confirmé") {
    return { applied: false, reason: "none" };
  }
  const current = String(context.status || "");
  if (current === "RDV confirmé") {
    return { applied: false, reason: "already" };
  }
  if (!PRESENCE_FROM.has(current)) {
    return { applied: false, reason: "locked" };
  }
  const now = new Date().toISOString();
  const { error } = await supabase
    .from("leads")
    .update({
      status: "RDV confirmé",
      next_action: "Présence confirmée",
      last_activity_at: now,
      updated_at: now,
    })
    .eq("id", context.leadId)
    .eq("center_id", centerId);
  if (error) {
    return { applied: false, reason: "write" };
  }
  await supabase.from("lead_events").insert({
    center_id: centerId,
    lead_id: context.leadId,
    event_type: "status",
    from_value: current,
    to_value: "RDV confirmé",
    note: presence.date
      ? `Présence confirmée pour le ${presence.date}${presence.time ? ` à ${presence.time}` : ""}.`
      : "Présence confirmée.",
  });
  return { applied: true };
}

module.exports = {
  PRESENCE_FROM,
  cancelOwnedAppointment,
  notePresence,
};
