/**
 * Un centre Bloqué a conversationLimit 0.
 * Illimité, c’est l’absence de plafond (null).
 *
 * Deux écritures faisaient repartir Seya toute seule :
 * - une fiche ou un vieux réglage remet whatsappAgentEnabled à true
 *   sans toucher au plafond, et l’accueil / la relance ne regardaient que ce flag ;
 * - un enregistrement plus ancien (SMS, agenda, fiche) réécrit tout settings
 *   et efface le 0, ce qui réaffiche Illimité.
 *
 * Le trigger empêche ces deux retours. Le JS applique la même règle
 * aux écritures Seya qui relisent le plafond au moment d’écrire.
 */

const PROTECT_SQL = `
create or replace function public.protect_seya_block()
returns trigger
language plpgsql
set search_path = public
as $protect$
declare
  old_limit text;
  new_limit text;
  old_updated text;
  new_updated text;
begin
  if tg_op <> 'UPDATE'
     or new.settings is null
     or jsonb_typeof(new.settings) <> 'object' then
    return new;
  end if;

  if old.settings is not null and jsonb_typeof(old.settings) = 'object' then
    old_limit := old.settings #>> '{seyaQuota,conversationLimit}';
    old_updated := coalesce(old.settings #>> '{seyaQuota,updatedAt}', '');
  end if;
  new_limit := new.settings #>> '{seyaQuota,conversationLimit}';
  new_updated := coalesce(new.settings #>> '{seyaQuota,updatedAt}', '');

  if old_limit is not null
     and old_limit <> ''
     and (new_limit is null or new_limit = '')
     and new_updated <= old_updated
     and old.settings ? 'seyaQuota' then
    new.settings := jsonb_set(
      new.settings,
      '{seyaQuota}',
      old.settings->'seyaQuota',
      true
    );
  end if;

  if coalesce(new.settings #>> '{seyaQuota,conversationLimit}', '') = '0'
     and coalesce(new.settings #>> '{seya,whatsappAgentEnabled}', '')
         is distinct from 'false' then
    new.settings := jsonb_set(
      new.settings,
      '{seya,whatsappAgentEnabled}',
      'false'::jsonb,
      true
    );
  end if;

  return new;
end;
$protect$;

drop trigger if exists protect_seya_block on public.centers;
create trigger protect_seya_block
before update of settings on public.centers
for each row
execute function public.protect_seya_block();
`;

let pending = null;
let installed = false;

function isTestProcess() {
  return Boolean(
    process.env.NODE_TEST_CONTEXT ||
      process.execArgv.includes("--test"),
  );
}

function postgresUrl() {
  if (isTestProcess()) {
    return "";
  }
  return (
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.SUPABASE_DB_URL ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    ""
  );
}

function quotaRecord(settings) {
  const quota = settings && typeof settings === "object" ? settings.seyaQuota : null;
  return quota && typeof quota === "object" && !Array.isArray(quota) ? quota : null;
}

function limitText(settings) {
  const quota = quotaRecord(settings);
  if (!quota || !Object.prototype.hasOwnProperty.call(quota, "conversationLimit")) {
    return "";
  }
  const value = quota.conversationLimit;
  if (value == null || value === "") {
    return "";
  }
  return String(value);
}

function updatedAtText(settings) {
  const quota = quotaRecord(settings);
  return quota ? String(quota.updatedAt || "") : "";
}

function applySeyaBlockProtection(stored, next) {
  const previous =
    stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  const draft =
    next && typeof next === "object" && !Array.isArray(next) ? { ...next } : {};
  const oldLimit = limitText(previous);
  const newLimit = limitText(draft);
  const oldUpdated = updatedAtText(previous);
  const newUpdated = updatedAtText(draft);

  if (
    oldLimit &&
    !newLimit &&
    newUpdated <= oldUpdated &&
    quotaRecord(previous)
  ) {
    draft.seyaQuota = previous.seyaQuota;
  }

  if (limitText(draft) === "0") {
    const seya =
      draft.seya && typeof draft.seya === "object" && !Array.isArray(draft.seya)
        ? { ...draft.seya }
        : {};
    if (seya.whatsappAgentEnabled !== false) {
      seya.whatsappAgentEnabled = false;
      draft.seya = seya;
    }
  }

  return draft;
}

async function installProtection(connectionString) {
  let Client;
  try {
    ({ Client } = require("pg"));
  } catch {
    return false;
  }
  const client = new Client({
    connectionString,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 4000,
  });
  await client.connect();
  try {
    await client.query(PROTECT_SQL);
    return true;
  } finally {
    await client.end().catch(() => null);
  }
}

function ensureSeyaQuotaProtection() {
  if (installed || isTestProcess()) {
    return Promise.resolve(installed);
  }
  const connectionString = postgresUrl();
  if (!connectionString) {
    return Promise.resolve(false);
  }
  if (!pending) {
    pending = installProtection(connectionString)
      .then((ok) => {
        installed = Boolean(ok);
        pending = null;
        return installed;
      })
      .catch((error) => {
        pending = null;
        console.error(
          "[seya/protect-quota]",
          error instanceof Error ? error.message : error,
        );
        return false;
      });
  }
  return pending;
}

module.exports = {
  applySeyaBlockProtection,
  ensureSeyaQuotaProtection,
};
