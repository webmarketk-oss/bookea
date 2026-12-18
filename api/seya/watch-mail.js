/**
 * Courriel d'alerte et rapport quotidien.
 * Le cron des échéances suit l'index : le rapport reprend ce périmètre.
 * Les interrupteurs encore lus sont nommés à part.
 * Compteurs seulement : pas de message, pas de numéro, pas de nom de client.
 * Un échec d'envoi ne doit pas faire échouer le cron.
 */
const { wallTimeToUtcIso } = require("../../lib/center-timezone");
const { DUE_LIMIT } = require("./due-queue");
const {
  BOOKEA_SENDER_EMAIL,
  BOOKEA_SENDER_NAME,
  isValidEmail,
  loadBookeaSenderMailbox,
} = require("../mailing/mailbox-lib");

const { PARK_RETRY_ATTEMPTS } = require("./outbound-receipt");
const AVG_CONVERSATION_BYTES = 2920;

function excessiveAttempts(attempts) {
  const count = Number(attempts) || 0;
  return count > 2 && count < PARK_RETRY_ATTEMPTS;
}
const ALERT_COOLDOWN_MS = 30 * 60 * 1000;
const LATE_MS = 30 * 60 * 1000;
const WATCH_START = "2026-12-16T09:01:00.000Z";
const WATCH_END_MS = Date.parse("2026-12-19T09:00:00.000Z");
const ROLLBACK_TEXT = [
  "Pour éteindre la réservation en un fil et le résumé SQL des statistiques, sur le centre concerné seulement :",
  "retirer le bloc settings.seya.egress de ce centre.",
  "Le cron des échéances suit l'index des conversations déjà datées.",
  "Ne pas modifier la mission, les modèles, les relances, les horaires ni les autres réglages.",
  "Le serveur Large reste en place.",
].join(" ");

function parisStamp(now) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const read = (type) => parts.find((part) => part.type === type)?.value || "";
  return {
    day: `${read("year")}-${read("month")}-${read("day")}`,
    hour: Number(read("hour")),
    minute: Number(read("minute")),
  };
}

function parisDay(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function parisHour(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Paris",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Number(parts.find((part) => part.type === "hour")?.value);
}

function addDays(day, count) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + count)).toISOString().slice(0, 10);
}

function parisRange(day) {
  return {
    start: wallTimeToUtcIso(`${day}T00:00:00`, "Europe/Paris"),
    end: wallTimeToUtcIso(`${addDays(day, 1)}T00:00:00`, "Europe/Paris"),
  };
}

function formatInt(value) {
  return new Intl.NumberFormat("fr-FR").format(Number(value) || 0);
}

function formatBytes(bytes) {
  const size = Number(bytes) || 0;
  if (size >= 1_000_000) {
    return `${(size / 1_000_000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo`;
  }
  if (size >= 1000) {
    return `${Math.round(size / 1000).toLocaleString("fr-FR")} Ko`;
  }
  return `${formatInt(size)} o`;
}

