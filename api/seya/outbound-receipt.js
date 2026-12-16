/**
 * Empêche un second envoi WhatsApp si le processus s'arrête après l'appel
 * à Meta et avant l'enregistrement de la conversation.
 * Si la table n'existe pas encore, l'envoi actuel continue tel quel.
 * Aucun texte de message n'est stocké.
 */
const { createHash } = require("node:crypto");

const TABLE = "seya_outbound_receipts";
const CALLING_MS = 90 * 1000;
const PARK_MS = 12 * 60 * 60 * 1000;
const PARK_RETRY_ATTEMPTS = 9;

function isMissing(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    code === "PGRST204" ||
    /does not exist|schema cache|could not find the/i.test(message)
  );
}

function isDuplicate(error) {
  return String(error?.code || "") === "23505";
}

function replyDedupeKey(messageId, text) {
  const hash = createHash("sha256").update(String(text || "")).digest("hex").slice(0, 16);
  return `reply:${messageId || "in"}:${hash}`;
}

function ageMs(iso, now) {
  const at = Date.parse(iso || "");
  if (!Number.isFinite(at)) {
    return CALLING_MS + 1;
  }
  return now.getTime() - at;
}

async function readReceipt(supabase, centerId, dedupeKey) {
  const result = await supabase
    .from(TABLE)
    .select("status,provider_id,started_at,attempts")
    .eq("center_id", centerId)
    .eq("dedupe_key", dedupeKey)
    .maybeSingle();
  if (result?.error) {
    if (isMissing(result.error)) {
      return { bypass: true };
    }
    return { bypass: true };
  }
  return { row: result?.data || null };
}

function decideExisting(row, now) {
  const status = String(row?.status || "");
  if (status === "sent") {
    return { status: "sent", providerId: row.provider_id || "" };
  }
  if (status === "calling" && ageMs(row.started_at, now) < CALLING_MS) {
    return { status: "pending" };
  }
  if (status === "calling") {
    return { status: "uncertain" };
  }
  if (status === "needs_correction") {
    return { status: "needs_correction" };
  }
  if (status === "parked" && ageMs(row.started_at, now) < PARK_MS) {
    return { status: "pending" };
  }
  return null;
}

async function claimCalling(supabase, centerId, dedupeKey, now) {
  let prior = null;
  try {
    prior = await readReceipt(supabase, centerId, dedupeKey);
  } catch {
    prior = null;
  }
  const patch = { status: "calling", started_at: now.toISOString() };
  if (prior?.row?.status === "parked") {
    patch.attempts = PARK_RETRY_ATTEMPTS;
  }
  const claimed = supabase
    .from(TABLE)
    .update(patch)
    .eq("center_id", centerId)
    .eq("dedupe_key", dedupeKey)
    .in("status", ["reserved", "failed", "parked"]);
  if (!claimed || typeof claimed.select !== "function") {
    return { bypass: true };
  }
  const result = await claimed.select("status").maybeSingle();
  if (result?.error) {
    return isMissing(result.error) ? { bypass: true } : { bypass: true };
  }
  if (result?.data?.status === "calling") {
    return { status: "calling" };
  }
  const again = await readReceipt(supabase, centerId, dedupeKey);
  if (again.bypass) {
    return again;
  }
  return decideExisting(again.row, now) || { bypass: true };
}

async function reserveReceipt(supabase, centerId, dedupeKey, purpose, now) {
  if (typeof supabase?.from !== "function") {
    return { bypass: true };
  }
  let query;
  try {
    query = supabase.from(TABLE);
  } catch {
    return { bypass: true };
  }
  if (!query || typeof query.insert !== "function") {
    return { bypass: true };
  }
  let inserted;
  try {
    inserted = query.insert({
      center_id: centerId,
      dedupe_key: dedupeKey,
      purpose: purpose || "whatsapp",
      status: "reserved",
      attempts: 1,
      started_at: now.toISOString(),
    });
  } catch {
    return { bypass: true };
  }
  if (!inserted || typeof inserted.select !== "function") {
    return { bypass: true };
  }
  let result;
  try {
    result = await inserted.select("status,provider_id,started_at").maybeSingle();
  } catch {
    return { bypass: true };
  }
  if (result?.error) {
    if (isMissing(result.error)) {
      return { bypass: true };
    }
    if (isDuplicate(result.error)) {
      const existing = await readReceipt(supabase, centerId, dedupeKey).catch(() => ({ bypass: true }));
      if (existing.bypass || !existing.row) {
        return existing.bypass ? existing : { bypass: true };
      }
      return decideExisting(existing.row, now) || claimCalling(supabase, centerId, dedupeKey, now);
    }
    return { bypass: true };
  }
  if (result?.data?.status !== "reserved") {
    return { bypass: true };
  }
  return claimCalling(supabase, centerId, dedupeKey, now);
}

