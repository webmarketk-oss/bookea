const assert = require("node:assert/strict");
const test = require("node:test");
const handler = require("./whatsapp");

const DATE = "2026-12-17";
const SLOT = { date: DATE, time: "10:00", label: "jeu. 17/12 à 10h00", duration: 90 };

function concurrentDb({ appointments = [], cabins = "Bilan 1, Bilan 2", practitioners = "Lily, Ingrid" } = {}) {
  const storedAppointments = appointments.map((row) => ({ ...row }));
  const claims = new Map();
  let seq = storedAppointments.length;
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
      lte() {
        return api;
      },
      maybeSingle() {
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
      if (table === "rooms") {
        return {
          data: [
            { id: "b1", name: "Bilan 1" },
            { id: "b2", name: "Bilan 2" },
          ],
          error: null,
        };
      }
      if (table === "practitioners") {
        return {
          data: [
            { id: "lily", first_name: "Lily", last_name: "" },
            { id: "ingrid", first_name: "Ingrid", last_name: "" },
          ],
          error: null,
        };
      }
      if (table === "services") {
        return { data: [{ id: "svc-1", name: "Bilan minceur", duration_minutes: 90 }], error: null };
      }
      if (table === "centers") {
        return {
          data: {
            id: "centre-concurrent",
            settings: {
              public: {
                services: [{
                  name: "Bilan minceur",
                  duration: 90,
                  cabins,
                  practitioners,
                  visible: true,
                }],
              },
              agenda: { team: { practitioners: [{ id: "lily", name: "Lily" }, { id: "ingrid", name: "Ingrid" }] } },
            },
          },
          error: null,
        };
      }
      if (table === "leads" && state.action === "select") {
        return { data: [{ id: state.filters.id || "lead-1", client_id: "client-1", status: "Qualifié" }], error: null };
      }
      if (table === "leads" && state.action === "update") {
        return { data: [{ id: "lead-1", status: "RDV pris" }], error: null };
      }
      if (table === "appointments" && state.action === "select") {
        const rows = storedAppointments.filter((row) => {
          if (state.filters.center_id && row.center_id && row.center_id !== state.filters.center_id) {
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
        storedAppointments.push(row);
        return { data: row, error: null };
      }
      if (table === "appointments" && state.action === "update") {
        const row = storedAppointments.find((item) => item.id === state.filters.id);
        if (row && state.patch) {
          Object.assign(row, state.patch);
        }
        return { data: row || null, error: null };
      }
      if (table === "appointments" && state.action === "delete") {
        const index = storedAppointments.findIndex((item) => item.id === state.filters.id);
        if (index >= 0) {
          storedAppointments.splice(index, 1);
        }
        return { data: [], error: null };
      }
      if (table === "lead_events") {
        return { data: [{ id: "event-1" }], error: null };
      }
      return { data: single ? null : [], error: null };
    }

    return api;
  }

  return {
    appointments: storedAppointments,
    from: query,
  };
}

function seyaSettings({ cabins = "Bilan 1, Bilan 2", practitioners = "Lily, Ingrid" } = {}) {
  return {
    seyaMission: "book",
    catalogServices: [{
      name: "Bilan minceur",
      duration: 90,
      cabins,
      practitioners,
      visible: true,
    }],
    agendaPlanning: {
      practitioners: [
        { id: "lily", name: "Lily" },
        { id: "ingrid", name: "Ingrid" },
      ],
    },
  };
}

async function book(db, leadId, slot = SLOT, settings = seyaSettings()) {
  return handler.bookSeyaAppointment(
    db,
    "centre-concurrent",
    { leadId },
    { leadId, qualification: { need: "Bilan minceur" }, treatment: "Bilan minceur" },
    slot,
    settings,
    null,
  );
}

test("deux réservations simultanées prennent deux cabines et deux praticiennes", async () => {
  const db = concurrentDb();
  const [first, second] = await Promise.all([
    book(db, "lead-1"),
    book(db, "lead-2"),
  ]);
  assert.equal(first.saved, true);
  assert.equal(second.saved, true);
  const rows = db.appointments.filter((row) => row.origin === "seya");
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map((row) => row.room_id)).size, 2);
  assert.equal(new Set(rows.map((row) => row.practitioner_id)).size, 2);
});

