/**
 * Essais OpenAI pendant le build de la prévisualisation seya-v2.
 * La clé reste dans Vercel. Aucune base, aucune écriture.
 * Un essai raté n'arrête pas le déploiement.
 */
const { spawnSync } = require("node:child_process");

function redact(text) {
  return String(text || "")
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[cle]")
    .replace(/Bearer\s+\S+/gi, "Bearer [cle]");
}

function main() {
  const preview =
    process.env.VERCEL === "1" &&
    process.env.VERCEL_ENV === "preview" &&
    process.env.VERCEL_GIT_COMMIT_REF === "seya-v2";
  if (!preview) {
    return;
  }
  const key = process.env.OPENAI_API_KEY || "";
  if (!key || key.includes("SENSITIVE") || key.length < 20) {
    console.log("[seya-v2-live] clé absente dans ce build");
    return;
  }
  const started = Date.now();
  const result = spawnSync(
    process.execPath,
    ["--test", "--test-timeout=300000", "api/seya/v2/openai-live.test.js"],
    {
      env: { ...process.env, SEYA_V2_LIVE: "1" },
      encoding: "utf8",
      timeout: 280000,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  process.stdout.write(redact(`${result.stdout || ""}\n${result.stderr || ""}\n`));
  const status = result.error ? "error" : String(result.status);
  console.log(
    `[seya-v2-live] status=${status} signal=${result.signal || ""} ms=${Date.now() - started}`,
  );
}

main();
