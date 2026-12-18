const { createClient } = require("@supabase/supabase-js");
const { normalizeBillingPolicy } = require("./billing-policy");
const { engineChoice } = require("./engine");
const { applyGrantPatch, normalizeModules } = require("./modules");
const { mutateCenterSettings } = require("../settings-write");

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function settingsAfterAdminAccess(settings, payload) {
  const current = asRecord(settings);
  const request = asRecord(payload);
  const seya = { ...asRecord(current.seya) };
  delete seya.conversations;
  const touchesGrants = ["grants", "formula", "gifted", "prices", "planId", "addons", "authorize", "suspend", "reactivate", "revoke"].some((key) =>
    Object.prototype.hasOwnProperty.call(request, key),
  );
  const modules = touchesGrants ? applyGrantPatch(seya, request) : normalizeModules(seya.modules);
  const billingPolicy = Object.prototype.hasOwnProperty.call(request, "billingPolicy")
    ? normalizeBillingPolicy({
        ...normalizeBillingPolicy(seya.billingPolicy),
        ...asRecord(request.billingPolicy),
      })
    : seya.billingPolicy;
  const requestedEngine = engineChoice(request.engine);
  const engine = requestedEngine || engineChoice(seya.engine);
  return {
    ...current,
    seya: {
      ...seya,
      modules,
      ...(engine ? { engine } : {}),
      ...(billingPolicy ? { billingPolicy } : {}),
    },
  };
}

function createServiceClient() {
  const { wrapCenterSettingsClient } = require("../guard-center-update");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Missing Supabase service configuration");
  }
  return wrapCenterSettingsClient(createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }));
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

async function handler(req, res) {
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
    let billingPolicy = null;
    let engine = "v1";
    await mutateCenterSettings(supabase, centerId, (current) => {
      const next = settingsAfterAdminAccess(current, payload);
      modules = asRecord(next.seya).modules;
      billingPolicy = asRecord(next.seya).billingPolicy || null;
      engine = asRecord(next.seya).engine === "v2" ? "v2" : "v1";
      return next;
    }, { settingsOnly: true });
    return res.status(200).json({ ok: true, modules, billingPolicy, engine });
  } catch (error) {
    console.error("[seya/modules]", error instanceof Error ? error.message : error);
    return res.status(500).json({ ok: false, error: "Impossible d'enregistrer les options." });
  }
}

handler.settingsAfterAdminAccess = settingsAfterAdminAccess;
module.exports = handler;
