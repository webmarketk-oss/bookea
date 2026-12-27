import assert from "node:assert/strict";
import test from "node:test";

import {
  BOOKEA_COIFFURE_DEV_SUPABASE_REF,
  BOOKEA_PRODUCTION_SUPABASE_REF,
  assertIsolatedDevSupabaseUrl,
  supabaseProjectRefFromUrl,
} from "./supabase-isolation.ts";

test("la référence de projet est lue depuis l’URL publique", () => {
  assert.equal(
    supabaseProjectRefFromUrl(
      `https://${BOOKEA_COIFFURE_DEV_SUPABASE_REF}.supabase.co`,
    ),
    BOOKEA_COIFFURE_DEV_SUPABASE_REF,
  );
});

test("sans drapeau d’isolation, le client historique n’est pas bloqué", () => {
  assert.doesNotThrow(() =>
    assertIsolatedDevSupabaseUrl(
      `https://${BOOKEA_PRODUCTION_SUPABASE_REF}.supabase.co`,
      {},
    ),
  );
});

test("l’espace coiffure refuse la production", () => {
  assert.throws(
    () =>
      assertIsolatedDevSupabaseUrl(
        `https://${BOOKEA_PRODUCTION_SUPABASE_REF}.supabase.co`,
        { BOOKEA_REQUIRE_ISOLATED_DEV: "1" },
      ),
    /production/,
  );
});

test("l’espace coiffure n’accepte que bookea-coiffure-dev", () => {
  assert.doesNotThrow(() =>
    assertIsolatedDevSupabaseUrl(
      `https://${BOOKEA_COIFFURE_DEV_SUPABASE_REF}.supabase.co`,
      { NEXT_PUBLIC_BOOKEA_REQUIRE_ISOLATED_DEV: "1" },
    ),
  );
  assert.throws(
    () =>
      assertIsolatedDevSupabaseUrl("https://autreprojet.supabase.co", {
        NEXT_PUBLIC_BOOKEA_REQUIRE_ISOLATED_DEV: "1",
      }),
    /bookea-coiffure-dev/,
  );
});
