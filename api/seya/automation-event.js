const { createClient } = require("@supabase/supabase-js");
const { canManageCenterBilling } = require("../billing/_center-auth");
const { applyAutomationEvent } = require("./v2/automation-event");

function createServiceClient() {
  const { wrapCenterSettingsClient } = require("./guard-center-update");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Missing Supabase service configuration");
  }
  return wrapCenterSettingsClient(createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }));
}

function parsePayload(body) {
  if (!body) {
    return {};
  }
  if (typeof body === "string") {
    const text = body.trim();
    return text.startsWith("{") ? JSON.parse(text) : {};
  }
  return body;
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  try {
    const payload = parsePayload(req.body);
    const centerId = String(payload.centerId || "").trim();
    const leadId = String(payload.leadId || "").trim();
    const appointmentId = String(payload.appointmentId || "").trim();
    if (!centerId || (!leadId && !appointmentId)) {
      return res.status(400).json({ ok: false, error: "missing_target" });
    }
    const supabase = createServiceClient();
    if (!(await canManageCenterBilling(supabase, req, centerId))) {
      return res.status(403).json({ ok: false, error: "forbidden" });
    }
    const plan = await applyAutomationEvent(supabase, { centerId, leadId, appointmentId });
    return res.status(200).json({ ok: true, reason: plan.reason || "ignore" });
  } catch (error) {
    console.error("[seya/automation-event]", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "automation_failed" });
  }
};
