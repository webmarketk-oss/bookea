const {
  loadBookeaSenderMailbox,
  parseMailingMailbox,
  resolveCenterSender,
} = require("../mailing/mailbox-lib");

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || "").trim());
}

function centerNotifyEmails(center, seya) {
  const settings = asRecord(center?.settings);
  const publicCenter = asRecord(asRecord(settings.public).center);
  const storedCenter = asRecord(settings.center);
  const profile = asRecord(seya?.centerProfile);
  const mailbox = parseMailingMailbox(settings);
  const seen = new Set();
  const emails = [];
  for (const raw of [
    profile.supportEmail,
    mailbox.email,
    center?.email,
    publicCenter.email,
    storedCenter.email,
  ]) {
    const email = String(raw || "").trim().toLowerCase();
    if (!isValidEmail(email) || seen.has(email)) {
      continue;
    }
    seen.add(email);
    emails.push(email);
  }
  return emails;
}

function personLabel(conversation) {
  return (
    [conversation?.firstName, conversation?.lastName]
      .map((item) => String(item || "").trim())
      .filter((item) => item && !/^(bonjour|hello|hi)$/i.test(item))
      .join(" ") || "Prospect"
  );
}

function careLabel(conversation) {
  return (
    String(
      conversation?.qualification?.need ||
        conversation?.treatment ||
        conversation?.offerLabel ||
        "",
    ).trim() || "soin"
  );
}

function slotLabel(slot) {
  if (!slot) {
    return "";
  }
  if (String(slot.label || "").trim()) {
    return String(slot.label).trim();
  }
  const date = String(slot.date || "").slice(0, 10);
  const time = String(slot.time || "").slice(0, 5).replace(":", "h");
  return [date, time].filter(Boolean).join(" à ");
}

function notifyKey(kind, slot) {
  return `${kind}:${String(slot?.date || "").slice(0, 10)}|${String(slot?.time || "").slice(0, 5)}`;
}

function knownMotive(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value) {
    return "";
  }
  const plain = value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, " ")
    .replace(/-/g, " ");
  if (/^(je (veux|voudrais|souhaite) )?(annuler|deplacer|decaler|reporter)( (mon |le |ce )?rendez vous)?[.!]?$/.test(plain)) {
    return "";
  }
  return value.slice(0, 300);
}

function scheduleNotifyEnabled(confirmation, kind) {
  const source = confirmation && typeof confirmation === "object" ? confirmation : {};
  const flag = kind === "cancel" ? source.notifyCancelEmail : source.notifyMoveEmail;
  if (flag === true) {
    return true;
  }
  if (flag === false) {
    return false;
  }
  return kind === "cancel" ? source.allowCancel === true : source.allowReschedule === true;
}

function scheduleNotifyReady({ enabled, agendaUpdated, crmUpdated, already }) {
  if (enabled !== true) {
    return { send: false, reason: "disabled" };
  }
  if (agendaUpdated !== true || crmUpdated !== true) {
    return { send: false, reason: "not_saved" };
  }
  if (already === true) {
    return { send: false, reason: "already" };
  }
  return { send: true, reason: "ready" };
}

function scheduleNotifyKey(kind, appointmentId, slot, previousSlot) {
  const id = String(appointmentId || "").trim();
  if (kind === "cancelled") {
    return `cancelled:${id || notifyKey("cancelled", slot)}`;
  }
  return `moved:${id || "rdv"}:${notifyKey("from", previousSlot)}:${notifyKey("to", slot)}`;
}

