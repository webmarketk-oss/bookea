const {
  createServiceClient,
  parsePayload,
  rateLimit,
} = require("../appointments/service");
const { appendStatusHistory } = require("../appointments/token-utils");
const { protectAppointmentWrite, readCenterDayAppointments } = require("../appointments/booking-guard");
const { pickBookingAssignment } = require("../seya/catalog-booking");
const { alreadyNotified, eventNotifyKey } = require("../center/event-copy");
const { notifyAppointmentEvent } = require("../center/event-notify");

function addMinutes(time, minutes) {
  const [hours, mins] = String(time || "00:00")
    .slice(0, 5)
    .split(":")
    .map((part) => Number(part) || 0);
  const total = hours * 60 + mins + Number(minutes || 0);
  const nextHours = Math.floor(((total % (24 * 60)) + 24 * 60) / 60) % 24;
  const nextMins = ((total % 60) + 60) % 60;
  return `${String(nextHours).padStart(2, "0")}:${String(nextMins).padStart(2, "0")}`;
}

function last9Phone(value) {
  return String(value || "").replace(/[^\d]/g, "").slice(-9);
}

async function findCenter(supabase, slug) {
  const normalized = String(slug || "").trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  const bySlug = await supabase
    .from("centers")
    .select("id,name,email,settings,slug")
    .eq("slug", normalized)
    .maybeSingle();
  if (bySlug.data?.id) {
    return bySlug.data;
  }
  const byPublic = await supabase
    .from("centers")
    .select("id,name,email,settings,slug")
    .eq("public_slug", normalized)
    .maybeSingle();
  return byPublic.data || null;
}

async function findOrCreateClient(supabase, centerId, payload) {
  const email = String(payload.email || "").trim().toLowerCase();
  const phoneKey = last9Phone(payload.phone);
  if (email) {
    const { data, error } = await supabase
      .from("clients")
      .select("id")
      .eq("center_id", centerId)
      .is("merged_into_client_id", null)
      .ilike("email", email)
      .limit(1)
      .maybeSingle();
    if (error) {
      throw new Error(error.message);
    }
    if (data?.id) {
      return data.id;
    }
  }
  if (phoneKey.length === 9) {
    const { data, error } = await supabase
      .from("clients")
      .select("id,phone")
      .eq("center_id", centerId)
      .is("merged_into_client_id", null)
      .order("created_at", { ascending: false })
      .limit(400);
    if (error) {
      throw new Error(error.message);
    }
    const match = (data || []).find(
      (row) => last9Phone(row.phone) === phoneKey,
    );
    if (match?.id) {
      return match.id;
    }
  }
  const { data, error } = await supabase
    .from("clients")
    .insert({
      center_id: centerId,
      first_name: String(payload.firstName || "").trim() || "Cliente",
      last_name: String(payload.lastName || "").trim() || "Bookea",
      email: email || null,
      phone: String(payload.phone || "").trim() || null,
      status: "in_care",
    })
    .select("id")
    .single();
  if (error) {
    throw new Error(error.message);
  }
  return data.id;
}

async function findOrCreateService(supabase, centerId, name, duration) {
  const treatment = String(name || "").trim() || "Soin";
  const { data: existing, error: existingError } = await supabase
    .from("services")
    .select("id")
    .eq("center_id", centerId)
    .eq("name", treatment)
    .limit(1);
  if (existingError) {
    throw new Error(existingError.message);
  }
  const existingRow = Array.isArray(existing) ? existing[0] : existing;
  if (existingRow?.id) {
    return existingRow.id;
  }
  const { data, error } = await supabase
    .from("services")
    .insert({
      center_id: centerId,
      name: treatment,
      duration_minutes: duration,
      price_ttc: 0,
      is_public: true,
    })
    .select("id")
    .single();
  if (error) {
    throw new Error(error.message);
  }
  return data.id;
}

function assignedNames(value) {
  return String(value || "")
    .split(/[,/;]+/)
    .map((item) => item.trim())
    .filter((item) => item && !/^(toutes?|tous)$/i.test(item));
}

function nameAllowed(assignment, name) {
  const selected = assignedNames(assignment);
  if (!selected.length) {
    return true;
  }
  const needle = String(name || "").trim().toLowerCase();
  return selected.some((item) => {
    const current = item.toLowerCase();
    return current === needle || current.includes(needle) || needle.includes(current);
  });
}

