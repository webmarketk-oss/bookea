const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { describe, it } = require("node:test");

const root = path.resolve(__dirname, "../..");
const migration = fs.readFileSync(
  path.join(root, "supabase/migrations/0011_seya_due_queue.sql"),
  "utf8",
);
const rollback = fs.readFileSync(
  path.join(root, "supabase/migrations/0011_seya_due_queue_rollback.sql"),
  "utf8",
);
const crm = fs.readFileSync(path.join(root, "lib/crm-supabase.ts"), "utf8");
const statuses = fs.readFileSync(path.join(root, "lib/lead-statuses.ts"), "utf8");

function quotedStatuses(source, constant) {
  const block = source.slice(source.indexOf(`export const ${constant}`));
  const body = block.slice(0, block.indexOf("];"));
  return [...body.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

describe("déploiement progressif", () => {
  it("n'efface aucune conversation ni la colonne des messages", () => {
    for (const sql of [migration, rollback]) {
      assert.equal(/delete\s+from\s+public\.seya_conversations/i.test(sql), false);
      assert.equal(/drop\s+column\s+[^;]*\bdata\b/i.test(sql), false);
      assert.equal(/drop\s+table\s+(if\s+exists\s+)?public\.seya_conversations\b/i.test(sql), false);
    }
    assert.equal(/create\s+index/i.test(migration), false);
    assert.equal(/update\s+public\.seya_conversations/i.test(migration), false);
    assert.match(migration, /seya_outbound_receipts/);
    assert.equal(/drop\s+table\s+if\s+exists\s+public\.seya_outbound_receipts/i.test(rollback), false);
    assert.match(migration, /add column if not exists welcome_due_at/);
    assert.match(migration, /add column if not exists list_view/);
    assert.match(rollback, /settings #- '\{seya,egress\}'/);
  });

  it("reprend les mêmes statuts que le CRM pour les cartes et les relances", () => {
    const current = fs.readFileSync(
      path.join(root, "supabase/migrations/0024_followup_stats_period.sql"),
      "utf8",
    );
    for (const status of quotedStatuses(statuses, "followUpLeadStatuses")) {
      assert.ok(current.includes(`'${status}'`), status);
    }
    for (const status of ["RDV pris", "RDV confirmé", "Acompte envoyé", "Acompte reçu", "Acompte en attente"]) {
      assert.ok(migration.includes(`'${status}'`), status);
    }
    for (const status of quotedStatuses(statuses, "inactiveLeadStatuses")) {
      assert.ok(migration.includes(`'${status}'`), status);
    }
    assert.match(migration, /'Annulation'/);
  });

  it("garde l'historique complet à l'ouverture et les événements d'acompte dans la liste", () => {
    const history = crm.slice(crm.indexOf("export async function loadCrmLeadHistory"));
    assert.match(history.slice(0, 700), /LEAD_LIST_SELECT/);
    assert.equal(/LIST_EVENT_TYPES/.test(history.slice(0, 700)), false);
    const listTypes = crm.slice(crm.indexOf("const LIST_EVENT_TYPES"), crm.indexOf("type CrmLeadsResult"));
    assert.match(listTypes, /ACOMPTE_RELANCE_EVENT/);
    assert.match(listTypes, /ACOMPTE_SUIVI_EVENT/);
    assert.match(crm, /export async function loadCrmLeadHistory/);
  });
});