function centerNotifyCopy({ kind, centerName, conversation, slot, previousSlot, motive }) {
  const name = personLabel(conversation);
  const phone = String(conversation?.phone || "").trim() || "non renseigné";
  const care = careLabel(conversation);
  const when = slotLabel(slot) || "horaire à confirmer";
  const centre = String(centerName || "").trim() || "le centre";
  const before = slotLabel(previousSlot);
  const reason = knownMotive(motive);

  if (kind === "cancelled" || kind === "moved") {
    const lines = [
      kind === "moved"
        ? `Seya vient de déplacer un rendez-vous pour ${centre}, à la demande de la cliente.`
        : `Seya vient d'annuler un rendez-vous pour ${centre}, à la demande de la cliente.`,
      "",
      `Prospect : ${name}`,
      `Téléphone : ${phone}`,
      `Prestation : ${care}`,
    ];
    if (reason) {
      lines.push(`Motif : ${reason}`);
    }
    lines.push(`Ancien créneau : ${(kind === "moved" ? before : before || when) || "non renseigné"}`);
    if (kind === "moved") {
      lines.push(`Nouveau créneau : ${when}`);
    }
    lines.push("", "Le changement est enregistré dans le CRM et le planning de ce centre.");
    return {
      subject: kind === "moved" ? `Seya : RDV déplacé — ${name}` : `Seya : RDV annulé — ${name}`,
      text: lines.join("\n"),
    };
  }

  if (kind === "booked" && before && before !== when) {
    return {
      subject: `Seya : RDV déplacé — ${name}`,
      text: [
        `Seya vient de déplacer un rendez-vous pour ${centre}, à la demande du prospect.`,
        "",
        `Prospect : ${name}`,
        `Téléphone : ${phone}`,
        `Soin : ${care}`,
        `Ancien créneau : ${before} (libéré)`,
        `Nouveau créneau : ${when}`,
        "",
        "Le rendez-vous est à jour dans l’agenda Bookea.",
      ].join("\n"),
    };
  }

  if (kind === "booked") {
    return {
      subject: `Seya : RDV posé — ${name}`,
      text: [
        `Seya vient de poser un rendez-vous pour ${centre}.`,
        "",
        `Prospect : ${name}`,
        `Téléphone : ${phone}`,
        `Soin : ${care}`,
        `Créneau : ${when}`,
        "",
        "Le rendez-vous est dans l’agenda Bookea.",
      ].join("\n"),
    };
  }

  const notes = asRecord(conversation?.teamNotes);
  if (kind === "callback_update") {
    const latest = (Array.isArray(notes.preferences) ? notes.preferences : []).at(-1);
    return {
      subject: `Seya : rappel — nouvelle préférence de ${name}`,
      text: [
        `Le prospect a précisé sa demande de rappel déjà transmise pour ${centre}.`,
        "",
        `Prospect : ${name}`,
        `Téléphone : ${phone}`,
        `Soin : ${care}`,
        `Nouvelle préférence : « ${String(latest?.text || "").trim()} »${latest?.context ? ` (${latest.context})` : ""}. Aucun rappel ni rendez-vous n’a été promis à cette heure.`,
        "",
        "Aucun rendez-vous n’a été posé dans l’agenda.",
      ].join("\n"),
    };
  }
  if (kind === "absence") {
    const absence = asRecord(notes.absence);
    const when = slotLabel(conversation?.bookedSlot);
    return {
      subject: `Seya : ne vient pas — ${name}`,
      text: [
        `${name} ne pourra pas venir pour ${centre}.`,
        "",
        `Prospect : ${name}`,
        `Téléphone : ${phone}`,
        `Soin : ${care}`,
        when ? `Créneau connu : ${when}` : "Aucun créneau n’est posé dans l’agenda Bookea.",
        `Message : « ${String(absence.text || "").trim()} »`,
        "",
        "Seya n’a pas annulé le rendez-vous. L’équipe doit le mettre à jour.",
      ].join("\n"),
    };
  }
  if (kind === "question") {
    const question = asRecord(notes.question);
    return {
      subject: `Seya : question à laquelle répondre — ${name}`,
      text: [
        `Un prospect a posé une question à laquelle Seya n’a pas pu répondre de façon fiable pour ${centre}.`,
        "",
        `Prospect : ${name}`,
        `Téléphone : ${phone}`,
        `Soin : ${care}`,
        `À traiter : « ${String(question.text || "").trim()} »`,
        "",
        question.handoff === true
          ? "Seya n’a pas trouvé cette information dans la fiche. Le message au prospect ne promet la transmission qu’une fois ce mail parti."
          : "Seya lui a indiqué que l’équipe lui répondrait directement. Si l’information manque ou se contredit dans les réglages de Seya, pensez à la compléter.",
      ].join("\n"),
    };
  }
  const preferences = (Array.isArray(notes.preferences) ? notes.preferences : [])
    .map((item) => {
      const said = String(item?.text || "").trim();
      if (!said) {
        return "";
      }
      return item?.context ? `« ${said} » (${item.context})` : said;
    })
    .filter(Boolean);
  const facts = asRecord(conversation?.prospectFacts);
  const memory = asRecord(conversation?.v2Memory);
  const firstName = String(conversation?.firstName || "").trim();
  const lastName = String(conversation?.lastName || "").trim();
  const offer = String(conversation?.offerLabel || conversation?.campaign || "").trim();
  const leadId = String(conversation?.leadId || "").trim();
  const summary = (conversation?.messages || [])
    .slice(-8)
    .map((item) => {
      const who = item?.author === "lead" ? "Prospect" : item?.author === "centre" ? "Équipe" : "Seya";
      return `${who} : ${String(item?.text || "").trim()}`;
    })
    .filter((line) => line.length > 8)
    .join("\n");
  return {
    subject: "Nouveau prospect qualifié — Rappel demandé",
    text: [
      `Un prospect qualifié demande à être rappelé pour ${centre}.`,
      "",
      `Prénom : ${firstName || "non renseigné"}`,
      `Nom : ${lastName || "non renseigné"}`,
      `Téléphone : ${phone}`,
      `Centre : ${centre}`,
      `Soin recherché : ${care}`,
      `Offre publicitaire : ${offer || "non précisée"}`,
      `Besoins et objectifs : ${String(notes.need || facts.goal || "").trim() || "à préciser lors du rappel"}`,
      (memory.objections || []).length ? `Objections : ${memory.objections.join(", ")}` : "Objections : aucune relevée",
      facts.tried || notes.tried ? `Informations utiles : ${String(facts.tried || notes.tried).trim()}` : "",
      facts.zone ? `Zone : ${facts.zone}` : "",
      preferences.length
        ? `Préférences horaires de rappel : ${preferences.join(" ; ")}. Aucun rappel ni rendez-vous n’a été promis à cette heure.`
        : "Préférences horaires de rappel : non communiquées.",
      String(conversation?.healthReview?.note || "").trim()
        ? `Information santé donnée par le prospect (à vérifier par l’équipe) : « ${String(conversation.healthReview.note).trim()} »`
        : "",
      "",
      "Résumé de la conversation :",
      summary || "Conversation en cours.",
      leadId ? `Fiche prospect : https://www.bookeai.fr/dashboard/crm-leads?lead=${encodeURIComponent(leadId)}` : "",
      "",
      "Aucun rendez-vous n’a été posé dans l’agenda.",
    ]
      .filter((line) => line !== "")
      .join("\n"),
  };
}

