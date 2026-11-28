const { createServiceClient, rateLimit, relationObject } = require("../appointments/service");
const { buildMarketplace } = require("../../lib/marketplace-catalog");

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
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const caller = String(req.headers["x-forwarded-for"] || "public-marketplace").split(",")[0];
  if (!rateLimit(`marketplace:${caller}`, 60)) {
    return res.status(429).json({ error: "rate_limited" });
  }

  const category = String(req.query.category || "").trim();
  const city = String(req.query.city || req.query.ville || "").trim();
  const query = String(req.query.q || "").trim();

  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("centers")
      .select("id,name,city,settings,public_profile_enabled");
    if (error) {
      throw new Error(error.message);
    }
    const centers = (data || []).map(publishedCenter).filter(Boolean);
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const { data: appointments } = await supabase
      .from("appointments")
      .select("center_id,status,appointment_date,services(name),centers(name,city)")
      .eq("status", "confirmed")
      .gte("appointment_date", since)
      .limit(2000);
    const bookings = (appointments || []).map((row) => {
      const service = relationObject(row.services);
      const place = relationObject(row.centers);
      return {
        treatment: service?.name || "",
        status: row.status,
        at: row.appointment_date,
        center: place?.name || "",
        city: place?.city || "",
      };
    });
    return res.status(200).json(
      buildMarketplace({ centers, bookings, category, city, query }),
    );
  } catch (error) {
    console.error("[public/marketplace]", error);
    return res.status(500).json({ ok: false, error: "marketplace_failed" });
  }
};