async function markReceipt(supabase, centerId, dedupeKey, patch) {
  const query = supabase.from(TABLE).update(patch).eq("center_id", centerId).eq("dedupe_key", dedupeKey);
  if (!query || typeof query.select !== "function") {
    return false;
  }
  const result = await query.select("status").maybeSingle();
  return !result?.error && result?.data?.status === patch.status;
}

async function markSent(supabase, centerId, dedupeKey, providerId) {
  const patch = {
    status: "sent",
    provider_id: providerId || null,
    sent_at: new Date().toISOString(),
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      if (await markReceipt(supabase, centerId, dedupeKey, patch)) {
        return true;
      }
    } catch {
      // un échec d'accusé ne doit pas relancer Meta
    }
  }
  return false;
}

async function claimVerifiedRetry(supabase, centerId, dedupeKey, now) {
  let query;
  try {
    query = supabase
      .from(TABLE)
      .update({
        status: "calling",
        attempts: 2,
        started_at: now.toISOString(),
      })
      .eq("center_id", centerId)
      .eq("dedupe_key", dedupeKey)
      .eq("status", "calling")
      .eq("attempts", 1);
  } catch {
    return { status: "uncertain" };
  }
  if (!query || typeof query.select !== "function") {
    return { status: "uncertain" };
  }
  let result;
  try {
    result = await query.select("status,attempts").maybeSingle();
  } catch {
    return { status: "uncertain" };
  }
  if (result?.error) {
    return { status: "uncertain" };
  }
  if (result?.data?.status === "calling" && Number(result.data.attempts) === 2) {
    return { status: "calling" };
  }
  return { status: "uncertain" };
}

async function claimParkResume(supabase, centerId, dedupeKey, now) {
  let query;
  try {
    query = supabase
      .from(TABLE)
      .update({
        status: "calling",
        attempts: PARK_RETRY_ATTEMPTS + 1,
        started_at: now.toISOString(),
      })
      .eq("center_id", centerId)
      .eq("dedupe_key", dedupeKey)
      .eq("status", "calling")
      .eq("attempts", PARK_RETRY_ATTEMPTS);
  } catch {
    return { status: "uncertain" };
  }
  if (!query || typeof query.select !== "function") {
    return { status: "uncertain" };
  }
  let result;
  try {
    result = await query.select("status,attempts").maybeSingle();
  } catch {
    return { status: "uncertain" };
  }
  if (result?.error) {
    return { status: "uncertain" };
  }
  if (
    result?.data?.status === "calling" &&
    Number(result.data.attempts) === PARK_RETRY_ATTEMPTS + 1
  ) {
    return { status: "calling" };
  }
  return { status: "uncertain" };
}

async function settlePermanent(supabase, centerId, dedupeKey, now) {
  let attempts = 1;
  try {
    const current = await readReceipt(supabase, centerId, dedupeKey);
    attempts = Number(current?.row?.attempts || 1);
  } catch {
    attempts = 1;
  }
  const terminal = attempts >= PARK_RETRY_ATTEMPTS;
  await markReceipt(
    supabase,
    centerId,
    dedupeKey,
    terminal
      ? { status: "needs_correction" }
      : { status: "parked", started_at: now.toISOString() },
  ).catch(() => false);
  return terminal;
}

