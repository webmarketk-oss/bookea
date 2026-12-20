const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { commitCenterSmsSettings } = require("./brevo");

const root = path.join(__dirname, "../..");

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

test("le tableau de bord ne déclenche plus l'envoi SMS de tous les centres", () => {
  assert.equal(read("components/layout/dashboard-shell.tsx").includes("/api/sms/dispatch"), false);
  assert.equal(read("components/agenda/agenda-board.tsx").includes("/api/sms/dispatch"), false);
  assert.equal(read("app/dashboard/sms/page.tsx").includes("/api/sms/dispatch"), false);
  assert.equal(read("app/dashboard/sms/page.tsx").includes("/api/sms/campaign-dispatch"), false);
});

test("sans secret, seuls les crons Vercel peuvent lancer l'envoi SMS", () => {
  const dispatch = read("api/sms/dispatch.js");
  const campaigns = read("api/sms/campaign-dispatch.js");
  assert.match(dispatch, /vercel-cron/);
  assert.match(campaigns, /vercel-cron/);
  assert.equal(dispatch.includes("if (!secret) {\n    return true;"), false);
  assert.equal(campaigns.includes("if (!secret) {\n    return true;"), false);
});

test("un envoi SMS inchangé ne réécrit pas les réglages du centre", async () => {
  const brevo = read("api/sms/brevo.js");
  assert.match(brevo, /function smsPatchUnchanged/);
  assert.match(brevo, /if \(smsPatchUnchanged\(data\.settings, smsPatch\)\)/);
  let writes = 0;
  const stored = {
    sms: { remaining: 4, sender: "BOOKEA" },
    seya: { brief: "Consigne conservée", seyaMission: "qualify_callback" },
    agenda: { hours: [{ weekday: 6, startTime: "09:00", endTime: "14:00" }] },
  };
  const supabase = {
    from() {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        maybeSingle: async () => ({ data: { id: "center-test", settings: stored }, error: null }),
        update() {
          writes += 1;
          return { eq: async () => ({ error: null }) };
        },
      };
    },
  };
  await commitCenterSmsSettings(supabase, "center-test", { remaining: 4, sender: "BOOKEA" });
  assert.equal(writes, 0);
  await commitCenterSmsSettings(supabase, "center-test", { remaining: 3, sender: "BOOKEA" });
  assert.equal(writes, 1);
});

test("le chargement du planning n'enregistre plus une copie locale sur le centre", () => {
  const planning = read("lib/team-planning.ts");
  const start = planning.indexOf("export async function loadTeamPlanning");
  const end = planning.indexOf("export function stageTeamPlanning");
  const load = planning.slice(start, end);
  assert.equal(load.includes("queueRemoteTeamSave"), false);
  assert.equal(planning.includes("settingsWithRememberedHours"), false);
});