function defaultSenderEmail() {
  return String(
    process.env.BREVO_EMAIL_SENDER || process.env.BREVO_FROM_EMAIL || "",
  )
    .trim()
    .toLowerCase();
}

function centerNotifySender(center, seya, bookeaMailbox) {
  if (bookeaMailbox?.verified && isValidEmail(bookeaMailbox.email)) {
    return bookeaMailbox.email;
  }
  const fromEnv = defaultSenderEmail();
  if (isValidEmail(fromEnv)) {
    return fromEnv;
  }
  const mailing = resolveCenterSender(center);
  if (mailing.mailboxConnected && isValidEmail(mailing.email)) {
    return mailing.email;
  }
  return centerNotifyEmails(center, seya)[0] || "";
}

function notifyMailStatus(center, seya, bookeaMailbox) {
  const recipients = centerNotifyEmails(center, seya);
  const sender = centerNotifySender(center, seya, bookeaMailbox);
  const missingBrevo = !process.env.BREVO_API_KEY;
  const missingRecipient = recipients.length === 0;
  const missingSender = !isValidEmail(sender);
  return {
    ready: !missingBrevo && !missingRecipient && !missingSender,
    recipients,
    sender,
    missingBrevo,
    missingRecipient,
    missingSender,
  };
}

function toHtml(text) {
  const body = String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r\n?/g, "\n")
    .replace(/\n/g, "<br />");
  return `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#0f172a;max-width:560px"><p style="margin:0">${body}</p></div>`;
}

function createNotifyClient() {
  const { createClient } = require("@supabase/supabase-js");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    return null;
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function resolveNotifySender(center, seya) {
  const supabase = createNotifyClient();
  const bookeaMailbox = supabase
    ? await loadBookeaSenderMailbox(supabase)
    : parseMailingMailbox({});
  return {
    senderEmail: centerNotifySender(center, seya, bookeaMailbox),
    senderName:
      bookeaMailbox.verified && bookeaMailbox.email
        ? bookeaMailbox.name || "Bookea"
        : String(center?.name || "").trim() || "Bookea Seya",
    bookeaMailbox,
  };
}

async function sendBrevoToCenter({
  to,
  subject,
  text,
  html,
  centerName,
  senderEmail,
  senderName,
  tags,
}) {
  const apiKey = process.env.BREVO_API_KEY;
  const from = isValidEmail(senderEmail) ? senderEmail : defaultSenderEmail();
  if (!apiKey) {
    return { sent: false, reason: "missing_brevo" };
  }
  if (!isValidEmail(from)) {
    return { sent: false, reason: "missing_sender" };
  }

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": apiKey,
      "Content-Type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      sender: {
        email: from,
        name: String(senderName || centerName || "Bookea").slice(0, 70),
      },
      to: [{ email: to }],
      subject: String(subject || "").slice(0, 200),
      textContent: text,
      htmlContent: html || toHtml(text),
      tags:
        Array.isArray(tags) && tags.length > 0 ? tags : ["bookea-seya-center"],
    }),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result?.message || `brevo_${response.status}`);
  }
  return { sent: true, to };
}

