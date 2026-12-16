const { createServiceClient, rateLimit } = require("../appointments/service");
const {
  PUBLIC_CENTER_COLUMNS,
  buildMarketplace,
  cachedPublicBookings,
  cachedPublicCenters,
} = require("../../lib/marketplace-catalog");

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
    const centers = await cachedPublicCenters(async () => {
      const { data, error } = await supabase.from("centers").select(PUBLIC_CENTER_COLUMNS);
      if (error) {
        throw new Error(error.message);
      }
      return data || [];
    });
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const bookings = await cachedPublicBookings(async () => {
      const { data } = await supabase
        .from("appointments")
        .select("status,appointment_date,services(name),centers(name,city)")
        .eq("status", "confirmed")
        .gte("appointment_date", since)
        .limit(2000);
      return data || [];
    });
    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=60");
    return res.status(200).json(buildMarketplace({ centers, bookings, category, city, query }));
  } catch (error) {
    console.error("[public/marketplace]", error);
    return res.status(500).json({ ok: false, error: "marketplace_failed" });
  }
};
