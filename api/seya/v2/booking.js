const { matchProposedSlot, visitDurationMinutes } = require("../agent");
const { acceptsOfferedSlot, isConfirmingOfferedTime, offeredSlots, parseClockMinutes } = require("../conversation");
const { euros, quoteDeposit } = require("../../../lib/online-deposit");
const { serviceForOffer } = require("./policy");
const { wantsConfirm } = require("./confirmation");
const { bookingDuration, pickBookingAssignment, slotSpokenIn } = require("../catalog-booking");

const CHECKING_REPLY =
  "Parfait, je vérifie le créneau dont nous avions parlé et je reviens vers vous tout de suite 😊";
const MOVE_REPLY = "Parfait, je décale votre rendez-vous et je vous confirme tout de suite.";

function describeBooking({ slot, policy, seya, conversation, text, appointments }) {
  const offer = conversation?.qualification?.need || conversation?.treatment || "";
  const service = serviceForOffer(policy, offer);
  const fromService = Number(service?.duration);
  const duration = fromService > 0 ? fromService : visitDurationMinutes(seya, conversation, text);
  const assigned = pickBookingAssignment({
    policy,
    seya,
    offer,
    rooms: seya?.agendaRooms || policy?.rooms || [],
    practitioners: seya?.agendaPractitioners || [],
    appointments: appointments || [],
    date: slot.date,
    time: slot.time,
    duration: bookingDuration(service, duration),
    preferredCabinId: slot.cabinId || "",
  });
  if (!assigned) {
    return { book: false, reason: "taken" };
  }
  const deposit = service?.depositEnabled === true ? quoteDeposit(service) : { cents: 0 };
  const notice = deposit.cents >= 50
    ? `Le centre demande un acompte de ${euros(deposit.cents)} € pour ce rendez-vous.`
    : "";
  return {
    book: true,
    shouldBook: {
      date: String(slot.date || "").slice(0, 10),
      time: String(slot.time || "").slice(0, 5),
      duration: assigned.duration,
      label: slot.label || `${slot.date} ${slot.time}`,
      cabinId: assigned.cabinId,
      cabinName: assigned.cabinName,
      practitionerId: assigned.practitionerId,
      practitionerName: assigned.practitionerName,
      serviceName: assigned.serviceName,
    },
    depositNotice: notice,
  };
}

function lastSeyaText(conversation) {
  return (
    [...(conversation?.messages || [])]
      .reverse()
      .find((item) => item.author === "seya")?.text || ""
  );
}

function slotMentionedIn(text, slot, list) {
  return slotSpokenIn(text, slot, list);
}

function presentedSlots(conversation, pool) {
  const slots = Array.isArray(pool) ? pool.filter((slot) => slot && slot.date && slot.time) : [];
  const messages = [...(conversation?.messages || [])].reverse();
  for (const item of messages) {
    if (item?.author !== "seya") {
      continue;
    }
    const mentioned = slots.filter((slot) => slotMentionedIn(item.text, slot, slots));
    if (mentioned.length) {
      return mentioned;
    }
  }
  const proposed = Array.isArray(conversation?.proposedSlots)
    ? conversation.proposedSlots.filter((slot) => slot && slot.date && slot.time)
    : [];
  return proposed;
}

