const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");

const root = `${__dirname}/../..`;

function source(path) {
  return fs.readFileSync(`${root}/${path}`, "utf8");
}

test("le cron ne réinstalle plus le trigger de quota", () => {
  const installer = source("api/seya/protect-quota-install.js");
  assert.match(installer, /QUOTA_TRIGGER_INSTALL_ENABLED = false/);
  assert.match(installer, /const PROTECT_SQL = "";/);
  assert.equal(installer.includes("whatsappAgentEnabled"), false);
});

test("le script de quota ne réécrit aucun centre et ne touche pas WhatsApp", () => {
  const sql = source("supabase/migrations/0020_seya_quota_guard.sql").toLowerCase();
  assert.equal(/\bupdate\s+public\.centers\b/.test(sql), false);
  assert.equal(sql.includes("whatsappagentenabled"), false);
  assert.equal(sql.includes("seya.egress") || sql.includes("'{seya,egress}'"), false);
  assert.match(sql, /explicitunlimited/);
  assert.match(sql, /explicitblock/);
  assert.match(sql, /create trigger protect_seya_block/);
});

test("le retour arrière du quota retrouve la fonction de production", () => {
  const sql = source("supabase/migrations/0020_seya_quota_guard_rollback.sql");
  assert.match(sql, /whatsappAgentEnabled/);
  assert.match(sql, /new_updated <= old_updated/);
  assert.equal(/\bupdate\s+public\.centers\b/i.test(sql), false);
});

test("le retour arrière des statistiques ne supprime que la fonction", () => {
  const sql = source("supabase/migrations/0018_seya_commercial_stats_rollback.sql");
  assert.match(sql, /drop function if exists public\.bookea_seya_commercial_stats\(uuid, timestamptz, text\)/);
  assert.equal(/\bupdate\b/i.test(sql), false);
  assert.equal(/\bdelete\b/i.test(sql), false);
});

test("les statistiques commerciales ne réécrivent aucune ligne", () => {
  const sql = source("supabase/migrations/0018_seya_commercial_stats.sql").toLowerCase();
  assert.equal(/\bupdate\s+public\.centers\b/.test(sql), false);
  assert.equal(/\binsert\s+into\b/.test(sql), false);
  assert.equal(/\bdelete\s+from\b/.test(sql), false);
  assert.match(sql, /create or replace function public\.bookea_seya_commercial_stats/);
});
