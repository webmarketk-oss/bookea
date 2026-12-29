const { createServiceClient, parsePayload, rateLimit } = require("../appointments/service");
const { rehomePhoneThread } = require("./center-route");
const { staffCanUseCenter } = require("./_staff-auth");
const { last9Phone } = require("./conversation-key");

function createRehomeHandler({
  createSupabase = createServiceClient,
  canUseCenter = staffCanUseCenter,
  rehomePhone = rehomePhoneThread,
} = {}) {
  return async function handler(req, res) {
    if (req.method === "OPTIONS") {
      return res.status(204).end();
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST, OPTIONS");
      return res.status(405).json({ ok: false, error: "method_not_allowed" });
    }

    try {
      const payload = parsePayload(req.body);
      const centerId = String(payload.centerId || "").trim();
      const phone = String(payload.phone || "").trim();
      if (!centerId || last9Phone(phone).length < 9) {
        return res.status(400).json({ ok: false, error: "center_and_phone_required" });
      }
      if (!rateLimit(`seya-rehome:${centerId}:${req.socket?.remoteAddress || "ip"}`, 12, 60_000)) {
        return res.status(429).json({ ok: false, error: "too_many_requests" });
      }
      const supabase = createSupabase();
      if (!(await canUseCenter(supabase, req, centerId))) {
        return res.status(401).json({ ok: false, error: "unauthorized" });
      }
      const result = await rehomePhone(supabase, phone, centerId);
      return res.status(200).json({
        ok: true,
        moved: Array.isArray(result?.moved) ? result.moved.length : 0,
        details: result?.moved || [],
      });
    } catch (error) {
      console.error("[seya/rehome]", error);
      return res.status(500).json({ ok: false, error: "rehome_failed" });
    }
  };
}

module.exports = createRehomeHandler();
module.exports.createRehomeHandler = createRehomeHandler;
