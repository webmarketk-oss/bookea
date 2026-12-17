const { conversationCabinId, isSlotBusy, matchProposedSlot, visitDurationMinutes } = require("../agent");
const { isConfirmingOfferedTime, offeredSlots } = require("../conversation");
const { euros, quoteDeposit } = require("../../../lib/online-deposit");
const { serviceForOffer } = require("./policy");
const { wantsConfirm } = require("./confirmation");

const CHECKING_REPLY =
  "Parfait, je vérifie le créneau dont nous avions parlé et je reviens vers vous tout de suite 😊";
const MOVE_REPLY = "Parfait, je décale votre rendez-vous et je vous confirme tout de suite.";

function describeBooking({ slot, policy, seya, conversation, text, appointments }) {
  const offer = conversation?.qualification?.need || conversation?.treatment || "";
  const service = serviceForOffer(policy, offer);
  const fromService = Number(service?.duration);
  const duration = fromService > 0 ? fromService : visitDurationMinutes(seya, conversation, text);
  const cabinId = conversationCabinId(seya, conversation, text);
  if (isSlotBusy(appointments || [], slot.date, slot.time, duration, cabinId)) {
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
      duration,
      label: slot.label || `${slot.date} ${slot.time}`,
      cabinId,
      cabinName: String(service?.cabins || "").trim(),
      practitionerName: String(service?.practitioners || "").trim(),
    },
    depositNotice: notice,
  };
}

function bookingIntent({ policy, text, conversation, slots, appointments, seya, stopped }) {
  if (stopped) {
    return { book: false, reason: "stopped" };
  }
  if (!policy?.canBook) {
    return { book: false, reason: "mission" };
  }
  const clock = /\b\d{1,2}\s*h\d{0,2}\b/.test(String(text || "").toLowerCase());
  if (wantsConfirm(text) && (conversation?.bookedSlot?.date || !clock)) {
    return { book: false, reason: "presence" };
  }
  const pool = offeredSlots(conversation);
  const view = { ...(conversation || {}), proposedSlots: pool };
  if (!isConfirmingOfferedTime(text, view)) {
    return { book: false, reason: "none" };
  }
  const chosen = matchProposedSlot(text, pool, { confirmYes: true });
  if (!chosen?.date || !chosen?.time) {
    return { book: false, reason: "none" };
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
  describeBooking,
  explicitSlotAccept,
};
