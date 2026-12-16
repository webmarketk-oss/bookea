const { createServiceClient, rateLimit } = require("../appointments/service");
const { replyPublicSeya } = require("../../lib/seya-public-search");
const { PUBLIC_CENTER_COLUMNS, cachedPublicCenters } = require("../../lib/marketplace-catalog");

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const caller = String(req.headers["x-forwarded-for"] || "public-seya").split(",")[0];
  if (!rateLimit(`seya-search:${caller}`, 40)) {
    return res.status(429).json({ error: "rate_limited" });
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const text = String(body.text || "").trim();
  if (!text) {
    return res.status(400).json({ ok: false, error: "missing_text" });
  }

  try {
    const supabase = createServiceClient();
    const centers = await cachedPublicCenters(async () => {
      const { data, error } = await supabase.from("centers").select(PUBLIC_CENTER_COLUMNS);
      if (error) {
        throw new Error(error.message);
      }
      return data || [];
    });
    const result = replyPublicSeya({
      text,
      catalog: centers,
      context: {
        city: String(body.city || ""),
        categorySlug: String(body.category || ""),
        centerName: String(body.centerName || ""),
        onlyCenter: Boolean(body.onlyCenter),
        service: String(body.service || ""),
      },
      state: body.state && typeof body.state === "object" ? body.state : {},
      taken: Array.isArray(body.taken) ? body.taken : [],
    });
    return res.status(200).json({ ok: true, ...result });
  } catch (error) {
    console.error("[public/seya-search]", error instanceof Error ? error.message : "failed");
    return res.status(500).json({ ok: false, error: "seya_search_failed" });
  }
};