function publicNote(note) {
  return String(note || "")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[courriel]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[numéro]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function egressOf(center) {
  if (center?.egress && typeof center.egress === "object") return center.egress;
  return center?.settings?.seya?.egress;
}

function pilotCenters(centers) {
  return (centers || []).filter((center) => {
    const raw = egressOf(center);
    return Boolean(raw && typeof raw === "object" && Object.values(raw).some((value) => value === true));
  });
}

function criticalReason(metric) {
  const failed = Number(metric?.failed);
  const note = String(metric?.note || "");
  if (/template_etranger=/.test(note)) return "template";
  if (Number.isFinite(failed) && failed > 0) return "failed";
  if (/pilot_error|refused_too_many_pilots|columns_missing|due_unavailable/.test(note)) {
    return "pilot";
  }
  return "";
}

function sentTemplateName(note) {
  const match = String(note || "").match(/mod[eè]le\s+(seya_[a-z0-9_]+)/i);
  return match ? match[1] : "";
}

function isGenericWelcomeName(name) {
  return /^(seya_accueil(?:_|$)|seya_acceuil(?:_|$)|seya_visage_accueil|seya_visage_acceuil)/i.test(
    String(name || "").trim(),
  );
}

function foreignTemplate(seya, templateName) {
  const name = String(templateName || "").trim();
  if (!name) return false;
  const own = (Array.isArray(seya?.offerMaps) ? seya.offerMaps : [])
    .map((item) => String(item?.template || "").trim())
    .filter(Boolean);
  if (own.includes(name)) return false;
  if (isGenericWelcomeName(name)) return false;
  return true;
}

function settingsLine(center) {
  const seya = center?.settings?.seya || {};
  const mission = String(seya.seyaMission || "").trim()
    || (seya.bookAppointment === true ? "prise de rendez-vous, ancien indicateur" : "mission non enregistrée");
  const maps = Array.isArray(seya.offerMaps) ? seya.offerMaps : [];
  const templates = maps.length
    ? maps.map((item) => `${item.match || "offre"} → ${item.template || "vide"}`).join(", ")
    : "aucun modèle enregistré";
  return `${center?.name || center?.slug || "Centre pilote"} : mission ${mission}. Modèles : ${templates}.`;
}

function shouldSendDaily(now, state) {
  if (!state?.ever) return true;
  if (state.today) return false;
  const stamp = parisStamp(now);
  if (stamp.hour === 7 && stamp.minute >= 5) return true;
  return stamp.hour === 8 && stamp.minute < 30;
}

function parseNote(note) {
  const read = (key) => {
    const match = String(note || "").match(new RegExp(`${key}=(\\d+)`));
    return match ? Number(match[1]) : null;
  };
  return {
    uncertain: read("uncertain"),
    pending: read("pending"),
    ms: read("ms"),
    legacyRows: read("legacy_rows"),
    pilotRows: read("pilot_rows"),
    pilots: read("pilots"),
    bytes: read("bytes"),
  };
}

function summarizePasses(rows) {
  const passes = (rows || []).filter((row) => row.path === "legacy" || row.path === "pilot+legacy");
  const alerts = (rows || []).filter((row) => row.path === "alert");
  const sent = passes.reduce((sum, row) => sum + (Number(row.sent) || 0), 0);
  const failed = passes.reduce((sum, row) => sum + (Number(row.failed) || 0), 0);
  const last = passes[passes.length - 1];
  const parsed = parseNote(last?.note);
  const durations = passes
    .map((row) => parseNote(row.note).ms)
    .filter((ms) => Number.isFinite(ms));
  return {
    sent,
    failed,
    alerts: alerts.length,
    uncertain: parsed.uncertain ?? 0,
    pending: parsed.pending ?? 0,
    lastNote: publicNote(last?.note),
    lastMs: durations.length ? durations[durations.length - 1] : null,
    maxMs: durations.length ? Math.max(...durations) : null,
    coverage: parsed,
  };
}

function estimateSavings(passes, baselineRows) {
  const rows = (passes || [])
    .map((row) => Number(row.rows_read))
    .filter((value) => Number.isFinite(value));
  const rowsRead = rows.reduce((sum, value) => sum + value, 0);
  const averageRows = rows.length ? Math.round(rowsRead / rows.length) : 0;
  const baselineList = (baselineRows || []).map(Number).filter((value) => Number.isFinite(value));
  const baseline = baselineList.length
    ? Math.round(baselineList.reduce((sum, value) => sum + value, 0) / baselineList.length)
    : 0;
  const avoidedPerPass = baseline && averageRows ? Math.max(0, baseline - averageRows) : 0;
  const measuredBytes = (passes || []).reduce((sum, row) => sum + (Number(row.bytes_read) || 0), 0);
  const indexed = (passes || []).filter((row) => parseNote(row.note).legacyRows === 0);
  const indexedBytes = indexed.reduce((sum, row) => sum + (Number(row.bytes_read) || 0), 0);
  return {
    passes: rows.length,
    rowsRead,
    averageRows,
    baselineRows: baseline,
    avoidedBytes: avoidedPerPass * rows.length * AVG_CONVERSATION_BYTES,
    measuredBytes,
    indexedPasses: indexed.length,
    indexedBytes,
  };
}

function classifyDues(rows, now, day) {
  let planned = 0;
  let late = 0;
  let soon = 0;
  for (const row of rows || []) {
    for (const iso of [row?.welcome_due_at, row?.relance_due_at]) {
      const at = Date.parse(iso || "");
      if (!Number.isFinite(at)) continue;
      const dueDay = parisDay(iso);
      const hour = parisHour(iso);
      if (dueDay === day && at > now.getTime()) {
        planned += 1;
      } else if (at < now.getTime() - LATE_MS && hour >= 7 && hour < 20) {
        late += 1;
      } else if (dueDay === day && at <= now.getTime()) {
        soon += 1;
      }
    }
  }
  return { planned, late, soon };
}

function summarizeReceipts(rows) {
  const summary = { sent: 0, retries: 0, extra: 0, calling: 0 };
  for (const row of rows || []) {
    if (row.status === "sent") summary.sent += 1;
    if (row.status === "calling") summary.calling += 1;
    const attempts = Number(row.attempts) || 0;
    if (attempts === 2) summary.retries += 1;
    if (excessiveAttempts(attempts)) summary.extra += 1;
  }
  return summary;
}

function seconds(ms) {
  if (!Number.isFinite(ms)) return "indisponible";
  return `${formatInt(Math.round(ms / 1000))} s`;
}

function shown(value) {
  return value == null ? "indisponible" : formatInt(value);
}

function duePathOpen(activity) {
  const coverage = activity?.coverage || {};
  return coverage.legacyRows === 0 && coverage.pilots > 0;
}

function scopeLines(facts) {
  const names = (facts.centers || []).map((center) => center.name).filter(Boolean);
  const coverage = facts.activity?.coverage || {};
  if (facts.fleet) {
    const lines = [
      `Cron des échéances : ${formatInt(coverage.pilots)} centres dont les conversations sont indexées.`,
      `Dernier passage : ${formatInt(coverage.legacyRows)} ligne sur l'ancien chemin, ${formatInt(coverage.pilotRows)} conversations dues, plafond ${formatInt(DUE_LIMIT)} par minute pour toute la flotte.`,
    ];
    if (coverage.pilotRows === DUE_LIMIT) {
      lines.push(
        facts.dueNow == null
          ? `Ce passage a rempli le plafond de ${formatInt(DUE_LIMIT)}. Le nombre d'échéances encore dues n'est pas disponible.`
          : facts.dueNow > DUE_LIMIT
            ? `Ce passage a rempli le plafond de ${formatInt(DUE_LIMIT)} parce que ${formatInt(facts.dueNow)} échéances sont dues à l'heure du rapport.`
            : `Ce passage a rempli le plafond de ${formatInt(DUE_LIMIT)}. À l'heure du rapport, ${formatInt(facts.dueNow)} échéances sont encore dues.`,
      );
    }
    if (names.length) {
      lines.push(
        `Interrupteurs encore allumés : ${names.join(", ")}.`,
        "La réservation en un fil et le résumé SQL des statistiques lisent encore ces interrupteurs.",
      );
    } else {
      lines.push("Aucun interrupteur n'est allumé. La réservation en un fil et le résumé SQL restent éteints.");
    }
    lines.push("La boîte de réception et la page prospects s'appliquent à tous les centres.");
    return lines;
  }
  if (names.length) {
    return [
      `Centres avec un interrupteur : ${names.join(", ")}.`,
      "Les échéances, les accusés, les rendez-vous et les acomptes de ce rapport suivent ces centres.",
      "Les envois du cron comptent toute la flotte.",
    ];
  }
  return ["Aucun interrupteur n'est allumé, et le dernier passage ne donne pas encore le nombre de centres indexés."];
}

function buildDailyReport(facts) {
  const names = (facts.centers || []).map((center) => center.name).filter(Boolean);
  const savings = facts.savings || {};
  const activity = facts.activity || {};
  const dues = facts.dues || {};
  const receipts = facts.receipts || {};
  const lines = [
    `Rapport Bookéa du ${facts.day}.`,
    ...scopeLines(facts),
    "",
    "Économies de consommation Supabase",
    `Passages du cron : ${formatInt(savings.passes)}.`,
    `Lignes lues aujourd'hui : ${formatInt(savings.rowsRead)} (moyenne ${formatInt(savings.averageRows)} par passage).`,
  ];
  if (savings.baselineRows) {
    lines.push(
      `Avant la bascule, un passage lisait environ ${formatInt(savings.baselineRows)} lignes.`,
      `Lecture évitée estimée : ${formatBytes(savings.avoidedBytes)} (${formatInt(Math.max(0, savings.baselineRows - savings.averageRows))} lignes de moins, fois ${formatInt(savings.passes)} passages, à 2,9 Ko par conversation).`,
    );
  } else {
    lines.push("La référence d'avant bascule n'est pas encore disponible.");
  }
  if (savings.measuredBytes) {
    lines.push(`Volume enregistré par le cron aujourd'hui : ${formatBytes(savings.measuredBytes)}.`);
  }
  if (savings.indexedPasses) {
    lines.push(
      `Volume mesuré sur les ${formatInt(savings.indexedPasses)} passages sans ancienne lecture : ${formatBytes(savings.indexedBytes)}.`,
    );
  }
  lines.push("La facture en gigaoctets reste celle du graphique Supabase.");
  if (facts.suspended) {
    lines.push(
      "",
      "Plus de deux centres ont un interrupteur. La réservation en un fil et le résumé SQL sont alors refusés. Le cron des échéances suit l'index.",
    );
  }
  lines.push(
    "",
    "Erreurs et anomalies",
    `Échecs d'envoi : ${formatInt(activity.failed)}.`,
    `Alertes enregistrées : ${formatInt(activity.alerts)}.`,
    `Incertain au dernier passage : ${formatInt(activity.uncertain)}.`,
    `En attente au dernier passage : ${formatInt(activity.pending)}.`,
    activity.lastNote ? `Dernier détail : ${activity.lastNote}.` : "Dernier détail : aucun.",
    "",
    "Relances",
    facts.fleet
      ? "Envois et accusés sont comptés sur toute la flotte."
      : "Les envois du cron comptent toute la flotte. Les accusés et les échéances suivent les centres avec interrupteur.",
    `Envoyées sur la journée : ${shown(activity.sent)}.`,
    `Encore prévues aujourd'hui : ${shown(dues.planned)}.`,
    `Échues depuis moins de 30 minutes : ${shown(dues.soon)}.`,
    `Oubliées (en retard de plus de 30 minutes, hors heures calmes) : ${shown(dues.late)}.`,
    ...(dues.capped ? ["Le décompte des échéances s'arrête à l'échantillon lu pour ce rapport."] : []),
    `Accusés d'envoi : ${shown(receipts.sent)}.`,
    ...(facts.fleet && receipts.sent != null && (activity.sent || 0) > receipts.sent
      ? ["Un envoi peut réutiliser un accusé déjà confirmé : il augmente les envois sans ouvrir un nouvel accusé ce jour-là."]
      : []),
    `Reprises après un essai non confirmé : ${shown(receipts.retries)}.`,
    `En double ou reprises au-delà du prévu : ${shown(receipts.extra)}.`,
    receipts.calling ? `Envois encore en cours : ${formatInt(receipts.calling)}.` : "Aucun envoi laissé en cours.",
    "",
    "Rendez-vous et acomptes",
    `Rendez-vous créés aujourd'hui : ${facts.appointments == null ? "indisponible" : formatInt(facts.appointments)}.`,
    `Acomptes envoyés : ${facts.depositsSent == null ? "indisponible" : formatInt(facts.depositsSent)}.`,
    `Acomptes reçus : ${facts.depositsReceived == null ? "indisponible" : formatInt(facts.depositsReceived)}.`,
    "",
    "Performances des centres pilotes",
  );
  if (facts.fleet) {
    lines.push(
      `Flotte : ${shown(facts.centerCount)} centres, ${shown(facts.conversations)} conversations, ${shown(facts.unchecked)} sans date d'échéance.`,
    );
    if (names.length) {
      lines.push(`Détail des interrupteurs : ${names.join(", ")}.`);
    }
  } else if (!names.length || facts.suspended) {
    lines.push("Pas de détail par centre tant que la liste des interrupteurs n'est pas exactement celle en cours.");
  } else {
    for (const center of facts.centers) {
      lines.push(
        `${center.name} : ${shown(center.conversations)} conversations, ${shown(center.unchecked)} échéances à recalculer, ${shown(center.receiptsSent)} envois confirmés.`,
      );
    }
  }
  lines.push(
    `Durée du dernier passage : ${seconds(activity.lastMs)}. Durée maximale : ${seconds(activity.maxMs)}.`,
    "",
    facts.settingsPending == null
      ? "Le contrôle des échéances est indisponible pour ce rapport."
      : facts.settingsPending
        ? facts.fleet
          ? `${formatInt(facts.settingsPending)} conversations de la flotte attendent encore une date d'échéance.`
          : `${formatInt(facts.settingsPending)} conversations attendent le recalcul des échéances après un changement de réglages. Cela concerne les centres avec interrupteur.`
        : facts.fleet
          ? "Toutes les conversations comptées ont une date d'échéance."
          : "Les réglages Seya enregistrés sont pris en compte : aucune conversation des centres avec interrupteur n'attend un recalcul d'échéance.",
  );
  return {
    subject: `Bookéa — rapport du ${facts.day}`,
    text: lines.join("\n"),
  };
}

function buildCriticalMail({ anomaly, metric, when }) {
  const labels = {
    failed: "Un envoi Seya a échoué.",
    inbound: "Un message entrant qui devait recevoir une réponse a échoué techniquement.",
    pilot: "Le parcours pilote a rencontré une erreur.",
    duplicate: "Un accusé d'envoi a été repris plus d'une fois.",
    template: "Un centre a envoyé un modèle WhatsApp qui n'est pas le sien.",
  };
  const text = [
    "Alerte Bookéa",
    "",
    labels[anomaly] || "Une anomalie critique a été détectée.",
    `Heure de Paris : ${when}.`,
    `Échecs comptés : ${formatInt(metric?.failed)}.`,
    ...(/graph=\d+/.test(String(metric?.note || ""))
      ? ["Un rejet WhatsApp non récupérable a été compté. Le même envoi est suspendu douze heures, sans être effacé."]
      : []),
    `Détail : ${publicNote(metric?.note) || "aucun détail conservé"}.`,
    "",
    "Les messages, numéros et noms des clients ne sont pas dans cet e-mail.",
    "La prochaine alerte du même type part au plus tôt dans 30 minutes si le problème continue.",
    "Le cron des échéances suit l'index. La réservation en un fil et le résumé SQL restent sur les interrupteurs déjà allumés.",
    "",
    ROLLBACK_TEXT,
  ].join("\n");
  return { subject: "Bookéa — alerte Seya", text };
}

function decisionVerdict(facts) {
  const problems = [];
  if ((facts.activity?.failed || 0) > 0) problems.push("des envois ont échoué");
  if ((facts.dues?.late || 0) > 0) problems.push("des relances sont en retard");
  if ((facts.receipts?.extra || 0) > 0) problems.push("des reprises excessives ont été comptées");
  if ((facts.foreignTemplates || []).length) problems.push("un modèle d'un autre centre a été utilisé");
  if (facts.suspended && !facts.fleet) problems.push("plus de deux centres ont un interrupteur");
  if (facts.fleet && !problems.length) {
    return "Le cron des échéances suit déjà chaque centre dont les conversations sont indexées. Ce message laisse les interrupteurs restants comme ils sont.";
  }
  if (!problems.length) {
    return "Aucun écart relevé sur les centres avec interrupteur pendant ces 72 heures. Ce message ne change aucun interrupteur.";
  }
  return `Écarts relevés : ${problems.join(", ")}. ${ROLLBACK_TEXT}`;
}

function buildDecisionReport(facts) {
  const daily = buildDailyReport({ ...facts, day: "16 au 19 décembre 2026" });
  const settings = (facts.centers || []).map(settingsLine);
  const foreign = (facts.foreignTemplates || [])
    .map((item) => `${item.center} : ${item.template}`)
    .join(", ");
  const text = [
    "Bilan des 72 heures de surveillance, du 16 décembre 10 h au 19 décembre 10 h, heure de Paris.",
    "Il sert à décider d'une généralisation progressive. Aucun réglage de centre n'a été modifié pour le produire.",
    "",
    daily.text,
    "",
    "Réglages Seya lus, sans modification",
    ...(settings.length ? settings : ["Aucun centre pilote."]),
    "",
    "Modèles WhatsApp",
    foreign
      ? `Modèles d'un autre centre détectés : ${foreign}.`
      : "Aucun envoi d'un modèle appartenant à un autre centre n'a été relevé.",
    "",
    "Décision",
    decisionVerdict(facts),
  ].join("\n");
  return {
    subject: "Bookéa — bilan des 72 heures, 19 décembre",
    text,
  };
}

function shouldSendDecision(now, sent) {
  return !sent && now instanceof Date && now.getTime() >= WATCH_END_MS;
}

function htmlFromText(text) {
  return `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#0f172a;white-space:pre-wrap">${escapeHtml(text)}</div>`;
}

async function resolveSender(supabase, env) {
  try {
    const mailbox = await loadBookeaSenderMailbox(supabase);
    if (mailbox?.verified && isValidEmail(mailbox.email)) {
      return { email: mailbox.email, name: mailbox.name || BOOKEA_SENDER_NAME };
    }
  } catch {
    // La boîte admin est facultative : l'expéditeur par défaut suffit.
  }
  const fromEnv = String(env.BREVO_EMAIL_SENDER || env.BREVO_FROM_EMAIL || "")
    .trim()
    .toLowerCase();
  return {
    email: isValidEmail(fromEnv) ? fromEnv : BOOKEA_SENDER_EMAIL,
    name: BOOKEA_SENDER_NAME,
  };
}

async function adminRecipients(supabase) {
  const { data: admins, error } = await supabase.from("bookea_admins").select("profile_id");
  if (error || !Array.isArray(admins) || !admins.length) return [];
  const ids = [...new Set(admins.map((row) => row.profile_id).filter(Boolean))];
  if (!ids.length) return [];
  const { data: profiles, error: profileError } = await supabase
    .from("profiles")
    .select("email")
    .in("id", ids);
  if (profileError || !Array.isArray(profiles)) return [];
  return [
    ...new Set(
      profiles
        .map((row) => String(row.email || "").trim().toLowerCase())
        .filter((email) => isValidEmail(email)),
    ),
  ];
}

async function deliverWatchMail({ supabase, env, fetchImpl, subject, text }) {
  if (!env?.BREVO_API_KEY) return { sent: false, reason: "missing_brevo" };
  const recipients = await adminRecipients(supabase);
  if (!recipients.length) return { sent: false, reason: "no_recipients" };
  const sender = await resolveSender(supabase, env);
  const response = await fetchImpl("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": env.BREVO_API_KEY,
      "Content-Type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      sender,
      to: recipients.map((email) => ({ email })),
      subject,
      textContent: text,
      htmlContent: htmlFromText(text),
      tags: ["bookea-seya-watch"],
    }),
  });
  if (!response.ok) return { sent: false, reason: "brevo_rejected" };
  return { sent: true, recipients: recipients.length };
}

