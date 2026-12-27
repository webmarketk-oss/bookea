import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

export const PRODUCTION_REF = "bthsolaikixpzoglnbht";
export const DEV_REF = "gbejfgbbieiapmjjvskg";
export const DEV_URL = `https://${DEV_REF}.supabase.co`;

export function loadEnvFile(filePath) {
  if (!existsSync(filePath)) {
    return {};
  }
  const values = {};
  for (const rawLine of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const index = line.indexOf("=");
    if (index <= 0) {
      continue;
    }
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

export function loadCoiffureDevEnv(cwd = process.cwd()) {
  const fileEnv = loadEnvFile(resolve(cwd, ".env.local"));
  return { ...fileEnv, ...process.env };
}

export function projectRefFromUrl(url) {
  const match = String(url ?? "")
    .trim()
    .match(/^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/i);
  return match?.[1]?.toLowerCase() ?? null;
}

export function projectRefFromDbUrl(url) {
  const value = String(url ?? "");
  const hostMatch = value.match(/@db\.([a-z0-9]+)\.supabase\.co/i);
  if (hostMatch) {
    return hostMatch[1].toLowerCase();
  }
  const userMatch = value.match(/postgres\.([a-z0-9]+)/i);
  return userMatch?.[1]?.toLowerCase() ?? null;
}

export function assertCoiffureDevIsolation(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const ref = projectRefFromUrl(url);
  const dbUrl = env.SUPABASE_DB_URL || env.DATABASE_URL || "";
  const dbRef = dbUrl ? projectRefFromDbUrl(dbUrl) : null;
  const problems = [];

  if (!existsSync(resolve(process.cwd(), ".env.local"))) {
    problems.push(".env.local est absent dans bookea-coiffure.");
  }
  if (existsSync(resolve(process.cwd(), ".vercel"))) {
    problems.push("Une liaison Vercel est présente : elle doit rester absente.");
  }
  if (!ref) {
    problems.push("NEXT_PUBLIC_SUPABASE_URL est absent ou invalide.");
  }
  if (ref === PRODUCTION_REF || dbRef === PRODUCTION_REF) {
    problems.push("La production bthsolaikixpzoglnbht est refusée.");
  }
  if (ref && ref !== DEV_REF) {
    problems.push("L’URL ne pointe pas vers bookea-coiffure-dev.");
  }
  if (dbUrl && dbRef && dbRef !== DEV_REF) {
    problems.push("SUPABASE_DB_URL ne pointe pas vers bookea-coiffure-dev.");
  }
  if (String(url).includes(PRODUCTION_REF) || String(dbUrl).includes(PRODUCTION_REF)) {
    problems.push("Une variable locale contient encore la référence de production.");
  }

  return {
    ok: problems.length === 0,
    ref,
    dbRef,
    problems,
    hasAnonKey: Boolean(env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
    hasServiceRole: Boolean(env.SUPABASE_SERVICE_ROLE_KEY),
    hasDbUrl: Boolean(dbUrl),
  };
}
