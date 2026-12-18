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
    assert.match(source, /welcome_due_at/);
    assert.match(source, /relance_due_at/);
    assert.match(source, /DUE_LIMIT/);
    assert.doesNotMatch(source, /limit\(\s*[0-9]{3,}/);
  });

  it("ne charge le texte que des échéances retenues", async () => {
    const selects = [];
    const supabase = {
      from() {
        return {
          select(columns) {
            selects.push(String(columns));
            const chain = {
              lte() {
                return chain;
              },
              or() {
                return chain;
              },
              order() {
                return chain;
              },
              in() {
                return chain;
              },
              limit() {
                return chain;
              },
              then(resolve) {
                const probe = !String(columns).includes("data");
                const rows = probe
                  ? [
                      { id: "a1", center_id: "a", welcome_due_at: "2020-01-01T00:00:00.000Z", claimed_until: null },
                      { id: "a2", center_id: "a", welcome_due_at: "2020-01-02T00:00:00.000Z", claimed_until: null },
                      { id: "b1", center_id: "b", welcome_due_at: "2020-01-03T00:00:00.000Z", claimed_until: null },
                    ]
                  : [
                      { id: "a1", center_id: "a", data: { phone: "1" } },
                      { id: "a2", center_id: "a", data: { phone: "1b" } },
                      { id: "b1", center_id: "b", data: { phone: "2" } },
                    ];
                return Promise.resolve({ data: rows, error: null }).then(resolve);
              },
            };
            return chain;
          },
        };
      },
    };
    const { loadDueRows } = require("./due-queue");
    const loaded = await loadDueRows(supabase, ["a", "b"], new Date("2026-06-10T08:00:00.000Z"), false);
    assert.equal(selects[0].includes("data"), false);
    assert.equal(selects.at(-1).includes("data"), true);
    assert.equal(loaded.missing, false);
    assert.deepEqual(
      loaded.rows.map((row) => row.id),
      ["a1", "b1", "a2"],
    );
    assert.equal(loaded.rows[0].data.phone, "1");
  });

  it("la fiche sans conversations reste éteinte et une fonction absente n'est plus redemandée", async () => {
    const { clearConversationSourceCache, loadCenterHead } = require("./conversation-source");
    clearConversationSourceCache();
    delete process.env.SEYA_CENTER_HEAD;
    const idle = { rpc() { throw new Error("ne doit pas être appelée"); } };
    assert.equal(await loadCenterHead(idle, "center"), null);
    process.env.SEYA_CENTER_HEAD = "1";
    let calls = 0;
    const missing = {
      rpc() {
        calls += 1;
        return Promise.resolve({
          data: null,
          error: { code: "PGRST202", message: "Could not find the function" },
        });
      },
    };
    clearConversationSourceCache();
    assert.equal(await loadCenterHead(missing, "center"), null);
    assert.equal(await loadCenterHead(missing, "center"), null);
    assert.equal(calls, 1);
    delete process.env.SEYA_CENTER_HEAD;
    clearConversationSourceCache();
  });

  it("répartition : un centre ne prend pas toute la minute s'il y en a d'autres", () => {
    const { shareDueRows } = require("./due-queue");
    const rows = [
      { id: "a1", center_id: "a" },
      { id: "a2", center_id: "a" },
      { id: "a3", center_id: "a" },
      { id: "b1", center_id: "b" },
    ];
    const shared = shareDueRows(rows, 3);
    assert.deepEqual(shared.map((row) => row.id), ["a1", "b1", "a2"]);
  });

  it("une page pleine hydrate 160 fils déjà listés, une page courte reste sous le plafond actuel", async () => {
    const { loadDueRows, DUE_LIMIT, BURST_LIMIT } = require("./due-queue");
    function supabaseFor(count) {
      const light = Array.from({ length: count }, (_, index) => ({
        id: `r${index}`,
        center_id: `c${index % 20}`,
        welcome_due_at: "2020-01-01T00:00:00.000Z",
        claimed_until: null,
      }));
      const hydrated = [];
      return {
        hydrated,
        from() {
          return {
            select(columns) {
              const full = String(columns).includes("data");
              const chain = {
                lte() {
                  return chain;
                },
                or() {
                  return chain;
                },
                order() {
                  return chain;
                },
                in(_column, ids) {
                  if (full) hydrated.push(...ids);
                  return chain;
                },
                limit() {
                  return chain;
                },
                then(resolve) {
                  const rows = full
                    ? hydrated.map((id) => ({ id, center_id: "c0", data: { phone: "x" } }))
                    : light;
                  return Promise.resolve({ data: rows, error: null }).then(resolve);
                },
              };
              return chain;
            },
          };
        },
      };
    }
    const centers = Array.from({ length: 20 }, (_, index) => `c${index}`);
    const now = new Date("2026-06-10T08:00:00.000Z");
    const quiet = supabaseFor(80);
    const quietLoaded = await loadDueRows(quiet, centers, now, false);
    assert.equal(quietLoaded.rows.length, 80);
    assert.equal(quietLoaded.rows.length <= DUE_LIMIT, true);

    const busy = supabaseFor(400);
    const busyLoaded = await loadDueRows(busy, centers, now, false);
    assert.equal(busyLoaded.rows.length, BURST_LIMIT);
    assert.equal(busy.hydrated.length, BURST_LIMIT);
    assert.equal(busyLoaded.rows.every((row) => row.data.phone === "x"), true);
  });

  it("une file courte reste au rythme actuel et une file pleine accélère sans nouvelle lecture", () => {
    const { dueTake, DUE_LIMIT, DUE_CANDIDATES, BURST_LIMIT } = require("./due-queue");
    assert.equal(dueTake(65), DUE_LIMIT);
    assert.equal(dueTake(100), DUE_LIMIT);
    assert.equal(dueTake(DUE_CANDIDATES), BURST_LIMIT);
    assert.equal(BURST_LIMIT > DUE_LIMIT, true);
    assert.equal(BURST_LIMIT <= DUE_CANDIDATES, true);
  });
});

const DAY = "2026-06-10T08:00:00.000Z";
