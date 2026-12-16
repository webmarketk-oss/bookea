const { createClient } = require("@supabase/supabase-js");
const { applyGrantPatch } = require("./modules");
const { mutateCenterSettings } = require("../settings-write");

function createServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Missing Supabase service configuration");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function bearer(req) {
  return String(req.headers?.authorization || "").replace(/^Bearer\s+/i, "").trim();
}

function bodyOf(body) {
  if (!body) return {};
  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      return {};
    }
  }
  return body;
}

async function requireBookeaAdmin(supabase, req) {
  const token = bearer(req);
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  const userId = data?.user?.id;
  if (error || !userId) return null;
  const { data: admin } = await supabase
    .from("bookea_admins")
    .select("profile_id")
    .eq("profile_id", userId)
    .maybeSingle();
  return admin?.profile_id ? { userId } : null;
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  }
  const payload = bodyOf(req.body);
  const centerId = String(payload.centerId || "").trim();
  if (!centerId) {
    return res.status(400).json({ ok: false, error: "Centre manquant." });
  }
  try {
    const supabase = createServiceClient();
    if (!(await requireBookeaAdmin(supabase, req))) {
      return res.status(401).json({ ok: false, error: "Réservé à l'équipe Bookéa." });
    }
    let modules = null;
    await mutateCenterSettings(supabase, centerId, (current) => {
      const seya = { ...(current.seya || {}) };
      delete seya.conversations;
      modules = applyGrantPatch(seya, payload);
      return { ...current, seya: { ...seya, modules } };
    }, { settingsOnly: true });
    return res.status(200).json({ ok: true, modules });
  } catch (error) {
    console.error("[seya/modules]", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "Impossible d'enregistrer les options." });
  }
};