test("deux réservations simultanées ne partagent ni cabine ni praticienne", async () => {
  const db = concurrentDb({
    appointments: [{
      id: "manual-1",
      center_id: "centre-concurrent",
      appointment_date: DATE,
      starts_at: "10:00",
      duration_minutes: 90,
      status: "confirmed",
      room_id: "b1",
      practitioner_id: "lily",
      origin: "manual",
    }],
  });
  const saved = await book(db, "lead-2");
  assert.equal(saved.saved, true);
  const seyaRow = db.appointments.find((row) => row.origin === "seya");
  assert.equal(seyaRow.room_id, "b2");
  assert.equal(seyaRow.practitioner_id, "ingrid");
});

test("un chevauchement de 90 minutes refuse la même cabine même si l'heure de début diffère", async () => {
  const db = concurrentDb({
    appointments: [{
      id: "public-1",
      center_id: "centre-concurrent",
      appointment_date: DATE,
      starts_at: "10:00",
      duration_minutes: 90,
      status: "confirmed",
      room_id: "b1",
      practitioner_id: "lily",
      origin: "public_bookea",
    }, {
      id: "manual-2",
      center_id: "centre-concurrent",
      appointment_date: DATE,
      starts_at: "10:30",
      duration_minutes: 90,
      status: "confirmed",
      room_id: "b2",
      practitioner_id: "ingrid",
      origin: "manual",
    }],
  });
  await assert.rejects(
    () => book(db, "lead-3", { ...SLOT, time: "10:30" }),
    /slot_taken/,
  );
  assert.equal(db.appointments.filter((row) => row.origin === "seya").length, 0);
});

test("une seule cabine autorisée n'accepte qu'une réservation simultanée", async () => {
  const db = concurrentDb({ cabins: "Bilan 1", practitioners: "Lily" });
  const settings = seyaSettings({ cabins: "Bilan 1", practitioners: "Lily" });
  const results = await Promise.allSettled([
    book(db, "lead-1", SLOT, settings),
    book(db, "lead-2", SLOT, settings),
  ]);
  const saved = results.filter((item) => item.status === "fulfilled" && item.value?.saved === true);
  const refused = results.filter((item) => item.status === "rejected");
  assert.equal(saved.length, 1);
  assert.equal(refused.length, 1);
  assert.match(String(refused[0].reason?.message || refused[0].reason), /slot_taken/);
  assert.equal(db.appointments.filter((row) => row.origin === "seya").length, 1);
});

test("tant que le premier verrou est tenu, l'autre réservation prend la cabine et la praticienne libres", async () => {
  const db = concurrentDb();
  const originalFrom = db.from;
  let releaseFirst = () => {};
  const firstHold = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let inserts = 0;
  db.from = (table) => {
    const api = originalFrom(table);
    if (table !== "appointments") {
      return api;
    }
    const insert = api.insert.bind(api);
    api.insert = (value) => {
      inserts += 1;
      if (inserts === 1) {
        return {
          select() {
            return {
              maybeSingle: () => firstHold.then(() => insert(value).select("id").maybeSingle()),
            };
          },
        };
      }
      return insert(value);
    };
    return api;
  };
  const first = book(db, "lead-1");
  for (let i = 0; i < 40 && inserts === 0; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(inserts, 1);
  const second = book(db, "lead-2");
  const secondResult = await second;
  releaseFirst();
  const firstResult = await first;
  assert.equal(firstResult.saved, true);
  assert.equal(secondResult.saved, true);
  const rows = db.appointments.filter((row) => row.origin === "seya");
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map((row) => row.room_id)).size, 2);
  assert.equal(new Set(rows.map((row) => row.practitioner_id)).size, 2);
});

test("la protection simultanée reste active même si singleThread est éteint", async () => {
  const db = concurrentDb();
  const settings = { ...seyaSettings(), egress: { singleThread: false } };
  const first = handler.bookSeyaAppointment(
    db,
    "centre-concurrent",
    { leadId: "lead-1" },
    { leadId: "lead-1", qualification: { need: "Bilan minceur" }, treatment: "Bilan minceur" },
    SLOT,
    settings,
    null,
  );
  const second = handler.bookSeyaAppointment(
    db,
    "centre-concurrent",
    { leadId: "lead-2" },
    { leadId: "lead-2", qualification: { need: "Bilan minceur" }, treatment: "Bilan minceur" },
    SLOT,
    settings,
    null,
  );
  const results = await Promise.allSettled([first, second]);
  const saved = results.filter((item) => item.status === "fulfilled" && item.value?.saved === true);
  assert.equal(saved.length, 2);
  assert.equal(db.appointments.length, 2);
});
