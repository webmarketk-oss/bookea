const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { DUE_CAMPAIGN_MATCH, dueCampaignJobs, selectDueCampaignCenters } = require("./due-campaigns");

test("le cron SMS ne demande que les centres avec une campagne en attente", async () => {
  const calls = [];
  const supabase = {
    from(table) {
      const api = {
        select(columns) {
          calls.push(["select", table, columns]);
          return api;
        },
        contains(column, value) {
          calls.push(["contains", column, value]);
          return api;
        },
        then(resolve) {
          resolve({ data: [], error: null });
        },
      };
      return api;
    },
  };
  const result = await selectDueCampaignCenters(supabase);
  assert.deepEqual(result.data, []);
  assert.deepEqual(calls[0], ["select", "centers", "id,name,sms:settings->sms"]);
  assert.deepEqual(calls[1], ["contains", "settings", DUE_CAMPAIGN_MATCH]);
  const now = Date.parse("2026-12-16T10:00:00Z");
  const due = dueCampaignJobs(
    [
      { kind: "campaign", status: "pending", sendAt: "2026-12-16T09:00:00Z" },
      { kind: "campaign", status: "pending", sendAt: "2026-12-16T18:00:00Z" },
      { kind: "reminder_24h", status: "pending", sendAt: "2026-12-16T09:00:00Z" },
    ],
    now,
  );
  assert.equal(due.length, 1);
  assert.equal(due[0].sendAt, "2026-12-16T09:00:00Z");
});

test("la cloche ne déclenche plus la vérification Brevo", () => {
  const bell = fs.readFileSync(
    path.join(__dirname, "../../components/layout/notifications-bell.tsx"),
    "utf8",
  );
  assert.equal(bell.includes("/api/sms/inbound"), false);
  assert.equal(bell.includes("loadCenterNotifications"), true);
});

test("un simple GET du webhook SMS n'appelle pas Brevo", async () => {
  const handler = require("./inbound");
  let calls = 0;
  const previous = global.fetch;
  global.fetch = async () => {
    calls += 1;
    return { ok: true, json: async () => [] };
  };
  const res = {
    statusCode: 0,
    body: null,
    setHeader() {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  await handler({ method: "GET", query: {}, headers: {} }, res);
  global.fetch = previous;
  assert.equal(calls, 0);
  assert.equal(res.body.webhook.checked, false);
});