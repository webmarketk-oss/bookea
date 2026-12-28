function plain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

const CALLBACK_OFFER =
  "Souhaitez-vous que notre experte vous rappelle afin d'échanger avec vous et de vous présenter les solutions adaptées à vos attentes ?";

const AVAILABILITY_ASK =
  "Quelles sont vos disponibilités pour ce rappel ?";

function offersCallbackAsk(text) {
  const value = plain(text);
  return /souhaitez-vous .{0,90}rappelle|notre experte vous rappelle afin|du centre vous rappelle pour/.test(value);
}

function deadEndReply(text) {
  const value = plain(text).replace(/[😊]+/g, "").trim();
  return /^(je note votre message|merci pour ces precisions|c'est note|je note)([ .!]|$)/.test(value)
    && !/\?/.test(String(text || ""))
    && !/rappelle|experte|disponib/.test(value);
}

function refusedCallback(text) {
  const value = plain(text);
  return /^(non|non merci|pas maintenant|pas pour l'instant|pas pour le moment)\b/.test(value)
    || /ne (me )?rappelez pas|pas de rappel|je ne veux pas (etre|qu'on me) rappel/.test(value);
}

function hasAvailability(text) {
  const value = plain(text);
  return /\b(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|demain|matin|apres-midi|soir|semaine)\b/.test(value)
    || /\b\d{1,2}\s*h/.test(value)
    || /\b\d{1,2}\/\d{1,2}\b/.test(value);
}

function needKnown({ text, history } = {}) {
  const leads = (history || [])
    .filter((item) => !item?.author || item.author === "lead")
    .map((item) => item?.text || "");
  const blob = plain([text, ...leads].join(" "));
  return /ventre|hanche|cuisse|visage|ride|ovale|relachement|minceur|cellulite|kilo|laser|epil|aisselle|maillot|poil|tache|rafferm|silhouette|relachement|ovale/.test(blob);
}

function asksUnansweredQuestion(text) {
  return /\?/.test(String(text || "")) && !offersCallbackAsk(text);
}

function shouldProposeCallback({ mission, text, history, offer, previousSeya } = {}) {
  if (mission !== "qualify_callback") {
    return false;
  }
  if (refusedCallback(text) || refusedCallback(previousSeya)) {
    return false;
  }
  if (offersCallbackAsk(previousSeya)) {
    return false;
  }
  if (asksUnansweredQuestion(text)) {
    return false;
  }
  return needKnown({ offer, text, history });
}

module.exports = {
  AVAILABILITY_ASK,
  CALLBACK_OFFER,
  asksUnansweredQuestion,
  deadEndReply,
  hasAvailability,
  needKnown,
  offersCallbackAsk,
  refusedCallback,
  shouldProposeCallback,
};
