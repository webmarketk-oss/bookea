/** Projet de production Bookéa Esthétique. Interdit dans l’espace coiffure. */
export const BOOKEA_PRODUCTION_SUPABASE_REF = "bthsolaikixpzoglnbht";

/** Projet de développement Bookéa Coiffure, créé le 24 décembre 2026. */
export const BOOKEA_COIFFURE_DEV_SUPABASE_REF = "gbejfgbbieiapmjjvskg";

export const BOOKEA_COIFFURE_DEV_SUPABASE_URL =
  `https://${BOOKEA_COIFFURE_DEV_SUPABASE_REF}.supabase.co`;

export function supabaseProjectRefFromUrl(url: string | null | undefined) {
  const value = String(url ?? "").trim();
  const match = value.match(/^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/i);
  return match?.[1]?.toLowerCase() ?? null;
}

export function isolatedDevRequired(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
) {
  return (
    env.NEXT_PUBLIC_BOOKEA_REQUIRE_ISOLATED_DEV === "1" ||
    env.BOOKEA_REQUIRE_ISOLATED_DEV === "1"
  );
}

export function assertIsolatedDevSupabaseUrl(
  url: string | null | undefined,
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
) {
  if (!isolatedDevRequired(env)) {
    return;
  }

  const ref = supabaseProjectRefFromUrl(url);
  if (!ref) {
    throw new Error(
      "Environnement coiffure isolé : NEXT_PUBLIC_SUPABASE_URL est absent ou invalide.",
    );
  }
  if (ref === BOOKEA_PRODUCTION_SUPABASE_REF) {
    throw new Error(
      "Environnement coiffure isolé : la base de production est refusée.",
    );
  }
  if (ref !== BOOKEA_COIFFURE_DEV_SUPABASE_REF) {
    throw new Error(
      "Environnement coiffure isolé : seul le projet bookea-coiffure-dev est autorisé.",
    );
  }
}
