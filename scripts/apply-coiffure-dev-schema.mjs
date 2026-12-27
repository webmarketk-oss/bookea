import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import {
  assertCoiffureDevIsolation,
  loadCoiffureDevEnv,
} from "./load-coiffure-dev-env.mjs";

const env = loadCoiffureDevEnv();
const isolation = assertCoiffureDevIsolation(env);
if (!isolation.ok) {
  console.error("Application du schéma refusée : isolation non confirmée.");
  for (const problem of isolation.problems) {
    console.error("-", problem);
  }
  process.exit(1);
}

const dbUrl = env.SUPABASE_DB_URL || env.DATABASE_URL;
if (!dbUrl) {
  console.error("SUPABASE_DB_URL est absent de .env.local.");
  process.exit(1);
}

const migrationsDir = resolve(process.cwd(), "supabase/migrations");
const files = readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql") && !name.includes("rollback"))
  .sort();

const client = new pg.Client({
  connectionString: dbUrl,
  ssl: { rejectUnauthorized: false },
});

await client.connect();
try {
  await client.query(`
    create table if not exists public.bookea_schema_migrations (
      filename text primary key,
      applied_at timestamptz not null default now()
    );
  `);

  for (const filename of files) {
    const already = await client.query(
      "select 1 from public.bookea_schema_migrations where filename = $1",
      [filename],
    );
    if (already.rowCount) {
      console.log("déjà appliquée :", filename);
      continue;
    }

    const sql = readFileSync(resolve(migrationsDir, filename), "utf8");
    console.log("application :", filename);
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query(
        "insert into public.bookea_schema_migrations (filename) values ($1)",
        [filename],
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  }

  const centers = await client.query(
    "select count(*)::int as n from public.centers",
  );
  console.log("Centres présents après schéma :", centers.rows[0].n);
} finally {
  await client.end();
}
