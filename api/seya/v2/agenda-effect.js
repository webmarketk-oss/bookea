const { findOwnSeyaAppointment, isActiveAppointment, slotDate, slotTime } = require("../own-appointment");

const PRESENCE_FROM = new Set(["", "En cours", "Qualifié", "RDV proposé", "RDV pris", "Nouveau"]);
const CLIENT_CONFIRMED = "confirmed par le client";
const CANCEL_FROM = new Set(["", "En cours", "Qualifié", "RDV proposé", "RDV pris", "RDV confirmé", "Nouveau", "Annulation"]);

function ownedRows(data) {
  if (Array.isArray(data)) {
    return data;
  }
  return data ? [data] : [];
}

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

async function recordSeyaCancellation(supabase, centerId, context, slot) {
  if (!centerId || !context?.leadId) {
    return { ok: false, reason: "none" };
  }
  const current = String(context.status || "");
  if (!CANCEL_FROM.has(current)) {
    return { ok: false, reason: "locked" };
  }
  const now = new Date().toISOString();
  if (current !== "Annulation") {
    const { data, error } = await supabase
      .from("leads")
      .update({
        status: "Annulation",
        next_action: "Annulation",
        last_activity_at: now,
        updated_at: now,
      })
      .eq("id", context.leadId)
      .eq("center_id", centerId)
      .select("id");
    if (error || ownedRows(data).length !== 1) {
      return { ok: false, reason: "write" };
    }
  }
  const event = await supabase.from("lead_events").insert({
    center_id: centerId,
    lead_id: context.leadId,
    event_type: "status",
    from_value: current,
    to_value: "Annulation",
    note: slot?.date
      ? `Annulation Seya du ${slot.date}${slot.time ? ` à ${slot.time}` : ""}.`
      : "Annulation Seya.",
    created_at: now,
  });
  if (event?.error) {
    return { ok: false, reason: "write" };
  }
  return { ok: true };
}

async function recordSeyaMove(supabase, centerId, lead, previous, slot) {
  if (!centerId || !lead?.id || !previous?.date || !slot?.date) {
    return { ok: false, reason: "none" };
  }
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("leads")
    .update({ last_activity_at: now, updated_at: now })
    .eq("id", lead.id)
    .eq("center_id", centerId)
    .select("id");
  if (error || ownedRows(data).length !== 1) {
    return { ok: false, reason: "write" };
  }
  const event = await supabase.from("lead_events").insert({
    center_id: centerId,
    lead_id: lead.id,
    event_type: "note",
    from_value: `${previous.date}|${previous.time || ""}`,
    to_value: `${slot.date}|${slot.time || ""}`,
    note: `RDV Seya déplacé du ${previous.date}${previous.time ? ` à ${previous.time}` : ""} au ${slot.date}${slot.time ? ` à ${slot.time}` : ""}.`,
    created_at: now,
  });
  if (event?.error) {
    return { ok: false, reason: "write" };
  }
  return { ok: true };
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ""));
}

function presenceNote(presence) {
  return presence?.date
    ? `Présence confirmée pour le ${presence.date}${presence.time ? ` à ${presence.time}` : ""}.`
    : "Présence confirmée.";
}

async function onceMore(run) {
  const first = await run();
  if (first.ok) {
    return first;
  }
  return run();
}

function sameOwner(row, context) {
  const leadId = String(context?.leadId || "");
  const clientId = String(context?.clientId || "");
  return (
    (leadId && String(row?.lead_id || "") === leadId)
    || (clientId && String(row?.client_id || "") === clientId)
  );
}

async function ownedAppointment(supabase, centerId, context, presence, conversation) {
  const columns = "id,lead_id,client_id,starts_at,status,appointment_date,cancelled_at,room_id,practitioner_id";
  return onceMore(async () => {
    const requested = isUuid(presence?.appointmentId) ? String(presence.appointmentId) : "";
    if (requested) {
      const { data, error } = await supabase
        .from("appointments")
        .select(columns)
        .eq("id", requested)
        .eq("center_id", centerId)
        .maybeSingle();
      if (!error && data?.id && (!context?.leadId || !data.lead_id || String(data.lead_id) === String(context.leadId))) {
        return { ok: true, row: data, ambiguous: false };
      }
    }
    let query = supabase.from("appointments").select(columns).eq("center_id", centerId);
    if (context?.leadId) {
      query = query.eq("lead_id", context.leadId);
    }
    let { data, error } = await query;
    if (!error && Array.isArray(data) && data.length === 0 && context?.clientId) {
      const second = await supabase
        .from("appointments")
        .select(columns)
        .eq("center_id", centerId)
        .eq("client_id", context.clientId);
      data = second.data;
      error = second.error;
    }
    if (error || !Array.isArray(data)) {
      return { ok: false, row: null, ambiguous: false };
    }
    const bookedDate = slotDate(conversation?.bookedSlot?.date);
    const bookedTime = slotTime(conversation?.bookedSlot?.time);
    const match = findOwnSeyaAppointment(data, context, conversation);
    const activeOwned = data.filter((row) => isActiveAppointment(row) && sameOwner(row, context));
    if (bookedDate && bookedTime && match) {
      return { ok: true, row: match, ambiguous: false };
    }
    if (bookedDate && bookedTime) {
      return { ok: true, row: null, ambiguous: false, missing: true };
    }
    if (activeOwned.length === 1) {
      return { ok: true, row: activeOwned[0], ambiguous: false };
    }
    if (activeOwned.length > 1) {
      return { ok: true, row: null, ambiguous: true };
    }
    return { ok: true, row: null, ambiguous: false };
  });
}

