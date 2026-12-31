const assert = require("node:assert/strict");
const test = require("node:test");
const { protectAppointmentWrite } = require("../appointments/booking-guard");

function memoryDb(seed = []) {
  const appointments = seed.map((row) => ({ ...row }));
  const claims = new Map();
  let seq = appointments.length;
  const claimKey = (row) => `${row.center_id}|${row.room_key}|${row.appointment_date}|${row.starts_at}`;

  function query(table) {
    const state = { table, action: "select", patch: null, filters: {} };
    const api = {
      select() {
        return api;
      },
      insert(value) {
        state.action = "insert";
        state.patch = value;
        return api;
      },
      update(value) {
        state.action = "update";
        state.patch = value;
        return api;
      },
      delete() {
        state.action = "delete";
        return api;
      },
      eq(column, value) {
        state.filters[column] = value;
        return api;
      },
      maybeSingle() {
        return Promise.resolve(answer(true));
      },
      single() {
        return Promise.resolve(answer(true));
      },
      then(resolve, reject) {
        Promise.resolve(answer(false)).then(resolve, reject);
      },
    };

    function answer(single) {
      if (table === "seya_slot_claims") {
        if (state.action === "insert") {
          const key = claimKey(state.patch);
          if (claims.has(key)) {
            return { data: null, error: { code: "23505", message: "duplicate key" } };
          }
          claims.set(key, { ...state.patch });
          return { data: state.patch, error: null };
        }
        if (state.action === "delete") {
          claims.delete(claimKey({
            center_id: state.filters.center_id,
            room_key: state.filters.room_key,
            appointment_date: state.filters.appointment_date,
            starts_at: state.filters.starts_at,
          }));
          return { data: [], error: null };
        }
        const key = claimKey({
          center_id: state.filters.center_id,
          room_key: state.filters.room_key,
          appointment_date: state.filters.appointment_date,
          starts_at: state.filters.starts_at,
        });
        return { data: claims.get(key) || null, error: null };
      }
      if (table === "appointments" && state.action === "select") {
        const rows = appointments.filter((row) => {
          if (state.filters.center_id && row.center_id !== state.filters.center_id) {
            return false;
          }
          if (state.filters.appointment_date && row.appointment_date !== state.filters.appointment_date) {
            return false;
          }
          if (state.filters.id && row.id !== state.filters.id) {
            return false;
          }
          return true;
        });
        return { data: single ? rows[0] || null : rows, error: null };
      }
      if (table === "appointments" && state.action === "insert") {
        seq += 1;
        const row = {
          id: `appt-${seq}`,
          created_at: `2026-12-17T09:00:0${seq}.000Z`,
          ...state.patch,
        };
        appointments.push(row);
        return { data: row, error: null };
      }
      if (table === "appointments" && state.action === "delete") {
        const index = appointments.findIndex((row) => row.id === state.filters.id);
        if (index >= 0) {
          appointments.splice(index, 1);
        }
        return { data: [], error: null };
      }
      return { data: single ? null : [], error: null };
    }

    return api;
  }

  return { appointments, from: query };
}

function writeBooking(db, candidate) {
  return protectAppointmentWrite({
    supabase: db,
    centerId: "centre-lock",
    candidate,
    write: async () => {
      const inserted = await db
        .from("appointments")
        .insert({
          center_id: "centre-lock",
          appointment_date: candidate.date,
          starts_at: candidate.time,
          duration_minutes: candidate.duration,
          room_id: candidate.cabinId,
          practitioner_id: candidate.practitionerId,
          status: "confirmed",
          origin: candidate.origin,
        })
        .select("id")
        .single();
      return inserted.data;
    },
    rollback: async (saved) => {
      await db.from("appointments").delete().eq("id", saved.id).eq("center_id", "centre-lock");
    },
  });
}

const SLOT = {
  date: "2026-12-17",
  time: "10:00",
  duration: 90,
};

test("deux canaux simultanés ne prennent pas la même cabine", async () => {
  const db = memoryDb();
  const results = await Promise.allSettled([
    writeBooking(db, { ...SLOT, cabinId: "b1", practitionerId: "lily", origin: "public_bookea" }),
    writeBooking(db, { ...SLOT, cabinId: "b1", practitionerId: "ingrid", origin: "manual" }),
  ]);
  const saved = results.filter((item) => item.status === "fulfilled");
  const refused = results.filter((item) => item.status === "rejected");
  assert.equal(saved.length, 1);
  assert.equal(refused.length, 1);
  assert.equal(db.appointments.length, 1);
});

test("deux canaux simultanés ne prennent pas la même praticienne", async () => {
  const db = memoryDb();
  const results = await Promise.allSettled([
    writeBooking(db, { ...SLOT, cabinId: "b1", practitionerId: "lily", origin: "seya" }),
    writeBooking(db, { ...SLOT, cabinId: "b2", practitionerId: "lily", origin: "public_bookea" }),
  ]);
  const saved = results.filter((item) => item.status === "fulfilled");
  assert.equal(saved.length, 1);
  assert.equal(db.appointments.length, 1);
});

test("deux cabines et deux praticiennes restent réservables en même temps", async () => {
  const db = memoryDb();
  const [first, second] = await Promise.all([
    writeBooking(db, { ...SLOT, cabinId: "b1", practitionerId: "lily", origin: "manual" }),
    writeBooking(db, { ...SLOT, cabinId: "b2", practitionerId: "ingrid", origin: "public_bookea" }),
  ]);
  assert.equal(Boolean(first?.id), true);
  assert.equal(Boolean(second?.id), true);
  assert.equal(db.appointments.length, 2);
});

test("une réservation manuelle déjà posée bloque Seya et le public sur la même cabine", async () => {
  const db = memoryDb([
    {
      id: "manual-1",
      center_id: "centre-lock",
      appointment_date: SLOT.date,
      starts_at: "10:00",
      duration_minutes: 90,
      room_id: "b1",
      practitioner_id: "lily",
      status: "confirmed",
      origin: "manual",
    },
  ]);
  await assert.rejects(
    () => writeBooking(db, { ...SLOT, cabinId: "b1", practitionerId: "ingrid", origin: "public_bookea" }),
    /slot_taken/,
  );
  const other = await writeBooking(db, { ...SLOT, cabinId: "b2", practitionerId: "ingrid", origin: "seya" });
  assert.equal(Boolean(other?.id), true);
  assert.equal(db.appointments.length, 2);
});
