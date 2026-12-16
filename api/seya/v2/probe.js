const crypto = require("crypto");
const { runProbe } = require("./model-probe");

function allowed(req) {
  const expected = String(process.env.SEYA_V2_PROBE || "");
  const given = String(req.headers?.["x-seya-probe"] || "");
  if (expected.length < 24 || given.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

async function handleProbe(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!allowed(req)) {
    return res.status(404).json({ error: "not_found" });
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  try {
    return res.status(200).json(await runProbe());
  } catch (error) {
    return res.status(200).json({
      ok: false,
      reason: String(error?.message || "probe_failed").replace(/sk-[A-Za-z0-9_-]+/g, "sk-…").slice(0, 180),
    });
  }
}

module.exports = handleProbe;
module.exports.config = { maxDuration: 300 };