async function alertCoolingDown(supabase, anomaly, now) {
  const since = new Date(now.getTime() - ALERT_COOLDOWN_MS).toISOString();
  const { data, error } = await supabase
    .from("seya_job_metrics")
    .select("note")
    .eq("job", "seya_watch")
    .eq("path", "email-alert")
    .gte("started_at", since)
    .limit(20);
  if (error) return true;
  return (data || []).some((row) => String(row.note || "").startsWith(`${anomaly} `) || row.note === anomaly);
}

async function markAlert(supabase, anomaly, metric) {
  await supabase.from("seya_job_metrics").insert({
    job: "seya_watch",
    path: "email-alert",
    finished_at: new Date().toISOString(),
    failed: Number(metric?.failed) || 0,
    note: `${anomaly} ${publicNote(metric?.note)}`.trim().slice(0, 300),
  });
}

async function sendCritical(supabase, { now, anomaly, metric, env = process.env, fetchImpl = fetch } = {}) {
  if (await alertCoolingDown(supabase, anomaly, now)) return;
  const stamp = parisStamp(now);
  const mail = buildCriticalMail({
    anomaly,
    metric,
    when: `${stamp.day} ${String(stamp.hour).padStart(2, "0")}:${String(stamp.minute).padStart(2, "0")}`,
  });
  const result = await deliverWatchMail({ supabase, env, fetchImpl, ...mail });
  if (result.sent) await markAlert(supabase, anomaly, metric);
}

