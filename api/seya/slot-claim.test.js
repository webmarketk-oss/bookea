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

  it("ne prend pas de verrou quand l'interrupteur est éteint", async () => {
    const client = claimsClient("ready");
    const result = await guardBooking(client, false, slot, async () => true);
    assert.equal(result.saved, true);
    assert.equal(client.claims.size, 0);
  });
});
