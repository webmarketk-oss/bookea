const assert = require("node:assert/strict");
const test = require("node:test");
const { bookSeyaAppointment } = require("./whatsapp");

function query(result) {
  const builder = {
    select() {
      return builder;
    },
    eq() {
      return builder;
    },
    gte() {
      return builder;
    },
    in() {
      return builder;
    },
    order() {
      return builder;
    },
    limit() {
      return builder;
    },
    update(payload) {
      builder.payload = payload;
      builder.op = "update";
      return builder;
    },
    insert(payload) {
      builder.payload = payload;
      builder.op = "insert";
      return builder;
    },
    maybeSingle() {
      return Promise.resolve(result(builder));
    },
    then(resolve, reject) {
      return Promise.resolve(result(builder)).then(resolve, reject);
    },
  };
  return builder;
}

function client({ failCrm }) {
  const state = { appointmentWrites: 0, leadWrites: 0 };
  const supabase = {
    state,
    from(table) {
      return query((builder) => {
        if (table === "appointments" && builder.op === "insert") {
          state.appointmentWrites += 1;
          return { error: null };
        }
        if (table === "appointments" && builder.op === "update") {
          state.appointmentWrites += 1;
          return { data: { id: "rdv-1", starts_at: "10:00", appointment_date: "2026-12-20" }, error: null };
        }
        if (table === "appointments") {
          return {
            data: [
              {
                id: "rdv-1",
                lead_id: "lead-1",
                client_id: null,
                starts_at: "10:00",
                duration_minutes: 30,
                status: "scheduled",
                appointment_date: "2026-12-20",
                notes: "RDV Seya",
                room_id: null,
              },
            ],
            error: null,
          };
        }
        if (table === "leads" && builder.op === "update") {
          state.leadWrites += 1;
          if (failCrm) {
            return { data: [], error: { message: "crm" } };
          }
          return { data: [{ id: "lead-1" }], error: null };
        }
        if (table === "leads") {
          return { data: [{ id: "lead-1", client_id: null, status: "Nouveau" }], error: null };
        }
        if (table === "lead_events") {
          return { error: null };
        }
        return { data: [], error: null };
      });
    },
  };
  return supabase;
}

const slot = { date: "2026-12-20", time: "10:00", label: "samedi 10:00", duration: 30 };
const conversation = {
  leadId: "lead-1",
  phone: "0612345678",
  bookedSlot: slot,
  qualification: { need: "soin" },
};

test("un rendez-vous déjà enregistré ne crée pas une deuxième ligne", async () => {
  const supabase = client({ failCrm: true });
  const booking = await bookSeyaAppointment(
    supabase,
    "center-1",
    { leadId: "lead-1", treatment: "soin" },
    conversation,
    slot,
    {},
    slot,
  );
  assert.equal(booking.already, true);
  assert.equal(booking.saved, true);
  assert.equal(booking.crmPending, true);
  assert.equal(supabase.state.appointmentWrites, 0);
  assert.equal(supabase.state.leadWrites, 1);
});

test("la reprise met le CRM à jour sans réécrire le rendez-vous", async () => {
  const supabase = client({ failCrm: false });
  const booking = await bookSeyaAppointment(
    supabase,
    "center-1",
    { leadId: "lead-1", treatment: "soin" },
    conversation,
    slot,
    {},
    slot,
  );
  assert.equal(booking.already, true);
  assert.equal(booking.crmPending, false);
  assert.equal(booking.leadStatus, "RDV pris");
  assert.equal(supabase.state.appointmentWrites, 0);
  assert.equal(supabase.state.leadWrites, 1);
});