async function dailyDecision(supabase, now) {
  const day = parisStamp(now).day;
  const { data, error } = await supabase
    .from("seya_job_metrics")
    .select("note")
    .eq("job", "seya_watch")
    .eq("path", "daily-report")
    .order("id", { ascending: false })
    .limit(20);
  if (error) return { send: false, day };
  const notes = (data || []).map((row) => String(row.note || ""));
  return {
    send: shouldSendDaily(now, { ever: notes.length > 0, today: notes.includes(`ok ${day}`) }),
    day,
  };
}

async function claimDaily(supabase, day, path = "daily-report") {
  const note = `ok ${day}`;
  const inserted = await supabase
    .from("seya_job_metrics")
    .insert({
      job: "seya_watch",
      path,
      finished_at: new Date().toISOString(),
      note,
    })
    .select("id")
    .maybeSingle();
  if (inserted.error || !inserted.data?.id) return null;
  const { data } = await supabase
    .from("seya_job_metrics")
    .select("id")
    .eq("job", "seya_watch")
    .eq("path", path)
    .eq("note", note)
    .order("id", { ascending: true })
    .limit(1);
  if (data?.[0]?.id !== inserted.data.id) {
    await supabase.from("seya_job_metrics").delete().eq("id", inserted.data.id);
    return null;
  }
  return inserted.data.id;
}

