/**
 * Réponse WhatsApp V2 pour un centre explicitement basculé.
 * Le rendez-vous réel est confié au même enregistrement que V1, via shouldBook.
 * Une erreur ou une clé absente renvoie null, et l'appelant reprend V1 pour ce message.
 */
const { message } = require("../agent");
const { offeredSlots } = require("../conversation");
const { noteConversationUsage } = require("../openai-usage");
const { CHECKING_REPLY, MOVE_REPLY, bookingIntent, describeBooking } = require("./booking");
const { spokenSlots } = require("../catalog-booking");
const { decideTurn } = require("./decide");
const { isLeadRefusal } = require("../conversation");
const { isStop } = require("./confirmation");
const { conversationEngine } = require("./engine");
const { chooseModel, modelUsesReasoning } = require("./models");
const { policyFromCenter } = require("./policy");
const { quoteMemoryFromSheet } = require("./quote-record");
const { quoteFollowUpActive } = require("./negotiation");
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
  if (source && typeof source === "object") {
    source.agendaRooms = Array.isArray(source.agendaRooms) ? source.agendaRooms : [];
    source.catalogServices = Array.isArray(source.catalogServices) && source.catalogServices.length
      ? source.catalogServices
      : policy.services;
    source.agendaPlanning = source.agendaPlanning || policy.planning || null;
  }
  let result;
  try {
    const seededQuote = conversation?.v2Memory?.quote || quoteMemoryFromSheet(quoteSheet);
    const previousSlots = offeredSlots(conversation);
    const fullHistory = (conversation?.messages || []).map((item) => ({
      author: item.author,
      text: item.text,
    }));
    const qualification = conversation?.qualification && typeof conversation.qualification === "object"
      ? conversation.qualification
      : {};
    result = await decideTurn({
      policy,
      memory: {
        ...(conversation?.v2Memory || {}),
        ...(seededQuote ? { quote: seededQuote } : {}),
        ...(quoteSheet ? { quoteSheet } : {}),
        quoteFollowUp: quoteFollowUpActive(quoteSheet),
        ...(conversation?.bookedSlot?.date
          ? {
            bookedSlot: conversation.bookedSlot,
            appointment: conversation?.v2Memory?.appointment || {
              date: conversation.bookedSlot.date,
              time: conversation.bookedSlot.time,
              status: conversation.status || "",
              id: conversation.appointmentId || conversation.bookedSlot.id || "",
            },
          }
          : {}),
        zones: [
          ...((conversation?.v2Memory && conversation.v2Memory.zones) || []),
          ...String(qualification.zone || "")
            .split(/,| et /)
            .map((item) => item.trim())
            .filter(Boolean),
        ],
        cares: [
          ...((conversation?.v2Memory && conversation.v2Memory.cares) || []),
          qualification.need || conversation?.treatment || "",
        ].filter(Boolean),
        factsTold: [
          ...((conversation?.v2Memory && conversation.v2Memory.factsTold) || []),
          qualification.tried || "",
          conversation?.prospectFacts?.priorLaser === "yes" ? "A déjà réalisé une épilation laser" : "",
          conversation?.prospectFacts?.priorLaser === "no" ? "N'a pas encore réalisé d'épilation laser" : "",
        ].filter(Boolean),
      },
      text,
      history: fullHistory.slice(-64),
      fullHistory,
      offer: conversation?.qualification?.need || conversation?.treatment || "",
      quote: String(quote || ""),
      crm: crm && typeof crm === "object" ? crm : null,
      agenda: {
        appointments: Array.isArray(appointments) ? appointments : [],
        rooms: Array.isArray(source?.agendaRooms) ? source.agendaRooms : [],
        practitioners: Array.isArray(source?.agendaPractitioners) ? source.agendaPractitioners : [],
      },
      now: now instanceof Date ? now : new Date(),
      model: runner.model,
      complete: runner.complete,
      simulator: false,
      previousSlots,
    });
  } catch {
    result = null;
  }
  const reply = String(result?.reply || "").trim();
  if (!result?.ok || !reply) {
    const closed = conversation?.stopped === true || conversation?.v2Memory?.stopped === true || isStop(text) || isLeadRefusal(text);
    const recovered = closed
      ? "Bien compris, nous ne vous recontacterons pas."
      : "Je reste avec vous. Dites-moi ce que vous souhaitez savoir, je vous réponds avec les informations du centre.";
    const nextConversation = {
      ...conversation,
      messages: [...(conversation?.messages || []), message("lead", text), message("seya", recovered)],
      v2Memory: conversation?.v2Memory || {},
      proposedSlots: conversation?.proposedSlots || [],
      updatedAt: (now instanceof Date ? now : new Date()).toISOString(),
    };
    return {
      conversation: nextConversation,
      shouldBook: null,
      depositNotice: "",
      cancelAppointment: false,
      presence: null,
      via: "v2",
      model: runner.model,
      action: closed ? "stop" : "reply",
      crm: null,
      commercial: null,
      recovered: true,
    };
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
      slots: conversation?.proposedSlots || conversation?.bookingState?.lastOfferedSlots || [],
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
  const asksWhichSlot = /lequel|quel (créneau|horaire)|quel jour/i.test(reply);
  const booked = conversation?.bookedSlot?.date && conversation?.bookedSlot?.time ? conversation.bookedSlot : null;
  const deniesBooking = /ne retrouve pas|introuvable|pas pu enregistrer|n'ai pas pu enregistrer|pas de rendez-vous/i.test(reply);
  const alreadyBookedReply = booked
    ? `C'est noté, votre rendez-vous est enregistré${booked.label ? ` : ${booked.label}` : ""}.`
    : "";
  const outgoing = described.reason === "taken"
    ? "Ce créneau n’est plus disponible. Souhaitez-vous que je regarde un autre horaire ?"
    : shouldBook
      ? (moving ? MOVE_REPLY : CHECKING_REPLY)
      : cancelling
        ? "Je vérifie l'annulation de votre rendez-vous."
        : described.reason === "already" && alreadyBookedReply
          ? alreadyBookedReply
          : (presence || described.reason === "presence") && policy.confirmation?.granted === true
            ? (deniesBooking || !/confirm|noté|venue/i.test(reply) ? "C'est noté pour votre venue." : reply)
            : booked && deniesBooking
              ? alreadyBookedReply
              : described.reason === "ambiguous" && !asksWhichSlot
                ? "Lequel de ces créneaux vous convient le mieux ?"
                : reply;
  const nextConversation = {
    ...conversation,
    messages: [...(conversation?.messages || []), message("lead", text), message("seya", outgoing)],
    v2Memory: result.memory,
    stopped,
    proposedSlots: shouldBook ? [] : spokenSlots(outgoing, slots, conversation?.proposedSlots),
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
