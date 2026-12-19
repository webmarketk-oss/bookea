const assert = require("node:assert/strict");
const test = require("node:test");
const { readDashboard } = require("./webk");

function thenable(result) {
  const query = {
    select() {
      return query;
    },
    order() {
      return query;
    },
    eq() {
      return query;
    },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return query;
}

function mockSupabase({ axesFail = false, countsFailOnce = false } = {}) {
  let countsCalls = 0;
  return {
    from(table) {
      if (table === "centers") {
        return thenable({
          data: [{ id: "c1", name: "Centre Test", city: "Vichy", admin: { isActive: true } }],
          error: null,
        });
      }
      if (table === "webk_pilotage_thresholds") {
        return thenable({ data: [], error: null });
      }
      if (table === "webk_pilotage_actions") {
        return thenable({ data: [], error: null });
      }
      if (table === "campaigns") {
        return thenable({ data: [], error: null });
      }
      return thenable({ data: [], error: { message: `unexpected ${table}` } });
    },
    async rpc(name) {
      if (name === "webk_pilotage_counts") {
        countsCalls += 1;
        if (countsFailOnce && countsCalls === 1) {
          return { data: null, error: { message: "timeout" } };
        }
        return {
          data: [
            {
              center_id: "c1",
              leads_48h: 2,
              leads_7d: 4,
              leads_prev_7d: 1,
              leads_month: 6,
              leads_prev_month: 3,
            },
          ],
          error: null,
        };
      }
      if (name === "webk_pilotage_rdv_counts") {
        return {
          data: [
            {
              center_id: "c1",
              rdv_48h: 1,
              rdv_7d: 2,
              rdv_prev_7d: 1,
              rdv_month: 3,
              rdv_prev_month: 1,
            },
          ],
          error: null,
        };
      }
      if (name === "webk_pilotage_lead_axes" || name === "webk_pilotage_rdv_axes") {
        if (axesFail) {
          return { data: null, error: { message: "canceling statement due to statement timeout" } };
        }
        return { data: [], error: null };
      }
      return { data: null, error: { message: `unexpected ${name}` } };
    },
  };
}

test("le classement Pilotage reste disponible si les axes expirent", async () => {
  const dashboard = await readDashboard(mockSupabase({ axesFail: true }));
  assert.equal(dashboard.ok, true);
  assert.equal(dashboard.axesReady, false);
  assert.equal(dashboard.centers.length, 1);
  assert.equal(dashboard.centers[0].leads7d, 4);
  assert.equal(dashboard.centers[0].rdv7d, 2);
});

test("un timeout ponctuel des totaux est relancé une fois", async () => {
  const dashboard = await readDashboard(mockSupabase({ countsFailOnce: true }));
  assert.equal(dashboard.centers[0].leads48h, 2);
  assert.equal(dashboard.axesReady, true);
});
