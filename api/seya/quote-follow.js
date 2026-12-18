/**
 * POST /api/seya/quote-follow
 * Envoie la relance devis d'un seul prospect. Réservé au Super Admin Bookéa.
 * Le cron continue d'envoyer les échéances dues, sans être appelé ici.
 */
const { createClient } = require("@supabase/supabase-js");
const { message } = require("./agent");
const { staffCanUseCenter } = require("./_staff-auth");
const { deliverOnce } = require("./outbound-receipt");
const { readCenterSeya, writeSeyaConversations } = require("./store");
const { sendOneQuoteFollowUp } = require("./v2/quote-due");
const whatsapp = require("./whatsapp");

function createServiceClient() {
  const { wrapCenterSettingsClient } = require("./guard-center-update");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Missing Supabase service configuration");
  }
  return wrapCenterSettingsClient(createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }));
}

function parseBody(body) {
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

function relation(value) {
  return Array.isArray(value) ? value[0] : value;
}

async function findTarget(supabase, payload) {
  const leadId = String(payload.leadId || "").trim();
  const centerId = String(payload.centerId || "").trim();
  if (leadId) {
    const { data, error } = await supabase
      .from("leads")
      .select("id,center_id")
      .eq("id", leadId)
      .maybeSingle();
    if (error) {
      throw new Error(error.message);
    }
    if (!data || (centerId && data.center_id !== centerId)) {
      return null;
    }
    return data;
  }
  const firstName = String(payload.firstName || "").trim();
  const lastName = String(payload.lastName || "").trim();
  if (!centerId || !firstName || !lastName) {
    return null;
  }
  const { data, error } = await supabase
    .from("leads")
    .select("id,center_id,clients!inner(first_name,last_name)")
    .eq("center_id", centerId)
    .eq("clients.first_name", firstName)
    .eq("clients.last_name", lastName)
    .limit(2);
  if (error) {
    throw new Error(error.message);
  }
  if (!Array.isArray(data) || data.length !== 1) {
    return data && data.length > 1 ? { ambiguous: true } : null;
  }
  return data[0];
}

async function rememberQuoteMessage(supabase, sent, text) {
  const { data: lead } = await supabase
    .from("leads")
    .select("id,center_id,clients(first_name,last_name)")
    .eq("id", sent.leadId || "")
    .maybeSingle();
  const client = relation(lead?.clients) || {};
  const { seya } = await readCenterSeya(supabase, sent.centerId);
  const conversations = Array.isArray(seya?.conversations) ? seya.conversations : [];
  const context = {
    leadId: sent.leadId,
    centerId: sent.centerId,
    firstName: client.first_name || sent.firstName || "",
    lastName: client.last_name || "",
    phone: sent.phone,
    treatment: sent.care || "",
  };
  const thread =
    whatsapp.findThread(conversations, sent.leadId, sent.phone) ||
    whatsapp.teamConversation(context, { id: sent.centerId, name: sent.centerName || "" }, seya);
  const next = {
    ...thread,
    leadId: thread.leadId || sent.leadId,
    centerId: sent.centerId,
    messages: [
      ...(thread.messages || []),
      { ...message("seya", text), delivery: "sent", waId: sent.providerId },
    ],
    sendError: null,
    sentVia: "whatsapp",
    updatedAt: new Date().toISOString(),
  };
  await writeSeyaConversations(supabase, sent.centerId, [next]);
}

function createQuoteFollowHandler({
  createSupabase = createServiceClient,
  send = whatsapp.sendSharedWhatsApp,
} = {}) {
  return async function handler(req, res) {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ ok: false, error: "method_not_allowed" });
    }
    try {
      const supabase = createSupabase();
      const payload = parseBody(req.body);
      const target = await findTarget(supabase, payload);
      if (target?.ambiguous) {
        return res.status(409).json({ ok: false, error: "Plusieurs prospects correspondent. Rien n'a été envoyé." });
      }
      if (!target?.id || !target.center_id) {
        return res.status(404).json({ ok: false, error: "Prospect introuvable." });
      }
      const access = await staffCanUseCenter(supabase, req, target.center_id);
      if (!access) {
        return res.status(401).json({ ok: false, error: "Connexion requise." });
      }
      if (!access.admin) {
        return res.status(403).json({ ok: false, error: "Seul le Super Admin Bookéa peut envoyer cette relance." });
      }
      const now = new Date();
      const sent = await sendOneQuoteFollowUp({
        supabase,
        centerId: target.center_id,
        leadId: target.id,
        now,
        deliver: (item) =>
          deliverOnce({
            supabase,
            centerId: item.centerId,
            dedupeKey: `quote:${item.leadId}:${item.step}:${item.dueOn}:proof`,
            purpose: "quote",
            now,
            send: () =>
              send(item.phone, item.message, {
                firstName: item.firstName,
                centerName: item.centerName,
                treatment: item.care,
                purpose: "quote",
                quoteTemplate: true,
                templateName: item.template,
              }),
          }),
      });
      if (!sent.ok) {
        return res.status(409).json({
          ok: false,
          reason: sent.reason || "not_sent",
          code: sent.code || null,
          template: sent.template || "",
          nextDueOn: sent.nextDueOn || "",
          error: sent.error || "La relance devis n'a pas été envoyée.",
        });
      }
      let stored = false;
      try {
        await rememberQuoteMessage(supabase, { ...sent, leadId: target.id, centerId: target.center_id }, sent.text);
        stored = true;
      } catch (storeError) {
        console.error(
          "[seya/quote-follow] conversation",
          storeError instanceof Error ? storeError.message : "store_failed",
        );
      }
      return res.status(200).json({
        ok: true,
        providerId: sent.providerId,
        template: sent.template,
        via: sent.via,
        nextDueOn: sent.nextDueOn,
        step: sent.step,
        delivery: "accepted",
        stored,
      });
    } catch (error) {
      console.error("[seya/quote-follow]", error instanceof Error ? error.message : "send_failed");
      return res.status(500).json({ ok: false, error: "Envoi impossible pour le moment." });
    }
  };
}

module.exports = createQuoteFollowHandler();
module.exports.createQuoteFollowHandler = createQuoteFollowHandler;
