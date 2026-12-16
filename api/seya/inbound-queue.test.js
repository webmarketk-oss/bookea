const assert = require("node:assert/strict");
const test = require("node:test");
const { acceptInboundBatch, drainLane } = require("./inbound-queue");

function memoryQueue(seed = []) {
  const rows = seed.map((row) => ({ ...row }));
  let nextId = rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1;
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
        in(key, value) {
          state.filters.push(["in", key, value]);
          return api;
        },
        lte(key, value) {
          state.filters.push(["lte", key, value]);
          return api;
        },
        order() {
          return api;
        },
        limit() {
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
          if (op === "in") return value.includes(row[key]);
          return String(row[key] ?? "") <= String(value);
        });
      }
      function run() {
        if (state.action === "insert") {
          if (rows.some((row) => row.message_id === state.patch.message_id)) {
            return { data: null, error: { code: "23505", message: "duplicate key" } };
          }
          const row = { id: nextId, claimed_until: null, ...state.patch };
          nextId += 1;
          rows.push(row);
          return { data: [{ id: row.id, lane: row.lane }], error: null };
        }
        if (state.action === "update") {
          const hit = rows.filter(match);
          for (const row of hit) Object.assign(row, state.patch);
          return { data: hit.map((row) => ({ id: row.id })), error: null };
        }
        return { data: rows.filter(match).map((row) => ({ ...row })), error: null };
      }
      return api;
    },
  };
}

test("deux messages du même numéro partent dans l'ordre, une seule fois", async () => {
  const db = memoryQueue();
  const seen = [];
  const accepted = await acceptInboundBatch(
    db,
    [
      { phone: "+33611111111", text: "ensuite", messageId: "wamid.2", timestamp: 200 },
      { phone: "0611111111", text: "d'abord", messageId: "wamid.1", timestamp: 100 },
    ],
    async (message) => {
      seen.push(message.text);
      return { ok: true };
    },
  );
  assert.equal(accepted.mode, "queued");
  await accepted.work();
  assert.deepEqual(seen, ["d'abord", "ensuite"]);
  const replay = await acceptInboundBatch(
    db,
    [{ phone: "0611111111", text: "d'abord", messageId: "wamid.1", timestamp: 100 }],
    async () => {
      seen.push("doublon");
      return { ok: true };
    },
  );
  await replay.work();
  assert.deepEqual(seen, ["d'abord", "ensuite"]);
  assert.equal(db.rows.every((row) => row.status !== "done" || Object.keys(row.payload || {}).length === 0), true);
});

test("un message déjà en cours bloque le suivant du même numéro", async () => {
  const db = memoryQueue([
    {
      id: 1,
      message_id: "wamid.old",
      lane: "611111111",
      position: "2026-12-16T10:00:00.000Z",
      payload: { text: "ancien", phone: "0611111111" },
      status: "processing",
      attempts: 1,
      claimed_until: new Date(Date.now() + 60_000).toISOString(),
      available_at: "2026-12-16T10:00:00.000Z",
    },
    {
      id: 2,
      message_id: "wamid.new",
      lane: "611111111",
      position: "2026-12-16T10:00:02.000Z",
      payload: { text: "nouveau", phone: "0611111111" },
      status: "pending",
      attempts: 0,
      claimed_until: null,
      available_at: "2026-12-16T10:00:02.000Z",
    },
  ]);
  const seen = [];
  const result = await drainLane(db, "611111111", async (message) => {
    seen.push(message.text);
  });
  assert.equal(result.blocked, true);
  assert.deepEqual(seen, []);
});

test("sans la table, le message est traité tout de suite", async () => {
  const db = {
    from() {
      const api = {
        insert() {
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
  const seen = [];
  const accepted = await acceptInboundBatch(db, [{ phone: "0611111111", text: "bonjour", messageId: "wamid.9" }], async (message) => {
    seen.push(message.text);
    return { ok: true };
  });
  assert.equal(accepted.mode, "inline");
  assert.deepEqual(seen, ["bonjour"]);
});