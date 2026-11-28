const { createServiceClient, rateLimit } = require("../appointments/service");
const { replyPublicSeya } = require("../../lib/seya-public-search");

function publishedCenter(row) {
  const settings = row?.settings && typeof row.settings === "object" ? row.settings : {};
  const profile = settings.center && typeof settings.center === "object" ? settings.center : {};
  if (row?.public_profile_enabled === false || profile.published === false) {
    return null;
  }
  return {
    name: profile.name || row.name || "Centre",
    city: profile.city || row.city || "",
    hours: Array.isArray(settings.hours) ? settings.hours : [],
    services: Array.isArray(settings.services) ? settings.services : [],
    offers: Array.isArray(settings.offers) ? settings.offers : [],
  };
}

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
    const { data, error } = await supabase
      .from("centers")
      .select("id,name,city,settings,public_profile_enabled");
    if (error) {
      throw new Error(error.message);
    }
    const centers = (data || []).map(publishedCenter).filter(Boolean);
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
