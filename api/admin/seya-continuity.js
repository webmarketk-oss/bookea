const { createClient } = require("@supabase/supabase-js");
const { inspectCenter } = require("../seya/continuity");
const { loadRelanceHoldKeys } = require("../seya/crm-sync");
const { readCenterSeya } = require("../seya/store");
const { timezoneForCenter } = require("../../lib/center-timezone");

function createServiceClient() {
  const { wrapCenterSettingsClient } = require("../seya/guard-center-update");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Missing Supabase service configuration");
  }
  return wrapCenterSettingsClient(createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }));
}

function bearerToken(req) {
  return String(req.headers?.authorization || "")
    .replace(/^Bearer\s+/i, "")
    .trim();
}

async function requireAdmin(supabase, req) {
  const token = bearerToken(req);
  if (!token) {
    return null;
  }
  const { data, error } = await supabase.auth.getUser(token);
  const userId = data?.user?.id;
  if (error || !userId) {
    return null;
  }
  const { data: admin } = await supabase
    .from("bookea_admins")
    .select("profile_id")
    .eq("profile_id", userId)
    .maybeSingle();
  return admin?.profile_id ? { userId } : null;
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const centerId = String(req.query?.centerId || "").trim();
  if (!centerId) {
    return res.status(400).json({ error: "centerId requis" });
  }
  try {
    const supabase = createServiceClient();
    const admin = await requireAdmin(supabase, req);
    if (!admin) {
      return res.status(401).json({ error: "unauthorized" });
    }
    const { data: center, error } = await supabase
      .from("centers")
      .select("id,name,slug")
      .eq("id", centerId)
      .maybeSingle();
    if (error) {
      throw new Error(error.message);
    }
    if (!center?.id) {
      return res.status(404).json({ error: "centre introuvable" });
    }
    const latest = await readCenterSeya(supabase, center.id);
    const conversations = Array.isArray(latest.seya?.conversations) ? latest.seya.conversations : [];
    const crmHold = await loadRelanceHoldKeys(supabase, center.id);
    const report = inspectCenter({
      conversations,
      seya: latest.seya,
      settings: latest.settings,
      centerName: center.name,
      crmHold,
      now: new Date(),
      timeZone: timezoneForCenter(center) || "Europe/Paris",
    });
    return res.status(200).json({
      ok: true,
      centerId: center.id,
      ...report,
    });
  } catch (error) {
    console.error("[admin/seya-continuity]", error instanceof Error ? error.message : error);
    return res.status(500).json({ error: "continuité indisponible" });
  }
};
