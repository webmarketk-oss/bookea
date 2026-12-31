const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { bookingMayConfirm, guardBooking } = require("./slot-claim");

function claimsClient(mode) {
  const claims = new Set();
  return {
    claims,
    from(table) {
      assert.equal(table, "seya_slot_claims");
      const state = {};
      const chain = {
        insert(row) {
          state.row = row;
          return chain;
        },
        delete() {
          state.remove = true;
          return chain;
        },
        eq(column, value) {
          state[column] = value;
          return chain;
        },
        then(resolve, reject) {
          let error = null;
          if (state.remove) {
            claims.delete(`${state.center_id}|${state.room_key}|${state.appointment_date}|${state.starts_at}`);
          } else if (mode === "missing") {
            error = { code: "PGRST205", message: "could not find the table" };
          } else {
            const key = `${state.row.center_id}|${state.row.room_key}|${state.row.appointment_date}|${state.row.starts_at}`;
            if (claims.has(key)) {
              error = { code: "23505", message: "duplicate key" };
            } else {
              claims.add(key);
            }
          }
          return Promise.resolve({ error }).then(resolve, reject);
        },
      };
      return chain;
    },
  };
}

const slot = {
  centerId: "center-a",
  roomKey: "room-1",
  date: "2026-06-12",
  start: "10:00",
};

describe("réservation de créneau", () => {
  it("ne confirme pas sans insert réussi", async () => {
    assert.equal(bookingMayConfirm(true), true);
    assert.equal(bookingMayConfirm(undefined), false);
    const client = claimsClient("ready");
    await assert.rejects(
      guardBooking(client, true, slot, async () => false),
      /slot_not_saved/,
    );
  });

  it("refuse le deuxième insert simultané et n'appelle pas la réservation", async () => {
    const client = claimsClient("ready");
    let finish = () => {};
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const first = guardBooking(client, true, slot, () => pending.then(() => true));
    await new Promise((resolve) => setImmediate(resolve));
    let secondCalled = false;
    await assert.rejects(
      guardBooking(client, true, slot, async () => {
        secondCalled = true;
        return true;
      }),
      /slot_taken/,
    );
    assert.equal(secondCalled, false);
    finish();
    assert.equal((await first).saved, true);
  });

  it("laisse passer la réservation si la table de verrou n'existe pas", async () => {
    const client = claimsClient("missing");
    let inserted = false;
    const result = await guardBooking(client, true, slot, async () => {
      inserted = true;
      return true;
    });
    assert.equal(inserted, true);
    assert.equal(result.saved, true);
  });

  it("reprend un verrou expiré sans ouvrir un second rendez-vous", async () => {
    const claims = new Map();
    const keyOf = (row) => `${row.center_id}|${row.room_key}|${row.appointment_date}|${row.starts_at}`;
    const client = {
      from() {
        const state = { filters: [] };
        const chain = {
          insert(row) {
            state.row = row;
            state.action = "insert";
            return chain;
          },
          update(row) {
            state.patch = row;
            state.action = "update";
            return chain;
          },
          delete() {
            state.action = "delete";
            return chain;
          },
          select() {
            return chain;
          },
          eq(column, value) {
            state.filters.push([column, value]);
            return chain;
          },
          lte() {
            return chain;
          },
          maybeSingle() {
            const key = state.filters.map((item) => item[1]).join("|");
            return Promise.resolve({ data: claims.get(key) || null, error: null });
          },
          then(resolve, reject) {
            const key = state.row ? keyOf(state.row) : state.filters.map((item) => item[1]).join("|");
            if (state.action === "insert") {
              if (claims.has(key)) {
                return Promise.resolve({ error: { code: "23505", message: "duplicate key" } }).then(resolve, reject);
              }
              claims.set(key, state.row);
              return Promise.resolve({ error: null }).then(resolve, reject);
            }
            if (state.action === "update") {
              const current = claims.get(key);
              if (!current) {
                return Promise.resolve({ data: [], error: null }).then(resolve, reject);
              }
              Object.assign(current, state.patch);
              return Promise.resolve({ data: [{ center_id: current.center_id }], error: null }).then(resolve, reject);
            }
            if (state.action === "delete") {
              claims.delete(key);
            }
            return Promise.resolve({ error: null }).then(resolve, reject);
          },
        };
        return chain;
      },
    };
    const { reserveSlot } = require("./slot-claim");
    const first = await reserveSlot(client, slot);
    assert.equal(first.claimed, true);
    const held = await reserveSlot(client, slot);
    assert.equal(held.taken, true);
    const [only] = claims.values();
    only.claimed_until = new Date(Date.now() - 1000).toISOString();
    const resumed = await reserveSlot(client, slot);
    assert.equal(resumed.claimed, true);
    assert.equal(claims.size, 1);
  });

  it("ne prend pas de verrou quand l'interrupteur est éteint", async () => {
    const client = claimsClient("ready");
    const result = await guardBooking(client, false, slot, async () => true);
    assert.equal(result.saved, true);
    assert.equal(client.claims.size, 0);
  });

  it("verrouille aussi la praticienne, sans bloquer une autre cabine libre", async () => {
    const client = claimsClient("ready");
    let finish = () => {};
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const first = guardBooking(client, true, { ...slot, practitionerKey: "lea" }, () => pending.then(() => true));
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(
      guardBooking(client, true, { ...slot, roomKey: "room-2", practitionerKey: "lea" }, async () => true),
      (error) => error?.code === "slot_taken" && error?.takenKey === "practitioner:lea",
    );
    const otherCabin = await guardBooking(
      client,
      true,
      { ...slot, roomKey: "room-2", practitionerKey: "ines" },
      async () => true,
    );
    assert.equal(otherCabin.saved, true);
    finish();
    assert.equal((await first).saved, true);
  });
});
