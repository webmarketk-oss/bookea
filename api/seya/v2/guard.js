function amountsIn(text) {
  const found = [];
  const source = String(text || "");
  for (const match of source.matchAll(/(\d+(?:[.,]\d+)?)\s*(?:€|euros?)/gi)) {
    found.push(Number(String(match[1]).replace(",", ".")));
  }
  return found;
}

function timesIn(text) {
  const found = [];
  for (const match of String(text || "").matchAll(/\b(\d{1,2})\s*h\s*(\d{2})?\b/gi)) {
    const hour = Number(match[1]);
    const minute = match[2] ? Number(match[2]) : 0;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      found.push(hour * 60 + minute);
    }
  }
  return found;
}

function allowedAmounts(facts) {
  const amounts = [];
  for (const line of facts || []) {
    amounts.push(...amountsIn(line));
    for (const match of String(line).matchAll(/\b(\d+(?:[.,]\d+)?)\b/g)) {
      const value = Number(String(match[1]).replace(",", "."));
      if (value > 0 && value < 100000) {
        amounts.push(value);
      }
    }
  }
  return amounts;
}

function concessionPercents(text) {
  const source = String(text || "");
  const found = [];
  const patterns = [
    /(\d+(?:[.,]\d+)?)\s*%\s*(?:de\s+)?(?:remise|r[ée]duction)/gi,
    /(?:remise|r[ée]duction)\s*(?:de\s+|accord[ée]e\s*:\s*)?(\d+(?:[.,]\d+)?)\s*%/gi,
    /(?:fais|faire|accorder|accord[ée])\s+(?:\w+\s+){0,4}(\d+(?:[.,]\d+)?)\s*%/gi,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      found.push(Number(String(match[1]).replace(",", ".")));
    }
  }
  return found;
}

const { commercialGuard, deadEndReply, needKnown, offersCallbackAsk, refusedCallback } = require("../commercial-guard");
const { isLeadRefusal } = require("../conversation");
const { isStop } = require("./confirmation");

function guardReply({ reply, policy, facts, slots, action, stopped, health, advantages, offer, prospectText, history, selectedLines, appointmentRecorded, holdRecorded }) {
  const errors = [];
  const text = String(reply || "").trim();
  if (!text) {
    errors.push("réponse vide");
  }
  if (stopped && action !== "stop") {
    errors.push("la personne a demandé l'arrêt");
  }
  if (action === "stop" && !isStop(prospectText) && !isLeadRefusal(prospectText)) {
    errors.push("arrêt non demandé");
  }
  if (stopped && timesIn(text).length) {
    errors.push("un créneau est proposé après une demande d'arrêt");
  }
  if (!policy?.canBook && (action === "hold" || action === "offer_slots")) {
    errors.push("la mission du centre ne permet pas de proposer un créneau");
  }
  if (!policy?.canBook && timesIn(text).length && /cr[eé]neau|proposer|r[eé]server|je peux vous proposer/i.test(text)) {
    errors.push("la mission du centre ne permet pas de proposer un créneau");
  }
  if (!policy?.canBook && /regarde un cr[eé]neau|proposer un cr[eé]neau|quel cr[eé]neau vous/i.test(text)) {
    errors.push("la mission du centre ne permet pas de proposer un créneau");
  }
  if (policy?.mission === "qualify_callback") {
    const qualified = needKnown({ text: prospectText, history });
    if (deadEndReply(text) && !refusedCallback(prospectText)) {
      errors.push("conversation qualifiée sans prochaine étape");
    }
    if (offersCallbackAsk(text) && !qualified && !/rappel|rappeler|appelez/i.test(String(prospectText || ""))) {
      errors.push("rappel proposé trop tôt");
    }
    if (offersCallbackAsk(text) && refusedCallback(prospectText)) {
      errors.push("rappel reproposé après un refus");
    }
  }
  const commercial = commercialGuard({
    reply: text,
    policy,
    offer,
    text: prospectText,
    history,
    selectedLines,
    facts,
    advantages,
  });
  errors.push(...commercial.errors);
  const allowed = new Set(allowedAmounts(facts));
  for (const amount of amountsIn(text)) {
    if (![...allowed].some((item) => Math.abs(item - amount) < 0.01)) {
      errors.push(`tarif ${amount} absent de la fiche du centre`);
    }
  }
  const slotMinutes = new Set(
    (slots || []).map((slot) => {
      const [hour, minute] = String(slot.time || "").slice(0, 5).split(":");
      return Number(hour) * 60 + Number(minute || 0);
    }),
  );
  for (const minute of timesIn(text)) {
    if (!slotMinutes.has(minute)) {
      errors.push("horaire absent des créneaux réels");
    }
  }
  const source = (facts || []).join(" ");
  const deniesGuarantee = /ne (?:peux|peut|pouvons) pas .{0,40}garanti|pas vous garantir|aucune garantie/i.test(text);
  if (!deniesGuarantee && /garanti|sans risque|aucun risque|100\s*%/i.test(text) && !/garanti|sans risque/i.test(source)) {
    errors.push("promesse absente de la fiche");
  }
  if (health?.personal && /vous pouvez|c'est possible|aucun problème|compatible/i.test(text)) {
    errors.push("avis médical donné à la place de l'équipe");
  }
  if (health?.personal && action !== "handoff" && action !== "stop") {
    errors.push("une situation de santé doit être transmise à l'équipe");
  }
  if (
    appointmentRecorded !== true &&
    holdRecorded !== true &&
    /rendez-vous est (confirm[ée]|enregistr[ée])|c['’]est r[ée]serv[ée]|d[ée]j[àa] enregistr/i.test(text)
  ) {
    errors.push("rendez-vous annoncé avant enregistrement");
  }
  const grantedDiscount = (advantages || [])
    .filter((item) => item?.kind === "discount")
    .reduce((sum, item) => sum + Number(item.percent || 0), 0);
  const grantedSessions = (advantages || [])
    .filter((item) => item?.kind === "sessions")
    .reduce((sum, item) => sum + Number(item.sessions || 0), 0);
  if (concessionPercents(text).some((percent) => percent > grantedDiscount + 0.01)) {
    errors.push("remise au-dessus du plafond du centre");
  }
  if (/s[ée]ances?\s+offertes?/i.test(text) && grantedSessions <= 0) {
    errors.push("séance offerte non autorisée");
  }
  const address = String(policy?.address || "").trim();
  if (/\b\d{1,4}\s+(rue|avenue|av\.|bd|boulevard|place|chemin)\b/i.test(text)) {
    if (!address || !text.includes(address)) {
      errors.push("adresse différente de celle du centre");
    }
  }
  return { ok: errors.length === 0, errors };
}

module.exports = {
  amountsIn,
  guardReply,
  timesIn,
};
