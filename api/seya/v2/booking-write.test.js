const assert = require("node:assert/strict");
const test = require("node:test");
const handler = require("../whatsapp");

function database({
  emptyInsert = false,
  crmFail = false,
  failMove = false,
  appointments = [],
  rooms,
  practitioners,
  leadStatus = "Qualifié",
} = {}) {
  const storedAppointments = appointments.map((row) => ({ ...row }));
  const written = [];
  return {
    written,
    appointments: storedAppointments,
    from(table) {
      const state = { table, action: "select", patch: null };
      const api = {
        select() {
          return api;
        },
        insert(value) {
          state.action = "insert";
          state.patch = value;
          written.push({ table, row: value });
          if (table === "appointments" && value && !emptyInsert) {
            storedAppointments.push({
              id: value.id || `appt-${storedAppointments.length + 1}`,
              created_at: value.created_at || new Date().toISOString(),
              origin: value.origin || "seya",
              ...value,
            });
          }
          return api;
        },
        delete() {
          state.action = "delete";
          return api;
        },
        update(value) {
          state.action = "update";
          state.patch = value;
          written.push({ table, update: value });
          return api;
        },
        eq() {
          return api;
        },
        in() {
          return api;
        },
        gte() {
          return api;
        },
        order() {
          return api;
        },
        limit() {
          return api;
        },
        maybeSingle() {
          return Promise.resolve(answer());
        },
        then(resolve, reject) {
          Promise.resolve(answer()).then(resolve, reject);
        },
      };
      function answer() {
        if (state.table === "leads" && state.action === "select") {
          return { data: [{ id: "lead-1", client_id: "client-1", status: leadStatus }], error: null };
        }
        if (state.table === "leads" && state.action === "update") {
          return { data: crmFail ? [] : [{ id: "lead-1" }], error: null };
        }
        if (state.table === "rooms") {
          return {
            data: rooms || [{ id: "room-1", name: "Cabine 1" }],
            error: null,
          };
        }
        if (state.table === "practitioners") {
          return {
            data: practitioners || [{ id: "pro-1", first_name: "Léa", last_name: "Martin" }],
            error: null,
          };
        }
        if (state.table === "services") {
          return { data: [{ id: "svc-1", name: "Soin visage", duration_minutes: 45 }], error: null };
        }
        if (state.table === "appointments" && state.action === "select") {
          return { data: storedAppointments, error: null };
        }
        if (state.table === "appointments" && state.action === "update") {
          if (failMove) {
            return { data: null, error: { message: "move_failed" } };
          }
          const row = storedAppointments[0];
          if (row && state.patch) {
            Object.assign(row, state.patch);
          }
          return {
            data: row
              ? { id: row.id, starts_at: row.starts_at, appointment_date: row.appointment_date }
              : null,
            error: null,
          };
        }
        if (state.table === "appointments" && state.action === "insert") {
          if (emptyInsert) {
            return { data: null, error: null };
          }
          const row = storedAppointments[storedAppointments.length - 1];
          return {
            data: row
              ? {
                  id: row.id,
                  starts_at: row.starts_at,
                  appointment_date: row.appointment_date,
                  created_at: row.created_at,
                  origin: row.origin,
                  room_id: row.room_id,
                  practitioner_id: row.practitioner_id,
                }
              : null,
            error: null,
          };
        }
        if (state.table === "appointments" && state.action === "delete") {
          return { data: [], error: null };
        }
        if (state.table === "lead_events") {
          return { data: [{ id: "event-1" }], error: null };
        }
        return { data: [], error: null };
      }
      return api;
    },
  };
}

const SLOT = { date: "2026-12-17", time: "18:00", label: "jeu. 17/12 à 18h00", duration: 45 };

test("le rendez-vous n'est confirmé que si la ligne agenda est relue", async () => {
  const db = database();
  const saved = await handler.bookSeyaAppointment(
    db,
    "institut-aurore",
    { leadId: "lead-1" },
    { leadId: "lead-1", qualification: { need: "Soin visage" }, treatment: "Soin visage" },
    SLOT,
    { seyaMission: "book" },
    null,
  );
  assert.equal(saved.saved, true);
  assert.equal(saved.leadId, "lead-1");
  assert.equal(saved.leadStatus, "RDV pris");
  const appointment = db.written.find((item) => item.table === "appointments" && item.row);
  assert.equal(appointment.row.origin, "seya");
  assert.equal(appointment.row.starts_at, "18:00");
  assert.equal(appointment.row.appointment_date, "2026-12-17");
});

test("une écriture agenda vide n'est pas une confirmation", async () => {
  const db = database({ emptyInsert: true });
  await assert.rejects(
    () => handler.bookSeyaAppointment(
      db,
      "institut-aurore",
      { leadId: "lead-1" },
      { leadId: "lead-1", qualification: { need: "Soin visage" } },
      SLOT,
      { seyaMission: "book" },
      null,
    ),
    /slot_insert_empty/,
  );
  assert.equal(db.written.some((item) => item.table === "leads" && item.update), false);
});