async function notePresence(supabase, centerId, context, presence, conversation) {
  if (!context?.leadId || presence?.status !== "RDV confirmé") {
    return { applied: false, crm: false, agenda: false, reason: "none" };
  }
  const current = String(context.status || "");
  const leadDone = current === "RDV confirmé";
  if (!leadDone && !PRESENCE_FROM.has(current)) {
    return { applied: false, crm: false, agenda: false, reason: "locked" };
  }
  const now = new Date().toISOString();
  const found = await ownedAppointment(supabase, centerId, context, presence, conversation);
  const owned = found?.row || null;
  const agenda = await onceMore(async () => {
    if (!found?.ok || found.ambiguous || found.missing) {
      return { ok: false, id: owned?.id || "" };
    }
    if (!owned?.id) {
      return { ok: true, id: "" };
    }
    const alreadyStatus = /confirm/i.test(String(owned.status || ""));
    const alreadyClient = String(owned.client_response || "") === CLIENT_CONFIRMED;
    if (alreadyStatus && alreadyClient) {
      return { ok: true, id: owned.id };
    }
    const patch = {
      client_response: CLIENT_CONFIRMED,
      updated_at: now,
    };
    if (!alreadyStatus) {
      patch.status = "confirmed";
      patch.confirmed_at = now;
    }
    const { data, error } = await supabase
      .from("appointments")
      .update(patch)
      .eq("id", owned.id)
      .eq("center_id", centerId)
      .select("id,status")
      .maybeSingle();
    if (error || !data || (patch.status && data.status !== "confirmed")) {
      return { ok: false, id: owned.id, changed: false };
    }
    return { ok: true, id: owned.id, changed: true };
  });
  const crm = await onceMore(async () => {
    if (leadDone) {
      return { ok: true };
    }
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
      return { ok: false };
    }
    const event = await supabase.from("lead_events").insert({
      center_id: centerId,
      lead_id: context.leadId,
      event_type: "status",
      from_value: current,
      to_value: "RDV confirmé",
      note: presenceNote(presence),
      created_at: now,
    });
    return { ok: !event?.error };
  });
  const appointmentId = agenda.id || owned?.id || "";
  if (leadDone && !agenda.changed && crm.ok && agenda.ok) {
    return { applied: false, crm: true, agenda: true, appointmentId, reason: "already" };
  }
  if (crm.ok && agenda.ok) {
    return { applied: true, crm: true, agenda: true, appointmentId, reason: "saved" };
  }
  return {
    applied: false,
    crm: crm.ok === true,
    agenda: agenda.ok === true,
    appointmentId,
    reason: "partial",
  };
}

function applyPresenceResult(conversation, noted, presence) {
  const next = { ...(conversation || {}) };
  if (!noted || noted.reason === "locked" || noted.reason === "none") {
    return next;
  }
  const recorded = noted.applied === true || noted.reason === "already" || noted.crm === true || noted.agenda === true;
  if (!recorded) {
    next.presencePending = {
      status: "RDV confirmé",
      date: presence?.date || "",
      time: presence?.time || "",
      appointmentId: noted.appointmentId || presence?.appointmentId || "",
    };
    return next;
  }
  if (noted.crm) {
    next.status = "RDV confirmé";
  }
  const memory = { ...(next.v2Memory || {}) };
  memory.confirmation = { ...(memory.confirmation || {}), state: "confirmed", confirmed: true };
  if (noted.appointmentId) {
    memory.appointment = { ...(memory.appointment || {}), id: noted.appointmentId, status: "confirmed" };
  }
  next.v2Memory = memory;
  if (next.bookingState) {
    next.bookingState = { ...next.bookingState, appointmentStatus: "confirmed" };
  }
  delete next.confirmationDueAt;
  delete next.confirmationReminder;
  const synced = noted.applied === true || noted.reason === "already" || (noted.crm === true && noted.agenda === true);
  if (synced) {
    delete next.presencePending;
    return next;
  }
  next.presencePending = {
    status: "RDV confirmé",
    date: presence?.date || "",
    time: presence?.time || "",
    appointmentId: noted.appointmentId || presence?.appointmentId || "",
  };
  return next;
}

module.exports = {
  PRESENCE_FROM,
  applyPresenceResult,
  cancelOwnedAppointment,
  notePresence,
  recordSeyaCancellation,
  recordSeyaMove,
};
