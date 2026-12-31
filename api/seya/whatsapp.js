/* eslint-disable @typescript-eslint/no-require-imports */
const { createClient } = require("@supabase/supabase-js");
const { generateSeyaReply, hasAiKey } = require("./ai");
const { assignUsageFormula, conversationsForStore, snapshotPending, usageFormula } = require("./openai-usage");
const { keepV2Memory, selectLiveReply, tryLiveV2Reply } = require("./v2/live-reply");
const { moduleAllowed } = require("./v2/modules");
const { loadLatestQuoteSheet } = require("./v2/quote-sheet");
const {
  negotiationShouldRecord,
  quoteFactsForTurn,
  recordNegotiatedQuote,
} = require("./v2/quote-record");
const {
  applyPresenceResult,
  cancelOwnedAppointment,
  notePresence,
  recordSeyaCancellation,
  recordSeyaMove,
} = require("./v2/agenda-effect");
const {
  confirmationVarsAtSend,
  dropConfirmationReminder,
  rescheduleConfirmationReminder,
  usesConfirmationAgenda,
  wantsConfirm,
} = require("./v2/confirmation");
const { timezoneForCenter } = require("../../lib/center-timezone");
const { inferCareFamily, pickApprovedTemplate, resolveActiveFamily } = require("./care-family");
const { matchCenterResource, pickBookingResources } = require("./axis-resources");
const {
  authorizedRooms,
  losingBookingConflict,
  matchCatalogService,
  pickBookingAssignment,
  resolveOfferService,
} = require("./catalog-booking");
const {
  knownMotive,
  notifyCenterSeyaAction,
  scheduleNotifyEnabled,
  scheduleNotifyKey,
  scheduleNotifyReady,
  sendCallbackHandoff,
} = require("./center-notify");
const { TEMPLATE_ROLE_ORDER, templateSlotRoles } = require("./template-slots");
const { commercialProspectReply, withoutTeamQuestion } = require("./center-knowledge");
const { secureCommercialReply } = require("./commercial-guard");
const { policyFromCenter } = require("./v2/policy");
const { prospectText } = require("./vocabulary");
const {
  graphFailure,
  headerTextParameter,
  isGraphRecipient,
  sanitizeTemplateParameter,
  toGraphPhone,
  unsupportedTemplateReason,
} = require("./graph-error");
const { isNearDuplicate } = require("./price");
const {
  BILAN_DURATION_MINUTES,
  visitDurationMinutes,
  confirmedAppointmentReply,
  humanSlotReply,
  isSlotBusy,
  message,
  persistableConversations,
  pickSlotsForState,
  remainingOfferedSlots,
  readHours,
  startConversation,
  pickSlotsForMessage,
} = require("./agent");
const { dbStatusWhenSlotPositioned } = require("./booking-state");
const { isSameSeyaConversation } = require("./conversation-key");
const {
  loadPhoneHomes,
  resolveCenterFromPhone,
  rehomePhoneThread,
} = require("./center-route");
const { findOwnSeyaAppointment, slotDate, slotTime } = require("./own-appointment");
const { appointmentSlot } = require("../appointments/token-utils");
const {
  alreadyBookedReply,
  crmStatusFromLeadMessage,
  isAlreadyBookedElsewhere,
  visitAbsenceReplyWithoutMail,
} = require("./conversation");
const { canSeyaSetCrmStatus } = require("./crm-sync");
const { isCenterDiscussionStatus, withCrmStatus } = require("./booking-close");
const {
  isNewSeyaConversationBlocked,
  isSeyaOff,
  readCenterSeya,
  writeSeyaConversations,
} = require("./store");
const { activeLeadPause, stripBookingPush } = require("./lead-pause");
const { formatCenterAddress } = require("./center-facts");
const {
  advanceProspectTurn,
  applyProspectStatus,
  applySteeredTurn,
  pendingQuestionToSend,
  syncHandoffRecord,
} = require("./prospect-turn");
const {
  callbackAccepted,
  callbackReply,
  callbackSummary,
  persistCallbackRecord,
  recordCallbackRequest,
  refusesRecordedCallback,
} = require("./callback-handoff");
const { claimInboundMessage, settleInboundClaim } = require("./inbound-claim");
const { latestThreadForPhone, withConversationSource } = require("./conversation-source");
const { staffCanUseCenter } = require("./_staff-auth");
const { ensureSeyaQuotaProtection } = require("./protect-quota-install");

const GRAPH_VERSION = "v21.0";
const inboundLocks = new Map();
const EMPTY_SEYA_REPLY =
  "Je suis là. Dites-moi ce dont vous avez besoin, je vous réponds.";
const CALLBACK_NOTED_REPLY = "Votre demande de rappel est bien notée 😊";
const UNREADABLE_MEDIA_REPLY =
  "Je n’arrive pas à lire ce message. Pouvez-vous m’écrire en texte ce dont vous avez besoin ?";

async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method === "GET") {
    const mode = firstQueryValue(req.query["hub.mode"]);
    const token = firstQueryValue(req.query["hub.verify_token"]);
    const challenge = firstQueryValue(req.query["hub.challenge"]);
    const accepted = new Set(
      [process.env.WHATSAPP_VERIFY_TOKEN, process.env.META_VERIFY_TOKEN].filter(
        Boolean,
      ),
    );

    if (mode === "subscribe" && challenge && accepted.has(token)) {
      return res.status(200).send(challenge);
    }

    if (firstQueryValue(req.query.templates)) {
      const listed = await listTemplates().catch(() => ({ templates: [], error: true }));
      return res.status(200).json({
        ok: !listed.error,
        templates: listed.templates.map((item) => ({
          name: item.name,
          status: String(item.status || "").toUpperCase(),
          language: item.language || "",
          variables: templateVarCount(item),
          body:
            (item.components || []).find(
              (part) => String(part.type || "").toUpperCase() === "BODY",
            )?.text || "",
        })),
      });
    }

    let graph = null;
    try {
      graph = await diagnoseGraph();
    } catch {
      graph = { reachable: false, error: "probe_failed", diagnosis: "probe_failed" };
    }
    return res.status(200).json({
      ok: true,
      sharedNumber: true,
      number: displayNumber(),
      connected: Boolean(
        process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID,
      ),
      webhook: "/api/seya/whatsapp",
      graph,
      ai: hasAiKey(),
    });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  }

  await ensureSeyaQuotaProtection();

  try {
    const payload = parseBody(req.body);
    if (payload.action === "send" || payload.type === "outbound") {
      // Envoi depuis le numéro Bookea : réservé à l'équipe connectée du centre.
      const staff = await staffCanUseCenter(
        createServiceClient(),
        req,
        String(payload.centerId || "").trim(),
      );
      if (!staff) {
        return res.status(401).json({ sent: false, reason: "unauthorized", error: "Connexion requise." });
      }
      const result = await sendSharedWhatsApp(payload.phone, payload.text, {
        firstName: payload.firstName,
        centerName: payload.centerName,
        treatment: payload.treatment,
        campaign: payload.campaign,
        offerLabel: payload.offerLabel,
        family: payload.family,
        templateName: payload.templateName,
        preferTemplate: Boolean(payload.preferTemplate),
      });
      return res.status(result.sent ? 200 : 409).json(result);
    }

    const deliveries = extractDeliveryStatuses(payload);
    const incoming = coalesceIncoming(extractIncomingMessages(payload));
    if (!deliveries.length && !incoming.length) {
      return res.status(200).json({ received: true, handled: 0, deliveries: 0 });
    }
    const supabase = createServiceClient();
    if (deliveries.length) {
      await applyDeliveryReceipts(supabase, deliveries).catch((error) => {
        console.error(
          "[seya/inbound] accusé",
          error instanceof Error ? error.message : "accusé",
        );
      });
    }
    if (!incoming.length) {
      return res.status(200).json({ received: true, handled: 0, deliveries: deliveries.length });
    }
    const { acceptInboundBatch } = require("./inbound-queue");
    const accepted = await acceptInboundBatch(supabase, incoming, (message) =>
      handleIncomingQueued(supabase, message),
    );
    if (accepted.mode === "inline") {
      if ((accepted.results || []).some((item) => item?.retry)) {
        return res.status(503).json({ received: true, retry: true });
      }
      return res.status(200).json({
        received: true,
        handled: accepted.results.length,
        results: accepted.results,
      });
    }
    res.status(200).json({
      received: true,
      handled: incoming.length,
      queued: true,
    });
    const work = () =>
      accepted.work().catch((error) => {
        console.error(
          "[seya/inbound-queue]",
          error instanceof Error ? error.message : "queue_failed",
        );
      });
    if (!scheduleAfterAck(work)) {
      await work();
    }
    return;
  } catch (error) {
    console.error("[seya/whatsapp]", error);
    return res.status(500).json({ error: "Unable to handle WhatsApp message" });
  }
};

function scheduleAfterAck(work) {
  try {
    const vercel = require("@vercel/functions");
    if (typeof vercel.waitUntil === "function") {
      vercel.waitUntil(Promise.resolve().then(work));
      return true;
    }
  } catch {
    // Sans le paquet, le message déjà enregistré est repris par le cron.
  }
  return false;
}

const REPLY_RESUME_MAX = 8;
const REPLY_RESUME_WINDOW_MS = 50 * 1000;
let replyResumeLeft = REPLY_RESUME_MAX;
let replyResumeAt = 0;
const replyResumeSeen = new Set();

function beginReplyResume(now = new Date()) {
  if (now.getTime() - replyResumeAt < REPLY_RESUME_WINDOW_MS) {
    return;
  }
  replyResumeAt = now.getTime();
  replyResumeLeft = REPLY_RESUME_MAX;
  replyResumeSeen.clear();
}

/** Message entrant resté sans réponse pour une cause technique, reprise limitée. */
function replyResumeCandidate(conversation, now = new Date()) {
  const { resumeCandidate } = require("./continuity");
  return resumeCandidate(conversation, now);
}

async function resumeStoredFailures(supabase, conversations, now = new Date()) {
  if (!Array.isArray(conversations)) {
    return 0;
  }
  beginReplyResume(now);
  let resumed = 0;
  for (const conversation of conversations) {
    if (replyResumeLeft <= 0) {
      break;
    }
    const incoming = replyResumeCandidate(conversation, now);
    if (!incoming || replyResumeSeen.has(incoming.key)) {
      continue;
    }
    replyResumeSeen.add(incoming.key);
    replyResumeLeft -= 1;
    const { key, ...payload } = incoming;
    void key;
    try {
      await handleIncomingQueued(supabase, payload);
      resumed += 1;
    } catch (error) {
      console.error(
        "[seya/inbound] reprise",
        error instanceof Error ? error.message : "reprise",
      );
    }
  }
  if (resumed) {
    console.log("[seya/inbound] reprise", resumed);
  }
  return resumed;
}

async function resumeTableFailures(supabase, now = new Date()) {
  if (typeof supabase?.from !== "function") {
    return 0;
  }
  beginReplyResume(now);
  if (replyResumeLeft <= 0) {
    return 0;
  }
  let listed;
  try {
    listed = await supabase
      .from("seya_conversations")
      .select("data")
      .not("data->>sendError", "is", null)
      .limit(REPLY_RESUME_MAX);
  } catch (error) {
    console.error(
      "[seya/inbound] reprise",
      error instanceof Error ? error.message : "reprise",
    );
    return 0;
  }
  if (!listed || listed.error) {
    if (listed?.error) {
      console.error("[seya/inbound] reprise", listed.error.message || "reprise");
    }
    return 0;
  }
  const conversations = (listed.data || []).map((row) => row?.data).filter(Boolean);
  return resumeStoredFailures(supabase, conversations, now);
}

async function drainQueuedInbound(supabase) {
  const { drainDueInbound } = require("./inbound-queue");
  try {
    return await drainDueInbound(supabase, (message) => handleIncomingQueued(supabase, message));
  } finally {
    await resumeTableFailures(supabase).catch((error) => {
      console.error(
        "[seya/inbound] reprise",
        error instanceof Error ? error.message : "reprise",
      );
    });
  }
}

function parseBody(body) {
  if (!body) {
    return {};
  }
  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      return {};
    }
  }
  return body;
}

function displayNumber() {
  return (
    process.env.NEXT_PUBLIC_WHATSAPP_NUMBER ||
    process.env.WHATSAPP_DISPLAY_NUMBER ||
    "0629926249"
  ).trim();
}

function firstQueryValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function createServiceClient() {
  const { wrapCenterSettingsClient } = require("./guard-center-update");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Missing Supabase service configuration");
  }
  return wrapCenterSettingsClient(createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }));
}

function readCenterAddress(center) {
  return formatCenterAddress(center);
}

function last9Phone(value) {
  return String(value || "").replace(/\D/g, "").slice(-9);
}

function toWhatsAppIntl(phone) {
  return toGraphPhone(phone);
}

function alreadyHandledInbound(conversation, incoming) {
  const ids = conversation?.lastInboundIds || [];
  const knownId = Boolean(incoming.messageId && ids.includes(incoming.messageId));
  if (conversation?.sendError) {
    return false;
  }
  if (knownId) {
    return true;
  }
  const messages = conversation?.messages || [];
  const lastLeadIndex = [...messages]
    .map((item, index) => ({ item, index }))
    .reverse()
    .find(
      ({ item }) =>
        item.author === "lead" &&
        String(item.text || "").trim() === String(incoming.text || "").trim(),
    )?.index;
  if (lastLeadIndex == null) {
    return false;
  }
  const at = Date.parse(messages[lastLeadIndex].at || "");
  if (!Number.isFinite(at) || Date.now() - at >= 120000) {
    return false;
  }
  return messages
    .slice(lastLeadIndex + 1)
    .some((item) => item.author === "seya" && String(item.text || "").trim());
}

function outgoingWhatsAppTexts(followUps, draftedReply, previousSeya, inboundText) {
  const outgoing = followUps.length ? [...followUps] : draftedReply ? [draftedReply] : [];
  const inboundNeedsAnswer = Boolean(String(inboundText || "").trim());
  return outgoing.filter((text, index) => {
    if (!text) {
      return false;
    }
    if (/rendez-vous est (confirmé|enregistré)/i.test(text)) {
      return outgoing.findIndex((item) => item === text) === index;
    }
    const sameAsPrevious = String(text).trim() === String(previousSeya || "").trim();
    if (sameAsPrevious && !inboundNeedsAnswer) {
      return false;
    }
    return outgoing.findIndex((item) => isNearDuplicate(item, text)) === index;
  });
}

function leadMessageCount(conversation) {
  return (conversation?.messages || []).filter((item) => item.author === "lead").length;
}

function holdOutgoingAfterPause(fresh, answered, texts) {
  if (!fresh || leadMessageCount(fresh) <= leadMessageCount(answered)) {
    return texts;
  }
  const pause = activeLeadPause(fresh);
  return pause ? texts.map(stripBookingPush).filter(Boolean) : texts;
}

async function readFreshConversation(supabase, centerId, conversation) {
  const { seya } = await readCenterSeya(supabase, centerId);
  return (Array.isArray(seya?.conversations) ? seya.conversations : []).find((item) =>
    isSameSeyaConversation(item, conversation),
  );
}

function markDelivery(messages, sendResults) {
  const list = [...(messages || [])];
  let cursor = list.length - 1;
  for (let index = sendResults.length - 1; index >= 0; index -= 1) {
    while (cursor >= 0 && list[cursor]?.author !== "seya") {
      cursor -= 1;
    }
    if (cursor < 0) {
      break;
    }
    const result = sendResults[index];
    list[cursor] = {
      ...list[cursor],
      delivery: result?.sent ? "sent" : "failed",
      waId: result?.id || null,
    };
    cursor -= 1;
  }
  return list;
}

function replaceDraftWithSent(conversation, sentTexts) {
  const outgoing = (sentTexts || []).filter(Boolean);
  if (!outgoing.length) {
    return conversation;
  }
  const messages = [...(conversation?.messages || [])];
  const lastSeyaIndex = [...messages].map((item) => item.author).lastIndexOf("seya");
  if (lastSeyaIndex >= 0) {
    messages.splice(lastSeyaIndex, 1);
  }
  return {
    ...conversation,
    messages: [
      ...messages,
      ...outgoing.map((text) => message("seya", text)),
    ],
  };
}