function catalogService(settings, treatment) {
  const services = settings?.public?.services || settings?.services || [];
  if (!Array.isArray(services)) {
    return null;
  }
  const needle = String(treatment || "").trim().toLowerCase();
  return services.find((item) => String(item?.name || "").trim().toLowerCase() === needle) || null;
}

async function firstRoomAndPractitioner(supabase, centerId, settings, treatment, occupancy = {}) {
  const [{ data: rooms }, { data: staff }] = await Promise.all([
    supabase.from("rooms").select("id,name").eq("center_id", centerId),
    supabase.from("practitioners").select("id,first_name,last_name").eq("center_id", centerId),
  ]);
  const appointments = occupancy.appointments || [];
  const assigned = pickBookingAssignment({
    policy: { services: settings?.public?.services || settings?.services || [] },
    seya: { catalogServices: settings?.public?.services || settings?.services || [] },
    offer: treatment,
    rooms: rooms || [],
    practitioners: staff || [],
    appointments,
    date: occupancy.date,
    time: occupancy.time,
    duration: occupancy.duration,
  });
  if (assigned) {
    return {
      roomId: assigned.cabinId || null,
      practitionerId: assigned.practitionerId || null,
    };
  }
  const catalog = catalogService(settings, treatment);
  const assignedCabins = assignedNames(catalog?.cabins);
  const assignedStaff = assignedNames(catalog?.practitioners);
  const room =
    (rooms || []).find((item) => nameAllowed(catalog?.cabins, item.name)) ||
    (assignedCabins.length ? null : rooms?.[0]);
  const practitioner =
    (staff || []).find((item) =>
      nameAllowed(
        catalog?.practitioners,
        `${item.first_name || ""} ${item.last_name || ""}`.trim(),
      ),
    ) || (assignedStaff.length ? null : staff?.[0]);
  return {
    roomId: room?.id || null,
    practitionerId: practitioner?.id || null,
    catalogMiss: Boolean(catalog),
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  }

  try {
    const payload = parsePayload(req.body);
    const slug = String(payload.slug || "").trim().toLowerCase();
    const bookingId = String(payload.bookingId || payload.id || "").trim();
    const firstName = String(payload.firstName || "").trim();
    const lastName = String(payload.lastName || "").trim();
    const phone = String(payload.phone || "").trim();
    const email = String(payload.email || "").trim();
    const treatment = String(payload.treatment || "").trim();
    const date = String(payload.date || "").slice(0, 10);
    const start = String(payload.start || payload.time || "").slice(0, 5);
    const duration = Number(payload.duration) > 0 ? Number(payload.duration) : 60;

    if (!rateLimit(`public-booking:${req.socket?.remoteAddress || "ip"}`, 12, 60_000)) {
      return res.status(429).json({ ok: false, error: "too_many_requests" });
    }
    if (
      !slug ||
      !firstName ||
      !lastName ||
      !phone ||
      !email ||
      !treatment ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !/^\d{2}:\d{2}$/.test(start)
    ) {
      return res.status(400).json({ ok: false, error: "invalid_booking" });
    }

    const supabase = createServiceClient();
    const center = await findCenter(supabase, slug);
    if (!center?.id) {
      return res.status(404).json({ ok: false, error: "unknown_center" });
    }

    const { releaseHold, startOnlineDeposit } = require("../center/online-deposit");
    if (String(payload.action || "") === "release") {
      const released = await releaseHold(supabase, center, bookingId);
      return res.status(released.status).json(released.body);
    }
    const { serviceHiddenFromPublic } = require("../../lib/online-deposit");
    if (serviceHiddenFromPublic(center.settings, treatment)) {
      return res.status(403).json({
        ok: false,
        error: "service_hidden",
        message: "Cette prestation n’est pas visible sur la fiche du centre.",
      });
    }
    const online = await startOnlineDeposit(supabase, center, { ...payload, bookingId, treatment, date, start, duration, firstName, lastName, phone, email }, req);
    if (online) {
      return res.status(online.status).json(online.body);
    }

    if (bookingId) {
      const { data: existing } = await supabase
        .from("appointments")
        .select(
          "id,center_id,appointment_date,starts_at,status_history,services(name),clients(first_name,last_name),centers(name)",
        )
        .eq("center_id", center.id)
        .like("notes", `%booking:${bookingId}%`)
        .maybeSingle();
      if (existing?.id) {
        const key = eventNotifyKey("appointment_booked", {
          id: existing.id,
          date: existing.appointment_date,
          time: existing.starts_at,
        });
        if (!alreadyNotified(existing.status_history, key)) {
          await notifyAppointmentEvent(
            supabase,
            existing,
            "appointment_booked",
            "public_bookea",
            {
              personName: `${firstName} ${lastName}`.trim(),
              treatment,
              date: String(existing.appointment_date || date).slice(0, 10),
              time: String(existing.starts_at || start).slice(0, 5),
              centerName: center.name,
            },
          ).catch((notifyError) => {
            console.error("[public/booking] center notify retry", notifyError);
          });
        }
        return res.status(200).json({ ok: true, appointmentId: existing.id, already: true });
      }
    }

    const now = new Date().toISOString();
    const [clientId, serviceId] = await Promise.all([
      findOrCreateClient(supabase, center.id, { firstName, lastName, phone, email }),
      findOrCreateService(supabase, center.id, treatment, duration),
    ]);
    const history = appendStatusHistory([], {
      at: now,
      source: "public_bookea",
      action: "book",
      to: `${date}|${start}`,
    });
    let appointment = null;
    let lastTaken = null;
    for (let attempt = 0; attempt < 6 && !appointment; attempt += 1) {
      const occupancy = await readCenterDayAppointments(supabase, center.id, date);
      const assignment = await firstRoomAndPractitioner(
        supabase,
        center.id,
        center.settings,
        treatment,
        { appointments: occupancy, date, time: start, duration },
      );
      if (!assignment.roomId && catalogService(center.settings, treatment)?.cabins) {
        lastTaken = new Error("slot_taken");
        lastTaken.code = "slot_taken";
        break;
      }
      try {
        appointment = await protectAppointmentWrite({
          supabase,
          centerId: center.id,
          candidate: {
            date,
            time: start,
            duration,
            cabinId: assignment.roomId,
            practitionerId: assignment.practitionerId,
          },
          write: async () => {
            const { data, error } = await supabase
              .from("appointments")
              .insert({
                center_id: center.id,
                client_id: clientId,
                service_id: serviceId,
                room_id: assignment.roomId,
                practitioner_id: assignment.practitionerId,
                appointment_date: date,
                starts_at: start,
                ends_at: addMinutes(start, duration),
                duration_minutes: duration,
                status: "confirmed",
                origin: "public_bookea",
                notes: `Réservation publique Bookea.${bookingId ? ` booking:${bookingId}` : ""}`,
                confirmed_at: now,
                status_history: history,
                updated_at: now,
              })
              .select(
                "id,center_id,appointment_date,starts_at,status_history,services(name),clients(first_name,last_name),centers(name)",
              )
              .single();
            if (error) {
              throw new Error(error.message);
            }
            return data;
          },
          rollback: async (saved) => {
            if (saved?.id) {
              await supabase.from("appointments").delete().eq("id", saved.id).eq("center_id", center.id);
            }
          },
        });
      } catch (error) {
        if (error?.code === "slot_taken" || error?.message === "slot_taken") {
          lastTaken = error;
          continue;
        }
        throw error;
      }
    }
    if (!appointment) {
      return res.status(409).json({
        ok: false,
        error: "slot_taken",
        message: "Ce créneau vient d’être réservé. Choisissez un autre horaire.",
      });
    }

    await notifyAppointmentEvent(
      supabase,
      appointment,
      "appointment_booked",
      "public_bookea",
      {
        personName: `${firstName} ${lastName}`.trim(),
        treatment,
        date,
        time: start,
        centerName: center.name,
        statusHistory: history,
      },
    ).catch((notifyError) => {
      console.error("[public/booking] center notify", notifyError);
    });

    const { applyAutomationEvent } = require("../seya/v2/automation-event");
    await applyAutomationEvent(supabase, {
      centerId: center.id,
      appointmentId: appointment.id,
      phone,
      firstName,
    }).catch((automationError) => {
      console.error("[public/booking] automation", automationError instanceof Error ? automationError.message : automationError);
    });

    return res.status(200).json({ ok: true, appointmentId: appointment.id });
  } catch (error) {
    if (error?.code === "slot_taken" || error?.message === "slot_taken") {
      return res.status(409).json({
        ok: false,
        error: "slot_taken",
        message: "Ce créneau vient d’être réservé. Choisissez un autre horaire.",
      });
    }
    console.error("[public/booking]", error);
    return res.status(500).json({ ok: false, error: "booking_failed" });
  }
};
