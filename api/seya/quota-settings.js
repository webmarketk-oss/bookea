/**
 * Pose un plafond Seya sur les réglages déjà en base.
 * Seuls le quota et l'interrupteur WhatsApp lié au plafond changent.
 */

const { rememberSeyaChange } = require("./settings-history");

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function limitValue(value) {
  if (value == null || value === "" || value === "unlimited") {
    return null;
  }
  const limit = Number(value);
  if (!Number.isFinite(limit)) {
    return null;
  }
  return Math.max(0, Math.floor(limit));
}

function settingsAfterQuotaChange(settings, conversationLimit, details = {}) {
  const current = asRecord(settings);
  const quota = asRecord(current.seyaQuota);
  const from = limitValue(quota.conversationLimit);
  const to = conversationLimit == null ? null : limitValue(conversationLimit);
  const explicitUnlimited = to == null;
  const explicitBlock = to === 0;
  if (
    from === to &&
    (quota.explicitUnlimited === true) === explicitUnlimited &&
    (quota.explicitBlock === true) === explicitBlock
  ) {
    return { changed: false, settings: current, quota: { ...quota, conversationLimit: from } };
  }
  const at = String(details.at || new Date().toISOString());
  const author = String(details.author || "super_admin");
  const reason =
    to == null ? "super_admin_unlimited" : to === 0 ? "super_admin_block" : "super_admin_pack";
  const nextQuota = {
    ...quota,
    conversationLimit: to,
    packLeads: to != null && to > 0 ? to : quota.packLeads,
    updatedAt: at,
    explicitUnlimited,
    explicitBlock,
    reason,
    lastChange:
      from === to
        ? quota.lastChange || null
        : { at, author, reason, from, to },
  };
  const next = {
    ...current,
    seya: {
      ...asRecord(current.seya),
      whatsappAgentEnabled: to !== 0,
    },
    seyaQuota: nextQuota,
  };
  delete next.seyaAccessHistory;
  return { changed: true, settings: next, quota: nextQuota };
}

async function commitCenterQuota(supabase, centerId, conversationLimit, details = {}) {
  const id = String(centerId || "").trim();
  if (!id) {
    throw new Error("Centre introuvable.");
  }
  let latest = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { data, error } = await supabase
      .from("centers")
      .select("id,settings,updated_at")
      .eq("id", id)
      .maybeSingle();
    if (error) {
      throw new Error(error.message);
    }
    if (!data?.id) {
      throw new Error("Centre introuvable.");
    }
    const at = String(details.at || new Date().toISOString());
    const preview = settingsAfterQuotaChange(data.settings, conversationLimit, {
      at,
      author: "super_admin",
    });
    if (!preview.changed) {
      return {
        changed: false,
        centerId: String(data.id),
        settings: asRecord(data.settings),
        quota: preview.quota,
      };
    }
    const author =
      typeof details.resolveAuthor === "function"
        ? await details.resolveAuthor()
        : String(details.author || "super_admin");
    const applied = settingsAfterQuotaChange(data.settings, conversationLimit, { at, author });
    const remembered = rememberSeyaChange(data.settings, applied.settings);
    const stamp = new Date().toISOString();
    let query = supabase
      .from("centers")
      .update({
        settings: require("./guard-center-update").withSettingsBaseline(
          remembered,
          data.settings && typeof data.settings === "object" ? data.settings : {},
        ),
        updated_at: stamp,
      })
      .eq("id", id);
    if (data.updated_at) {
      query = query.eq("updated_at", data.updated_at);
    }
    const { data: written, error: writeError } = await query.select("id");
    if (writeError) {
      throw new Error(writeError.message);
    }
    const saved = Array.isArray(written) ? written.length > 0 : Boolean(written?.id);
    if (saved) {
      return {
        changed: true,
        centerId: String(data.id),
        settings: remembered,
        quota: applied.quota,
      };
    }
    latest = data;
  }
  void latest;
  throw new Error("Le plafond n’a pas été enregistré.");
}

module.exports = {
  commitCenterQuota,
  settingsAfterQuotaChange,
};