function inboundTextFromWhatsApp(message) {
  const text = String(message?.text?.body || "").trim();
  if (text) {
    return { text, kind: "text" };
  }
  const button = String(
    message?.button?.text ||
      message?.interactive?.button_reply?.title ||
      message?.interactive?.list_reply?.title ||
      "",
  ).trim();
  if (button) {
    return { text: button, kind: "button" };
  }
  const caption = String(
    message?.image?.caption ||
      message?.video?.caption ||
      message?.document?.caption ||
      "",
  ).trim();
  if (caption) {
    return { text: caption, kind: "caption" };
  }
  if (message?.image) {
    return { text: "[photo]", kind: "image" };
  }
  if (message?.audio || message?.voice) {
    return { text: "[message vocal]", kind: "audio" };
  }
  if (message?.video) {
    return { text: "[vidéo]", kind: "video" };
  }
  if (message?.document) {
    return { text: "[document]", kind: "document" };
  }
  if (message?.sticker) {
    return { text: "[sticker]", kind: "sticker" };
  }
  if (message?.location) {
    return { text: "[localisation]", kind: "location" };
  }
  return { text: "", kind: "" };
}

const DELIVERY_RANK = { failed: 1, sent: 2, delivered: 3, read: 4 };

function canonicalDelivery(status) {
  const value = String(status || "").toLowerCase();
  return value === "sent" || value === "delivered" || value === "read" || value === "failed"
    ? value
    : "";
}

function deliveryAdvances(current, next) {
  if (next === "failed") {
    return !current || current === "sent";
  }
  return (DELIVERY_RANK[next] || 0) > (DELIVERY_RANK[current] || 0);
}

function deliveryStamp(timestamp) {
  const seconds = Number(timestamp);
  if (Number.isFinite(seconds) && seconds > 0) {
    return new Date(seconds * 1000).toISOString();
  }
  return new Date().toISOString();
}

function extractDeliveryStatuses(body) {
  const entries = Array.isArray(body?.entry) ? body.entry : [];
  return entries.flatMap((entry) =>
    (Array.isArray(entry?.changes) ? entry.changes : []).flatMap((change) =>
      (Array.isArray(change?.value?.statuses) ? change.value.statuses : [])
        .map((item) => ({
          id: String(item?.id || "").trim(),
          status: canonicalDelivery(item?.status),
          timestamp: item?.timestamp,
          recipientId: String(item?.recipient_id || ""),
        }))
        .filter((item) => item.id && item.status),
    ),
  );
}

async function applyDeliveryReceipts(supabase, statuses) {
  const results = [];
  for (const status of statuses || []) {
    try {
      results.push(await applyOneDelivery(supabase, status));
    } catch (error) {
      results.push({
        updated: false,
        error: error instanceof Error ? error.message : "accusé",
      });
    }
  }
  return results;
}

async function applyOneDelivery(supabase, status) {
  const waId = String(status?.id || "").trim();
  const next = canonicalDelivery(status?.status);
  const phoneKey = last9Phone(status?.recipientId);
  if (!waId || !next || phoneKey.length < 9 || typeof supabase?.from !== "function") {
    return { updated: false };
  }
  let query = supabase
    .from("seya_conversations")
    .select("id,data,updated_at")
    .eq("phone_last9", phoneKey)
    .order("last_activity_at", { ascending: false })
    .limit(1);
  const loaded = await query;
  if (loaded?.error || !loaded?.data?.[0]?.data) {
    return { updated: false };
  }
  const row = loaded.data[0];
  const conversation = row.data;
  const messages = Array.isArray(conversation.messages) ? conversation.messages : [];
  const index = messages.findIndex((item) => String(item?.waId || "") === waId);
  if (index < 0) {
    return { updated: false, reason: "unknown" };
  }
  if (!deliveryAdvances(messages[index].delivery, next)) {
    return { updated: false, reason: "stale" };
  }
  const patched = messages.slice();
  patched[index] = {
    ...patched[index],
    delivery: next,
    deliveryAt: deliveryStamp(status.timestamp),
  };
  const previous = row.updated_at ? String(row.updated_at) : "";
  const { nextConversationUpdatedAt } = require("./conversation-mirror");
  let write = supabase
    .from("seya_conversations")
    .update({
      data: { ...conversation, messages: patched },
      updated_at: nextConversationUpdatedAt(previous),
    })
    .eq("id", row.id);
  if (previous) {
    write = write.eq("updated_at", previous);
  }
  const saved = typeof write?.select === "function" ? await write.select("id") : await write;
  return { updated: !saved?.error && Array.isArray(saved?.data) && saved.data.length > 0, delivery: next };
}

function extractIncomingMessages(body) {
  const entries = Array.isArray(body?.entry) ? body.entry : [];
  return entries.flatMap((entry) =>
    (Array.isArray(entry.changes) ? entry.changes : []).flatMap((change) =>
      (Array.isArray(change?.value?.messages) ? change.value.messages : [])
        .map((item) => {
          const parsed = inboundTextFromWhatsApp(item);
          if (!item?.from || !parsed.text) {
            return null;
          }
          return {
            phone: item.from,
            text: parsed.text,
            kind: parsed.kind,
            messageId: item.id,
          };
        })
        .filter(Boolean),
    ),
  );
}

function coalesceIncoming(messages) {
  const groups = new Map();
  for (const item of messages || []) {
    const key = last9Phone(item.phone) || String(item.phone || "");
    const current = groups.get(key) || [];
    current.push(item);
    groups.set(key, current);
  }
  return [...groups.values()].map((group) => {
    const last = group[group.length - 1];
    const texts = group.map((item) => String(item.text || "").trim()).filter(Boolean);
    return {
      ...last,
      text: texts.join("\n"),
      kind: group.every((item) => item.kind === last.kind) ? last.kind : "text",
      messageIds: group.map((item) => item.messageId).filter(Boolean),
    };
  });
}

