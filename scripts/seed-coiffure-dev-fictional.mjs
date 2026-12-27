import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import {
  assertCoiffureDevIsolation,
  loadCoiffureDevEnv,
} from "./load-coiffure-dev-env.mjs";

const env = loadCoiffureDevEnv();
const isolation = assertCoiffureDevIsolation(env);
if (!isolation.ok) {
  console.error("Jeu fictif refusé : isolation non confirmée.");
  process.exit(1);
}
if (!env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error("SUPABASE_SERVICE_ROLE_KEY est absent de .env.local.");
  process.exit(1);
}

const supabase = createClient(
  env.NEXT_PUBLIC_SUPABASE_URL,
  env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const password = "CoiffureDev-Fictif-2026!";
const accounts = [
  {
    email: "esthetique.demo@bookea-coiffure.test",
    fullName: "Camille Démo Esthétique",
    center: {
      name: "Institut Démo Esthétique",
      slug: "institut-demo-esthetique",
      city: "Lyon",
      activity_profile: "esthetique",
      aesthetic_module_enabled: true,
      hair_module_enabled: false,
    },
  },
  {
    email: "coiffure.demo@bookea-coiffure.test",
    fullName: "Inès Démo Coiffure",
    center: {
      name: "Salon Démo Coiffure",
      slug: "salon-demo-coiffure",
      city: "Nantes",
      activity_profile: "coiffure",
      aesthetic_module_enabled: false,
      hair_module_enabled: true,
    },
  },
  {
    email: "mixte.demo@bookea-coiffure.test",
    fullName: "Nora Démo Mixte",
    center: {
      name: "Maison Démo Mixte",
      slug: "maison-demo-mixte",
      city: "Lille",
      activity_profile: "mixte",
      aesthetic_module_enabled: true,
      hair_module_enabled: true,
    },
  },
];

async function ensureUser(account) {
  const created = await supabase.auth.admin.createUser({
    email: account.email,
    password,
    email_confirm: true,
    user_metadata: { full_name: account.fullName, fictional: true },
  });

  if (created.data.user) {
    return created.data.user.id;
  }

  const listed = await supabase.auth.admin.listUsers({ page: 1, perPage: 200 });
  const existing = listed.data.users.find((user) => user.email === account.email);
  if (!existing) {
    throw new Error(created.error?.message || `Compte fictif introuvable : ${account.email}`);
  }
  return existing.id;
}

async function ensureCenter(account, profileId) {
  const existing = await supabase
    .from("centers")
    .select("id")
    .eq("slug", account.center.slug)
    .maybeSingle();

  let centerId = existing.data?.id;
  if (!centerId) {
    const inserted = await supabase
      .from("centers")
      .insert({
        owner_profile_id: profileId,
        name: account.center.name,
        slug: account.center.slug,
        city: account.center.city,
        public_profile_enabled: false,
        activity_profile: account.center.activity_profile,
        aesthetic_module_enabled: account.center.aesthetic_module_enabled,
        hair_module_enabled: account.center.hair_module_enabled,
        settings: {},
      })
      .select("id")
      .single();
    if (inserted.error) {
      throw new Error(inserted.error.message);
    }
    centerId = inserted.data.id;
  } else {
    const { error } = await supabase
      .from("centers")
      .update({
        activity_profile: account.center.activity_profile,
        aesthetic_module_enabled: account.center.aesthetic_module_enabled,
        hair_module_enabled: account.center.hair_module_enabled,
      })
      .eq("id", centerId);
    if (error) {
      throw new Error(error.message);
    }
  }

  await supabase.from("center_members").upsert(
    {
      center_id: centerId,
      profile_id: profileId,
      role: "owner",
      is_active: true,
    },
    { onConflict: "center_id,profile_id" },
  );

  return centerId;
}

for (const account of accounts) {
  const profileId = await ensureUser(account);
  await supabase.from("profiles").upsert({
    id: profileId,
    email: account.email,
    full_name: account.fullName,
    role: "center_owner",
  });
  const centerId = await ensureCenter(account, profileId);

  if (account.center.hair_module_enabled) {
    await supabase.from("hair_settings").upsert({
      center_id: centerId,
      allow_pose_overlap: false,
      notes: "Données fictives de développement.",
    });

    const catalog = await supabase
      .from("hair_services")
      .select("id")
      .eq("center_id", centerId)
      .limit(1);
    if (!catalog.data?.length) {
      await supabase.from("hair_services").insert([
        {
          center_id: centerId,
          name: "Coupe fixture",
          category: "Coupe",
          duration_minutes: 45,
          price_cents: 3500,
          seya_mode: "salon",
        },
        {
          center_id: centerId,
          name: "Brushing fixture",
          category: "Coiffage",
          duration_minutes: 30,
          price_cents: 2500,
          seya_mode: "salon",
        },
      ]);
    }
  }

  console.log("centre fictif prêt :", account.center.slug);
}

writeFileSync(
  resolve(process.cwd(), ".env.coiffure-fictional.local"),
  [
    "# Comptes fictifs bookea-coiffure-dev. Ne pas committer.",
    "FICTIONAL_PASSWORD=CoiffureDev-Fictif-2026!",
    ...accounts.map((account) => account.email),
    "",
  ].join("\n"),
);

const { count } = await supabase
  .from("centers")
  .select("id", { count: "exact", head: true });
console.log("Nombre de centres dans la base de développement :", count ?? 0);