async function safeConfirm(confirm) {
  if (typeof confirm !== "function") {
    return "unknown";
  }
  try {
    const verdict = await confirm();
    return verdict === "found" || verdict === "missing" ? verdict : "unknown";
  } catch {
    return "unknown";
  }
}

async function deliverOnce({ supabase, centerId, dedupeKey, purpose, send, confirm, now = new Date() }) {
  if (typeof send !== "function") {
    return { sent: false, reason: "no_send" };
  }
  if (!centerId || !dedupeKey) {
    return send();
  }
  let gate;
  try {
    gate = await reserveReceipt(supabase, centerId, dedupeKey, purpose, now);
  } catch {
    return send();
  }
  if (!gate || gate.bypass) {
    return send();
  }
  if (gate.status === "sent") {
    return {
      sent: true,
      recovered: true,
      via: "whatsapp",
      providerId: gate.providerId || "",
    };
  }
  if (gate.status === "pending") {
    return { sent: false, pending: true, reason: "pending" };
  }
  if (gate.status === "needs_correction") {
    return {
      sent: false,
      permanent: true,
      needsCorrection: true,
      reason: "needs_correction",
    };
  }
  if (gate.status === "uncertain") {
    const verdict = await safeConfirm(confirm);
    if (verdict === "found") {
      await markSent(supabase, centerId, dedupeKey, gate.providerId || "");
      return { sent: true, alreadyStored: true, recovered: true, via: "whatsapp" };
    }
    if (verdict === "missing") {
      const retry = await claimVerifiedRetry(supabase, centerId, dedupeKey, now);
      if (retry.status === "calling") {
        gate = retry;
      } else {
        const resumed = await claimParkResume(supabase, centerId, dedupeKey, now);
        if (resumed.status === "calling") {
          gate = resumed;
        } else {
          return { sent: false, uncertain: true, reason: "unconfirmed" };
        }
      }
    } else {
      return { sent: false, uncertain: true, reason: "unconfirmed" };
    }
  }
  if (gate.status !== "calling") {
    return send();
  }
  let result;
  try {
    result = await send();
  } catch (error) {
    await markReceipt(supabase, centerId, dedupeKey, { status: "failed" }).catch(() => false);
    throw error;
  }
  if (result?.sent) {
    await markSent(supabase, centerId, dedupeKey, result.providerId || result.id || "");
    return result;
  }
  if (result?.permanent) {
    const terminal = await settlePermanent(supabase, centerId, dedupeKey, now);
    return terminal
      ? { ...result, needsCorrection: true, reason: "needs_correction" }
      : result;
  }
  await markReceipt(supabase, centerId, dedupeKey, { status: "failed" }).catch(() => false);
  return result;
}

async function confirmOutboundText(supabase, centerId, conversation, text) {
  const needle = String(text || "").trim();
  if (!needle || typeof supabase?.from !== "function") {
    return "unknown";
  }
  const { isNearDuplicate } = require("./price");
  const hasText = (item) =>
    (item?.messages || []).some(
      (message) => message?.author === "seya" && isNearDuplicate(String(message.text || ""), needle),
    );
  try {
    const { loadCenterThread } = require("./conversation-source");
    const loaded = await loadCenterThread(supabase, centerId, {
      leadId: conversation?.leadId,
      phone: conversation?.phone,
    });
    if (loaded?.failed) {
      return "unknown";
    }
    if (loaded?.conversation) {
      return hasText(loaded.conversation) ? "found" : "missing";
    }
  } catch {
    return "unknown";
  }
  try {
    const { readCenterSeya } = require("./store");
    const { isSameSeyaConversation } = require("./conversation-key");
    const full = await readCenterSeya(supabase, centerId);
    const match = (full?.seya?.conversations || []).find((item) =>
      isSameSeyaConversation(item, conversation),
    );
    if (!match) {
      return "unknown";
    }
    return hasText(match) ? "found" : "missing";
  } catch {
    return "unknown";
  }
}

module.exports = {
  CALLING_MS,
  PARK_MS,
  PARK_RETRY_ATTEMPTS,
  confirmOutboundText,
  deliverOnce,
  replyDedupeKey,
};