test("un déplacement raté conserve le rendez-vous initial", async () => {
  const original = {
    id: "appt-1",
    lead_id: "lead-1",
    appointment_date: "2026-12-17",
    starts_at: "18:00",
    duration_minutes: 45,
    status: "confirmed",
    room_id: "room-1",
    notes: "RDV Seya WhatsApp",
  };
  const db = database({ appointments: [original], failMove: true });
  await assert.rejects(
    () => handler.bookSeyaAppointment(
      db,
      "institut-aurore",
      { leadId: "lead-1" },
      { leadId: "lead-1" },
      { date: "2026-12-18", time: "11:00", label: "ven. 18/12 à 11h00", duration: 45 },
      { seyaMission: "book" },
      { date: "2026-12-17", time: "18:00" },
    ),
    /move_failed/,
  );
  assert.equal(db.appointments[0].starts_at, "18:00");
  assert.equal(db.appointments[0].appointment_date, "2026-12-17");
  assert.equal(db.written.some((item) => item.table === "appointments" && item.row), false);
});

test("un déplacement met à jour le même rendez-vous et le CRM avant l'e-mail", async () => {
  const db = database({
    leadStatus: "RDV confirmé",
    appointments: [{
      id: "appt-1",
      lead_id: "lead-1",
      appointment_date: "2026-12-17",
      starts_at: "18:00",
      duration_minutes: 45,
      status: "confirmed",
      room_id: "room-1",
      practitioner_id: "pro-1",
      notes: "RDV Seya",
    }],
  });
  const saved = await handler.bookSeyaAppointment(
    db,
    "institut-aurore",
    { leadId: "lead-1", status: "RDV confirmé" },
    { leadId: "lead-1", qualification: { need: "Soin visage" } },
    { date: "2026-12-18", time: "11:00", label: "ven. 18/12 à 11h00", duration: 45 },
    { seyaMission: "book", confirmation: { allowReschedule: true } },
    { date: "2026-12-17", time: "18:00" },
  );
  assert.equal(saved.moved, true);
  assert.equal(saved.crmPending, false);
  assert.equal(saved.appointmentId, "appt-1");
  assert.equal(saved.previousSlot.date, "2026-12-17");
  assert.equal(saved.previousSlot.time, "18:00");
  assert.equal(db.appointments.length, 1);
  assert.equal(db.appointments[0].id, "appt-1");
  assert.equal(db.appointments[0].starts_at, "11:00");
  assert.equal(db.appointments[0].appointment_date, "2026-12-18");
  assert.equal(db.appointments[0].room_id, "room-1");
  assert.equal(db.appointments[0].practitioner_id, "pro-1");
  const leadUpdate = db.written.find((item) => item.table === "leads" && item.update);
  assert.equal(leadUpdate.update.status, undefined);
  const event = db.written.find((item) => item.table === "lead_events");
  assert.equal(event.row.center_id, "institut-aurore");
  assert.match(event.row.note, /déplacé/);
  assert.ok(event.row.created_at);
  const blocked = database({
    leadStatus: "RDV confirmé",
    crmFail: true,
    appointments: [{
      id: "appt-1",
      lead_id: "lead-1",
      appointment_date: "2026-12-17",
      starts_at: "18:00",
      duration_minutes: 45,
      status: "confirmed",
      room_id: "room-1",
    }],
  });
  const pending = await handler.bookSeyaAppointment(
    blocked,
    "institut-aurore",
    { leadId: "lead-1" },
    { leadId: "lead-1" },
    { date: "2026-12-18", time: "11:00", duration: 45 },
    { seyaMission: "book" },
    { date: "2026-12-17", time: "18:00" },
  );
  assert.equal(pending.moved, true);
  assert.equal(pending.crmPending, true);
});

test("un créneau déjà posé n'est pas réécrit ni renvoyé", async () => {
  const db = database({
    appointments: [{
      id: "appt-1",
      lead_id: "lead-1",
      appointment_date: "2026-12-17",
      starts_at: "18:00",
      duration_minutes: 45,
      status: "confirmed",
      room_id: "room-1",
      notes: "RDV Seya WhatsApp",
    }],
  });
  const { selectLiveReply } = require("./live-reply");
  const fallback = await selectLiveReply(null, async () => ({
    via: "v1",
    shouldBook: SLOT,
    conversation: { messages: [{ author: "seya", text: "Je confirme votre rendez-vous." }] },
  }));
  const saved = await handler.bookSeyaAppointment(
    db,
    "institut-aurore",
    { leadId: "lead-1" },
    { leadId: "lead-1", bookedSlot: SLOT },
    fallback.shouldBook,
    { seyaMission: "book" },
    SLOT,
  );
  assert.equal(fallback.via, "v1");
  assert.equal(saved.already, true);
  assert.equal(saved.saved, true);
  assert.equal(db.written.some((item) => item.table === "appointments"), false);
});