function chosenAcceptedSlot(text, conversation, pool) {
  const slots = presentedSlots(conversation, pool);
  if (!slots.length) {
    return null;
  }
  const clocks = parseClockMinutes(text);
  const folded = String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
  if (clocks.length) {
    return matchProposedSlot(text, slots, { confirmYes: true });
  }
  const ordinalText = folded.replace(/[^\w\s]/g, " ").replace(/\s+/g, " ").trim();
  const namesVisit = /\b(premiere|premier|1er|derniere|dernier)\s+(seance|visite|fois|rdv|rendez vous|soin)\b/.test(ordinalText);
  const slotWord = /\b(creneau|horaire|propose|proposition)\b/.test(ordinalText);
  if (!namesVisit || slotWord) {
    if (/\b(le |la )?(premier|premiere|1er)( creneau| horaire)?\b/.test(ordinalText) && !/\b(deuxieme|second|dernier)\b/.test(ordinalText)) {
      return slots[0] || null;
    }
    if (/\b(le |la )?(deuxieme|second|seconde|2e|2eme)( creneau| horaire)?\b/.test(ordinalText)) {
      return slots[1] || null;
    }
    if (/\b(le |la )?(dernier|derniere)( creneau| horaire)?\b/.test(ordinalText)) {
      return slots[slots.length - 1] || null;
    }
  }
  const userMentioned = slots.filter((slot) => slotMentionedIn(text, slot, slots));
  if (userMentioned.length === 1) {
    return userMentioned[0];
  }
  if (userMentioned.length > 1) {
    return null;
  }
  const accepting = acceptsOfferedSlot(text) || isConfirmingOfferedTime(text, conversation);
  if (!accepting) {
    return matchProposedSlot(text, slots, { confirmYes: true });
  }
  if (slots.length === 1) {
    return slots[0];
  }
  const lastMentioned = slots.filter((slot) => slotMentionedIn(lastSeyaText(conversation), slot, slots));
  if (lastMentioned.length === 1) {
    return lastMentioned[0];
  }
  return null;
}

function slotChoiceAmbiguous(text, conversation, pool) {
  const slots = Array.isArray(pool) ? pool : [];
  if (slots.length < 2) {
    return false;
  }
  if (!isConfirmingOfferedTime(text, { ...(conversation || {}), proposedSlots: slots })) {
    return false;
  }
  return !chosenAcceptedSlot(text, conversation, slots);
}

function bookingIntent({ policy, text, conversation, slots, appointments, seya, stopped }) {
  if (stopped) {
    return { book: false, reason: "stopped" };
  }
  if (!policy?.canBook) {
    return { book: false, reason: "mission" };
  }
  const clock = /\b\d{1,2}\s*h\d{0,2}\b/.test(String(text || "").toLowerCase());
  const pool = offeredSlots(conversation, conversation?.proposedSlots?.length ? [] : slots);
  if (conversation?.bookedSlot?.date && conversation?.bookedSlot?.time) {
    const booked = conversation.bookedSlot;
    const chosen = chosenAcceptedSlot(text, { ...(conversation || {}), proposedSlots: pool }, pool);
    const sameSlot = chosen?.date === booked.date && String(chosen?.time || "").slice(0, 5) === String(booked.time || "").slice(0, 5);
    const again = wantsConfirm(text)
      || /celui[- ]l[aà]|je prends|je confirme|oui celui/i.test(String(text || ""));
    if (wantsConfirm(text)) {
      return { book: false, reason: "presence" };
    }
    if (again && (!chosen || sameSlot)) {
      return { book: false, reason: "already", already: true, slot: booked };
    }
  }
  if (wantsConfirm(text) && !clock && !pool.length) {
    return { book: false, reason: "presence" };
  }
  const view = { ...(conversation || {}), proposedSlots: pool };
  if (!isConfirmingOfferedTime(text, view)) {
    return { book: false, reason: "none" };
  }
  const chosen = chosenAcceptedSlot(text, view, pool);
  if (!chosen?.date || !chosen?.time) {
    return { book: false, reason: slotChoiceAmbiguous(text, view, pool) ? "ambiguous" : "none" };
  }
  return describeBooking({ slot: chosen, policy, seya, conversation: view, text, appointments });
}

function explicitSlotAccept(text, slots) {
  const value = String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (!/d['’]?accord|je prends|je reserve|ok pour|oui pour|parfait pour|c['’]?est bon pour|cest bon pour/.test(value)) {
    return null;
  }
  return matchProposedSlot(text, slots, { confirmYes: true });
}

module.exports = {
  CHECKING_REPLY,
  MOVE_REPLY,
  bookingIntent,
  chosenAcceptedSlot,
  describeBooking,
  presentedSlots,
  slotMentionedIn,
  explicitSlotAccept,
  slotChoiceAmbiguous,
};