async function headCount(supabase, table, build) {
  try {
    let query = supabase.from(table).select("center_id", { count: "exact", head: true });
    query = build(query);
    const { count, error } = await query;
    if (error) return null;
    return count || 0;
  } catch {
    return null;
  }
}

async function rowsOf(supabase, table, build) {
  try {
    const { data, error } = await build(supabase.from(table));
    if (error) return null;
    return data || [];
  } catch {
    return null;
  }
}

function isClientAppointment(notes) {
  return !/\[kind:(Pause|Formation|Indisponible)\]/.test(String(notes || ""));
}

const DUE_SAMPLE = 5000;

async function collectDailyFacts(supabase, { now, day, pilots, centers: knownCenters, since }) {
  const range = parisRange(day);
  if (since) range.start = since;
  const passes = await rowsOf(supabase, "seya_job_metrics", (query) =>
    query
      .select("path,sent,failed,rows_read,bytes_read,note,started_at")
      .gte("started_at", range.start)
      .lt("started_at", range.end)
      .in("path", ["legacy", "pilot+legacy", "alert"])
      .order("started_at", { ascending: true })
      .limit(2000),
  );
  const baseline = await rowsOf(supabase, "seya_job_metrics", (query) =>
    query
      .select("rows_read")
      .eq("path", "legacy")
      .ilike("note", "%pilots=0%")
      .order("started_at", { ascending: false })
      .limit(30),
  );
  const passRows = passes || [];
  const activity = summarizePasses(passRows);
  const fleet = duePathOpen(activity);
  const suspended = !fleet && pilots.length > 2;
  const active = fleet || suspended ? [] : pilots.slice(0, 2);
  const ids = active.map((center) => center.id).filter(Boolean);
  let dues = { planned: 0, late: 0, soon: 0 };
  let receipts = { sent: 0, retries: 0, extra: 0, calling: 0 };
  let appointments = null;
  let depositsSent = null;
  let depositsReceived = null;
  let dueNow = null;
  let conversations = null;
  let unchecked = null;
  const centers = [];
  if (fleet) {
    const dueRows = await rowsOf(supabase, "seya_conversations", (query) =>
      query.select("welcome_due_at,relance_due_at").limit(DUE_SAMPLE),
    );
    dues = classifyDues(dueRows || [], now, day);
    dues.capped = Array.isArray(dueRows) && dueRows.length >= DUE_SAMPLE;
    const iso = now.toISOString();
    dueNow = await headCount(supabase, "seya_conversations", (query) =>
      query.or(`welcome_due_at.lte.${iso},relance_due_at.lte.${iso}`),
    );
    conversations = await headCount(supabase, "seya_conversations", (query) => query);
    unchecked = await headCount(supabase, "seya_conversations", (query) =>
      query.is("schedule_checked_at", null),
    );
    receipts = {
      sent: await headCount(supabase, "seya_outbound_receipts", (query) =>
        query.eq("status", "sent").gte("started_at", range.start).lt("started_at", range.end),
      ),
      calling: await headCount(supabase, "seya_outbound_receipts", (query) =>
        query.eq("status", "calling").gte("started_at", range.start).lt("started_at", range.end),
      ),
      retries: await headCount(supabase, "seya_outbound_receipts", (query) =>
        query.eq("attempts", 2).gte("started_at", range.start).lt("started_at", range.end),
      ),
      extra: await headCount(supabase, "seya_outbound_receipts", (query) =>
        query.gt("attempts", 2).gte("started_at", range.start).lt("started_at", range.end),
      ),
    };
    const appointmentRows = await rowsOf(supabase, "appointments", (query) =>
      query.select("notes").gte("created_at", range.start).lt("created_at", range.end).limit(1000),
    );
    appointments = appointmentRows ? appointmentRows.filter((row) => isClientAppointment(row.notes)).length : null;
    depositsSent = await headCount(supabase, "lead_events", (query) =>
      query
        .eq("event_type", "status")
        .eq("to_value", "Acompte envoyé")
        .gte("created_at", range.start)
        .lt("created_at", range.end),
    );
    depositsReceived = await headCount(supabase, "lead_events", (query) =>
      query
        .eq("event_type", "status")
        .eq("to_value", "Acompte reçu")
        .gte("created_at", range.start)
        .lt("created_at", range.end),
    );
  } else if (ids.length) {
    const dueRows = await rowsOf(supabase, "seya_conversations", (query) =>
      query.select("welcome_due_at,relance_due_at").in("center_id", ids).limit(2000),
    );
    dues = classifyDues(dueRows || [], now, day);
    const receiptRows = await rowsOf(supabase, "seya_outbound_receipts", (query) =>
      query
        .select("status,attempts")
        .in("center_id", ids)
        .gte("started_at", range.start)
        .lt("started_at", range.end)
        .limit(1000),
    );
    receipts = summarizeReceipts(receiptRows || []);
    const appointmentRows = await rowsOf(supabase, "appointments", (query) =>
      query.select("notes").in("center_id", ids).gte("created_at", range.start).lt("created_at", range.end).limit(1000),
    );
    appointments = appointmentRows ? appointmentRows.filter((row) => isClientAppointment(row.notes)).length : null;
    depositsSent = await headCount(supabase, "lead_events", (query) =>
      query
        .in("center_id", ids)
        .eq("event_type", "status")
        .eq("to_value", "Acompte envoyé")
        .gte("created_at", range.start)
        .lt("created_at", range.end),
    );
    depositsReceived = await headCount(supabase, "lead_events", (query) =>
      query
        .in("center_id", ids)
        .eq("event_type", "status")
        .eq("to_value", "Acompte reçu")
        .gte("created_at", range.start)
        .lt("created_at", range.end),
    );
    for (const center of active) {
      centers.push({
        name: String(center.name || center.slug || "Centre pilote"),
        settings: center.settings,
        conversations: await headCount(supabase, "seya_conversations", (query) =>
          query.eq("center_id", center.id),
        ),
        unchecked: await headCount(supabase, "seya_conversations", (query) =>
          query.eq("center_id", center.id).is("schedule_checked_at", null),
        ),
        receiptsSent: await headCount(supabase, "seya_outbound_receipts", (query) =>
          query
            .eq("center_id", center.id)
            .eq("status", "sent")
            .gte("sent_at", range.start)
            .lt("sent_at", range.end),
        ),
      });
    }
  }
  const named = fleet
    ? (pilots || []).map((center) => ({
        name: String(center.name || center.slug || "Centre"),
        settings: center.settings,
      }))
    : suspended
      ? pilots.map((center) => ({
          name: String(center.name || center.slug || "Centre pilote"),
          settings: center.settings,
          conversations: null,
          unchecked: null,
          receiptsSent: null,
        }))
      : centers;
  return {
    day,
    fleet,
    suspended,
    centerCount: Math.max((knownCenters || []).length, activity.coverage.pilots || 0),
    conversations,
    unchecked,
    dueNow,
    centers: named,
    savings: estimateSavings(
      passRows.filter((row) => row.path === "legacy" || row.path === "pilot+legacy"),
      (baseline || []).map((row) => row.rows_read),
    ),
    activity,
    dues,
    receipts,
    appointments,
    depositsSent,
    depositsReceived,
    foreignTemplates: await foreignTemplateHits(
      supabase,
      fleet ? (pilots.length > 2 ? [] : pilots) : active,
      range,
    ),
    settingsPending: fleet
      ? unchecked
      : named.some((center) => center.unchecked == null)
        ? null
        : named.reduce((sum, center) => sum + center.unchecked, 0),
  };
}

