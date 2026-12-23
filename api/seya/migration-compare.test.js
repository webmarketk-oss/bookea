const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");

const root = `${__dirname}/../..`;

function source(path) {
  return fs.readFileSync(`${root}/${path}`, "utf8");
}

function sqlFold(value) {
  const from = "àáâãäåçèéêëìíîïñòóôõöùúûüýÿ";
  const to = "aaaaaaceeeeiiiinooooouuuuyy";
  const lower = String(value || "").toLowerCase();
  let folded = "";
  for (const char of lower) {
    const index = from.indexOf(char);
    folded += index >= 0 ? to[index] : char;
  }
  return folded.replace(/[^a-z0-9]+/g, " ").trim();
}

function sqlPersonHit(person, reverseName, query) {
  const folded = sqlFold(query);
  if (!folded) {
    return false;
  }
  if (person.includes(folded) || reverseName.includes(folded)) {
    return true;
  }
  return folded.split(" ").filter(Boolean).every((token) => person.includes(token));
}

function sqlPhoneHit(phoneDigits, query) {
  const raw = String(query || "").trim().toLowerCase();
  const digits = raw.replace(/\D/g, "");
  const phone = String(phoneDigits || "").replace(/\D/g, "");
  if (!raw || !phone) {
    return false;
  }
  if (phone.includes(raw)) {
    return true;
  }
  if (!/^[0-9\s+()./-]+$/.test(raw) || digits.length < 2) {
    return false;
  }
  if (phone.includes(digits)) {
    return true;
  }
  const checks = [];
  if (digits.startsWith("0033") && digits.length > 4) {
    checks.push(`0${digits.slice(4)}`, digits.slice(2));
  } else if (digits.startsWith("33") && digits.length > 2) {
    checks.push(`0${digits.slice(2)}`);
  } else if (digits.startsWith("0") && digits.length > 1) {
    checks.push(`33${digits.slice(1)}`);
  }
  if (checks.some((alt) => phone.includes(alt))) {
    return true;
  }
  if (phone.startsWith("33") && digits.startsWith("0") && phone.slice(2).includes(digits.slice(1))) {
    return true;
  }
  if (phone.startsWith("0") && digits.startsWith("33") && phone.slice(1).includes(digits.slice(2))) {
    return true;
  }
  return false;
}

function pageKeeps(searchFns, lead, query) {
  const search = String(query || "").trim().toLowerCase();
  if (!search) {
    return true;
  }
  return (
    searchFns.matchesPersonSearch(search, lead.first, lead.last) ||
    searchFns.matchesPhoneSearch(search, lead.phone) ||
    String(lead.email || "").toLowerCase().includes(search) ||
    String(lead.treatment || "").toLowerCase().includes(search)
  );
}

function sqlKeeps(lead, query) {
  const raw = String(query || "");
  if (!raw.trim()) {
    return true;
  }
  const needle = raw.trim().toLowerCase();
  return (
    sqlPersonHit(sqlFold(`${lead.first} ${lead.last}`), sqlFold(`${lead.last} ${lead.first}`), raw) ||
    String(lead.email || "").toLowerCase().includes(needle) ||
    String(lead.treatment || "").toLowerCase().includes(needle) ||
    sqlPhoneHit(lead.phone, raw)
  );
}

