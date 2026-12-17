const assert = require("node:assert/strict");
const fs = require("node:fs");
const { describe, it } = require("node:test");
const {
  anomalyOf,
  centerIndexReady,
  claimRow,
  columnsReady,
  indexCenterBatch,
  preparePilotCenters,
  recordJobMetric,
  splitCentersByIndex,
  releaseClaims,
  resetMetricsBackoff,
} = require("./due-queue");

function builder(answer) {
  const state = { filters: [] };
  const chain = {
    select() {
      return chain;
    },
    eq(column, value) {
      state.filters.push(["eq", column, value]);
      return chain;
    },
    is(column, value) {
      state.filters.push(["is", column, value]);
      return chain;
    },
    limit() {
      return chain;
    },
    update(patch) {
      state.patch = patch;
      return chain;
    },
    or() {
      return chain;
    },
    then(resolve, reject) {
      return Promise.resolve(answer(state)).then(resolve, reject);
    },
  };
  return chain;
}

describe("file d'échéance", () => {
  it("reste sur l'ancien cron si les colonnes n'existent pas", async () => {
    const supabase = {
      from() {
        return builder(() => ({
          error: { code: "PGRST204", message: "could not find the column" },
          count: null,
        }));
      },
    };
    assert.equal(await columnsReady(supabase), false);
    assert.equal(await centerIndexReady(supabase, "center-a"), false);
    const prepared = await preparePilotCenters(supabase, [{ id: "center-a" }]);
    assert.equal(prepared.columns, false);
    assert.deepEqual(prepared.ready, []);
  });

  it("n'indexe pas une ligne d'un autre centre et n'écrit pas le message", async () => {
    const writes = [];
    const supabase = {
      from() {
        return builder((state) => {
          if (!state.patch) {
            return {
              data: [
                { id: "mine", center_id: "center-a", data: { status: "Qualifié", messages: [] } },
                { id: "other", center_id: "center-b", data: { status: "Qualifié", messages: [{ text: "secret" }] } },
              ],
              error: null,
            };
          }
          writes.push({ patch: state.patch, filters: state.filters });
          return { error: null };
        });
      },
    };
    const ok = await indexCenterBatch(supabase, { id: "center-a", name: "Centre A" }, new Date(DAY));
    assert.equal(ok, true);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].filters, [
      ["eq", "id", "mine"],
      ["eq", "center_id", "center-a"],
    ]);
    assert.equal("data" in writes[0].patch, false);
    assert.ok(writes[0].patch.schedule_checked_at);
  });

  it("une deuxième prise du même fil échoue, et un autre centre n'est pas touché", async () => {
    const row = {
      id: "thread-1",
      center_id: "center-a",
      claimed_until: null,
    };
    const now = new Date("2026-06-10T08:00:00.000Z");
    const supabase = {
      from() {
        return builder((state) => {
          const id = state.filters.find((item) => item[1] === "id")?.[2];
          const centerId = state.filters.find((item) => item[1] === "center_id")?.[2];
          if (id !== row.id || centerId !== row.center_id) {
            return { data: [], error: null };
          }
          const claimed = Date.parse(row.claimed_until || "");
          if (Number.isFinite(claimed) && claimed > now.getTime()) {
            return { data: [], error: null };
          }
          row.claimed_until = state.patch.claimed_until;
          return { data: [{ id: row.id }], error: null };
        });
      },
    };
    assert.equal(await claimRow(supabase, { id: "thread-1", center_id: "center-a" }, now), true);
    assert.equal(await claimRow(supabase, { id: "thread-1", center_id: "center-a" }, now), false);
    assert.equal(await claimRow(supabase, { id: "thread-1", center_id: "center-b" }, now), false);
    assert.equal(row.center_id, "center-a");
    await releaseClaims(supabase, [{ id: "thread-1", center_id: "center-b" }]);
    assert.notEqual(row.claimed_until, null);
  });
});

describe("alerte de suivi", () => {
  it("écrit une alerte seulement quand un envoi échoue", async () => {
    resetMetricsBackoff();
    const inserts = [];
    const supabase = {
      from() {
        return {
          insert(row) {
            inserts.push(row);
            return Promise.resolve({ error: null });
          },
        };
      },
    };
    await recordJobMetric(supabase, { job: "seya_relance", path: "legacy", failed: 0, note: "ok" });
    await recordJobMetric(supabase, {
      job: "seya_relance",
      path: "legacy",
      failed: 1,
      note: "errors=1",
    });
    assert.deepEqual(inserts.map((row) => row.path), ["legacy", "legacy", "alert"]);
    assert.equal(anomalyOf({ failed: 0, note: "ok" }), "");
    assert.match(inserts[2].note, /^failed /);
  });

  it("laisse les échéances aux centres déjà datés et garde les autres sur l'ancien parcours", async () => {
    const supabase = {
      from() {
        return builder(() => ({
          data: [{ center_id: "pending" }, { center_id: "pending" }],
          error: null,
        }));
      },
    };
    const split = await splitCentersByIndex(supabase, [
      { id: "pending" },
      { id: "ready" },
    ]);
    assert.equal(split.columns, true);
    assert.equal(split.saturated, false);
    assert.deepEqual(split.ready.map((center) => center.id), ["ready"]);
    assert.deepEqual(split.pending.map((center) => center.id), ["pending"]);
  });

  it("prend les échéances les plus anciennes et laisse passer les suivantes", () => {
    const source = fs.readFileSync(require.resolve("./due-queue.js"), "utf8");
    assert.match(source, /claimed_until\.is\.null,claimed_until\.lt/);
    assert.match(source, /order\(fullPass \? "relance_due_at" : "welcome_due_at"/);
    assert.match(source, /limit\(DUE_LIMIT\)/);
  });
});

const DAY = "2026-06-10T08:00:00.000Z";