async function foreignTemplateHits(supabase, pilots, range) {
  if (!pilots.length) return [];
  const ids = pilots.map((center) => center.id).filter(Boolean);
  if (!ids.length) return [];
  const rows = await rowsOf(supabase, "lead_events", (query) =>
    query
      .select("center_id,note")
      .in("center_id", ids)
      .gte("created_at", range.start)
      .lt("created_at", range.end)
      .limit(300),
  );
  const hits = [];
  for (const row of rows || []) {
    const template = sentTemplateName(row.note);
    const center = pilots.find((item) => item.id === row.center_id);
    if (!template || !center || !foreignTemplate(center.settings?.seya, template)) continue;
    const label = String(center.name || center.slug || "Centre pilote");
    if (!hits.some((item) => item.center === label && item.template === template)) {
      hits.push({ center: label, template });
    }
  }
  return hits;
}

async function countExtraAttempts(supabase, pilots, now) {
  if (!pilots.length || pilots.length > 2) return 0;
  const ids = pilots.map((center) => center.id).filter(Boolean);
  if (!ids.length) return 0;
  const since = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
  const count = await headCount(supabase, "seya_outbound_receipts", (query) =>
    query
      .in("center_id", ids)
      .gt("attempts", 2)
      .lt("attempts", PARK_RETRY_ATTEMPTS)
      .gte("started_at", since),
  );
  return count || 0;
}