test("chaque centre garde sa durée, sa cabine, sa praticienne et son acompte", async () => {
  const { policyFromCenter } = require("./policy");
  const { describeBooking } = require("./booking");
  const centers = [
    {
      id: "centre-laser",
      name: "Centre Laser",
      cabin: "Cabine Laser",
      practitioner: "Léa Martin",
      duration: 45,
      deposit: 20,
      roomId: "room-laser",
      practitionerId: "lea",
    },
    {
      id: "centre-visage",
      name: "Centre Visage",
      cabin: "Cabine Visage",
      practitioner: "Inès Bernard",
      duration: 30,
      deposit: 15,
      roomId: "room-visage",
      practitionerId: "ines",
    },
  ];
  for (const center of centers) {
    const settings = {
      seya: { engine: "v2", seyaMission: "book" },
      public: {
        services: [{
          name: "Soin visage",
          duration: center.duration,
          depositEnabled: true,
          depositAmount: center.deposit,
          cabins: center.cabin,
          practitioners: center.practitioner,
          visible: true,
        }],
      },
    };
    const described = describeBooking({
      slot: { date: "2026-12-17", time: "18:00", label: "jeu. 17/12 à 18h00" },
      policy: policyFromCenter({ id: center.id, name: center.name, settings }),
      seya: settings.seya,
      conversation: { qualification: { need: "Soin visage" }, treatment: "Soin visage" },
      text: "18h",
      appointments: [],
    });
    assert.equal(described.shouldBook.duration, center.duration);
    assert.equal(described.shouldBook.cabinName, center.cabin);
    assert.equal(described.shouldBook.practitionerName, center.practitioner);
    assert.match(described.depositNotice, new RegExp(String(center.deposit)));
    const db = database({
      rooms: [
        { id: "room-laser", name: "Cabine Laser" },
        { id: "room-visage", name: "Cabine Visage" },
      ],
      practitioners: [
        { id: "lea", first_name: "Léa", last_name: "Martin" },
        { id: "ines", first_name: "Inès", last_name: "Bernard" },
      ],
    });
    const saved = await handler.bookSeyaAppointment(
      db,
      center.id,
      { leadId: "lead-1" },
      { leadId: "lead-1", qualification: { need: "Soin visage" } },
      described.shouldBook,
      { ...settings.seya, catalogServices: settings.public.services },
      null,
    );
    assert.equal(saved.saved, true);
    const appointment = db.written.find((item) => item.table === "appointments" && item.row);
    assert.equal(appointment.row.room_id, center.roomId);
    assert.equal(appointment.row.practitioner_id, center.practitionerId);
    assert.equal(appointment.row.duration_minutes, center.duration);
    assert.equal(appointment.row.center_id, center.id);
  }
});

test("Seya V2 passe par l'enregistrement V1 et ne confirme qu'après le CRM", async () => {
  const { tryLiveV2Reply } = require("./live-reply");
  const { scriptedComplete } = require("./scripted-model");
  const { confirmedAppointmentReply } = require("../agent");
  const center = {
    id: "institut-aurore",
    name: "Institut Aurore",
    settings: {
      agenda: {
        hours: [1, 2, 3, 4, 5].map((weekday) => ({
          weekday,
          startTime: "09:00",
          endTime: "19:00",
          closed: false,
        })),
      },
      public: {
        services: [{ name: "Soin visage", price: 49, duration: 45, depositEnabled: true, depositAmount: 20, visible: true }],
      },
      seya: { engine: "v2", seyaMission: "book" },
    },
  };
  const replied = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation: { messages: [], qualification: { need: "Soin visage" }, treatment: "Soin visage", leadId: "lead-1" },
    text: "D'accord pour jeudi à 18h",
    appointments: [],
    now: new Date("2026-12-16T09:00:00.000Z"),
    complete: scriptedComplete,
  });
  assert.equal(replied.shouldBook.time, "18:00");
  assert.doesNotMatch(replied.conversation.messages.at(-1).text, /confirmé/i);
  const db = database();
  const saved = await handler.bookSeyaAppointment(
    db,
    center.id,
    { leadId: "lead-1" },
    replied.conversation,
    replied.shouldBook,
    center.settings.seya,
    null,
  );
  assert.equal(saved.saved, true);
  assert.equal(saved.leadStatus, "RDV pris");
  const confirmation = confirmedAppointmentReply({
    slot: replied.shouldBook,
    centerName: center.name,
    centerAddress: "12 rue des Fleurs",
    brief: "",
  });
  assert.match(confirmation, /18h00|18:00/);
  const missed = database({ crmFail: true });
  const held = await handler.bookSeyaAppointment(
    missed,
    center.id,
    { leadId: "lead-1" },
    replied.conversation,
    replied.shouldBook,
    center.settings.seya,
    null,
  );
  assert.equal(held.saved, true);
  assert.equal(held.crmPending, true);
  assert.equal(held.leadStatus, null);
});
