/**
 * Réglages Seya d'un seul centre, pour dater ou annuler ses relances.
 * Aucune valeur d'un autre centre n'entre dans ce calcul.
 * Si les colonnes d'échéance n'existent pas encore, l'invalidation ne fait rien.
 */
const { SEYA_FICHE_SELECT, ficheFromRow } = require("./fiche-select");

const TABLE = "seya_conversations";

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function isMissingColumn(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return (
    code === "42703" ||
    code === "PGRST204" ||
    code === "42P01" ||
    code === "PGRST205" ||
    /column .* does not exist|could not find the|does not exist|schema cache/i.test(message)
  );
}

function seyaFromNarrow(row) {
  const source = asRecord(row);
  const seya = ficheFromRow(source) || {};
  if (source.whatsapp != null && seya.whatsappAgentEnabled == null) {
    seya.whatsappAgentEnabled = source.whatsapp;
  }
  if (source.mission != null && seya.seyaMission == null) {
    seya.seyaMission = source.mission;
  }
  if (source.book_appointment != null && seya.bookAppointment == null) {
    seya.bookAppointment = source.book_appointment;
  }
  if (source.relance_enabled != null && seya.relanceEnabled == null) {
    seya.relanceEnabled = source.relance_enabled;
  }
  if (source.relances != null && seya.relances == null) {
    seya.relances = source.relances;
  }
  if (source.relance_days != null && seya.relanceDays == null) {
    seya.relanceDays = source.relance_days;
  }
  if (source.auto_message != null && seya.autoMessageOnNewLead == null) {
    seya.autoMessageOnNewLead = source.auto_message;
  }
  delete seya.conversations;
  return seya;
}

async function readCenterSeyaHead(supabase, centerId) {
  const id = String(centerId || "");
  if (!id || typeof supabase?.from !== "function") {
    return null;
  }
  try {
    let seya = null;
    if (typeof supabase.rpc === "function") {
      const rpc = await supabase.rpc("center_seya_fiche", { p_center_id: id });
      if (!rpc?.error && rpc?.data && typeof rpc.data === "object" && !Array.isArray(rpc.data)) {
        seya = asRecord(rpc.data);
        delete seya.conversations;
      }
    }
    const { data, error } = await supabase
      .from("centers")
      .select(
        seya
          ? "name,slug,quota:settings->seyaQuota"
          : `name,slug,quota:settings->seyaQuota,${SEYA_FICHE_SELECT}`,
      )
      .eq("id", id)
      .maybeSingle();
    if (error || !data) {
      return null;
    }
    if (!seya) {
      seya = seyaFromNarrow(data);
    }
    return {
      name: data.name || "",
      slug: data.slug || "",
      seya,
      settings: { seyaQuota: asRecord(data.quota) },
    };
  } catch {
    return null;
  }
}

function scheduleExtrasFromHead(center, head) {
  const { timezoneForCenter } = require("../../lib/center-timezone");
  const named = {
    ...(center || {}),
    name: head?.name || center?.name || "",
    slug: head?.slug || center?.slug || "",
  };
  if (!head) {
    return { timeZone: timezoneForCenter(named) };
  }
  const { agentSettings } = require("./agent");
  const { isSeyaOff, isSeyaWelcomeOff } = require("./store");
  const seya = asRecord(head.seya);
  const settings = asRecord(head.settings);
  const agent = agentSettings(seya);
  return {
    timeZone: timezoneForCenter(named),
    relances: agent.relances,
    relanceEnabled: agent.relanceEnabled !== false && !isSeyaOff(seya, named.name, settings),
    welcomeEnabled: !isSeyaWelcomeOff(seya, named.name, settings),
  };
}

async function loadScheduleExtras(supabase, center) {
  const { timezoneForCenter } = require("../../lib/center-timezone");
  const head = await readCenterSeyaHead(supabase, center?.id);
  if (!head) {
    return { timeZone: timezoneForCenter(center) };
  }
  return scheduleExtrasFromHead(center, head);
}

/** Oublie les échéances de ce centre seulement. Le prochain passage les recalcule avec ses réglages du moment. */
async function invalidateCenterSchedule(supabase, centerId) {
  const id = String(centerId || "");
  if (!id || typeof supabase?.from !== "function") {
    return { ok: false };
  }
  try {
    const { error } = await supabase
      .from(TABLE)
      .update({
        schedule_checked_at: null,
        welcome_due_at: null,
        relance_due_at: null,
      })
      .eq("center_id", id);
    if (error) {
      if (!isMissingColumn(error)) {
        console.error("[seya/schedule] invalidate", error.message);
      }
      return { ok: false };
    }
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

module.exports = {
  invalidateCenterSchedule,
  loadScheduleExtras,
  readCenterSeyaHead,
  scheduleExtrasFromHead,
};
