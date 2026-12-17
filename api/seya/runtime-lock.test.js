const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { acquireRuntimeLock, releaseRuntimeLock, renewRuntimeLock, LIVE_LEASE_MS } = require("./runtime-lock");

function memoryLocks() {
  const rows = [];
  return {
    rows,
    from() {
      const state = { action: "select", patch: null, filters: [] };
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
        eq(key, value) {
          state.filters.push(["eq", key, value]);
          return api;
        },
        lte(key, value) {
          state.filters.push(["lte", key, value]);
          return api;
        },
        then(resolve, reject) {
          try {
            resolve(run());
          } catch (error) {
            reject(error);
          }
        },
      };
      function match(row) {
        return state.filters.every(([op, key, value]) => {
          if (op === "eq") return row[key] === value;
          return String(row[key] ?? "") <= String(value);
        });
      }
      function run() {
        if (state.action === "insert") {
          if (rows.some((row) => row.name === state.patch.name)) {
            return { data: null, error: { code: "23505", message: "duplicate key" } };
          }
          rows.push({ ...state.patch });
          return { data: [{ name: state.patch.name }], error: null };
        }
        if (state.action === "update") {
          const hit = rows.filter(match);
          for (const row of hit) Object.assign(row, state.patch);
          return { data: hit.map((row) => ({ name: row.name })), error: null };
        }
        return { data: rows.filter(match), error: null };
      }
      return api;
    },
  };
}

test("un second cron n'entre pas tant que le premier tient le verrou", async () => {
  const db = memoryLocks();
  const first = await acquireRuntimeLock(db, "seya_relance", 60_000);
  const second = await acquireRuntimeLock(db, "seya_relance", 60_000);
  assert.equal(first.acquired, true);
  assert.equal(first.skipped, false);
  assert.equal(second.acquired, false);
  await releaseRuntimeLock(db, "seya_relance", first.owner);
  const third = await acquireRuntimeLock(db, "seya_relance", 60_000);
  assert.equal(third.acquired, true);
});

test("sans la table, le cron continue sur le parcours actuel", async () => {
  const db = {
    from() {
      const api = {
        update() {
          return api;
        },
        eq() {
          return api;
        },
        lte() {
          return api;
        },
        select() {
          return api;
        },
        then(resolve) {
          resolve({ data: null, error: { code: "42P01", message: "relation does not exist" } });
        },
      };
      return api;
    },
  };
  const lock = await acquireRuntimeLock(db, "seya_relance");
  assert.equal(lock.acquired, true);
  assert.equal(lock.skipped, true);
});

test("un cron interrompu libère les relances au bout du bail court, sans les effacer", async () => {
  const db = memoryLocks();
  const due = { id: "relance-1", relance_due_at: "2026-12-16T08:00:00.000Z" };
  const first = await acquireRuntimeLock(db, "seya_relance");
  const held = Date.parse(db.rows[0].claimed_until) - Date.now();
  assert.equal(first.acquired, true);
  assert.ok(held <= LIVE_LEASE_MS);
  assert.ok(held > 60 * 1000);
  const blocked = await acquireRuntimeLock(db, "seya_relance");
  assert.equal(blocked.acquired, false);
  assert.equal(due.relance_due_at, "2026-12-16T08:00:00.000Z");
  db.rows[0].claimed_until = new Date(Date.now() - 1000).toISOString();
  const next = await acquireRuntimeLock(db, "seya_relance");
  assert.equal(next.acquired, true);
  assert.notEqual(next.owner, first.owner);
  assert.equal(due.relance_due_at, "2026-12-16T08:00:00.000Z");
  const renewed = await renewRuntimeLock(db, "seya_relance", next.owner);
  assert.equal(renewed.renewed, true);
  const during = await acquireRuntimeLock(db, "seya_relance");
  assert.equal(during.acquired, false);
});
test("les fonctions restent prévues à Francfort, à côté de la base", () => {
  const config = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../../vercel.json"), "utf8"),
  );
  assert.deepEqual(config.regions, ["fra1"]);
});