async function notifyCenterSeyaAction({
  center,
  seya,
  conversation,
  kind,
  slot,
  previousSlot,
  motive,
  appointmentId,
  deliver,
} = {}) {
  if (!["booked", "callback", "callback_update", "question", "absence", "cancelled", "moved"].includes(kind)) {
    return { sent: false, reason: "unknown_kind", conversation };
  }
  const key =
    kind === "callback_update"
      ? `callback_update:${(asRecord(conversation?.teamNotes).preferences || []).length}`
      : kind === "question"
        ? `question:${asRecord(asRecord(conversation?.teamNotes).question).at || ""}`
        : kind === "absence"
          ? `absence:${asRecord(asRecord(conversation?.teamNotes).absence).at || ""}`
          : kind === "cancelled" || kind === "moved"
            ? scheduleNotifyKey(kind, appointmentId, slot, previousSlot)
            : notifyKey(kind, slot);
  if (conversation?.centerNotifyKey === key) {
    return { sent: false, reason: "already", conversation };
  }
  const emails = centerNotifyEmails(center, seya);
  if (!emails.length) {
    console.error("[seya/notify] no center email", center?.id);
    return { sent: false, reason: "no_email", conversation };
  }
  const injected = typeof deliver === "function";
  let senderEmail = "";
  let senderName = String(center?.name || "").trim() || "Bookea Seya";
  if (injected) {
    senderEmail = isValidEmail(center?.email) ? String(center.email).trim() : emails[0];
  } else {
    const resolved = await resolveNotifySender(center, seya);
    senderEmail = resolved.senderEmail;
    senderName = resolved.senderName;
    if (!process.env.BREVO_API_KEY) {
      return { sent: false, reason: "missing_brevo", conversation };
    }
    if (!isValidEmail(senderEmail)) {
      return { sent: false, reason: "missing_sender", conversation };
    }
  }
  const send = injected ? deliver : sendBrevoToCenter;
  const copy = centerNotifyCopy({
    kind,
    centerName: center?.name,
    conversation,
    slot,
    previousSlot,
    motive,
  });
  const results = [];
  for (const email of emails) {
    try {
      results.push(await send({
        to: email,
        subject: copy.subject,
        text: copy.text,
        centerName: center?.name,
        senderEmail,
        senderName,
      }));
    } catch (error) {
      console.error("[seya/notify]", email, error);
      results.push({ sent: false, to: email, error: String(error?.message || error) });
    }
  }
  const sent = results.some((item) => item.sent);
  return {
    sent,
    reason: sent ? "sent" : "send_failed",
    conversation: sent && kind !== "question" ? { ...conversation, centerNotifyKey: key } : conversation,
    results,
  };
}

async function sendCenterNotifyTest({ center, seya } = {}) {
  const emails = centerNotifyEmails(center, seya);
  if (!emails.length) {
    return { sent: false, reason: "no_email", recipients: [] };
  }
  const resolved = await resolveNotifySender(center, seya);
  const senderEmail = resolved.senderEmail;
  if (!process.env.BREVO_API_KEY) {
    return { sent: false, reason: "missing_brevo", recipients: emails, sender: senderEmail };
  }
  if (!isValidEmail(senderEmail)) {
    return { sent: false, reason: "missing_sender", recipients: emails, sender: senderEmail };
  }
  const centre = String(center?.name || "").trim() || "le centre";
  const copy = {
    subject: `Seya : test de notification — ${centre}`,
    text: [
      "Ceci est un test.",
      "",
      `Quand Seya pose un rendez-vous, ou quand une opératrice doit rappeler, ${centre} reçoit un mail comme celui-ci.`,
      "",
      `Destinataire : ${emails.join(", ")}`,
    ].join("\n"),
  };
  const results = [];
  for (const email of emails) {
    try {
      results.push(await sendBrevoToCenter({
        to: email,
        subject: copy.subject,
        text: copy.text,
        centerName: center?.name,
        senderEmail,
        senderName: resolved.senderName,
      }));
    } catch (error) {
      console.error("[seya/notify] test", email, error);
      results.push({ sent: false, to: email, error: String(error?.message || error) });
    }
  }
  const sent = results.some((item) => item.sent);
  return {
    sent,
    reason: sent ? "sent" : "send_failed",
    recipients: emails,
    sender: senderEmail,
    results,
  };
}