function isUnreadableMedia(kind) {
  return Boolean(kind) && !["text", "button", "caption"].includes(kind);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableSend(result) {
  if (!result || result.sent || result.permanent || result.needsCorrection) {
    return false;
  }
  const reason = String(result.reason || "");
  if (
    reason === "not_connected" ||
    reason === "template_required" ||
    reason === "template_unsupported" ||
    reason === "needs_correction" ||
    reason === "phone"
  ) {
    return false;
  }
  const code = Number(result.code);
  if (
    code === 190 ||
    code === 131026 ||
    code === 131030 ||
    graphFailure({ code }).kind === "permanent"
  ) {
    return false;
  }
  return true;
}

async function sendWithRetry(phone, text, extras, attempts = 3) {
  let last = { sent: false, reason: "send_failed" };
  for (let round = 0; round < attempts; round += 1) {
    try {
      last = await sendSharedWhatsApp(phone, text, extras);
    } catch (error) {
      last = {
        sent: false,
        reason: "send_failed",
        error: error instanceof Error ? error.message : "send_failed",
      };
    }
    if (last?.sent) {
      return last;
    }
    if (!isRetryableSend(last) || round === attempts - 1) {
      return last;
    }
    await wait(400 * (round + 1));
  }
  return last;
}

function deliveryAlert(stage, detail) {
  const reason = String(detail || "").trim();
  if (stage === "generate") {
    return reason
      ? `Seya n’a pas pu répondre (${reason}). Reprenez la conversation.`
      : "Seya n’a pas pu répondre. Reprenez la conversation.";
  }
  return reason
    ? `Seya n’a pas pu envoyer sa réponse WhatsApp : ${reason}. Reprenez la conversation.`
    : "Seya n’a pas pu envoyer sa réponse WhatsApp. Reprenez la conversation.";
}

async function handleIncomingQueued(supabase, incoming) {
  const key = last9Phone(incoming.phone) || String(incoming.phone || "");
  const run = (inboundLocks.get(key) || Promise.resolve()).then(
    () => processInbound(supabase, incoming),
    () => processInbound(supabase, incoming),
  );
  inboundLocks.set(
    key,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

function inboundLogFields(incoming) {
  const digits = String(incoming?.phone || "").replace(/\D/g, "");
  return {
    phone: digits ? `…${digits.slice(-4)}` : "",
    messageIds: incoming?.messageIds?.length
      ? incoming.messageIds
      : [incoming?.messageId].filter(Boolean),
  };
}

function readableCenterSettings(center, readError) {
  if (readError || !center?.id) {
    return false;
  }
  const settings = center.settings;
  return Boolean(settings) && typeof settings === "object" && !Array.isArray(settings);
}

function inboundShouldAlert(result) {
  if (!result) {
    return false;
  }
  if (result.error === "inbound_failed" || result.skipped === "settings_unreadable") {
    return true;
  }
  if (result.sent) {
    return false;
  }
  const skip = String(result.skipped || "");
  if (
    skip === "duplicate" ||
    skip === "in_progress" ||
    skip === "agent_disabled" ||
    skip === "conversation_cap" ||
    skip === "lead_pause" ||
    skip === "center_discussion" ||
    skip === "unknown_contact" ||
    skip === "retried_send"
  ) {
    return false;
  }
  return Boolean(result.error || skip === "send_failed");
}

function inboundAlertNote(result) {
  const stage = String(result?.stage || result?.skipped || "reponse");
  const detail = String(result?.errorDetail || result?.error || "")
    .replace(/\d{6,}/g, "")
    .slice(0, 120);
  return `entrant ${stage} ${detail}`.trim().slice(0, 180);
}

async function alertInboundFailure(supabase, result) {
  if (!inboundShouldAlert(result)) {
    return;
  }
  try {
    const { sendCritical } = require("./watch-mail");
    await sendCritical(supabase, {
      now: new Date(),
      anomaly: "inbound",
      metric: { failed: 1, note: inboundAlertNote(result) },
    });
  } catch (error) {
    console.error(
      "[seya/inbound] alerte",
      error instanceof Error ? error.message : "alerte",
    );
  }
}

function logInbound(incoming, result) {
  const outcome = result?.sent
    ? "replied"
    : result?.skipped || result?.error || "no_reply";
  console.info(
    "[seya/inbound]",
    JSON.stringify({
      ...inboundLogFields(incoming),
      centerId: result?.centerId || null,
      route: result?.route || null,
      outcome,
      status: result?.status || null,
      stage: result?.stage || null,
      error: result?.errorDetail || null,
    }),
  );
}

async function processInbound(supabase, incoming, deps = {}) {
  const handle = deps.handleIncoming || handleIncoming;
  const attempts = deps.attempts ?? 2;
  const trace = { stage: "start", centerId: null, sentTexts: [] };
  let lastError = null;
  try {
    for (let round = 0; round < attempts; round += 1) {
      try {
        const result = await handle(supabase, incoming, trace);
        logInbound(incoming, result);
        await alertInboundFailure(supabase, result);
        return result;
      } catch (error) {
        lastError = error;
        console.error(
          "[seya/inbound] failed",
          JSON.stringify({
            ...inboundLogFields(incoming),
            stage: trace.stage,
            round,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        if (trace.sentTexts.length || round === attempts - 1) {
          break;
        }
        await wait(deps.retryDelayMs ?? 800);
      }
    }
    const recorded = await recordFailedInbound(supabase, incoming, trace, lastError).catch(
      (recordError) => {
        console.error("[seya/inbound] record failed", recordError);
        return null;
      },
    );
    const result = {
      phone: incoming.phone,
      routed: Boolean(recorded),
      centerId: recorded?.centerId || trace.centerId,
      error: "inbound_failed",
      stage: trace.stage,
      errorDetail: lastError instanceof Error ? lastError.message : String(lastError || ""),
      sent: trace.sentTexts.length > 0,
    };
    logInbound(incoming, result);
    await alertInboundFailure(supabase, result);
    return result;
  } finally {
    await settleInboundClaim(supabase, trace);
  }
}

async function contextFromSeyaThread(supabase, phone) {
  const key = last9Phone(phone);
  if (key.length < 9) {
    return null;
  }
  // La table contient les conversations de tous les centres : une recherche par numéro suffit.
  let best = await latestThreadForPhone(supabase, key);
  if (best) {
    return threadContext(best, phone);
  }
  const { data, error } = await supabase.from("centers").select("id,settings");
  if (error) {
    throw new Error(error.message);
  }
  for (const center of data || []) {
    const list = asRecord(asRecord(center.settings).seya).conversations;
    for (const item of Array.isArray(list) ? list : []) {
      if (last9Phone(item?.phone) !== key) {
        continue;
      }
      const at = String(
        item.updatedAt || [...(item.messages || [])].reverse()[0]?.at || "",
      );
      if (!best || at > best.at) {
        best = { at, centerId: center.id, conversation: item };
      }
    }
  }
  if (!best) {
    return null;
  }
  return threadContext(best, phone);
}

function threadContext(best, phone) {
  const thread = best.conversation;
  return {
    centerId: best.centerId,
    clientId: null,
    leadId: thread.leadId || null,
    firstName: thread.firstName || "bonjour",
    lastName: thread.lastName || "",
    phone: thread.phone || phone,
    treatment: thread.treatment || "",
    campaign: thread.campaign || "",
    status: "Nouveau",
    recall_date: "",
  };
}

async function resolveInboundContext(supabase, phone) {
  let homes = [];
  try {
    homes = await loadPhoneHomes(supabase, phone);
  } catch (error) {
    console.error("[seya/inbound] crm route failed", error);
  }
  let thread = null;
  try {
    thread = await contextFromSeyaThread(supabase, phone);
  } catch (error) {
    console.error("[seya/inbound] thread route failed", error);
  }
  const threadCenter = thread?.centerId || "";
  const threadOwned = Boolean(
    threadCenter && homes.some((home) => home.centerId === threadCenter),
  );
  if (homes.length || threadOwned) {
    try {
      const context = await resolveCenterFromPhone(supabase, phone, {
        preferCenterId: threadOwned ? threadCenter : undefined,
      });
      if (context) {
        return { context, route: "crm" };
      }
    } catch (error) {
      console.error("[seya/inbound] crm route failed", error);
    }
  }
  return thread
    ? { context: thread, route: "thread" }
    : { context: null, route: "none" };
}

async function saveCenterThreads(supabase, center, conversations) {
  if (center?._pilotThread) {
    const pending = snapshotPending(conversations);
    const wrote = await require("./due-queue").writePilotConversations(
      supabase,
      center,
      pending.length ? conversationsForStore(conversations) : conversations,
    );
    if (wrote?.ok) {
      if (pending.length) {
        await require("./settings-write")
          .recordOpenAiRollup(supabase, center.id, pending)
          .catch((error) => {
            console.error(
              "[seya/openai] cumul",
              error instanceof Error ? error.message : "ecriture_refusee",
            );
          });
      }
      return;
    }
  }
  await writeSeyaConversations(supabase, center.id, conversations);
}

async function recordFailedInbound(supabase, incoming, trace, error) {
  const centerId =
    trace.centerId || (await contextFromSeyaThread(supabase, incoming.phone))?.centerId;
  if (!centerId) {
    return null;
  }
  const { seya } = await readCenterSeya(supabase, centerId);
  const conversations = Array.isArray(seya.conversations) ? seya.conversations : [];
  const key = last9Phone(incoming.phone);
  const thread = conversations.find((item) => last9Phone(item.phone) === key);
  if (!thread) {
    return null;
  }
  const ids = [incoming.messageId, ...(incoming.messageIds || [])].filter(Boolean);
  const messages = [...(thread.messages || [])];
  const known = ids.some((id) => (thread.lastInboundIds || []).includes(id));
  if (!known) {
    messages.push(message("lead", incoming.text));
  }
  for (const text of trace.sentTexts) {
    const last = messages[messages.length - 1];
    if (
      last?.author === "seya" &&
      String(last.text || "").trim() === String(text || "").trim()
    ) {
      continue;
    }
    messages.push({ ...message("seya", text), delivery: "sent" });
  }
  const detail = error instanceof Error ? error.message : "erreur technique";
  const next = {
    ...thread,
    messages,
    lastInboundIds: [...new Set([...(thread.lastInboundIds || []), ...ids])].slice(-40),
    sendError: trace.sentTexts.length ? null : deliveryAlert("generate", detail),
    updatedAt: new Date().toISOString(),
  };
  await writeSeyaConversations(supabase, centerId, [
    next,
    ...conversations.filter((item) => !isSameSeyaConversation(item, next)),
  ]);
  return { centerId };
}

async function generateSeyaReplyWithRetry(args) {
  try {
    return await generateSeyaReply(args);
  } catch (error) {
    console.error("[seya/whatsapp] generate retry", error);
    return generateSeyaReply(args);
  }
}

/** Conversation sans le message d'accueil automatique (envoi ou réception gérés par l'équipe). */
function teamConversation(context, center, seya) {
  return {
    ...startConversation({ ...context, centerId: center.id }, center.name, seya),
    messages: [],
    status: "En cours",
    welcomeSendAt: null,
  };
}

function findThread(conversations, leadId, phone) {
  const phoneKey = last9Phone(phone);
  return (
    (leadId && conversations.find((item) => item.leadId === leadId)) ||
    (phoneKey.length >= 9 && conversations.find((item) => last9Phone(item.phone) === phoneKey)) ||
    null
  );
}

async function recordInboundWithoutReply(supabase, center, seya, context, incoming) {
  const conversations = Array.isArray(seya.conversations) ? seya.conversations : [];
  const existing =
    findThread(conversations, context.leadId, incoming.phone) ||
    teamConversation(context, center, seya);
  if (incoming.messageId && (existing.lastInboundIds || []).includes(incoming.messageId)) {
    return false;
  }
  const next = {
    ...existing,
    centerId: center.id,
    messages: [...(existing.messages || []), message("lead", incoming.text)],
    lastInboundIds: [...(existing.lastInboundIds || []), incoming.messageId]
      .filter(Boolean)
      .slice(-40),
    welcomeSendAt: null,
    quotaBlocked: incoming.quotaBlocked === true ? true : existing.quotaBlocked === true,
    updatedAt: new Date().toISOString(),
  };
  const stamped = context.crmLoaded
    ? withCrmStatus(next, context.status, context.recall_date)
    : next;
  await saveCenterThreads(supabase, center, [stamped]);
  return true;
}

function centerOwnsDiscussion(context, conversation) {
  if (context?.crmLoaded) {
    return isCenterDiscussionStatus(context.status);
  }
  return isCenterDiscussionStatus(conversation?.crmStatus);
}

async function handleIncoming(
  supabase,
  incoming,
  trace = { stage: "start", centerId: null, sentTexts: [] },
) {
  trace.stage = "route";
  const { context, route } = await resolveInboundContext(supabase, incoming.phone);
  if (!context) {
    return {
      phone: incoming.phone,
      routed: false,
      route,
      skipped: "unknown_contact",
    };
  }
  trace.centerId = context.centerId;
  context.messageAt = new Date().toISOString();
  await rehomePhoneThread(supabase, incoming.phone, context.centerId).catch(
    (error) => {
      console.error("[seya/whatsapp] rehome", error);
    },
  );

  trace.stage = "load_center";
  // Une fiche allégée absente ou illisible ne doit jamais empêcher la réponse.
  let center = null;
  try {
    const loadedHead = require("./conversation-source").loadCenterHead;
    if (typeof loadedHead === "function") {
      center = await loadedHead(supabase, context.centerId);
    }
  } catch (headError) {
    console.error(
      "[seya/inbound] fiche",
      headError instanceof Error ? headError.message : "fiche",
    );
    center = null;
  }
  let error = null;
  if (!center) {
    const loaded = await supabase
      .from("centers")
      .select("id,name,email,phone,settings,address_line1,address_line2,city,postal_code")
      .eq("id", context.centerId)
      .maybeSingle();
    center = loaded.data;
    error = loaded.error;
  }

  if (!readableCenterSettings(center, error)) {
    throw new Error("settings_unreadable");
  }

  const publicSettings = asRecord(asRecord(center.settings).public);
  const seyaBase = asRecord(asRecord(center.settings).seya);
  let sourced = null;
  const { centerIndexReady } = require("./due-queue");
  if (await centerIndexReady(supabase, center.id)) {
      const { countPeriodConversations, loadCenterThread } = require("./conversation-source");
      const loaded = await loadCenterThread(supabase, center.id, {
        leadId: context.leadId,
        phone: incoming.phone,
      });
      const periodCount = await countPeriodConversations(supabase, center.id, center.settings);
      if (!loaded.failed && periodCount != null) {
        sourced = {
          ...seyaBase,
          conversations: loaded.conversation ? [loaded.conversation] : [],
        };
        center._pilotThread = true;
        center._periodCount = periodCount;
      }
  }
  if (!sourced) {
    let fallbackBase = seyaBase;
    if (center._withoutConversations) {
      const full = await supabase
        .from("centers")
        .select("settings")
        .eq("id", center.id)
        .maybeSingle();
      if (full.data?.settings) {
        center.settings = full.data.settings;
        fallbackBase = asRecord(asRecord(full.data.settings).seya);
      }
    }
    sourced = await withConversationSource(supabase, center.id, fallbackBase);
  }
  const seya = {
    ...sourced,
    catalogServices: Array.isArray(publicSettings.services)
      ? publicSettings.services
      : [],
    centerName: center.name,
  };
  if (isSeyaOff(seya, center.name, center.settings)) {
    // Seya éteinte : pas de réponse automatique, mais le message est gardé pour l'équipe (Seya CRM).
    const recorded = await recordInboundWithoutReply(supabase, center, seya, context, incoming);
    return {
      phone: incoming.phone,
      routed: true,
      centerId: center.id,
      skipped: "agent_disabled",
      recorded,
    };
  }

  const conversations = Array.isArray(seya.conversations) ? seya.conversations : [];
  const phoneKey = last9Phone(incoming.phone);
  let existing =
    conversations.find((item) => item.leadId === context.leadId) ||
    conversations.find((item) => last9Phone(item.phone) === phoneKey);
  if (!existing) {
    if (
      isNewSeyaConversationBlocked(
        center.settings,
        conversations,
        null,
        center.name,
        center._periodCount,
      )
    ) {
      const recorded = await recordInboundWithoutReply(supabase, center, seya, context, {
        ...incoming,
        quotaBlocked: true,
      });
      return {
        phone: incoming.phone,
        routed: true,
        centerId: center.id,
        skipped: "conversation_cap",
        recorded,
      };
    }
    existing = startConversation(
      { ...context, centerId: center.id },
      center.name,
      seya,
    );
  }
  if (
    existing.quotaBlocked &&
    isNewSeyaConversationBlocked(
      center.settings,
      conversations,
      null,
      center.name,
      center._periodCount,
    )
  ) {
    const recorded = await recordInboundWithoutReply(supabase, center, seya, context, {
      ...incoming,
      quotaBlocked: true,
    });
    return {
      phone: incoming.phone,
      routed: true,
      centerId: center.id,
      skipped: "conversation_cap",
      recorded,
    };
  }
  if (existing.quotaBlocked) {
    existing.quotaBlocked = false;
  }
  existing.centerId = center.id;
  if (context.crmLoaded) {
    existing = withCrmStatus(existing, context.status, context.recall_date);
  }
  const inboundIds = [
    ...(existing.lastInboundIds || []),
    incoming.messageId,
    ...((incoming.messageIds || [])),
  ]
    .filter(Boolean)
    .filter((id, index, list) => list.indexOf(id) === index)
    .slice(-40);

  const knownInboundId = Boolean(
    incoming.messageId && (existing.lastInboundIds || []).includes(incoming.messageId),
  );
  const lastSpoken = [...(existing.messages || [])].reverse().find((item) => String(item?.text || "").trim());
  const resumeUnanswered = incoming.resume === true && lastSpoken?.author === "lead";
  if (!resumeUnanswered && alreadyHandledInbound(existing, incoming) && !existing.sendError) {
    return {
      phone: incoming.phone,
      routed: true,
      centerId: center.id,
      skipped: "duplicate",
    };
  }

  const alreadyClaimed =
    trace.inboundClaim === "claimed" && trace.claimMessageId === incoming.messageId;
  if (!alreadyClaimed && incoming.messageId) {
    const claim = await claimInboundMessage(supabase, {
      messageId: incoming.messageId,
      centerId: center.id,
    });
    if (claim.state === "duplicate") {
      return {
        phone: incoming.phone,
        routed: true,
        centerId: center.id,
        skipped: claim.inProgress ? "in_progress" : "duplicate",
        retry: Boolean(claim.inProgress),
      };
    }
    if (claim.state === "claimed") {
      trace.inboundClaim = "claimed";
      trace.claimMessageId = incoming.messageId;
      trace.claimVia = claim.via || "table";
    }
  }

  if (centerOwnsDiscussion(context, existing)) {
    const recorded = await recordInboundWithoutReply(supabase, center, seya, context, incoming);
    return {
      phone: incoming.phone,
      routed: true,
      centerId: center.id,
      skipped: "center_discussion",
      recorded,
    };
  }

  const sendExtras = {
    firstName: context.firstName,
    centerName: center.name,
    treatment: existing.qualification?.need || context.treatment || "",
  };

  const lastMessage = [...(existing.messages || [])].reverse()[0];
  let recordedLead = null;
  if (
    (existing.sendError || incoming.resume) &&
    knownInboundId &&
    lastMessage?.author === "lead" &&
    String(lastMessage.text || "").trim() === String(incoming.text || "").trim()
  ) {
    recordedLead = lastMessage;
    existing.messages = (existing.messages || []).slice(0, -1);
    existing.sendError = null;
  }
  if (existing.sendError && knownInboundId) {
    const lastSeya =
      lastMessage?.author === "seya" && String(lastMessage.text || "").trim()
        ? lastMessage
        : null;
    if (lastSeya?.text) {
      trace.stage = "send";
      const retried = await sendWithRetry(incoming.phone, lastSeya.text, sendExtras);
      if (retried.sent) {
        trace.sentTexts.push(lastSeya.text);
        existing.sendError = null;
        existing.lastInboundIds = inboundIds;
        await saveCenterThreads(supabase, center, [
          existing,
          ...conversations.filter((item) => !isSameSeyaConversation(item, existing)),
        ]);
        return {
          phone: incoming.phone,
          routed: true,
          centerId: center.id,
          skipped: "retried_send",
          sent: true,
        };
      }
      return {
        phone: incoming.phone,
        routed: true,
        centerId: center.id,
        skipped: "send_failed",
        sent: false,
        error: existing.sendError,
      };
    }
  }

  existing.lastInboundIds = inboundIds;
  if (incoming.resume) {
    const { resumeAttempts } = require("./continuity");
    existing.continuityResume = {
      attempts: resumeAttempts(existing) + 1,
      at: new Date().toISOString(),
    };
  }
  const previousSeya = [...(existing.messages || [])]
    .reverse()
    .find((item) => item.author === "seya")?.text || "";

  if (isUnreadableMedia(incoming.kind)) {
    const next = {
      ...existing,
      relanceCount: 0,
      welcomeSendAt: null,
      sendError: null,
      messages: [
        ...(existing.messages || []),
        message("lead", incoming.text),
        message("seya", UNREADABLE_MEDIA_REPLY),
      ],
      updatedAt: new Date().toISOString(),
    };
    trace.stage = "send";
    const sent = await sendWithRetry(incoming.phone, UNREADABLE_MEDIA_REPLY, sendExtras);
    if (sent.sent) {
      trace.sentTexts.push(UNREADABLE_MEDIA_REPLY);
    }
    next.sendError = sent.sent ? null : deliveryAlert("send", sent.error || sent.reason);
    trace.stage = "save";
    await saveCenterThreads(supabase, center, [
      next,
      ...conversations.filter((item) => !isSameSeyaConversation(item, next)),
    ]);
    return {
      phone: incoming.phone,
      routed: true,
      centerId: center.id,
      leadId: context.leadId,
      status: next.status,
      skipped: "unreadable_media",
      sent: Boolean(sent.sent),
    };
  }

  const hours = readHours(center.settings);
  let appointments = [];
  try {
    const [{ data: rooms }] = await Promise.all([
      supabase.from("rooms").select("id,name").eq("center_id", center.id),
    ]);
    seya.agendaRooms = rooms || [];
    seya.agendaPlanning = center.settings?.agenda?.team || seya.agendaPlanning || null;
    appointments = await loadCenterAppointments(supabase, center.id);
  } catch (loadError) {
    console.error("[seya/whatsapp] appointments failed", loadError);
  }

  let result;
  trace.stage = "generate";
  try {
    const offeredSlots = pickSlotsForMessage(
      appointments,
      hours,
      existing,
      incoming.text,
      undefined,
      seya,
    );
    let quote = "";
    let quoteSheet = null;
    if (seya?.engine === "v2" && moduleAllowed(seya, "quotes") && context.leadId) {
      try {
        quoteSheet = await loadLatestQuoteSheet(supabase, context.leadId);
        quote = quoteFactsForTurn(quoteSheet);
      } catch (quoteError) {
        console.error("[seya/whatsapp] quote", quoteError);
      }
    }
    const v2 = await tryLiveV2Reply({
      center,
      seya,
      conversation: existing,
      text: incoming.text,
      appointments,
      slots: offeredSlots,
      now: new Date(),
      quote,
      quoteSheet,
      crm: context.crmLoaded
        ? {
            status: context.status,
            recall_date: context.recall_date,
            comment: context.latestComment,
            updatedAt: context.updatedAt || "",
          }
        : null,
    }).catch((v2Error) => {
      console.error("[seya/whatsapp] v2", v2Error);
      return null;
    });
    result = await selectLiveReply(v2, () =>
      generateSeyaReplyWithRetry({
        conversation: existing,
        text: incoming.text,
        seya,
        slots: offeredSlots,
        appointments,
        hours,
        centerName: center.name,
        centerAddress: readCenterAddress(center),
        centerId: center.id,
      }),
    );
    if (result?.via !== "v2") {
      keepV2Memory(result, existing);
    }
  } catch (generateError) {
    console.error("[seya/whatsapp] generate failed", generateError);
    const next = {
      ...existing,
      relanceCount: 0,
      welcomeSendAt: null,
      sendError: deliveryAlert(
        "generate",
        generateError instanceof Error ? generateError.message : "erreur technique",
      ),
      messages: [...(existing.messages || []), message("lead", incoming.text)],
      updatedAt: new Date().toISOString(),
    };
    const fallbackSent = await sendWithRetry(
      incoming.phone,
      EMPTY_SEYA_REPLY,
      sendExtras,
    );
    if (fallbackSent.sent) {
      trace.sentTexts.push(EMPTY_SEYA_REPLY);
      next.messages = [
        ...next.messages,
        { ...message("seya", EMPTY_SEYA_REPLY), delivery: "sent" },
      ];
      next.sendError = null;
    }
    trace.stage = "save";
    await saveCenterThreads(supabase, center, [
      next,
      ...conversations.filter((item) => !isSameSeyaConversation(item, next)),
    ]);
    return {
      phone: incoming.phone,
      routed: true,
      centerId: center.id,
      leadId: context.leadId,
      status: next.status,
      error: "generate_failed",
      sent: Boolean(fallbackSent.sent),
    };
  }

  const next = result.conversation;
  if (recordedLead) {
    const leadIndex = (next.messages || [])
      .map((item) => item.author)
      .lastIndexOf("lead");
    if (leadIndex >= 0) {
      next.messages[leadIndex] = {
        ...next.messages[leadIndex],
        id: recordedLead.id,
        at: recordedLead.at,
      };
    }
  }
  next.lastRelanceAt = next.lastRelanceAt || existing.lastRelanceAt;
  next.relanceCount = 0;
  next.welcomeSendAt = null;
  next.lastInboundIds = inboundIds;

  let draftedReply =
    [...(result.conversation.messages || [])]
      .reverse()
      .find((item) => item.author === "seya")?.text || "";
  const recentLeadTexts = (next.messages || [])
    .filter((item) => item.author === "lead")
    .slice(-4)
    .map((item) => String(item.text || ""));
  const declaredElsewhere = recentLeadTexts.some((item) =>
    isAlreadyBookedElsewhere(item),
  );
  if (
    declaredElsewhere &&
    (result.shouldBook ||
      /je (vous )?propose|lequel vous irait|début de semaine|fin de semaine|\d{1,2}h\d{2}/i.test(
        draftedReply,
      ))
  ) {
    const note = alreadyBookedReply(incoming.text);
    draftedReply = note;
    result.shouldBook = null;
    next.status = next.qualification?.need ? "Qualifié" : next.status || "En cours";
    next.proposedSlots = [];
    next.bookingState = {
      ...(next.bookingState || {}),
      pendingQuestion: "no_slots",
      lastOfferedSlots: [],
      appointmentStatus: "declared_elsewhere",
    };
    next.teamNotes = {
      ...(next.teamNotes || {}),
      bookedElsewhere: {
        text: String(incoming.text || "").trim().slice(0, 200),
        at: new Date().toISOString(),
      },
    };
    const seyaIndex = (next.messages || []).map((item) => item.author).lastIndexOf("seya");
    if (seyaIndex >= 0) {
      next.messages[seyaIndex] = { ...next.messages[seyaIndex], text: note };
    }
  }
  const followUps = [];
  let confirmationDelivered = false;
  let deliveredConfirmText = "";
  const prospectFactsBeforeSteer = next.prospectFacts;
  const prospectFlags = {
    bookingOpen: Boolean(
      (next.proposedSlots || []).length ||
      next.bookingState?.pendingQuestion ||
      (next.bookingState?.lastOfferedSlots || []).length ||
      result.shouldBook
    ),
    commercialOpen: /devis/i.test(String(next.crmStatus || context.status || ""))
      || next.prospectFacts?.askedPrice === true
      || Boolean(next.quoteSheet)
      || next.v2Memory?.negotiationOpen === true,
  };
  const earlySteer = advanceProspectTurn({
    text: incoming.text,
    previousSeya,
    center,
    facts: prospectFactsBeforeSteer,
    draft: draftedReply,
    status: next.crmStatus || context.status || "",
    firstName: next.firstName,
    offer: next.qualification?.need || next.treatment || "",
    history: next.messages,
    keepModelReply: result?.via === "v2",
    ...prospectFlags,
  });
  if (earlySteer.blockBooking) {
    result.shouldBook = null;
  }
  const wantedSlot = result.shouldBook;
  if (wantedSlot) {
    try {
      const booking = await bookSeyaAppointment(
        supabase,
        center.id,
        context,
        next,
        wantedSlot,
        seya,
        existing.bookedSlot,
      );
      if (booking?.saved !== true) {
        throw new Error("slot_not_saved");
      }
      if (next.v2Memory?.recoveryOpen === true || existing.v2Memory?.recoveryOpen === true) {
        next.v2Memory = {
          ...(existing.v2Memory || {}),
          ...(next.v2Memory || {}),
          appointmentRecorded: true,
          recoveryOpen: false,
        };
      }
      if (booking.already === true) {
        next.status = existing.status || "RDV pris";
        next.bookedSlot = existing.bookedSlot || wantedSlot;
        next.proposedSlots = [];
        if (booking.leadId) {
          next.leadId = next.leadId || booking.leadId;
        }
      } else {
      if (booking.leadId) {
        next.leadId = next.leadId || booking.leadId;
        if (booking.leadStatus) {
          Object.assign(next, withCrmStatus(next, booking.leadStatus, null));
        }
      }
      next.bookedSlot = wantedSlot;
      next.proposedSlots = [];
      const confirmText = confirmedAppointmentReply({
        slot: wantedSlot,
        centerName: center.name,
        centerAddress: readCenterAddress(center),
        brief: seya.brief,
        confirmationEnabled: seya?.confirmation?.enabled === true,
        confirmationGranted: moduleAllowed(seya, "confirmation"),
      });
      const alreadyConfirmed = Boolean(booking?.already) && existing.status === "RDV confirmé";
      let confirmation = alreadyConfirmed ? "already" : "pending";
      if (!booking?.crmPending && !alreadyConfirmed) {
        confirmation = await deliverBookingConfirmation(supabase, center.id, next, confirmText);
        if (confirmation === "sent") {
          confirmationDelivered = true;
          deliveredConfirmText = confirmText;
          draftedReply = confirmText;
          const checkingIndex = (next.messages || []).map((item) => item.author).lastIndexOf("seya");
          if (checkingIndex >= 0) {
            next.messages[checkingIndex] = { ...next.messages[checkingIndex], text: confirmText };
          }
          next.messages = [
            ...(next.messages || []),
            { author: "seya", text: confirmText, at: new Date().toISOString() },
          ];
        }
      }
      if (booking?.crmPending || confirmation === "pending") {
        next.crmPending = true;
        next.status = existing.status === "RDV confirmé" ? existing.status : "RDV pris";
        if (next.bookingState) {
          next.bookingState.lastOfferedSlots = [];
          next.bookingState.appointmentStatus = "recorded";
          next.bookingState.pendingQuestion = null;
        }
      } else {
        next.crmPending = false;
        next.status = "RDV pris";
        if (confirmation === "stopped") {
          next.sendError = "needs_correction";
        }
        if (next.bookingState) {
          next.bookingState.lastOfferedSlots = [];
          next.bookingState.appointmentStatus = "confirmed";
          next.bookingState.pendingQuestion = null;
        }
      }
      if (!booking?.moved && (confirmation === "sent" || confirmation === "already") && !(booking?.already && existing.centerNotifyKey)) {
        const bookedMail = await notifyCenterSeyaAction({
          center,
          seya,
          conversation: next,
          kind: "booked",
          slot: wantedSlot,
        }).catch((error) => {
          console.error("[seya/whatsapp] center notify booked", error);
          return { conversation: next };
        });
        if (bookedMail?.conversation?.centerNotifyKey) {
          next.centerNotifyKey = bookedMail.conversation.centerNotifyKey;
        }
      }
      const moveKey = scheduleNotifyKey("moved", booking?.appointmentId, wantedSlot, booking?.previousSlot || existing.bookedSlot);
      const moveReady = scheduleNotifyReady({
        enabled: scheduleNotifyEnabled(seya?.confirmation, "move"),
        agendaUpdated: booking?.moved === true,
        crmUpdated: booking?.moved === true && booking?.crmPending !== true,
        already: existing.centerNotifyKey === moveKey,
      });
      if (moveReady.send) {
        const movedMail = await notifyCenterSeyaAction({
          center,
          seya,
          conversation: next,
          kind: "moved",
          slot: wantedSlot,
          previousSlot: booking?.previousSlot || existing.bookedSlot,
          motive: knownMotive(incoming.text),
          appointmentId: booking?.appointmentId,
        }).catch((error) => {
          console.error("[seya/whatsapp] center notify moved", error);
          return { conversation: next };
        });
        if (movedMail?.conversation?.centerNotifyKey) {
          next.centerNotifyKey = movedMail.conversation.centerNotifyKey;
        }
      }
      if (booking?.moved === true) {
        const shifted = rescheduleConfirmationReminder(
          next,
          booking.agenda,
          seya?.confirmation,
          timezoneForCenter(center) || "Europe/Paris",
        );
        next.confirmationDueAt = shifted.confirmationDueAt;
        next.confirmationReminder = shifted.confirmationReminder;
        next.confirmationNotices = shifted.confirmationNotices;
        next.confirmationReceipts = shifted.confirmationReceipts;
        next.v2Memory = shifted.v2Memory;
        if (!shifted.confirmationDueAt) delete next.confirmationDueAt;
        if (!shifted.confirmationReminder) delete next.confirmationReminder;
        if (!shifted.confirmationNotices) delete next.confirmationNotices;
        if (!shifted.confirmationReceipts) delete next.confirmationReceipts;
        if (!shifted.v2Memory) delete next.v2Memory;
      }
      if (confirmation === "sent" && result.depositNotice) {
        followUps.push(result.depositNotice);
      }
      }
      await stampSeyaAutomation(supabase, center, seya, next, booking?.appointmentId, "booked");
    } catch (bookError) {
      console.error("[seya/whatsapp] book failed", bookError);
      if (bookError?.code === "crm_not_saved" || bookError?.message === "crm_not_saved") {
        next.status = "RDV pris";
        next.bookedSlot = wantedSlot;
        next.proposedSlots = [];
        if (next.bookingState) {
          next.bookingState.lastOfferedSlots = [];
          next.bookingState.appointmentStatus = "recorded";
          next.bookingState.pendingQuestion = null;
        }
      } else {
      result.shouldBook = null;
      if (existing.bookedSlot) {
        next.status = existing.status || "RDV pris";
        next.bookedSlot = existing.bookedSlot;
      } else {
        next.status = "RDV proposé";
        next.bookedSlot = undefined;
      }
      const latestOccupancy = await loadCenterAppointments(supabase, center.id);
      const offerName = next.qualification?.need || next.treatment || wantedSlot.serviceName || "";
      const catalogPolicy = {
        services: seya.catalogServices || center.settings?.public?.services || [],
        offerMaps: seya.offerMaps || [],
        briefs: seya.treatmentBriefs || [],
        planning: seya.agendaPlanning || center.settings?.agenda?.team || null,
      };
      const offerService = resolveOfferService(catalogPolicy, seya, offerName);
      const allowedRooms = authorizedRooms(seya.agendaRooms || [], offerService);
      const durationMinutes = Number(wantedSlot.duration) > 0
        ? Number(wantedSlot.duration)
        : visitDurationMinutes(seya, next, "");
      const slotStillFree = (candidate) => Boolean(pickBookingAssignment({
        policy: catalogPolicy,
        seya,
        offer: offerName,
        rooms: seya.agendaRooms || [],
        practitioners: seya.agendaPractitioners || [],
        appointments: latestOccupancy,
        date: candidate.date,
        time: candidate.time,
        duration: durationMinutes,
      }));
      const remaining = remainingOfferedSlots(
        existing.proposedSlots || existing.bookingState?.lastOfferedSlots || [],
        latestOccupancy,
        wantedSlot,
      ).filter(slotStillFree);
      const alternatives = remaining.length
        ? remaining.slice(0, 2)
        : pickSlotsForState(
            latestOccupancy,
            hours,
            {
              ...(next.bookingState || {}),
              lastOfferedSlots: [],
              requestedDate: wantedSlot.date,
              rooms: allowedRooms,
              rejectedSlots: [
                ...((next.bookingState && next.bookingState.rejectedSlots) || []),
                { date: wantedSlot.date, time: wantedSlot.time },
              ],
            },
            new Date(),
            durationMinutes,
          ).filter(slotStillFree);
      if (next.bookingState) {
        next.bookingState.appointmentStatus = "proposed";
        next.bookingState.lastOfferedSlots = alternatives;
        next.bookingState.requestedDate = wantedSlot.date;
        next.bookingState.rejectedSlots = [
          ...(next.bookingState.rejectedSlots || []),
          { date: wantedSlot.date, time: wantedSlot.time },
        ];
      }
      next.proposedSlots = alternatives;
      followUps.push(
        alternatives.length
          ? `Ce créneau n’est plus disponible. ${humanSlotReply(alternatives, next.bookingState)}`
          : "Ce créneau n’est plus disponible. Souhaitez-vous que je regarde un autre horaire ?",
      );
      }
    }
  }

  let presenceApplied = false;
  const confirmationGranted = moduleAllowed(seya, "confirmation");
  const askedPresence = confirmationGranted && (wantsConfirm(incoming.text) || Boolean(result?.via === "v2" && result.presence));
  const presence = askedPresence && !wantedSlot
    ? {
      status: "RDV confirmé",
      date: result?.presence?.date || existing.bookedSlot?.date || "",
      time: result?.presence?.time || existing.bookedSlot?.time || "",
      appointmentId: result?.presence?.appointmentId || existing.presencePending?.appointmentId || "",
    }
    : !wantedSlot && existing.presencePending
      ? existing.presencePending
      : null;
  if (result?.via === "v2" && result.cancelAppointment && !wantedSlot) {
    const outcome = await cancelOwnedAppointment(supabase, {
      centerId: center.id,
      context,
      conversation: existing,
    }).catch((cancelError) => {
      console.error("[seya/whatsapp] cancel", cancelError);
      return { cancelled: false, reason: "write" };
    });
    const text = outcome.cancelled
      ? "Votre rendez-vous est annulé."
      : "Je n'ai pas trouvé ce rendez-vous dans l'agenda. Je transmets la demande à l'équipe.";
    draftedReply = text;
    const seyaIndex = (next.messages || []).map((item) => item.author).lastIndexOf("seya");
    if (seyaIndex >= 0) {
      next.messages[seyaIndex] = { ...next.messages[seyaIndex], text };
    }
    if (outcome.cancelled) {
      const cleared = dropConfirmationReminder(next, outcome.id);
      next.confirmationDueAt = cleared.confirmationDueAt;
      next.confirmationReminder = cleared.confirmationReminder;
      next.confirmationNotices = cleared.confirmationNotices;
      next.confirmationReceipts = cleared.confirmationReceipts;
      next.v2Memory = cleared.v2Memory;
      if (!cleared.confirmationDueAt) delete next.confirmationDueAt;
      if (!cleared.confirmationReminder) delete next.confirmationReminder;
      if (!cleared.confirmationNotices) delete next.confirmationNotices;
      if (!cleared.confirmationReceipts) delete next.confirmationReceipts;
      if (!cleared.v2Memory) delete next.v2Memory;
      await stampSeyaAutomation(supabase, center, seya, next, outcome.id, "cancel");
      const crm = await recordSeyaCancellation(supabase, center.id, context, {
        date: outcome.date,
        time: outcome.time,
      }).catch((crmError) => {
        console.error("[seya/whatsapp] cancel crm", crmError);
        return { ok: false };
      });
      const cancelKey = scheduleNotifyKey("cancelled", outcome.id, { date: outcome.date, time: outcome.time });
      const cancelReady = scheduleNotifyReady({
        enabled: scheduleNotifyEnabled(seya?.confirmation, "cancel"),
        agendaUpdated: true,
        crmUpdated: crm?.ok === true,
        already: existing.centerNotifyKey === cancelKey,
      });
      if (crm?.ok === true) {
        next.status = "Annulation";
        next.bookedSlot = undefined;
        if (next.bookingState) {
          next.bookingState.appointmentStatus = "none";
          next.bookingState.pendingQuestion = null;
          next.bookingState.lastOfferedSlots = [];
        }
      }
      if (cancelReady.send) {
        const cancelledMail = await notifyCenterSeyaAction({
          center,
          seya,
          conversation: next,
          kind: "cancelled",
          slot: { date: outcome.date, time: outcome.time },
          motive: knownMotive(incoming.text),
          appointmentId: outcome.id,
        }).catch((error) => {
          console.error("[seya/whatsapp] center notify cancelled", error);
          return { conversation: next };
        });
        if (cancelledMail?.conversation?.centerNotifyKey) {
          next.centerNotifyKey = cancelledMail.conversation.centerNotifyKey;
        }
      }
    }
  } else if (presence) {
    const noted = await notePresence(supabase, center.id, context, presence, existing).catch((presenceError) => {
      console.error("[seya/whatsapp] presence", presenceError);
      return { applied: false, crm: false, agenda: false, reason: "partial" };
    });
    const recorded = applyPresenceResult(next, noted, presence);
    Object.assign(next, recorded);
    if (!Object.prototype.hasOwnProperty.call(recorded, "presencePending")) {
      delete next.presencePending;
    }
    if (!Object.prototype.hasOwnProperty.call(recorded, "confirmationDueAt")) {
      delete next.confirmationDueAt;
    }
    if (!Object.prototype.hasOwnProperty.call(recorded, "confirmationReminder")) {
      delete next.confirmationReminder;
    }
    presenceApplied = noted.crm === true || noted.applied === true || noted.reason === "already";
    if (noted.agenda === true || noted.applied === true || noted.reason === "already") {
      await stampSeyaAutomation(
        supabase,
        center,
        seya,
        next,
        noted.appointmentId || presence.appointmentId,
        "presence",
      );
    }
    const synced = noted.applied === true || noted.reason === "already" || (noted.crm === true && noted.agenda === true);
    const bothFailed = noted.reason !== "locked" && !synced && noted.crm !== true && noted.agenda !== true;
    const seyaIndex = (next.messages || []).map((item) => item.author).lastIndexOf("seya");
    if (bothFailed) {
      draftedReply = "Je transmets votre confirmation à l'équipe du centre.";
      if (seyaIndex >= 0) {
        next.messages[seyaIndex] = { ...next.messages[seyaIndex], text: draftedReply };
      }
    } else if (askedPresence && (synced || noted.crm === true || noted.agenda === true) && (!/c'est noté|venue est (déjà )?notée|rendez-vous est confirmé/i.test(draftedReply) || /ne retrouve pas|introuvable|pas de rendez-vous/i.test(draftedReply))) {
      draftedReply = "C'est noté, votre rendez-vous est confirmé.";
      if (seyaIndex >= 0) {
        next.messages[seyaIndex] = { ...next.messages[seyaIndex], text: draftedReply };
      } else {
        next.messages = [...(next.messages || []), message("seya", draftedReply)];
      }
    }
  }

  if (callbackAccepted(incoming.text, previousSeya) || next.bookingState?.pendingQuestion === "callback") {
    const recorded = recordCallbackRequest(next, {
      text: incoming.text,
      previousSeya,
    });
    Object.assign(next, recorded.conversation);
    if (context.leadId) {
      next.leadId = next.leadId || context.leadId;
    }
    if (recorded.recorded && !recorded.duplicate && context.leadId) {
      const summary = callbackSummary(next, center.name);
      const persisted = await persistCallbackRecord({
        supabase,
        centerId: center.id,
        leadId: context.leadId,
        conversation: next,
        summary,
      }).catch((error) => {
        console.error("[seya/whatsapp] callback record", error);
        return { saved: false };
      });
      if (persisted?.saved) {
        next.callbackEventId = persisted.eventId;
        next.callbackRecorded = true;
        if (persisted.crm) {
          Object.assign(next, withCrmStatus(next, next.prospectCrm || "À relancer", context.recall_date));
        }
      } else {
        next.callbackRecorded = false;
      }
    } else if (recorded.duplicate) {
      next.callbackRecorded = true;
    }
  }

  if (
    !wantedSlot &&
    next.bookingState?.pendingQuestion === "callback" &&
    next.teamNotes?.handedOffAt &&
    next.teamHandoff?.status !== "sent"
  ) {
    Object.assign(next, await sendCallbackHandoff({ center, seya, conversation: next }));
    const collectAvailability = String(seya?.seyaMission || "") === "qualify_callback";
    if (next.callbackRecorded === false) {
      draftedReply = callbackReply(next, false);
    } else if (next.teamHandoff?.status !== "sent") {
      draftedReply = collectAvailability ? callbackReply(next, true, { collectAvailability: true }) : CALLBACK_NOTED_REPLY;
    } else if (!draftedReply || refusesRecordedCallback(draftedReply)) {
      draftedReply = callbackReply(next, true, { collectAvailability });
    }
    const seyaIndex = (next.messages || []).map((item) => item.author).lastIndexOf("seya");
    if (seyaIndex >= 0) {
      next.messages[seyaIndex] = { ...next.messages[seyaIndex], text: draftedReply };
    }
  } else if (
    !wantedSlot &&
    existing.teamHandoff?.status === "sent" &&
    next.teamNotes?.handedOffAt &&
    (next.teamNotes?.preferences || []).length > (existing.teamNotes?.preferences || []).length
  ) {
    const update = await notifyCenterSeyaAction({
      center,
      seya,
      conversation: next,
      kind: "callback_update",
    }).catch((error) => {
      console.error("[seya/whatsapp] center notify callback update", error);
      return { sent: false };
    });
    next.teamHandoff = {
      ...(next.teamHandoff || {}),
      lastUpdate: { status: update?.sent ? "sent" : "failed", at: new Date().toISOString() },
    };
  } else if (
    next.teamHandoff?.status === "failed" &&
    next.status === "À recontacter" &&
    !next.teamNotes?.handedOffAt
  ) {
    next.status = next.qualification?.need ? "Qualifié" : "En cours";
  }

  const steered = advanceProspectTurn({
    text: incoming.text,
    previousSeya,
    center,
    facts: prospectFactsBeforeSteer,
    draft: draftedReply,
    status: next.crmStatus || context.status || "",
    firstName: next.firstName,
    offer: next.qualification?.need || next.treatment || "",
    history: next.messages,
    keepModelReply: result?.via === "v2",
    bookingOpen: Boolean(
      (next.proposedSlots || []).length ||
      next.bookingState?.pendingQuestion ||
      (next.bookingState?.lastOfferedSlots || []).length ||
      result.shouldBook
    ),
    commercialOpen: /devis/i.test(String(next.crmStatus || context.status || ""))
      || next.prospectFacts?.askedPrice === true
      || Boolean(next.quoteSheet)
      || next.v2Memory?.negotiationOpen === true,
  });
  const steeredReply = applySteeredTurn(next, draftedReply, steered);
  draftedReply = secureCommercialReply({
    reply: result?.via === "v2" ? withoutTeamQuestion(steeredReply) : commercialProspectReply(steeredReply),
    policy: policyFromCenter(center),
    offer: next.qualification?.need || next.treatment || "",
    text: incoming.text,
    history: next.messages,
    quote: next.quoteSheet || next.v2Memory?.quote || null,
    advantages: next.v2Memory?.quote?.advantages || [],
    center,
    keepCommercialReply: result?.via === "v2",
  });
  if (steered.blockBooking || steered.silence) {
    followUps.length = 0;
    result.shouldBook = null;
  }
  if (next.callbackRecorded === true) {
    next.prospectCrm = next.prospectCrm === "À relancer" || /rdv pris|rdv confirm|devis|vendu|acompte/i.test(String(next.crmStatus || ""))
      ? next.prospectCrm
      : "À relancer";
    if (!draftedReply || refusesRecordedCallback(draftedReply) || steered.silence) {
      draftedReply = next.teamHandoff?.status === "sent" || String(seya?.seyaMission || "") === "qualify_callback"
        ? callbackReply(next, true, { collectAvailability: String(seya?.seyaMission || "") === "qualify_callback" })
        : CALLBACK_NOTED_REPLY;
      const seyaIndex = (next.messages || []).map((item) => item.author).lastIndexOf("seya");
      if (seyaIndex >= 0) {
        next.messages[seyaIndex] = { ...next.messages[seyaIndex], text: draftedReply };
      } else if (draftedReply) {
        next.messages = [...(next.messages || []), { author: "seya", text: draftedReply, at: new Date().toISOString() }];
      }
    }
  }
  if (
    next.callbackRecorded !== true &&
    result?.via === "v2" &&
    (result.action === "handoff" || next.v2Memory?.handoff === true)
  ) {
    const previous = next.teamNotes?.question;
    const asked = String(incoming.text || "").trim().slice(0, 500);
    const same = previous?.handoff === true && previous.text === asked;
    next.teamNotes = {
      ...(next.teamNotes || {}),
      question: {
        text: asked,
        at: same ? previous.at : new Date().toISOString(),
        status: same && previous.status === "sent" ? "sent" : "pending",
        handoff: true,
      },
    };
  }
  if (next.teamNotes?.question?.handoff && context.leadId) {
    next.prospectFacts = await syncHandoffRecord({
      supabase,
      centerId: center.id,
      leadId: context.leadId,
      summary: next.teamNotes.question.text,
      facts: next.prospectFacts,
    }).catch((error) => {
      console.error("[seya/whatsapp] handoff record", error);
      return next.prospectFacts;
    });
  }

  const teamQuestion = pendingQuestionToSend(existing, next);
  if (teamQuestion) {
    const asked = await notifyCenterSeyaAction({
      center,
      seya,
      conversation: next,
      kind: "question",
    }).catch((error) => {
      console.error("[seya/whatsapp] center notify question", error);
      return { sent: false };
    });
    next.teamNotes = {
      ...next.teamNotes,
      question: {
        ...teamQuestion,
        status: asked?.sent ? "sent" : "failed",
        lastAttemptAt: new Date().toISOString(),
      },
    };
    if (asked?.sent && teamQuestion.handoff) {
      next.prospectFacts = { ...(next.prospectFacts || {}), handoffMailed: true };
    }
    if (!asked?.sent) {
      draftedReply = commercialProspectReply(withoutTeamQuestion(draftedReply));
      const seyaIndex = (next.messages || []).map((item) => item.author).lastIndexOf("seya");
      if (seyaIndex >= 0) {
        next.messages[seyaIndex] = { ...next.messages[seyaIndex], text: draftedReply };
      }
    }
  }

  const absence = next.teamNotes?.absence;
  if (absence?.status === "pending" && absence.at !== existing.teamNotes?.absence?.at) {
    const mailed = await notifyCenterSeyaAction({
      center,
      seya,
      conversation: next,
      kind: "absence",
      slot: next.bookedSlot,
    }).catch((error) => {
      console.error("[seya/whatsapp] center notify absence", error);
      return { sent: false };
    });
    next.teamNotes = {
      ...next.teamNotes,
      absence: { ...absence, status: mailed?.sent ? "sent" : "failed" },
    };
    if (mailed?.conversation?.centerNotifyKey) {
      next.centerNotifyKey = mailed.conversation.centerNotifyKey;
    }
    if (!mailed?.sent) {
      draftedReply = visitAbsenceReplyWithoutMail(draftedReply);
      const seyaIndex = (next.messages || []).map((item) => item.author).lastIndexOf("seya");
      if (seyaIndex >= 0) {
        next.messages[seyaIndex] = { ...next.messages[seyaIndex], text: draftedReply };
      }
    }
  }

  let uniqueOutgoing = outgoingWhatsAppTexts(
    followUps,
    draftedReply,
    previousSeya,
    incoming.text,
  );
  if (!uniqueOutgoing.length && incoming.text && !next.prospectSilence && !confirmationDelivered) {
    uniqueOutgoing = [String(draftedReply || "").trim() || EMPTY_SEYA_REPLY];
  }
  if (confirmationDelivered) {
    uniqueOutgoing = uniqueOutgoing.filter(
      (text) => text !== deliveredConfirmText && !/je vérifie le créneau dont nous avions parlé/i.test(text),
    );
  }
  const fresh = await readFreshConversation(supabase, center.id, existing).catch((freshError) => {
    console.error("[seya/whatsapp] fresh read", freshError);
    return null;
  });
  if (!incoming.resume && fresh && alreadyHandledInbound(fresh, incoming) && !fresh.sendError) {
    trace.claimHandled = true;
    return {
      phone: incoming.phone,
      routed: true,
      centerId: center.id,
      skipped: "duplicate",
    };
  }
  const heldOutgoing = holdOutgoingAfterPause(fresh, existing, uniqueOutgoing);
  if (heldOutgoing !== uniqueOutgoing) {
    uniqueOutgoing = heldOutgoing;
    const pause = activeLeadPause(fresh);
    next.leadPause = pause;
    next.proposedSlots = [];
    next.bookingState = { ...(next.bookingState || {}), pendingQuestion: "no_slots", lastOfferedSlots: [] };
    if (!uniqueOutgoing.length) {
      const lastSeyaIndex = (next.messages || []).map((item) => item.author).lastIndexOf("seya");
      next.messages = (next.messages || []).filter((_, index) => index !== lastSeyaIndex);
      trace.claimHandled = true;
    }
  }
  Object.assign(
    next,
    replaceDraftWithSent(
      next,
      confirmationDelivered ? [deliveredConfirmText, ...uniqueOutgoing] : uniqueOutgoing,
    ),
  );

  trace.stage = "send";
  const sendResults = [];
  const { confirmOutboundText, deliverOnce, replyDedupeKey } = require("./outbound-receipt");
  for (const text of uniqueOutgoing) {
    const sent = await deliverOnce({
      supabase,
      centerId: center.id,
      dedupeKey: replyDedupeKey(incoming.messageId, text),
      purpose: "reply",
      confirm: () => confirmOutboundText(supabase, center.id, existing, text),
      send: () =>
        sendWithRetry(incoming.phone, text, {
          ...sendExtras,
          treatment: next.qualification?.need || sendExtras.treatment,
        }),
    });
    sendResults.push(sent);
    if (sent?.sent) {
      trace.sentTexts.push(text);
    }
  }
  next.messages = markDelivery(next.messages, sendResults);
  const failed = sendResults.find((item) => !item?.sent && !item?.pending && !item?.uncertain);
  next.sendError = failed
    ? deliveryAlert("send", failed.error || failed.reason)
    : null;
  if (!result.shouldBook && !presenceApplied && !result?.cancelAppointment) {
    let crmPatch = null;
    if (result?.via === "v2" && result.crm?.applied) {
      crmPatch = await applyV2CrmPlan(supabase, center.id, context, result.crm).catch((crmError) => {
        console.error("[seya/whatsapp] crm v2 failed", crmError);
        return null;
      });
    }
    if (!crmPatch && result?.via !== "v2") {
      crmPatch = await syncCrmFromSeyaIntent(
        supabase,
        center.id,
        context,
        incoming.text,
        existing,
      ).catch((crmError) => {
        console.error("[seya/whatsapp] crm intent failed", crmError);
        return null;
      });
    }
    if (crmPatch && context.crmLoaded) {
      Object.assign(
        next,
        withCrmStatus(next, crmPatch.status, crmPatch.recall_date || context.recall_date),
      );
    }
  }
  if (result?.via === "v2" && negotiationShouldRecord(result.commercial) && context.leadId) {
    await recordNegotiatedQuote(supabase, {
      centerId: center.id,
      leadId: context.leadId,
      quote: result.commercial.quote,
      commercial: result.commercial,
    }).catch((quoteError) => {
      console.error("[seya/whatsapp] quote record", quoteError);
    });
  }
  if (next.prospectCrm && context.leadId) {
    const written = await applyProspectStatus({
      supabase,
      centerId: center.id,
      leadId: context.leadId,
      status: next.prospectCrm,
    }).catch((error) => {
      console.error("[seya/whatsapp] prospect status", error);
      return null;
    });
    if (written) {
      Object.assign(next, withCrmStatus(next, written.status, context.recall_date));
    }
  }

  trace.stage = "save";

  const saved = persistableConversations([
    next,
    ...conversations.filter((item) => !isSameSeyaConversation(item, next)),
  ]);
  assignUsageFormula(saved, usageFormula(seya, center.settings));

  await saveCenterThreads(supabase, center, saved);

  return {
    phone: incoming.phone,
    routed: true,
    centerId: center.id,
    centerName: center.name,
    leadId: context.leadId,
    status: next.status,
    route,
    booked: Boolean(result.shouldBook),
    sent: sendResults.length ? sendResults.every((item) => item?.sent) : false,
    skipped: uniqueOutgoing.length ? undefined : "lead_pause",
    error: next.sendError || null,
  };
}

async function loadCenterAppointments(supabase, centerId) {
  const { data, error } = await supabase
    .from("appointments")
    .select("appointment_date,starts_at,duration_minutes,status,room_id,practitioner_id")
    .eq("center_id", centerId)
    .gte("appointment_date", new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));

  if (error && /practitioner_id/i.test(String(error.message || ""))) {
    const retry = await supabase
      .from("appointments")
      .select("appointment_date,starts_at,duration_minutes,status,room_id")
      .eq("center_id", centerId)
      .gte("appointment_date", new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));
    if (retry.error) {
      console.error("[seya/whatsapp] appointments", retry.error.message);
      return [];
    }
    return (retry.data || []).map((row) => ({
      date: row.appointment_date,
      start: row.starts_at,
      duration: row.duration_minutes,
      status: row.status || "",
      cabinId: row.room_id || "",
      room_id: row.room_id || "",
    }));
  }
  if (error) {
    console.error("[seya/whatsapp] appointments", error.message);
    return [];
  }

  return (data || []).map((row) => ({
    date: row.appointment_date,
    start: row.starts_at,
    duration: row.duration_minutes,
    status: row.status || "",
    cabinId: row.room_id || "",
    room_id: row.room_id || "",
    practitionerId: row.practitioner_id || "",
    practitioner_id: row.practitioner_id || "",
  }));
}

async function applyV2CrmPlan(supabase, centerId, context, plan) {
  if (!plan?.applied || !context?.leadId || !context.crmLoaded) {
    return null;
  }
  const status = String(plan.status || plan.lead?.status || "").trim();
  if (!status) {
    return null;
  }
  const reminderDate = plan.recallDate || plan.lead?.recall_date || null;
  const { data: fresh, error: freshError } = await supabase
    .from("leads")
    .select("id,status,recall_date,updated_at")
    .eq("id", context.leadId)
    .eq("center_id", centerId)
    .maybeSingle();
  if (freshError || !fresh) {
    return null;
  }
  const messageAt = String(context.messageAt || "");
  if (fresh.updated_at && messageAt && Date.parse(fresh.updated_at) > Date.parse(messageAt)) {
    return null;
  }
  const current = String(fresh.status || context.status || "");
  if (current !== String(context.status || "") && current !== String(plan.previousStatus || "")) {
    return null;
  }
  if (current === status && String(fresh.recall_date || context.recall_date || "") === String(reminderDate || "")) {
    return null;
  }
  if (
    !canSeyaSetCrmStatus(
      { status: current, recall_date: fresh.recall_date || context.recall_date },
      { status, reminderDate },
    )
  ) {
    return null;
  }
  const patch = {
    status,
    last_activity_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    next_action: reminderDate ? `Recontacter le ${reminderDate}` : status,
  };
  if (reminderDate) {
    patch.recall_date = reminderDate;
  }
  let write = supabase
    .from("leads")
    .update(patch)
    .eq("id", context.leadId)
    .eq("center_id", centerId);
  if (fresh.updated_at) {
    write = write.eq("updated_at", fresh.updated_at);
  }
  const { data: written, error } = await write.select("id,status").maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  if (!written) {
    return null;
  }
  await supabase.from("lead_events").insert({
    center_id: centerId,
    lead_id: context.leadId,
    event_type: "status",
    from_value: current,
    to_value: status,
    note: plan.comment ? `Seya WhatsApp · ${String(plan.comment).slice(0, 200)}` : "Seya WhatsApp.",
  });
  return patch;
}

async function syncCrmFromSeyaIntent(supabase, centerId, context, text, conversation) {
  const update = crmStatusFromLeadMessage(text, new Date(), { conversation });
  if (!update || !context.leadId) {
    return;
  }
  const current = String(context.status || "");
  if (
    !context.crmLoaded ||
    !canSeyaSetCrmStatus({ status: current, recall_date: context.recall_date }, update)
  ) {
    return;
  }

  const patch = {
    status: update.status,
    last_activity_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    next_action: update.reminderDate
      ? `Recontacter le ${update.reminderDate}`
      : update.status,
  };
  if (update.reminderDate) {
    patch.recall_date = update.reminderDate;
  }

  const { error } = await supabase
    .from("leads")
    .update(patch)
    .eq("id", context.leadId)
    .eq("center_id", centerId);
  if (error) {
    throw new Error(error.message);
  }

  await supabase.from("lead_events").insert({
    center_id: centerId,
    lead_id: context.leadId,
    event_type: "status",
    from_value: current,
    to_value: update.status,
    note: update.reminderDate
      ? `Seya WhatsApp · à recontacter le ${update.reminderDate}.`
      : "Seya WhatsApp.",
  });
  return patch;
}

// Mêmes statuts que lib/appointment-lead-status.ts : un RDV ne fait pas reculer ces fiches.
function shouldMarkLeadAsBooked(status) {
  return ![
    "RDV pris",
    "RDV confirmé",
    "Acompte envoyé",
    "Acompte reçu",
    "Acompte en attente",
    "Devis",
    "Vendu",
    "Client converti",
  ].includes(status);
}

async function resolveBookingLead(supabase, centerId, context, conversation) {
  const ids = [...new Set([conversation?.leadId, context.leadId].filter(Boolean).map(String))];
  if (ids.length) {
    const { data, error } = await supabase
      .from("leads")
      .select("id,client_id,status")
      .eq("center_id", centerId)
      .in("id", ids);
    if (error) {
      console.error("[seya/whatsapp] booking lead", error.message);
    }
    for (const id of ids) {
      const row = (data || []).find((item) => String(item.id) === id);
      if (row && !/^doublon$/i.test(String(row.status || "").trim())) {
        return row;
      }
    }
  }
  if (!context.clientId) {
    return null;
  }
  const { data: rows, error } = await supabase
    .from("leads")
    .select("id,client_id,status,created_at")
    .eq("center_id", centerId)
    .eq("client_id", context.clientId)
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) {
    console.error("[seya/whatsapp] booking lead by client", error.message);
    return null;
  }
  return (rows || []).find((row) => !/^doublon$/i.test(String(row.status || "").trim())) || null;
}

async function markLeadBookedBySeya(supabase, centerId, lead, slot, moved) {
  if (!lead?.id) {
    return null;
  }
  const current = String(lead.status || "").trim();
  const status = shouldMarkLeadAsBooked(current) ? "RDV pris" : current;
  if (status !== current) {
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("leads")
      .update({
        status,
        next_action: "RDV Seya à confirmer",
        last_activity_at: now,
        updated_at: now,
      })
      .eq("id", lead.id)
      .eq("center_id", centerId)
      .select("id");
    if (error || !data?.length) {
      console.error(
        "[seya/whatsapp] lead RDV pris non enregistré",
        lead.id,
        error?.message || "aucune ligne",
      );
      const failure = new Error("crm_not_saved");
      failure.code = "crm_not_saved";
      throw failure;
    }
  }
  await supabase.from("lead_events").insert({
    center_id: centerId,
    lead_id: lead.id,
    event_type: "status",
    from_value: current,
    to_value: status,
    note: moved ? `RDV Seya décalé au ${slot.label}.` : `RDV Seya posé le ${slot.label}.`,
  });
  return status;
}

function bookingConfirmKey(conversation, slot) {
  const who = conversation?.leadId || conversation?.phone || "rdv";
  return `confirm:${who}:${slotDate(slot?.date)}:${slotTime(slot?.time)}`;
}

async function deliverBookingConfirmation(supabase, centerId, conversation, text) {
  const { deliverOnce } = require("./outbound-receipt");
  const result = await deliverOnce({
    supabase,
    centerId,
    dedupeKey: bookingConfirmKey(conversation, conversation.bookedSlot),
    purpose: "confirm",
    now: new Date(),
    confirm: async () => "missing",
    send: () =>
      sendSharedWhatsApp(conversation.phone, text, {
        firstName: conversation.firstName,
        centerName: "",
        treatment: conversation.qualification?.need || conversation.treatment || "",
      }),
  }).catch((error) => {
    console.error("[seya/whatsapp] confirmation", error instanceof Error ? error.message : "confirm");
    return { sent: false };
  });
  if (result?.needsCorrection || result?.permanent) {
    return "stopped";
  }
  if (result?.sent && result?.recovered) {
    return "already";
  }
  if (result?.sent) {
    return "sent";
  }
  return "pending";
}

async function stampSeyaAutomation(supabase, center, seya, conversation, appointmentId, kind) {
  if (!appointmentId) {
    return conversation;
  }
  const { stampConversationAutomation } = require("./v2/automation-event");
  return stampConversationAutomation(supabase, conversation, {
    centerId: center.id,
    seya,
    appointmentId,
    kind,
    leadStatus: conversation?.status || "",
    timeZone: timezoneForCenter(center) || "Europe/Paris",
  }).catch((error) => {
    console.error("[seya/whatsapp] automation", error instanceof Error ? error.message : error);
    return conversation;
  });
}

/** `previousSlot` : créneau déjà confirmé avant ce message (déplacement), jamais le créneau demandé. */
async function bookSeyaAppointment(supabase, centerId, context, conversation, slot, seya, previousSlot) {
  const previous = previousSlot?.date && previousSlot?.time ? previousSlot : null;
  const bookingLead = await resolveBookingLead(supabase, centerId, context, conversation).catch(
    (error) => {
      console.error("[seya/whatsapp] booking lead", error);
      return null;
    },
  );
  const [{ data: rooms }, { data: practitioners }, { data: services }] = await Promise.all([
    supabase.from("rooms").select("id,name").eq("center_id", centerId),
    supabase.from("practitioners").select("id,first_name,last_name").eq("center_id", centerId),
    supabase.from("services").select("id,name,duration_minutes").eq("center_id", centerId),
  ]);
  let catalogServices = Array.isArray(seya?.catalogServices) ? seya.catalogServices : [];
  let planning = seya?.agendaPlanning || null;
  if (!catalogServices.length || !planning) {
    const { data: centerRow } = await supabase
      .from("centers")
      .select("settings")
      .eq("id", centerId)
      .maybeSingle();
    if (!catalogServices.length) {
      catalogServices = Array.isArray(centerRow?.settings?.public?.services)
        ? centerRow.settings.public.services
        : [];
    }
    if (!planning) {
      planning = centerRow?.settings?.agenda?.team || null;
    }
  }
  const bookingSeya = {
    ...(seya || {}),
    catalogServices,
    agendaPlanning: planning,
    agendaRooms: rooms || [],
  };
  const family = resolveActiveFamily(bookingSeya, conversation, "");
  const offer = conversation?.qualification?.need || conversation?.treatment || slot?.serviceName || "";
  const catalog = matchCatalogService(
    catalogServices,
    offer,
    { services: catalogServices, offerMaps: bookingSeya?.offerMaps || [], briefs: bookingSeya?.treatmentBriefs || [] },
  );
  const resources = pickBookingResources({
    rooms: rooms || [],
    practitioners: practitioners || [],
    services: services || [],
    seya: bookingSeya,
    family,
    offer,
  });

  const start = slotTime(slot.time);
  const duration =
    Number(slot?.duration) > 0
      ? Number(slot.duration)
      : Number(previous?.duration) > 0
        ? Number(previous.duration)
        : Number(catalog?.duration) > 0
          ? Number(catalog.duration)
          : visitDurationMinutes(seya, conversation, "") ||
            Number(resources.service?.duration_minutes) ||
            resources.durationMinutes;
  const [hours, minutes] = start.split(":").map(Number);
  const startMinutes = hours * 60 + minutes;
  const endMinutes = startMinutes + duration;
  const endsAt = `${String(Math.floor(endMinutes / 60)).padStart(2, "0")}:${String(endMinutes % 60).padStart(2, "0")}`;
  const bookedDate = slotDate(previous?.date);
  const today = new Date().toISOString().slice(0, 10);
  const fromDate =
    bookedDate && bookedDate < today ? bookedDate : today;

  let savedAgenda = null;
  const appointmentColumns =
    "id,lead_id,client_id,starts_at,duration_minutes,status,appointment_date,notes,cancelled_at,status_history,room_id,practitioner_id,origin,created_at";
  async function readCenterAppointments() {
    const { data } = await supabase
      .from("appointments")
      .select(appointmentColumns)
      .eq("center_id", centerId)
      .gte("appointment_date", fromDate);
    return data || [];
  }
  const existing = await readCenterAppointments();
  const own = findOwnSeyaAppointment(existing, context, { ...conversation, bookedSlot: previous });
  const previousFromAgenda = own?.id
    ? { date: slotDate(own.appointment_date), time: slotTime(own.starts_at) }
    : null;
  const movedFrom = previous?.date && previous?.time ? previous : previousFromAgenda;
  const durationMinutes = Number(own?.duration_minutes) > 0 ? Number(own.duration_minutes) : duration;
  const ownEndsAt =
    Number(own?.duration_minutes) > 0
      ? `${String(Math.floor((startMinutes + durationMinutes) / 60)).padStart(2, "0")}:${String((startMinutes + durationMinutes) % 60).padStart(2, "0")}`
      : endsAt;
  const assignmentPolicy = {
    services: catalogServices,
    offerMaps: bookingSeya?.offerMaps || [],
    briefs: bookingSeya?.treatmentBriefs || [],
    planning,
  };
  function busyFrom(rows) {
    return (rows || [])
      .filter((row) => row.id !== own?.id)
      .filter((row) => slotDate(row.appointment_date) === slotDate(slot.date))
      .map((row) => ({
        id: row.id,
        date: slotDate(slot.date),
        start: slotTime(row.starts_at),
        duration: row.duration_minutes,
        status: row.status || "",
        cabinId: row.room_id || "",
        room_id: row.room_id || "",
        practitionerId: row.practitioner_id || "",
        practitioner_id: row.practitioner_id || "",
        origin: row.origin || "",
        created_at: row.created_at || "",
      }));
  }
  const skippedCabins = new Set();
  const skippedPractitioners = new Set();
  function assignFrom(rows, preferredCabinId) {
    return pickBookingAssignment({
      policy: assignmentPolicy,
      seya: bookingSeya,
      offer,
      rooms: (rooms || []).filter((item) => !skippedCabins.has(String(item.id || ""))),
      practitioners: (practitioners || []).filter((item) => !skippedPractitioners.has(String(item.id || ""))),
      appointments: busyFrom(rows),
      date: slot.date,
      time: start,
      duration: durationMinutes,
      preferredCabinId: preferredCabinId && !skippedCabins.has(String(preferredCabinId)) ? preferredCabinId : "",
    });
  }
  function skipLockedResource(takenKey) {
    const key = String(takenKey || "");
    if (key.startsWith("practitioner:")) {
      skippedPractitioners.add(key.slice("practitioner:".length));
      return;
    }
    if (key) {
      skippedCabins.add(key);
    }
  }
  const alreadyThere =
    Boolean(own?.id) &&
    slotDate(own.appointment_date) === slotDate(slot.date) &&
    slotTime(own.starts_at) === start;
  const practitionerName = (item) =>
    `${item?.first_name || ""} ${item?.last_name || item?.name || ""}`.trim();
  function resolveAssignedResources(assigned) {
    const room = assigned?.room || matchCenterResource(
      rooms,
      { id: slot.cabinId, label: slot.cabinName },
      (item) => item?.name,
      slot.cabinId || slot.cabinName ? null : resources.room,
    );
    const practitioner =
      (practitioners || []).find((item) => assigned?.practitionerId && item.id === assigned.practitionerId) ||
      (practitioners || []).find((item) =>
        assigned?.practitionerName &&
        practitionerName(item).toLowerCase() === String(assigned.practitionerName).toLowerCase(),
      ) ||
      matchCenterResource(
        practitioners,
        { id: slot.practitionerId, label: slot.practitionerName },
        practitionerName,
        slot.practitionerId || slot.practitionerName ? null : resources.practitioner,
      );
    const catalogService =
      (services || []).find((item) => catalog?.name && String(item.name || "").trim() === String(catalog.name).trim()) ||
      (services || []).find((item) =>
        assigned?.serviceName && String(item.name || "").trim() === String(assigned.serviceName).trim(),
      ) ||
      resources.service;
    return { room, practitioner, catalogService };
  }
  async function restoreMovedAppointment() {
    if (!own?.id) {
      return;
    }
    await supabase
      .from("appointments")
      .update({
        appointment_date: own.appointment_date,
        starts_at: own.starts_at,
        duration_minutes: own.duration_minutes,
        room_id: own.room_id || null,
        practitioner_id: own.practitioner_id || null,
        status: own.status,
        notes: own.notes,
        status_history: own.status_history,
        updated_at: new Date().toISOString(),
      })
      .eq("id", own.id)
      .eq("center_id", centerId);
  }
  if (alreadyThere) {
    savedAgenda = own;
  } else {
    const { guardBooking } = require("./slot-claim");
    let booked = false;
    const maxAttempts = Math.max(6, (rooms || []).length + (practitioners || []).length + 2);
    for (let attempt = 0; attempt < maxAttempts && !booked; attempt += 1) {
      const latest = attempt === 0 ? existing : await readCenterAppointments();
      const assigned = assignFrom(latest, slot.cabinId || "");
      if (!assigned) {
        throw new Error("slot_taken");
      }
      const { room, practitioner, catalogService } = resolveAssignedResources(assigned);
      try {
        await guardBooking(
          supabase,
          true,
          {
            centerId,
            roomKey: String(room?.id || assigned?.cabinId || resources.cabinId || "none"),
            practitionerKey: String(practitioner?.id || assigned?.practitionerId || ""),
            date: slotDate(slot.date),
            start,
          },
          async () => {
            const fresh = await readCenterAppointments();
            const again = assignFrom(fresh, assigned.cabinId || slot.cabinId || "");
            if (!again) {
              throw new Error("slot_taken");
            }
            if (
              String(again.cabinId || "") !== String(assigned.cabinId || "") ||
              String(again.practitionerId || "") !== String(assigned.practitionerId || "")
            ) {
              const retry = new Error("slot_retry");
              retry.code = "slot_retry";
              throw retry;
            }
            const chosen = resolveAssignedResources(again);
            if (own?.id) {
              const now = new Date().toISOString();
              const history = Array.isArray(own.status_history) ? own.status_history : [];
              const { data, error } = await supabase
                .from("appointments")
                .update({
                  appointment_date: slotDate(slot.date),
                  starts_at: start,
                  ends_at: ownEndsAt,
                  duration_minutes: durationMinutes,
                  room_id: chosen.room?.id || null,
                  practitioner_id: chosen.practitioner?.id || null,
                  status: dbStatusWhenSlotPositioned(slot.date, start),
                  notes: `RDV Seya décalé · ${conversation.qualification?.need || context.treatment || "soin"}`,
                  confirmation_token_slot: appointmentSlot(slot.date, start),
                  status_history: [
                    ...history,
                    {
                      at: now,
                      source: "seya",
                      action: "move",
                      from: `${slotDate(own.appointment_date)}|${slotTime(own.starts_at)}`,
                      to: `${slotDate(slot.date)}|${start}`,
                    },
                  ].slice(-30),
                  updated_at: now,
                })
                .eq("id", own.id)
                .eq("center_id", centerId)
                .select("id,starts_at,appointment_date")
                .maybeSingle();
              if (error) {
                throw new Error(error.message);
              }
              if (!data || slotTime(data.starts_at) !== start) {
                throw new Error("slot_update_empty");
              }
              savedAgenda = data;
            } else if (previous) {
              throw new Error("slot_missing");
            } else {
              const { data, error } = await supabase
                .from("appointments")
                .insert({
                  center_id: centerId,
                  client_id: context.clientId || bookingLead?.client_id || null,
                  lead_id: bookingLead?.id || null,
                  service_id: chosen.catalogService?.id || resources.service?.id || null,
                  room_id: chosen.room?.id || null,
                  practitioner_id: chosen.practitioner?.id || null,
                  appointment_date: slotDate(slot.date),
                  starts_at: start,
                  ends_at: endsAt,
                  duration_minutes: durationMinutes,
                  status: dbStatusWhenSlotPositioned(slot.date, start),
                  origin: "seya",
                  notes: `RDV Seya WhatsApp · ${conversation.qualification?.need || context.treatment || "soin"}`,
                  updated_at: new Date().toISOString(),
                })
                .select("id,starts_at,appointment_date,created_at,origin,room_id,practitioner_id")
                .maybeSingle();
              if (error) {
                throw new Error(error.message);
              }
              if (!data?.id || slotTime(data.starts_at) !== start) {
                throw new Error("slot_insert_empty");
              }
              savedAgenda = data;
            }
            const after = await readCenterAppointments();
            const savedRow = after.find((row) => row.id === savedAgenda.id) || {
              ...savedAgenda,
              origin: "seya",
              room_id: chosen.room?.id || null,
              practitioner_id: chosen.practitioner?.id || null,
              appointment_date: slotDate(slot.date),
              starts_at: start,
              duration_minutes: durationMinutes,
            };
            if (
              losingBookingConflict(savedRow, after, {
                id: savedAgenda.id,
                date: slot.date,
                time: start,
                duration: durationMinutes,
                cabinId: chosen.room?.id || again.cabinId || "",
                practitionerId: chosen.practitioner?.id || again.practitionerId || "",
              })
            ) {
              if (own?.id) {
                await restoreMovedAppointment();
              } else {
                await supabase
                  .from("appointments")
                  .delete()
                  .eq("id", savedAgenda.id)
                  .eq("center_id", centerId);
              }
              const retry = new Error("slot_retry");
              retry.code = "slot_retry";
              throw retry;
            }
            return true;
          },
        );
        booked = true;
      } catch (error) {
        if (error?.code === "slot_retry" || error?.message === "slot_retry") {
          continue;
        }
        if (error?.code === "slot_taken" || error?.message === "slot_taken") {
          skipLockedResource(error.takenKey);
          continue;
        }
        throw error;
      }
    }
    if (!booked) {
      throw new Error("slot_taken");
    }
  }

  let leadStatus = null;
  let crmPending = false;
  if (bookingLead?.id && shouldMarkLeadAsBooked(bookingLead.status)) {
    leadStatus = await markLeadBookedBySeya(
      supabase,
      centerId,
      bookingLead,
      slot,
      Boolean(own?.id) && !alreadyThere,
    ).catch((error) => {
      console.error("[seya/whatsapp] lead RDV pris", error instanceof Error ? error.message : "crm");
      return null;
    });
    crmPending = !leadStatus;
  } else if (bookingLead?.id && own?.id && !alreadyThere) {
    const noted = await recordSeyaMove(supabase, centerId, bookingLead, movedFrom, slot).catch((error) => {
      console.error("[seya/whatsapp] move crm", error instanceof Error ? error.message : "crm");
      return { ok: false };
    });
    crmPending = noted?.ok !== true;
    leadStatus = String(bookingLead.status || "").trim() || null;
  } else if (bookingLead?.id) {
    leadStatus = String(bookingLead.status || "").trim() || null;
  } else if (own?.id && !alreadyThere) {
    crmPending = true;
  }
  return {
    saved: true,
    already: alreadyThere,
    moved: Boolean(own?.id) && !alreadyThere,
    appointmentId: own?.id || savedAgenda?.id || null,
    agenda: savedAgenda,
    previousSlot: movedFrom,
    leadId: bookingLead?.id || null,
    leadStatus,
    crmPending,
  };
}

function asRecord(value) {
  return value && typeof value === "object" ? value : {};
}

function wabaId() {
  return (
    process.env.WHATSAPP_WABA_ID ||
    process.env.WHATSAPP_BUSINESS_ACCOUNT_ID ||
    "20162664690279331"
  ).trim();
}

async function graphGet(path) {
  const token = process.env.WHATSAPP_TOKEN;
  const url = /^https?:\/\//i.test(path)
    ? path
    : `https://graph.facebook.com/${GRAPH_VERSION}/${path}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

function graphError(result) {
  return {
    ok: Boolean(result?.ok),
    code: result?.data?.error?.code || null,
    error: result?.data?.error?.message || null,
    type: result?.data?.error?.type || null,
  };
}

function idSuffix(value) {
  const text = String(value || "");
  return text ? text.slice(-4) : null;
}

async function debugAccessToken(token) {
  const appId = process.env.META_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  if (!appId || !appSecret) {
    return { available: false, reason: "no_app_secret" };
  }

  const response = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/debug_token?input_token=${encodeURIComponent(
      token,
    )}&access_token=${encodeURIComponent(`${appId}|${appSecret}`)}`,
  );
  const data = await response.json().catch(() => ({}));
  const info = data?.data || {};
  if (!response.ok || data?.error) {
    return {
      available: true,
      ok: false,
      error: data?.error?.message || "debug_token_failed",
      code: data?.error?.code || null,
    };
  }

  return {
    available: true,
    ok: Boolean(info.is_valid),
    isValid: Boolean(info.is_valid),
    type: info.type || null,
    appId: info.app_id || null,
    expiresAt: info.expires_at || 0,
    scopes: Array.isArray(info.scopes) ? info.scopes : [],
    granularScopes: Array.isArray(info.granular_scopes)
      ? info.granular_scopes.map((item) => item.scope).filter(Boolean)
      : [],
  };
}

function diagnoseFromParts({ me, debug, phone, waba, phones }) {
  if (me.code === 190 || debug.code === 190 || debug.isValid === false) {
    return "token_invalide_ou_expire";
  }
  if (waba.ok === false && (waba.code === 100 || waba.code === 10)) {
    return "jeton_sans_acces_waba";
  }
  if (phone.ok === false && (phone.code === 100 || phone.code === 10)) {
    if (phones.length === 0) {
      return "jeton_sans_whatsapp";
    }
    return "mauvais_phone_number_id";
  }
  if (phone.ok && waba.ok) {
    return "ok";
  }
  return "graph_partiel";
}

async function diagnoseGraph() {
  const { catalogIdentity, remember, sealPublic } = require("./meta-catalog");
  const identity = catalogIdentity();
  const remembered = await remember(`diagnosis:${identity}`, async () =>
    sealPublic(await diagnoseGraphFresh(), process.env.WHATSAPP_TOKEN || ""),
  );
  return remembered.value;
}

async function diagnoseGraphFresh() {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    return { reachable: false, reason: "not_connected", diagnosis: "not_connected" };
  }

  const waba = wabaId();
  const [me, debug, phone, wabaInfo, phoneList] = await Promise.all([
    graphGet("me?fields=id,name"),
    debugAccessToken(token),
    graphGet(
      `${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,code_verification_status`,
    ),
    graphGet(
      `${waba}?fields=id,name,currency,ownership_type,account_review_status`,
    ),
    graphGet(
      `${waba}/phone_numbers?fields=id,display_phone_number,verified_name,code_verification_status,quality_rating`,
    ),
  ]);

  const phonesOnWaba = Array.isArray(phoneList.data?.data)
    ? phoneList.data.data.map((item) => ({
        idSuffix: idSuffix(item.id),
        displayPhoneNumber: item.display_phone_number || null,
        verifiedName: item.verified_name || null,
        matchesConfigured: String(item.id) === String(phoneNumberId),
      }))
    : [];

  const phonePart = graphError(phone);
  const wabaPart = graphError(wabaInfo);
  const diagnosis = diagnoseFromParts({
    me: graphError(me),
    debug,
    phone: phonePart,
    waba: wabaPart,
    phones: phonesOnWaba,
  });

  const templates = phone.ok ? await listTemplates() : { templates: [], error: null };

  return {
    reachable: Boolean(phone.ok),
    diagnosis,
    phoneNumberIdSuffix: idSuffix(phoneNumberId),
    wabaIdSuffix: idSuffix(waba),
    token: {
      ok: Boolean(me.ok),
      name: me.data?.name || null,
      idSuffix: idSuffix(me.data?.id),
      ...graphError(me),
    },
    debug,
    phone: {
      ...phonePart,
      displayPhoneNumber: phone.data?.display_phone_number || null,
      verifiedName: phone.data?.verified_name || null,
      qualityRating: phone.data?.quality_rating || null,
      codeVerificationStatus: phone.data?.code_verification_status || null,
    },
    waba: {
      ...wabaPart,
      name: wabaInfo.data?.name || null,
      review: wabaInfo.data?.account_review_status || null,
    },
    phonesOnWaba,
    phonesOnWabaError: phoneList.ok
      ? null
      : phoneList.data?.error?.message || "phones_failed",
    templates: (templates.templates || []).map((item) => ({
      name: item.name,
      status: item.status,
      language: item.language,
      category: item.category,
    })),
    templatesError: templates.error ? templates.error.message || "templates_failed" : null,
    error: phonePart.error,
    code: phonePart.code,
  };
}

function welcomeTemplateVars(extras) {
  const offer = String(extras?.offerLabel || extras?.treatment || "").trim();
  return {
    firstName: String(extras?.firstName || "").trim() || "bonjour",
    centerName: String(extras?.centerName || "").trim() || "notre centre",
    treatment: offer || "votre soin",
  };
}

function templateVarCount(template) {
  const body = (template.components || []).find(
    (item) => String(item.type || "").toUpperCase() === "BODY",
  );
  const counted = ((body?.text || "").match(/\{\{\d+\}\}/g) || []).length;
  if (counted > 0) {
    return counted;
  }
  if (/^seya_accueil/i.test(String(template.name || ""))) {
    return 3;
  }
  return 0;
}

function isTemplateRequired(error) {
  const code = error?.code;
  const message = `${error?.message || ""} ${error?.error_data?.details || ""}`;
  return (
    code === 131047 ||
    code === 131051 ||
    /template|24 hour|re-engagement|must be a template/i.test(message)
  );
}

function frenchSendError(error, fallback) {
  const code = error?.code;
  const message = error?.message || fallback || "WhatsApp send failed";
  if (code === 190) {
    return "Le jeton WhatsApp a expiré. Il faut en recréer un dans Meta.";
  }
  if (
    code === 10 ||
    (code === 100 && /permission|does not exist|unsupported/i.test(message))
  ) {
    return "Le jeton n’a pas le droit d’envoyer depuis ce numéro Bookea.";
  }
  if (code === 133010 || /not registered|hors ligne|offline/i.test(message)) {
    return "Le numéro Bookea n’est pas encore en ligne sur l’API Cloud.";
  }
  if (code === 131030) {
    return "Ce numéro destinataire n’est pas autorisé (mode test Meta).";
  }
  if (code === 131026) {
    return "Ce numéro n’a pas WhatsApp, ou le format est invalide.";
  }
  if (isTemplateRequired(error)) {
    return "Meta bloque le premier message tant qu’un modèle WhatsApp n’est pas approuvé.";
  }
  return message;
}

async function sendGraphMessage(phoneNumberId, token, body) {
  const response = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const failure = graphFailure(data?.error);
    console.error("[seya/whatsapp] graph send", {
      status: response.status,
      code: failure.code,
      cause: failure.cause,
      template: body?.template?.name || body?.type || "",
    });
  }
  return { ok: response.ok, data };
}

async function templateByName(name) {
  const wanted = String(name || "").trim();
  if (!wanted) {
    return null;
  }
  const listed = await listTemplates();
  return (
    (listed.templates || []).find(
      (item) =>
        item.name === wanted &&
        String(item.status || "").toUpperCase() === "APPROVED",
    ) || null
  );
}

async function fetchTemplatePages() {
  const fields = "name,status,language,category,components";
  const templates = [];
  let path = `${wabaId()}/message_templates?limit=100&fields=${fields}`;
  for (let page = 0; page < 20 && path; page += 1) {
    const listed = await graphGet(path);
    if (!listed.ok) {
      if (templates.length) {
        return { templates, error: null };
      }
      return { templates: [], error: listed.data?.error || { message: "templates_failed" } };
    }
    if (Array.isArray(listed.data?.data)) {
      templates.push(...listed.data.data);
    }
    path = listed.data?.paging?.next || "";
  }
  return { templates, error: null };
}

async function listTemplates() {
  const { catalogIdentity, publicTemplates, remember } = require("./meta-catalog");
  const remembered = await remember(`templates:${catalogIdentity()}`, async () => {
    const loaded = await fetchTemplatePages();
    if (loaded.error) {
      return loaded;
    }
    return { templates: publicTemplates(loaded.templates), error: null };
  });
  return remembered.value;
}

async function ensureSeyaTemplate() {
  const { templates, error } = await listTemplates();
  if (error) {
    return { template: null, error };
  }

  const approved = templates.find(
    (item) =>
      item.name === "seya_accueil" &&
      String(item.status || "").toUpperCase() === "APPROVED",
  );
  if (approved) {
    return { template: approved, error: null };
  }

  const existing = templates.find((item) => item.name === "seya_accueil");
  if (existing) {
    return { template: existing, error: null };
  }

  const token = process.env.WHATSAPP_TOKEN;
  const response = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${wabaId()}/message_templates`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "seya_accueil",
        language: "fr",
        category: "UTILITY",
        components: [
          {
            type: "BODY",
            text: "Bonjour {{1}}, merci pour votre inscription chez {{2}}. Je suis Seya. Vous avez indiqué {{3}}. Répondez-moi ici pour que je vous propose un créneau.",
            example: {
              body_text: [["Sam", "le centre", "votre soin"]],
            },
          },
        ],
      }),
    },
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    return { template: null, error: data?.error || { message: "template_create_failed" } };
  }
  require("./meta-catalog").forget(require("./meta-catalog").catalogIdentity());
  return {
    template: {
      name: "seya_accueil",
      status: data.status || "PENDING",
      language: "fr",
      category: "UTILITY",
      components: [
        {
          type: "BODY",
          text: "Bonjour {{1}}, merci pour votre inscription chez {{2}}. Je suis Seya. Vous avez indiqué {{3}}.",
        },
      ],
    },
    error: null,
  };
}

function normalizeTemplateLanguage(value) {
  const code = String(value || "fr").trim().toLowerCase();
  if (code === "fr" || code.startsWith("fr_")) {
    return code === "fr" ? "fr" : code;
  }
  if (code.startsWith("en")) {
    return code === "en" ? "en_US" : code;
  }
  return code || "fr";
}

function pickWelcomeTemplate(templates, extras) {
  const family =
    extras.family ||
    inferCareFamily(
      `${extras.treatment || ""} ${extras.campaign || ""} ${extras.offerLabel || ""}`,
    );
  return pickApprovedTemplate(templates, family, extras.templateName);
}

function templateParameters(template, vars) {
  const count = templateVarCount(template);
  const values = {
    firstName: sanitizeTemplateParameter(vars.firstName, "bonjour"),
    centerName: sanitizeTemplateParameter(vars.centerName, "notre centre"),
    treatment: sanitizeTemplateParameter(vars.treatment, "votre soin"),
    date: sanitizeTemplateParameter(vars.date, ""),
    time: sanitizeTemplateParameter(vars.time, ""),
  };
  const roles = templateSlotRoles(template);
  const used = new Set(roles.values());
  const remaining = TEMPLATE_ROLE_ORDER.filter((role) => !used.has(role));
  const parameters = [];
  for (let index = 1; index <= Math.max(count, 0); index += 1) {
    const role = roles.get(index) || remaining.shift() || TEMPLATE_ROLE_ORDER[index - 1] || "treatment";
    parameters.push(values[role]);
  }
  return parameters;
}

function renderTemplateText(template, vars) {
  const body = (template?.components || []).find(
    (item) => String(item.type || "").toUpperCase() === "BODY",
  );
  const params = templateParameters(template, vars);
  return String(body?.text || "").replace(
    /\{\{(\d+)\}\}/g,
    (match, index) => params[Number(index) - 1] ?? match,
  );
}

async function sendTemplateMessage(phoneNumberId, token, intl, template, vars) {
  const count = templateVarCount(template);
  const padded = templateParameters(template, vars);

  const body = {
    messaging_product: "whatsapp",
    to: intl,
    type: "template",
    template: {
      name: template.name,
      language: { code: normalizeTemplateLanguage(template.language) },
    },
  };
  const components = [];
  const headerText = headerTextParameter(template, vars);
  if (headerText) {
    components.push({
      type: "header",
      parameters: [{ type: "text", text: headerText }],
    });
  }
  if (count > 0) {
    components.push({
      type: "body",
      parameters: padded.slice(0, count).map((text) => ({ type: "text", text })),
    });
  }
  if (components.length) {
    body.template.components = components;
  }

  return sendGraphMessage(phoneNumberId, token, body);
}

async function previewWelcomeTemplateText(extras = {}) {
  if (!process.env.WHATSAPP_TOKEN || !process.env.WHATSAPP_PHONE_NUMBER_ID) {
    return "";
  }
  const listed = await listTemplates();
  const template = pickWelcomeTemplate(listed.templates, extras);
  return template ? renderTemplateText(template, welcomeTemplateVars(extras)).trim() : "";
}

async function sendQuoteTemplate(phoneNumberId, token, intl, extras, vars) {
  const asked = String(extras.templateName || "").trim();
  const named = await templateByName(asked);
  if (!named || String(named.status || "").toUpperCase() !== "APPROVED") {
    return {
      sent: false,
      permanent: true,
      reason: "template_required",
      code: 131009,
      cause: "template_missing",
      template: asked,
      error: `Le modèle ${asked} n'est pas approuvé chez Meta. Aucun autre modèle n'est envoyé à sa place.`,
    };
  }
  const blocked = unsupportedTemplateReason(named);
  if (blocked) {
    return {
      sent: false,
      permanent: true,
      reason: "template_unsupported",
      code: 131009,
      cause: blocked,
      template: named.name,
      error: "Le modèle configuré par le centre est incomplet. Aucun autre modèle n'est envoyé à sa place.",
    };
  }
  const quoteResult = await sendTemplateMessage(phoneNumberId, token, intl, named, vars);
  if (!quoteResult.ok) {
    const quoteFailure = graphFailure(quoteResult.data?.error);
    return {
      sent: false,
      permanent: quoteFailure.kind === "permanent",
      reason: "template_failed",
      code: quoteFailure.code,
      cause: quoteFailure.cause,
      template: named.name,
      error: frenchSendError(quoteResult.data?.error),
    };
  }
  const id = String(quoteResult.data?.messages?.[0]?.id || "").trim();
  if (!id) {
    return {
      sent: false,
      reason: "no_id",
      template: named.name,
      error: "Meta n'a pas renvoyé d'identifiant de message. La relance n'est pas comptée.",
    };
  }
  return {
    sent: true,
    id,
    providerId: id,
    via: "template",
    template: named.name,
    text: renderTemplateText(named, vars),
  };
}

async function sendSharedWhatsApp(phone, text, extras = {}) {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    return { sent: false, reason: "not_connected" };
  }

  const intl = toWhatsAppIntl(phone);
  if (!isGraphRecipient(intl)) {
    return {
      sent: false,
      permanent: true,
      reason: "phone",
      code: 131009,
      cause: "phone",
      error: "Le numéro destinataire n'est pas utilisable sur WhatsApp.",
    };
  }
  text = prospectText(text);
  let vars = Object.fromEntries(
    Object.entries(welcomeTemplateVars(extras)).map(([key, value]) => [
      key,
      typeof value === "string" ? prospectText(value) : value,
    ]),
  );

  if (extras.quoteTemplate) {
    return sendQuoteTemplate(phoneNumberId, token, intl, extras, vars);
  }

  let textError = {};
  if (!extras.preferTemplate) {
    const textResult = await sendGraphMessage(phoneNumberId, token, {
      messaging_product: "whatsapp",
      to: intl,
      type: "text",
      text: { body: String(text || "").trim() },
    });
    if (textResult.ok) {
      return { sent: true, id: textResult.data?.messages?.[0]?.id || null, via: "text" };
    }

    textError = textResult.data?.error || {};
    const textFailure = graphFailure(textError);
    if (extras.exactBody && isTemplateRequired(textError)) {
      const asked = String(extras.templateName || "").trim();
      if (!asked) {
        return {
          sent: false,
          permanent: true,
          reason: "template_required",
          cause: "template_missing",
          code: textFailure.code,
          error: "La relance devis n'a pas de modèle Meta approuvé. Le modèle d'accueil n'est pas utilisé.",
          to: intl,
        };
      }
      const named = await templateByName(asked);
      if (!named || String(named.status || "").toUpperCase() !== "APPROVED") {
        return {
          sent: false,
          permanent: true,
          reason: "template_required",
          code: 131009,
          cause: "template_missing",
          template: asked,
          error: `Le modèle ${asked} n'est pas approuvé chez Meta. Aucun modèle d'accueil n'est envoyé à sa place.`,
          to: intl,
        };
      }
      const quoteBlocked = unsupportedTemplateReason(named);
      if (quoteBlocked) {
        return {
          sent: false,
          permanent: true,
          reason: "template_unsupported",
          code: 131009,
          cause: quoteBlocked,
          template: named.name,
          error: "Le modèle configuré par le centre est incomplet. Aucun autre modèle n'est envoyé à sa place.",
          to: intl,
        };
      }
      const quoteResult = await sendTemplateMessage(phoneNumberId, token, intl, named, vars);
      if (quoteResult.ok) {
        return {
          sent: true,
          id: quoteResult.data?.messages?.[0]?.id || null,
          via: "template",
          template: named.name,
          text: renderTemplateText(named, vars),
          to: intl,
        };
      }
      const quoteFailure = graphFailure(quoteResult.data?.error);
      return {
        sent: false,
        permanent: quoteFailure.kind === "permanent",
        reason: "template_failed",
        code: quoteFailure.code,
        cause: quoteFailure.cause,
        template: named.name,
        error: frenchSendError(quoteResult.data?.error, textError.message),
        to: intl,
      };
    }
    if (!isTemplateRequired(textError)) {
      return {
        sent: false,
        permanent: textFailure.kind === "permanent",
        reason: "send_failed",
        code: textFailure.code,
        cause: textFailure.cause,
        error: frenchSendError(textError),
        to: intl,
      };
    }
  }

  const listed = await listTemplates();
  const askedTemplate = String(extras.templateName || "").trim();
  let template = pickWelcomeTemplate(listed.templates, extras);
  if (!template && askedTemplate) {
    template = await templateByName(askedTemplate);
  }
  if (!template && askedTemplate) {
    return {
      sent: false,
      permanent: true,
      reason: "template_required",
      code: 131009,
      cause: "template_missing",
      error: `Le modèle ${askedTemplate} n’est pas approuvé chez Meta. Aucun autre modèle n’est envoyé à sa place.`,
      template: askedTemplate,
      to: intl,
    };
  }
  if (!template) {
    const ensured = await ensureSeyaTemplate();
    if (ensured.template && String(ensured.template.status || "").toUpperCase() === "APPROVED") {
      template = ensured.template;
    } else {
      return {
        sent: false,
        reason: "template_required",
        code: textError.code || null,
        error:
          ensured.template
            ? "Le premier message part via le modèle générique seya_accueil (prénom, centre, offre). Il doit être Approuvé une fois dans Meta — pas besoin d’y coller le texte de chaque campagne."
            : frenchSendError(ensured.error || textError),
        templateStatus: ensured.template?.status || null,
        to: intl,
      };
    }
  }

  if (usesConfirmationAgenda(template, extras)) {
    const agenda = await confirmationVarsAtSend(extras);
    if (!agenda.ok) {
      return {
        sent: false,
        permanent: true,
        reason: "agenda",
        cause: "agenda_slot",
        template: template.name,
        error: "La date du rendez-vous n'est pas lisible dans l'agenda.",
        to: intl,
      };
    }
    vars = { ...vars, date: agenda.vars.date, time: agenda.vars.time };
  }

  const blocked = unsupportedTemplateReason(template);
  if (blocked) {
    console.error("[seya/whatsapp] refus", {
      centerId: extras.centerId || null,
      purpose: extras.purpose || "template",
      code: 131009,
      cause: blocked,
      template: template.name,
    });
    return {
      sent: false,
      permanent: true,
      reason: "template_unsupported",
      code: 131009,
      cause: blocked,
      template: template.name,
      error: "Le modèle configuré par le centre est incomplet. Aucun autre modèle n'est envoyé à sa place.",
      to: intl,
    };
  }

  const templateResult = await sendTemplateMessage(
    phoneNumberId,
    token,
    intl,
    template,
    vars,
  );
  if (templateResult.ok) {
    return {
      sent: true,
      id: templateResult.data?.messages?.[0]?.id || null,
      via: "template",
      template: template.name,
      text: renderTemplateText(template, vars),
      to: intl,
    };
  }

  const templateFailure = graphFailure(templateResult.data?.error);
  return {
    sent: false,
    permanent: templateFailure.kind === "permanent",
    reason: "template_failed",
    code: templateFailure.code,
    cause: templateFailure.cause,
    error: frenchSendError(templateResult.data?.error, textError.message),
    template: template.name,
    to: intl,
  };
}