test("la recherche préparée donne les mêmes prospects que la page", async () => {
  const migration = `${root}/supabase/migrations/0021_stats_search.sql`;
  if (!fs.existsSync(migration)) {
    return;
  }
  const { matchesPersonSearch, matchesPhoneSearch } = await import("../../lib/person-search.ts");
  const searchFns = { matchesPersonSearch, matchesPhoneSearch };
  const leads = [
    { first: "Marie", last: "Dupont", phone: "+33 6 68 23 13 15 5", email: "marie.dupont@example.fr", treatment: "Soin visage" },
    { first: "Léa", last: "Martin", phone: "06 06 44 20 89", email: "lea.martin@example.fr", treatment: "Épilation définitive" },
    { first: "Jean", last: "06", phone: "06 12 34 56 78", email: "jean.06@gmail.com", treatment: "Laser" },
  ];
  const queries = [
    "",
    "Dupont Marie",
    "marie dupont",
    "Léa Martin",
    "martin lea",
    "sophie",
    "06682313155",
    "+336682313155",
    "06",
    "+336",
    "00336682313155",
    "0612345678",
    "marie",
    "64",
    "lena64@outlook.fr",
    "jean.06@gmail.com",
    "épilation",
    "Épilation définitive",
    "visage",
  ];
  for (const lead of leads) {
    for (const query of queries) {
      assert.equal(
        sqlKeeps(lead, query),
        pageKeeps(searchFns, lead, query),
        `${lead.first} ${lead.last} / ${query || "(vide)"}`,
      );
    }
  }
  const sql = source("supabase/migrations/0021_stats_search.sql").toLowerCase();
  assert.equal(/\bupdate\s+public\.centers\b/.test(sql), false);
  assert.equal(/\bupdate\s+public\.leads\b/.test(sql), false);
  assert.equal(/\binsert\s+into\b/.test(sql), false);
  assert.equal(/\bdelete\s+from\b/.test(sql), false);
  assert.match(sql, /save\[\[:space:\]\]\*my\[\[:space:\]\]\*leads/);
  assert.match(sql, /aucune fiche prospect n'est réécrite/i);
  assert.match(sql, /public\.bookea_crm_source\(ls\.name\) as raw_source/);
  assert.match(sql, /when labels\.joined_campaign <> '' then labels\.joined_campaign/);
});

test("le retour arrière de 0021 ne retire que ses fonctions", () => {
  const migration = `${root}/supabase/migrations/0021_stats_search.sql`;
  const rollbackPath = "supabase/migrations/0021_stats_search_rollback.sql";
  if (!fs.existsSync(migration) && !fs.existsSync(`${root}/${rollbackPath}`)) {
    return;
  }
  const sql = source(rollbackPath).toLowerCase();
  assert.match(sql, /drop function if exists public\.bookea_lead_search\(uuid, integer, integer, text\[\], boolean, date, date, date, date, date, text, text, text, text\[\], text\[\], text\[\], date, date\)/);
  assert.match(sql, /drop function if exists public\.bookea_practitioner_stats\(uuid, text\)/);
  assert.match(sql, /drop function if exists public\.bookea_center_head\(uuid\)/);
  assert.match(sql, /drop function if exists public\.bookea_person_hit\(text, text, text\)/);
  assert.match(sql, /drop function if exists public\.bookea_phone_hit\(text, text\)/);
  assert.match(sql, /drop function if exists public\.bookea_fold\(text\)/);
  const dropped = [...sql.matchAll(/drop function if exists public\.([a-z0-9_]+)\(/g)].map((match) => match[1]);
  assert.deepEqual(dropped, [
    "bookea_lead_search",
    "bookea_practitioner_stats",
    "bookea_center_head",
    "bookea_person_hit",
    "bookea_phone_hit",
    "bookea_fold",
    "bookea_care_label",
    "bookea_join_labels",
    "bookea_crm_source",
    "bookea_label_key",
  ]);
  assert.match(sql, /create or replace function public\.bookea_center_stats/);
  assert.match(sql, /coalesce\(nullif\(trim\(ca\.name\), ''\), ''\) as campaign/);
  assert.equal(/\bupdate\b/.test(sql), false);
  assert.equal(/\binsert\b/.test(sql), false);
  assert.equal(/\bdelete\s+from\b/.test(sql), false);
});

test("les options de filtre CRM lisent les libellés du centre entier", () => {
  const page = source("app/dashboard/crm-leads/page.tsx");
  const labels = page.match(/sourceLabels: stats\.sources\.map\(\(item\) => item\.label\)\.filter\(Boolean\)/g) || [];
  const campaigns = page.match(/campaignLabels: stats\.campaigns\.map\(\(item\) => item\.label\)\.filter\(Boolean\)/g) || [];
  assert.equal(labels.length, 2);
  assert.equal(campaigns.length, 2);
  const reminderTable = source("components/crm/prospects-table.tsx");
  assert.equal(/isOpenReminderDue\(lead\) && !isInactiveLeadStatus/.test(reminderTable), false);
  const order = source("supabase/migrations/0023_lead_acquisition_order.sql");
  assert.equal(/recall_date desc/.test(order), false);
  assert.match(order, /f\.created_at end desc nulls last/);
  assert.equal(/\bupdate\s+public\.leads\b/.test(order), false);
  const follow = source("supabase/migrations/0024_followup_stats_period.sql");
  assert.match(follow, /p_sort = 'followup'/);
  assert.match(follow, /Message WhatsApp envoyé/);
  assert.match(follow, /Non renseignée/);
  assert.equal(/\bupdate\s+public\.leads\b/.test(follow), false);
  assert.equal(/recall_date desc/.test(follow), false);
  const dueFirst = source("supabase/migrations/0026_due_reminder_order.sql");
  assert.match(dueFirst, /f\.recall_date <= p_today/);
  assert.match(dueFirst, /Prospect perdu/);
  assert.match(dueFirst, /No show/);
  assert.equal(/p_sort = 'followup' and f\.recall_date/.test(dueFirst), false);
  assert.equal(/\bupdate\s+public\.leads\b/.test(dueFirst), false);
  assert.equal(/recall_date desc/.test(dueFirst), false);
  const crmPage = source("app/dashboard/crm-leads/page.tsx");
  assert.match(crmPage, /crmProspectListSort\(currentFilters\)/);
  assert.match(crmPage, /sortBy=\{crmProspectListSort\(filters\)\}/);
  assert.match(crmPage, /Rappel enregistré/);
  assert.match(crmPage, /await refreshCrmLeads\(\);/);
  assert.match(reminderTable, /compareDueFollowUp/);
  assert.match(reminderTable, /todayIso\(\)/);
  assert.equal(/toISOString\(\)\.slice\(0, 10\)/.test(reminderTable), false);
});

test("les trois lectures restent éteintes tant que les fonctions sont absentes", () => {
  const head = source("api/seya/conversation-source.js");
  assert.match(head, /const CENTER_HEAD_ENABLED = false/);
  const search = source("lib/crm-supabase.ts");
  assert.match(search, /bookea_lead_search indisponible/);
  assert.match(search, /leadSearchState = "missing"/);
  const stats = source("lib/load-seya-commercial-stats.ts");
  assert.match(stats, /if \(error \|\| data == null\)/);
  assert.match(stats, /ready: false/);
  const practitioners = source("lib/center-egress.ts");
  assert.match(practitioners, /if \(error \|\| !Array\.isArray\(data\)\)/);
  assert.match(practitioners, /return null/);
  const page = source("lib/practitioner-stats.ts");
  for (const status of ["RDV programmé", "RDV pris", "RDV fixé", "RDV confirmé", "Acompte envoyé", "Acompte reçu", "Acompte validé", "Acompte en attente", "Vendu", "Client", "Client converti"]) {
    assert.match(page, new RegExp(status.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  const migration = `${root}/supabase/migrations/0021_stats_search.sql`;
  if (!fs.existsSync(migration)) {
    return;
  }
  const sql = source("supabase/migrations/0021_stats_search.sql");
  for (const status of ["RDV programmé", "Vendu", "Client converti", "Devis"]) {
    assert.match(sql, new RegExp(status));
  }
  assert.match(sql, /amount > 100/);
  assert.match(sql, /total_ttc > 100/);
  assert.match(page, /PRACTITIONER_SALE_MIN_EUR = 100/);
  assert.match(sql, /Pause', 'Formation', 'Indisponible'/);
  assert.match(page, /"Pause", "Formation", "Indisponible"/);
});
