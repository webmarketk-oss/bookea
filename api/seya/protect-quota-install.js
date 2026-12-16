/**
 * Installe le trigger Postgres qui empêche un centre Bloqué de relancer Seya.
 * Réservé aux fonctions serveur : ne pas importer ce fichier depuis le tableau de bord,
 * le client `pg` a besoin de modules Node (tls) que le build Next ne peut pas embarquer.
 */

// L'installation se fait à la main, dans Supabase, avec 0020_seya_quota_guard.sql.
// Ce drapeau reste fermé pour que le cron ne remplace pas le trigger en place.
const QUOTA_TRIGGER_INSTALL_ENABLED = false;

const PROTECT_SQL = "";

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
  if (!QUOTA_TRIGGER_INSTALL_ENABLED || installed || isTestProcess()) {
    return Promise.resolve(false);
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
  ensureSeyaQuotaProtection,
};
