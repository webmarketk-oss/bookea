const { CRM_LEAD_STATUSES, crmStatusLabel, isCenterDiscussionStatus } = require("../booking-close");
const { asksForCallback, crmStatusFromLeadMessage, isOutOfZone, parseLaterIso, parseNextWeekdayIso } = require("../conversation");
const { asksDevis } = require("./price-talk");
const { canSeyaSetCrmStatus, isCrmRelanceHeld } = require("../crm-sync");

const TRANSFER_STATUSES = ["Pour Gaillard", "Pour Sallanches"];
const BOOKED_RANK = [
  "RDV pris",
  "RDV confirmé",
  "Acompte en attente",
  "Acompte envoyé",
  "Acompte reçu",
  "Devis",
  "Vendu",
  "Client converti",
];
const DEPOSIT_WAITING = new Set([
  "Nouveau",
  "À rappeler",
  "A rappeler",
  "Acompte envoyé",
  "Acompte en attente",
  "RDV",
  "Confirmé",
]);

function plain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function crmCatalog() {
  return [...CRM_LEAD_STATUSES, ...TRANSFER_STATUSES];
}

function canonicalStatus(raw) {
  const text = String(raw || "").trim();
  if (!text) {
    return "";
  }
  if (/^clients?\s+perdus?$/i.test(text)) {
    return "Prospect perdu";
  }
  if (/^non int[eé]ress[eé]e?$/i.test(text)) {
    return "Pas intéressé";
  }
  const label = crmStatusLabel(text);
  if (label === "Nouveau" && plain(text) !== "nouveau") {
    return "";
  }
  return label;
}

function clockFromText(text) {
  const match = String(text || "").match(/\b(\d{1,2})\s*(?:h|:)\s*(\d{2})?\b/i);
  if (!match) {
    return "";
  }
  const hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  if (hour > 23 || minute > 59) {
    return "";
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function isInformationAsk(text) {
  const value = plain(text);
  if (!value || /dispo|creneau|venir|rendez|rappel|rappelez|appel/.test(value)) {
    return false;
  }
  return /renseignement|renseigne|informations?|\binfos?\b|\bprix\b|\btarifs?\b|combien|horaire|adresse|ouvert|paiement|plusieurs fois|\d+\s*(?:€|euros?)/.test(value);
}

function parisDay(now) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now instanceof Date ? now : new Date());
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return `${year}-${month}-${day}`;
}