function callbackNotifySlot(conversation) {
  return conversation?.bookingState?.callbackSlot || null;
}

const HANDOFF_RETRY_MS = 10 * 60 * 1000;

function handoffErrorMessage(reason, detail) {
  if (reason === "no_email") return "Aucun email du centre n’est renseigné.";
  if (reason === "missing_brevo") return "La clé d’envoi Brevo manque.";
  if (reason === "missing_sender") return "L’expéditeur des notifications n’est pas connecté.";
  return detail ? `L’envoi du mail a échoué (${detail}).` : "L’envoi du mail a échoué.";
}

// La demande reste enregistrée même si l’e-mail n’est pas encore parti.
function withTeamHandoffResult(conversation, mail, now = new Date()) {
  const at = now.toISOString();
  const attempts = Number(asRecord(conversation?.teamHandoff).attempts || 0) + 1;
  if (mail?.sent || mail?.reason === "already") {
    return {
      ...conversation,
      centerNotifyKey: mail?.conversation?.centerNotifyKey || conversation?.centerNotifyKey,
      status: "À recontacter",
      teamHandoff: { status: "sent", sentAt: at, attempts },
      updatedAt: at,
    };
  }
  const reason = String(mail?.reason || "send_failed");
  const detail = (mail?.results || []).find((item) => item?.error)?.error || mail?.error || "";
  return {
    ...conversation,
    status: conversation?.teamNotes?.handedOffAt ? "À recontacter" : conversation?.qualification?.need ? "Qualifié" : "En cours",
    teamHandoff: {
      status: "failed",
      reason,
      error: handoffErrorMessage(reason, detail),
      attempts,
      lastAttemptAt: at,
    },
    updatedAt: at,
  };
}

function questionHandoffRetryDue(conversation, now = new Date()) {
  const question = asRecord(conversation?.teamNotes).question;
  if (!question || question.handoff !== true || question.status !== "failed") {
    return false;
  }
  const last = Date.parse(String(question.lastAttemptAt || ""));
  return !Number.isFinite(last) || now.getTime() - last >= HANDOFF_RETRY_MS;
}

async function retryQuestionHandoff({ center, seya, conversation, now = new Date() }) {
  const mail = await notifyCenterSeyaAction({
    center,
    seya,
    conversation,
    kind: "question",
  }).catch((error) => {
    console.error("[seya/notify] question", error);
    return { sent: false, reason: "send_failed" };
  });
  const question = asRecord(conversation?.teamNotes).question || {};
  return {
    ...conversation,
    teamNotes: {
      ...(conversation.teamNotes || {}),
      question: {
        ...question,
        status: mail?.sent ? "sent" : "failed",
        lastAttemptAt: now.toISOString(),
      },
    },
    prospectFacts: {
      ...(conversation.prospectFacts || {}),
      handoffMailed: mail?.sent ? true : conversation?.prospectFacts?.handoffMailed === true,
    },
  };
}

function teamHandoffRetryDue(conversation, now = new Date()) {
  const handoff = asRecord(conversation?.teamHandoff);
  if (handoff.status !== "failed") {
    return false;
  }
  const last = Date.parse(String(handoff.lastAttemptAt || ""));
  return !Number.isFinite(last) || now.getTime() - last >= HANDOFF_RETRY_MS;
}

async function sendCallbackHandoff({ center, seya, conversation, now = new Date() }) {
  const mail = await notifyCenterSeyaAction({
    center,
    seya,
    conversation,
    kind: "callback",
    slot: callbackNotifySlot(conversation),
  }).catch((error) => {
    console.error("[seya/notify] callback", error);
    return { sent: false, reason: "send_failed", error: String(error?.message || error) };
  });
  return withTeamHandoffResult(conversation, mail, now);
}

module.exports = {
  callbackNotifySlot,
  centerNotifyCopy,
  centerNotifyEmails,
  centerNotifySender,
  knownMotive,
  notifyCenterSeyaAction,
  notifyKey,
  scheduleNotifyEnabled,
  scheduleNotifyKey,
  scheduleNotifyReady,
  notifyMailStatus,
  resolveNotifySender,
  sendBrevoToCenter,
  questionHandoffRetryDue,
  retryQuestionHandoff,
  sendCallbackHandoff,
  sendCenterNotifyTest,
  teamHandoffRetryDue,
  withTeamHandoffResult,
};
