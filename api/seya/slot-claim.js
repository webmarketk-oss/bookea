/**
 * Empêche deux réservations simultanées qui se chevauchent dans une même cabine
 * ou pour une même praticienne. Indépendant de tout drapeau d'optimisation.
 * Si la table n'existe pas, la réservation continue avec le contrôle d'agenda.
 * Un créneau n'est confirmé qu'après l'insert.
 */
const CLAIM_MS = 15 * 1000;
const LOCK_START = "lock";

function isMissingRelation(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    /does not exist|schema cache|could not find the table/i.test(message)
  );
}

function isDuplicate(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return code === "23505" || /duplicate key|unique constraint/i.test(message);
}

function bookingMayConfirm(saved) {
  return saved === true;
}

function bookingLockKeys(slot) {
  const keys = [];
  const cabin = String(slot?.roomKey || slot?.cabinId || "").trim();
  const practitioner = String(slot?.practitionerKey || slot?.practitionerId || "").trim();
  if (cabin) {
    keys.push(cabin);
  }
  if (practitioner) {
    keys.push(`practitioner:${practitioner}`);
  }
  if (!keys.length) {
    keys.push("none");
  }
  return [...new Set(keys)].sort();
}

async function reserveSlot(supabase, slot) {
  const row = {
    center_id: String(slot?.centerId || ""),
    room_key: String(slot?.roomKey || "none"),
    appointment_date: String(slot?.date || ""),
    starts_at: String(slot?.start || ""),
    claimed_until: new Date(Date.now() + CLAIM_MS).toISOString(),
  };
  if (!row.center_id || !row.appointment_date || !row.starts_at || !supabase?.from) {
    return { claimed: false, taken: false, row: null };
  }
  try {
  const inserted = await supabase.from("seya_slot_claims").insert(row);
  if (!inserted.error) {
    return { claimed: true, taken: false, row };
  }
  if (isDuplicate(inserted.error)) {
    try {
      const current = await supabase
        .from("seya_slot_claims")
        .select("claimed_until")
        .eq("center_id", row.center_id)
        .eq("room_key", row.room_key)
        .eq("appointment_date", row.appointment_date)
        .eq("starts_at", row.starts_at)
        .maybeSingle();
      const until = Date.parse(current?.data?.claimed_until || "");
      if (!Number.isFinite(until) || until > Date.now()) {
        return { claimed: false, taken: true, row: null };
      }
      const renewed = await supabase
        .from("seya_slot_claims")
        .update({ claimed_until: row.claimed_until })
        .eq("center_id", row.center_id)
        .eq("room_key", row.room_key)
        .eq("appointment_date", row.appointment_date)
        .eq("starts_at", row.starts_at)
        .lte("claimed_until", new Date().toISOString())
        .select("center_id");
      if (renewed.error || !(renewed.data || []).length) {
        return { claimed: false, taken: true, row: null };
      }
      return { claimed: true, taken: false, row };
    } catch {
      return { claimed: false, taken: true, row: null };
    }
  }
  if (!isMissingRelation(inserted.error)) {
    console.error("[seya/slot] claim", inserted.error.message);
  }
  return { claimed: false, taken: false, row: null };
  } catch (error) {
    console.error("[seya/slot] claim", error instanceof Error ? error.message : error);
    return { claimed: false, taken: false, row: null };
  }
}

async function releaseSlot(supabase, row) {
  if (!row?.center_id || !supabase?.from) {
    return;
  }
  try {
    await supabase
      .from("seya_slot_claims")
      .delete()
      .eq("center_id", row.center_id)
      .eq("room_key", row.room_key)
      .eq("appointment_date", row.appointment_date)
      .eq("starts_at", row.starts_at);
  } catch {
    // Le bail expire tout seul.
  }
}

async function reserveBookingLocks(supabase, slot) {
  const keys = bookingLockKeys(slot);
  const rows = [];
  for (const roomKey of keys) {
    const reserved = await reserveSlot(supabase, {
      ...slot,
      roomKey,
      start: LOCK_START,
    });
    if (reserved.taken) {
      for (const row of rows) {
        await releaseSlot(supabase, row);
      }
      return { claimed: false, taken: true, takenKey: roomKey, rows: [] };
    }
    if (reserved.claimed && reserved.row) {
      rows.push(reserved.row);
    }
  }
  return { claimed: rows.length > 0, taken: false, rows };
}

async function releaseBookingLocks(supabase, rows) {
  for (const row of rows || []) {
    await releaseSlot(supabase, row);
  }
}

/**
 * insert() doit renvoyer true seulement si la ligne de rendez-vous est enregistrée.
 * Sinon aucune confirmation n'est produite.
 */
async function guardBooking(supabase, enabled, slot, insert) {
  let claim = null;
  try {
    if (enabled) {
      claim = await reserveBookingLocks(supabase, slot);
      if (claim.taken) {
        const error = new Error("slot_taken");
        error.code = "slot_taken";
        error.takenKey = claim.takenKey || "";
        throw error;
      }
    }
    const saved = await insert();
    if (!bookingMayConfirm(saved)) {
      throw new Error("slot_not_saved");
    }
    return { saved: true };
  } finally {
    if (claim?.rows?.length) {
      await releaseBookingLocks(supabase, claim.rows);
    }
  }
}

module.exports = {
  bookingLockKeys,
  bookingMayConfirm,
  guardBooking,
  releaseBookingLocks,
  releaseSlot,
  reserveBookingLocks,
  reserveSlot,
};
