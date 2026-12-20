/**
 * Réponse WhatsApp V2 pour un centre explicitement basculé.
 * Le rendez-vous réel est confié au même enregistrement que V1, via shouldBook.
 * Une erreur ou une clé absente renvoie null, et l'appelant reprend V1 pour ce message.
 */
const { message } = require("../agent");
const { noteConversationUsage } = require("../openai-usage");
const { CHECKING_REPLY, MOVE_REPLY, bookingIntent, describeBooking } = require("./booking");
const { decideTurn } = require("./decide");
const { conversationEngine } = require("./engine");
const { chooseModel, modelUsesReasoning } = require("./models");
const { policyFromCenter } = require("./policy");
const { quoteMemoryFromSheet } = require("./quote-record");
const { createResponse } = require("./responses");

async function liveRunner(env = process.env) {
  const apiKey = env.OPENAI_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return null;
  }
  const fetchImpl = env.fetchImpl || fetch;
  const chosen = await chooseModel({
    apiKey,
    fetchImpl,
    preferred: env.SEYA_V2_MODEL || process.env.SEYA_V2_MODEL,
  });
  if (!chosen?.model) {
    return null;
  }
  return {
    model: chosen.model,
    complete: (input) =>
      createResponse({
        apiKey,
        model: chosen.model,
        fetchImpl,
        reasoning: modelUsesReasoning(chosen.model) ? "low" : false,
        ...input,
      }),
  };
}

async function tryLiveV2Reply({
  center,
  seya,
  conversation,
  text,
  appointments,
  now,
  complete,
  env,
  quote,
  quoteSheet,
  crm,
}) {
  const source = seya || (center && center.settings && center.settings.seya);
  if (conversationEngine(source) !== "v2") {
    return null;
  }
  const runner = complete ? { model: "injected", complete } : await liveRunner(env).catch(() => null);
  if (!runner?.complete) {
    return null;
  }
  const policy = policyFromCenter(
    center && center.settings ? center : { ...(center || {}), settings: { seya: source || {} } },
  );
  let result;
  try {
    const seededQuote = conversation?.v2Memory?.quote || quoteMemoryFromSheet(quoteSheet);
    result = await decideTurn({
      policy,
      memory: {
        ...(conversation?.v2Memory || {}),
        ...(seededQuote ? { quote: seededQuote } : {}),
      },
      text,
      history: (conversation?.messages || []).slice(-64).map((item) => ({
        author: item.author,
        text: item.text,
      })),
      offer: conversation?.qualification?.need || conversation?.treatment || "",
      quote: String(quote || ""),
      crm: crm && typeof crm === "object" ? crm : null,
      agenda: { appointments: Array.isArray(appointments) ? appointments : [] },
      now: now instanceof Date ? now : new Date(),
      model: runner.model,
      complete: runner.complete,
      simulator: false,
    });
  } catch {
    return null;
  }
  const reply = String(result?.reply || "").trim();
  if (!result?.ok || !reply) {
    return null;
  }
  const stopped = result.memory?.stopped === true || result.action === "stop";
  const slots = Array.isArray(result.slots) && result.slots.length
    ? result.slots
    : conversation?.proposedSlots || [];
  const held = result.hold && result.hold.date && result.hold.time && result.action === "book"
    ? result.hold
    : null;
  const described = held
    ? describeBooking({
      slot: held,
      policy,
      seya: source,
      conversation,
      text,
      appointments,
    })
    : bookingIntent({
      policy,
      text,
      conversation,
      slots,
      appointments,
      seya: source,
      stopped,
    });
  const moving = result.confirmation?.moved === true && described.book === true;
  const cancelling = result.confirmation?.cancelled === true
    && policy.confirmation?.granted === true
    && policy.confirmation?.allowCancel === true
    && !moving;
  const depositBlocks = result.recovery?.depositRequired === true && result.memory?.depositPaid !== true;
  const shouldBook = !stopped && !cancelling && !depositBlocks && described.book ? described.shouldBook : null;
  const presence = !shouldBook && !cancelling && result.confirmation?.confirmed === true && !result.confirmation?.moved
    ? {
      status: "RDV confirmé",
      date: result.confirmation.appointment?.date || "",
      time: result.confirmation.appointment?.time || "",
      appointmentId: result.confirmation.appointment?.id || "",
    }
    : null;
  const outgoing = described.reason === "taken"
    ? "Ce créneau n’est plus disponible. Souhaitez-vous que je regarde un autre horaire ?"
    : shouldBook
      ? (moving ? MOVE_REPLY : CHECKING_REPLY)
      : cancelling
        ? "Je vérifie l'annulation de votre rendez-vous."
        : reply;
  const nextConversation = {
    ...conversation,
    messages: [...(conversation?.messages || []), message("lead", text), message("seya", outgoing)],
    v2Memory: result.memory,
    stopped,
    proposedSlots: shouldBook ? [] : slots,
    updatedAt: (now instanceof Date ? now : new Date()).toISOString(),
  };
  noteConversationUsage(nextConversation, result?.usage);
  return {
    conversation: nextConversation,
    shouldBook,
    depositNotice: shouldBook ? described.depositNotice || "" : "",
    cancelAppointment: cancelling,
    presence,
    via: "v2",
    model: result.model || runner.model,
    action: result.action || "reply",
    crm: result.crm || null,
    commercial: result.commercial || null,
  };
}

async function selectLiveReply(v2, loadV1) {
  if (v2?.via === "v2" && v2.conversation) {
    return v2;
  }
  return loadV1();
}

function keepV2Memory(result, existing) {
  if (!result?.conversation || !existing) {
    return result;
  }
  if (existing.v2Memory && !result.conversation.v2Memory) {
    result.conversation.v2Memory = existing.v2Memory;
  }
  if (existing.stopped === true || existing.v2Memory?.stopped === true) {
    result.conversation.stopped = true;
    result.conversation.v2Memory = {
      ...(result.conversation.v2Memory || existing.v2Memory || {}),
      stopped: true,
    };
    result.shouldBook = null;
    result.cancelAppointment = false;
  }
  return result;
}

module.exports = {
  keepV2Memory,
  selectLiveReply,
  tryLiveV2Reply,
};