async function maybeDecisionMail(supabase, { now, pilots, collect, env, fetchImpl }) {
  const { data } = await supabase
    .from("seya_job_metrics")
    .select("note")
    .eq("job", "seya_watch")
    .eq("path", "decision-report")
    .limit(5);
  const sent = (data || []).some((row) => row.note === "ok 2026-12-19");
  if (!shouldSendDecision(now, sent)) return;
  const claimed = await claimDaily(supabase, "2026-12-19", "decision-report");
  if (!claimed) return;
  const facts = await collect(supabase, {
    now,
    day: "2026-12-19",
    pilots,
    since: WATCH_START,
  });
  const mail = buildDecisionReport(facts);
  const result = await deliverWatchMail({ supabase, env, fetchImpl, ...mail });
  if (!result.sent) {
    await supabase.from("seya_job_metrics").delete().eq("id", claimed);
  }
}

async function maybeWatchMail(supabase, input = {}, deps = {}) {
  const env = deps.env || process.env;
  const fetchImpl = deps.fetchImpl || fetch;
  const now = input.now instanceof Date ? input.now : new Date();
  const collect = deps.collectDailyFacts || collectDailyFacts;
  let claimed = null;
  try {
    const pilots = pilotCenters(input.centers);
    const anomaly = criticalReason(input.metric);
    if (anomaly) {
      await sendCritical(supabase, { now, anomaly, metric: input.metric, env, fetchImpl });
    }
    const passActive = Number(input.metric?.sent) > 0 || Number(input.metric?.failed) > 0;
    if (passActive) {
      const extra = await countExtraAttempts(supabase, pilots, now);
      if (extra > 0) {
        await sendCritical(supabase, {
          now,
          anomaly: "duplicate",
          metric: { failed: extra, note: `reprises_excessives=${extra}` },
          env,
          fetchImpl,
        });
      }
      const recentForeign = await foreignTemplateHits(supabase, pilots.slice(0, 2), {
        start: new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString(),
        end: new Date(now.getTime() + 60 * 1000).toISOString(),
      });
      if (recentForeign.length && pilots.length <= 2) {
        await sendCritical(supabase, {
          now,
          anomaly: "template",
          metric: {
            failed: recentForeign.length,
            note: `template_etranger=${recentForeign.map((item) => item.template).join(",")}`,
          },
          env,
          fetchImpl,
        });
      }
    }
    const decision = await dailyDecision(supabase, now);
    if (decision.send) {
      claimed = await claimDaily(supabase, decision.day);
      if (claimed) {
        const facts = await collect(supabase, {
          now,
          day: decision.day,
          pilots,
          centers: input.centers || [],
        });
        const mail = buildDailyReport(facts);
        const result = await deliverWatchMail({ supabase, env, fetchImpl, ...mail });
        if (!result.sent) {
          await supabase.from("seya_job_metrics").delete().eq("id", claimed);
          claimed = null;
        }
      }
    }
    await maybeDecisionMail(supabase, { now, pilots, collect, env, fetchImpl });
  } catch (error) {
    if (claimed) {
      try {
        await supabase.from("seya_job_metrics").delete().eq("id", claimed);
      } catch {
        // Le marqueur resté en place évite une rafale, le prochain jour réessaie.
      }
    }
    console.error("[seya/watch]", error instanceof Error ? error.message : "watch_failed");
  }
}

module.exports = {
  AVG_CONVERSATION_BYTES,
  adminRecipients,
  buildCriticalMail,
  buildDailyReport,
  buildDecisionReport,
  classifyDues,
  collectDailyFacts,
  criticalReason,
  decisionVerdict,
  deliverWatchMail,
  sendCritical,
  foreignTemplate,
  estimateSavings,
  maybeWatchMail,
  pilotCenters,
  publicNote,
  shouldSendDaily,
  summarizePasses,
  excessiveAttempts,
  summarizeReceipts,
};