async function recoverPendingCrm(supabase, center, seya, conversations, now = new Date()) {
  const { isSeyaOff } = require("./store");
  const list = Array.isArray(conversations) ? conversations : [];
  const allowSend = !isSeyaOff(seya, center?.name, center?.settings);
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index];
    if (!item?.crmPending || !item.bookedSlot?.date || !item.bookedSlot?.time) {
      continue;
    }
    try {
      const booking = await bookSeyaAppointment(
        supabase,
        center.id,
        {
          clientId: item.clientId || null,
          leadId: item.leadId || null,
          treatment: item.qualification?.need || item.treatment || "",
        },
        item,
        item.bookedSlot,
        seya,
        item.bookedSlot,
      );
      if (!booking || booking.crmPending || !allowSend) {
        continue;
      }
      if (item.status === "RDV confirmé") {
        list[index] = {
          ...item,
          crmPending: false,
          leadId: item.leadId || booking.leadId || null,
        };
        continue;
      }
      const text = confirmedAppointmentReply({
        slot: item.bookedSlot,
        centerName: center.name,
        centerAddress: readCenterAddress(center),
        brief: seya?.brief,
        confirmationEnabled: seya?.confirmation?.enabled === true,
        confirmationGranted: moduleAllowed(seya, "confirmation"),
      });
      const next = {
        ...item,
        bookedSlot: item.bookedSlot,
        leadId: item.leadId || booking.leadId || null,
      };
      const confirmation = await deliverBookingConfirmation(supabase, center.id, next, text);
      if (confirmation === "pending") {
        continue;
      }
      const saved = {
        ...next,
        crmPending: false,
        status: "RDV pris",
      };
      if (confirmation === "stopped") {
        saved.sendError = "needs_correction";
      }
      if (confirmation === "sent") {
        saved.messages = [
          ...(item.messages || []),
          { author: "seya", text, at: now.toISOString() },
        ];
      }
      list[index] = saved;
    } catch (error) {
      console.error(
        "[seya/whatsapp] reprise CRM",
        error instanceof Error ? error.message : "crm",
      );
    }
  }
  return list;
}

