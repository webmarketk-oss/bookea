import { resolve } from "node:path";
import {
  DEV_REF,
  PRODUCTION_REF,
  assertCoiffureDevIsolation,
  loadCoiffureDevEnv,
} from "./load-coiffure-dev-env.mjs";

const env = loadCoiffureDevEnv();
const report = assertCoiffureDevIsolation(env);

console.log("Espace :", resolve(process.cwd()));
console.log("Projet attendu :", DEV_REF);
console.log("Production interdite :", PRODUCTION_REF);
console.log("Référence URL locale :", report.ref ?? "(absente)");
console.log("Référence base locale :", report.dbRef ?? "(non fournie)");
console.log("Clé anon présente :", report.hasAnonKey ? "oui" : "non");
console.log("Clé service présente :", report.hasServiceRole ? "oui" : "non");
console.log("URL base présente :", report.hasDbUrl ? "oui" : "non");

if (!report.ok) {
  console.error("Isolation refusée :");
  for (const problem of report.problems) {
    console.error("-", problem);
  }
  process.exit(1);
}

const health = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/health`, {
  headers: env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    ? { apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY }
    : {},
});
const remoteRef = health.headers.get("sb-project-ref");
console.log("Référence distante :", remoteRef ?? "(absente)");
console.log("Santé HTTP :", health.status);

if (remoteRef !== DEV_REF) {
  console.error("Le projet distant n’est pas bookea-coiffure-dev.");
  process.exit(1);
}
if (remoteRef === PRODUCTION_REF) {
  console.error("Le projet distant est la production.");
  process.exit(1);
}

console.log("Isolation confirmée : développement coiffure uniquement.");
