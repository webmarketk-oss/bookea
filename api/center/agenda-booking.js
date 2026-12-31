/**
 * POST /api/center/agenda-booking
 * Écrit un rendez-vous manuel d'un seul centre, avec le même verrou que Seya.
 */
const { createServiceClient, parsePayload } = require("../appointments/service");
const { protectAppointmentWrite } = require("../appointments/booking-guard");
const { staffCanUseCenter } = require("../seya/_staff-auth");

const APPOINTMENT_SELECT = `
  id,
  center_id,
  client_id,
  lead_id,
  service_id,
  room_id,
  practitioner_id,
  appointment_date,
  starts_at,
  duration_minutes,
  status,
  origin,
  notes,
  clients(first_name,last_name,phone,email),
  services(name),
  rooms(name),
  practitioners(first_name,last_name)
`;

function applyCors(res) {
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

module.exports = async function handler(req, res) {
  applyCors(res);
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  }

  try {
    const payload = parsePayload(req.body);
    const centerId = String(payload.centerId || payload.fields?.center_id || "").trim();
    const action = String(payload.action || "").trim();
    const fields = payload.fields && typeof payload.fields === "object" ? payload.fields : null;
    const appointmentId = String(payload.appointmentId || "").trim();
    if (!centerId || !fields || (action !== "create" && action !== "update")) {
      return res.status(400).json({ ok: false, error: "invalid_booking" });
    }
    if (String(fields.center_id || "") !== centerId) {
      return res.status(400).json({ ok: false, error: "center_mismatch" });
    }

    const supabase = createServiceClient();
    if (!(await staffCanUseCenter(supabase, req, centerId))) {
      return res.status(401).json({
        ok: false,
        error: "Connexion requise pour enregistrer ce rendez-vous.",
      });
    }

    const date = String(fields.appointment_date || "").slice(0, 10);
    const time = String(fields.starts_at || "").slice(0, 5);
    const duration = Number(fields.duration_minutes) > 0 ? Number(fields.duration_minutes) : 45;
    const occupying = !/annul|cancel/i.test(String(fields.status || ""));

    const writeRow = async () => {
      if (action === "create") {
        const { data, error } = await supabase
          .from("appointments")
          .insert(fields)
          .select(APPOINTMENT_SELECT)
          .single();
        if (error) {
          throw new Error(error.message);
        }
        return data;
      }
      if (!appointmentId) {
        throw new Error("appointment_missing");
      }
      const { data, error } = await supabase
        .from("appointments")
        .update(fields)
        .eq("id", appointmentId)
        .eq("center_id", centerId)
        .select(APPOINTMENT_SELECT)
        .single();
      if (error) {
        throw new Error(error.message);
      }
      return data;
    };

    let previous = null;
    if (action === "update" && appointmentId) {
      const current = await supabase
        .from("appointments")
        .select("id,appointment_date,starts_at,duration_minutes,status,room_id,practitioner_id,notes,status_history,origin")
        .eq("id", appointmentId)
        .eq("center_id", centerId)
        .maybeSingle();
      previous = current.data || null;
      if (!previous?.id) {
        return res.status(404).json({ ok: false, error: "appointment_not_found" });
      }
    }

    const rollback = async (saved) => {
      if (action === "create" && saved?.id) {
        await supabase.from("appointments").delete().eq("id", saved.id).eq("center_id", centerId);
        return;
      }
      if (previous?.id) {
        await supabase
          .from("appointments")
          .update({
            appointment_date: previous.appointment_date,
            starts_at: previous.starts_at,
            duration_minutes: previous.duration_minutes,
            status: previous.status,
            room_id: previous.room_id,
            practitioner_id: previous.practitioner_id,
            notes: previous.notes,
            status_history: previous.status_history,
            origin: previous.origin,
            updated_at: new Date().toISOString(),
          })
          .eq("id", previous.id)
          .eq("center_id", centerId);
      }
    };

    const saved = occupying
      ? await protectAppointmentWrite({
          supabase,
          centerId,
          candidate: {
            id: appointmentId,
            date,
            time,
            duration,
            cabinId: fields.room_id,
            practitionerId: fields.practitioner_id,
          },
          write: writeRow,
          rollback,
        })
      : await writeRow();

    return res.status(200).json({ ok: true, row: saved });
  } catch (error) {
    if (error?.code === "slot_taken" || error?.message === "slot_taken") {
      return res.status(409).json({
        ok: false,
        error: "Ce créneau n’est plus disponible dans cette cabine ou pour cette praticienne.",
      });
    }
    console.error("[center/agenda-booking]", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "booking_failed" });
  }
};