handler.sendSharedWhatsApp = sendSharedWhatsApp;
handler.teamConversation = teamConversation;
handler.findThread = findThread;
handler.handleIncoming = handleIncoming;
handler.processInbound = processInbound;
handler.contextFromSeyaThread = contextFromSeyaThread;
handler.markDelivery = markDelivery;
handler.previewWelcomeTemplateText = previewWelcomeTemplateText;
handler.outgoingWhatsAppTexts = outgoingWhatsAppTexts;
handler.replaceDraftWithSent = replaceDraftWithSent;
handler.holdOutgoingAfterPause = holdOutgoingAfterPause;
handler.isTemplateRequired = isTemplateRequired;
handler.welcomeTemplateVars = welcomeTemplateVars;
handler.templateParameters = templateParameters;
handler.renderTemplateText = renderTemplateText;
handler.extractIncomingMessages = extractIncomingMessages;
handler.extractDeliveryStatuses = extractDeliveryStatuses;
handler.applyDeliveryReceipts = applyDeliveryReceipts;
handler.deliveryAdvances = deliveryAdvances;
handler.coalesceIncoming = coalesceIncoming;
handler.alreadyHandledInbound = alreadyHandledInbound;
handler.inboundTextFromWhatsApp = inboundTextFromWhatsApp;
handler.sendWithRetry = sendWithRetry;
handler.isRetryableSend = isRetryableSend;
handler.drainQueuedInbound = drainQueuedInbound;
handler.inboundShouldAlert = inboundShouldAlert;
handler.replyResumeCandidate = replyResumeCandidate;
handler.resumeStoredFailures = resumeStoredFailures;
handler.resolveBookingLead = resolveBookingLead;
handler.markLeadBookedBySeya = markLeadBookedBySeya;
handler.bookSeyaAppointment = bookSeyaAppointment;
handler.recoverPendingCrm = recoverPendingCrm;
module.exports = handler;