function addDaysIso(iso, days) {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function recallDateFromText(text, now) {
  const value = plain(text);
  const today = parisDay(now);
  if (/\bapres[- ]demain\b/.test(value)) {
    return addDaysIso(today, 2);
  }
  if (/\bdemain\b/.test(value)) {
    return addDaysIso(today, 1);
  }
  if (/\baujourd'?hui\b/.test(value)) {
    return today;
  }
  return parseNextWeekdayIso(text, now) || parseLaterIso(text, now) || null;
}

function confirmsAttendance(text) {
  const value = plain(text);
  return /je serai la|je serais la|je confirme (ma venue|ma presence|le rendez-vous)|oui je (viens|serai la|confirme)/.test(value);
}

function acceptsCallback(text, history) {
  const previous = [...(Array.isArray(history) ? history : [])]
    .reverse()
    .find((item) => item && item.author && item.author !== "lead" && String(item.text || "").trim());
  const offered = /rappelle|rappel|vous appeler|etre rappelee|pour un appel|joignable|disponible pour un appel/.test(plain(previous?.text || ""));
  if (!offered) {
    return false;
  }
  const value = plain(text);
  return /^(oui|ok|d'accord|dac)\b/.test(value) || /disponible|a tout moment|rappelez|rappel|aujourd|demain|matin|apres-midi|soir/.test(value);
}

function isInterested(text) {
  const value = plain(text);
  if (!value || /pas interesse|plus interesse|ne suis pas interesse|n'interesse pas/.test(value)) {
    return false;
  }
  return /ca m'interesse|cela m'interesse|je suis interesse|oui.{0,20}interesse/.test(value);
}

function staffStatuses() {
  const names = new Set([
    "Intraitable",
    "Prospect perdu",
    "Numéro invalide",
    "Doublon",
    "Contre-indications",
    "No show",
    "Annulation",
    "Vendu",
    "Client converti",
    "Création de compte",
    "Devis",
    "Prospect froid",
    "Apl en abs",
    "Appel fixe",
    "Message WhatsApp envoyé",
    "SMS envoyé",
    "Message vocal envoyé",
    "Msg vocal laissé + SMS envoyé",
    "Mail envoyé",
    "Mail/SMS Injoignable",
    "Message vocal",
    "Discussion avec le centre",
    ...TRANSFER_STATUSES,
  ]);
  for (const status of CRM_LEAD_STATUSES) {
    if (/^Appel /.test(status)) {
      names.add(status);
    }
  }
  return names;
}

function currentLead(lead) {
  const status = canonicalStatus(lead?.status) || "Nouveau";
  return {
    status,
    recall_date: String(lead?.recall_date || lead?.recallDate || "").slice(0, 10) || null,
    recall_time: String(lead?.recall_time || lead?.recallTime || "").slice(0, 5),
    comment: String(lead?.comment || ""),
    appointmentDate: String(lead?.appointmentDate || "").slice(0, 10),
    appointmentTime: String(lead?.appointmentTime || "").slice(0, 5),
    updatedAt: String(lead?.updatedAt || lead?.updated_at || ""),
    history: Array.isArray(lead?.history) ? lead.history : [],
    notifiedKeys: Array.isArray(lead?.notifiedKeys) ? lead.notifiedKeys : [],
  };
}

function rank(status) {
  const index = BOOKED_RANK.indexOf(crmStatusLabel(status));
  return index === -1 ? -1 : index;
}

function regresses(from, to) {
  const current = rank(from);
  return current >= 0 && rank(to) >= 0 && rank(to) < current;
}

function statusAfterAgenda(source, current) {
  const label = crmStatusLabel(current);
  if (BOOKED_RANK.includes(label) || label === "Acompte envoyé" || label === "Acompte en attente") {
    return label;
  }
  return String(source || "").trim().toLowerCase() === "seya" ? "RDV pris" : "RDV confirmé";
}

function depositWaiting(status) {
  const raw = String(status || "").trim();
  return DEPOSIT_WAITING.has(raw) || DEPOSIT_WAITING.has(crmStatusLabel(raw));
}

function relanceFor(lead, now) {
  const row = { status: lead.status, recall_date: lead.recall_date };
  if (!isCrmRelanceHeld(row, now)) {
    return { mode: "continue", until: null };
  }
  if (lead.recall_date) {
    return { mode: "hold_until", until: lead.recall_date };
  }
  return { mode: "hold", until: null };
}

function callbackKey(date, time) {
  return `callback:${date}|${time || ""}`;
}

function notificationFor({ recipients, centerName, person, phone, date, time, excerpt, notifiedKeys }) {
  if (!date && !time) {
    return null;
  }
  const key = callbackKey(date, time);
  const to = [...new Set((recipients || []).map((item) => String(item || "").trim().toLowerCase()).filter(Boolean))];
  if (notifiedKeys.includes(key)) {
    return { deliver: false, duplicate: true, reason: "duplicate", key, to, subject: "", text: "" };
  }
  if (!to.length) {
    return { deliver: false, duplicate: false, reason: "no_recipient", key, to, subject: "", text: "" };
  }
  const who = person || "Prospect";
  const centre = centerName || "le centre";
  const subject = `Seya : rappel demandé — ${who}`;
  const text = [
    `Un prospect demande à être rappelé pour ${centre}.`,
    "",
    `Prospect : ${who}`,
    `Téléphone : ${phone || "non renseigné"}`,
    `Date demandée : ${date || "non précisée"}`,
    time ? `Heure demandée : ${time}` : "",
    excerpt ? `Message : « ${excerpt} »` : "",
    "",
    "Aucun rendez-vous n'a été posé dans l'agenda.",
  ]
    .filter((line) => line !== "")
    .join("\n");
  return { deliver: true, duplicate: false, reason: "", key, to, subject, text };
}

function planCrmChange({
  text = "",
  now = new Date(),
  lead,
  proposal,
  evidence,
  recipients = [],
  person = "Prospect",
  phone = "",
  centerName = "",
  messageAt = "",
  history = [],
  confirmationGranted = false,
} = {}) {
  const clock = now instanceof Date ? now : new Date(now);
  const current = currentLead(lead);
  const spokenAt = messageAt || clock.toISOString();
  const excerpt = String(text || "").trim().slice(0, 180);
  const base = {
    wrote: false,
    recorded: false,
    applied: false,
    catalog: crmCatalog(),
    previousStatus: current.status,
    status: current.status,
    recallDate: current.recall_date,
    recallTime: current.recall_time,
    comment: current.comment,
    relance: relanceFor(current, clock),
    notification: null,
    event: null,
    lead: current,
  };

  if (current.updatedAt && Date.parse(current.updatedAt) > Date.parse(spokenAt)) {
    return { ...base, reason: "manual" };
  }
  if (isCenterDiscussionStatus(current.status)) {
    return { ...base, reason: "equipe" };
  }

  const facts = evidence && typeof evidence === "object" ? evidence : null;
  let nextStatus = "";
  let recallDate = null;
  let recallTime = "";
  let appointmentDate = "";
  let appointmentTime = "";
  let origin = "seya";
  let comment = "";
  let noteOnly = false;

  if (facts?.paymentConfirmed === true) {
    if (!depositWaiting(current.status)) {
      return { ...base, reason: "deposit_rule" };
    }
    nextStatus = "Acompte reçu";
    origin = "stripe";
    comment = "Acompte reçu, paiement confirmé.";
  } else if ((facts?.presenceConfirmed === true && facts?.appointmentDate) || (confirmationGranted === true && confirmsAttendance(text) && /^RDV pris$/i.test(current.status))) {
    appointmentDate = String(facts?.appointmentDate || current.appointmentDate || "").slice(0, 10);
    appointmentTime = String(facts?.appointmentTime || current.appointmentTime || "").slice(0, 5);
    nextStatus = "RDV confirmé";
    origin = "agenda";
    comment = appointmentDate
      ? `Présence confirmée pour le ${appointmentDate}${appointmentTime ? ` à ${appointmentTime}` : ""}.`
      : "Présence confirmée.";
    if (regresses(current.status, nextStatus)) {
      return { ...base, reason: "locked" };
    }
    if (
      nextStatus === current.status &&
      current.appointmentDate === appointmentDate &&
      (current.appointmentTime || "") === appointmentTime
    ) {
      return { ...base, reason: "appointment_kept" };
    }
  } else if (facts?.appointmentRecorded === true && facts?.appointmentDate) {
    appointmentDate = String(facts.appointmentDate).slice(0, 10);
    appointmentTime = String(facts.appointmentTime || "").slice(0, 5);
    nextStatus = statusAfterAgenda(facts.source, current.status);
    origin = "agenda";
    comment = `Rendez-vous enregistré le ${appointmentDate}${appointmentTime ? ` à ${appointmentTime}` : ""}.`;
    if (
      nextStatus === current.status &&
      current.appointmentDate === appointmentDate &&
      (current.appointmentTime || "") === appointmentTime
    ) {
      return { ...base, reason: "appointment_kept" };
    }
  } else if (facts?.depositLinkSent === true) {
    nextStatus = "Acompte envoyé";
    comment = "Lien d'acompte remis au prospect.";
    if (regresses(current.status, nextStatus)) {
      return { ...base, reason: "locked" };
    }
  } else if (facts?.phoneInvalid === true) {
    nextStatus = "Numéro invalide";
    origin = "whatsapp";
    comment = "Le numéro n'a pas pu recevoir le message.";
    if (regresses(current.status, nextStatus) || rank(current.status) >= 0) {
      return { ...base, reason: "locked" };
    }
  } else {
    const v1 = crmStatusFromLeadMessage(text, clock, {});
    const proposed = canonicalStatus(proposal?.status);
    if (proposal?.status && !proposed) {
      return { ...base, reason: "unknown_status" };
    }
    if (current.status === "Hors zone" && !asksForCallback(text) && !acceptsCallback(text, history)) {
      return { ...base, reason: "already" };
    }
    if (isOutOfZone(text)) {
      nextStatus = "Hors zone";
      comment = "Hors zone.";
    } else if (asksDevis(text) && !v1?.status) {
      nextStatus = "Demande de renseignement";
      comment = "Demande de devis, sans passage en Devis.";
    } else if (v1?.status) {
      nextStatus = canonicalStatus(v1.status) || v1.status;
      recallDate = v1.reminderDate || (nextStatus === "À relancer" ? recallDateFromText(text, clock) : null);
      if (nextStatus === "À relancer") {
        recallTime = clockFromText(text);
      }
      comment = recallDate
        ? `Rappel demandé le ${recallDate}${recallTime ? ` à ${recallTime}` : ""}.`
        : `${nextStatus}.`;
    } else if (asksForCallback(text) || acceptsCallback(text, history)) {
      nextStatus = "À relancer";
      recallDate = recallDateFromText(text, clock);
      recallTime = clockFromText(text);
      comment = recallDate || recallTime
        ? `Rappel demandé${recallDate ? ` le ${recallDate}` : ""}${recallTime ? ` à ${recallTime}` : ""}${/matin/.test(plain(text)) ? ", le matin" : /apres-midi|après-midi/.test(plain(text)) ? ", l'après-midi" : /fin de journee|fin de journée|soir/.test(plain(text)) ? ", en fin de journée" : ""}.`
        : "Demande de rappel.";
    } else if (isInformationAsk(text)) {
      nextStatus = "Demande de renseignement";
      comment = "Demande de renseignement.";
    } else if (isInterested(text)) {
      noteOnly = true;
      nextStatus = current.status;
      comment = "Prospect intéressé.";
    } else if (proposed && staffStatuses().has(proposed)) {
      return { ...base, reason: "equipe" };
    } else if (proposed && proposed !== current.status) {
      return { ...base, reason: "intent_mismatch" };
    } else {
      return { ...base, reason: "none" };
    }
    if (proposed && proposed !== nextStatus) {
      return { ...base, reason: "intent_mismatch" };
    }
    if (staffStatuses().has(nextStatus)) {
      return { ...base, reason: "equipe" };
    }
    if (/^RDV |^Acompte /.test(nextStatus)) {
      return { ...base, reason: nextStatus.startsWith("RDV") ? "agenda" : "payment" };
    }
    if (regresses(current.status, nextStatus) || (rank(current.status) >= 0 && nextStatus !== current.status)) {
      return { ...base, reason: "locked" };
    }
    const guard = canSeyaSetCrmStatus(
      { status: current.status, recall_date: current.recall_date, updated_at: current.updatedAt },
      { status: nextStatus, reminderDate: recallDate },
    );
    if (!noteOnly && !guard) {
      const sameMoment = (current.recall_date || null) === (recallDate || null)
        && (current.recall_time || "") === (recallTime || "");
      if (nextStatus === current.status && sameMoment) {
        return {
          ...base,
          reason: "already",
          notification: nextStatus === "À relancer"
            ? notificationFor({
              recipients,
              centerName,
              person,
              phone,
              date: current.recall_date,
              time: current.recall_time,
              excerpt,
              notifiedKeys: current.notifiedKeys,
            })
            : null,
        };
      }
      return { ...base, reason: "guard" };
    }
  }

  const sameRecall = nextStatus === "À relancer"
    ? (current.recall_date || null) === (recallDate || null) && (current.recall_time || "") === (recallTime || "")
    : true;
  if (!noteOnly && nextStatus === current.status && sameRecall && comment === current.comment) {
    const notification = nextStatus === "À relancer"
      ? notificationFor({
        recipients,
        centerName,
        person,
        phone,
        date: current.recall_date,
        time: current.recall_time,
        excerpt,
        notifiedKeys: current.notifiedKeys,
      })
      : null;
    return { ...base, reason: "already", notification };
  }
  if (noteOnly && current.comment === comment) {
    return { ...base, reason: "already" };
  }

  const notification = nextStatus === "À relancer" && recallDate
    ? notificationFor({
      recipients,
      centerName,
      person,
      phone,
      date: recallDate,
      time: recallTime,
      excerpt,
      notifiedKeys: current.notifiedKeys,
    })
    : null;
  const event = {
    at: clock.toISOString(),
    origin,
    from: current.status,
    to: nextStatus,
    note: comment,
  };
  const next = {
    ...current,
    status: nextStatus,
    recall_date: origin === "agenda"
      ? (nextStatus === current.status ? current.recall_date : null)
      : (nextStatus === "À relancer" ? recallDate : (nextStatus === current.status ? current.recall_date : null)),
    recall_time: nextStatus === "À relancer" ? recallTime : (nextStatus === current.status ? current.recall_time : ""),
    appointmentDate: origin === "agenda" ? appointmentDate : current.appointmentDate || "",
    appointmentTime: origin === "agenda" ? appointmentTime : current.appointmentTime || "",
    comment,
    history: [...current.history, event],
    notifiedKeys: notification?.deliver
      ? [...current.notifiedKeys, notification.key]
      : current.notifiedKeys,
  };
  return {
    ...base,
    applied: true,
    reason: noteOnly ? "interested" : "updated",
    status: next.status,
    recallDate: next.recall_date,
    recallTime: next.recall_time,
    appointmentDate: next.appointmentDate || "",
    appointmentTime: next.appointmentTime || "",
    comment,
    relance: relanceFor(next, clock),
    notification,
    event,
    lead: next,
  };
}

module.exports = {
  crmCatalog,
  planCrmChange,
};
