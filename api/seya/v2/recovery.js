const { quietEndIso } = require("../quiet-hours");
const { serviceAllowed } = require("./automation-services");
const { decideCommercial } = require("./negotiation");

function plain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function clampInt(value, min, max, fallback) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, number));
}

const DEFAULT_DAYS = [1, 3];

function followupLine(row, fallbackDay) {
  const source = row && typeof row === "object" ? row : {};
  return {
    afterDays: clampInt(source.afterDays, 1, 365, fallbackDay),
    message: String(source.message || "").trim().slice(0, 500),
    template: String(source.template || "").trim().slice(0, 80),
  };
}

function twoFollowups(rows, fallbackTemplate) {
  const source = (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row === "object");
  const shared = String(fallbackTemplate || "").trim().slice(0, 80);
  return [0, 1].map((index) => {
    const line = followupLine(source[index], DEFAULT_DAYS[index]);
    return { ...line, template: line.template || shared };
  });
}

function channelText(source, key, fallback) {
  if (Object.prototype.hasOwnProperty.call(source, key)) {
    return String(source[key] || "").trim().slice(0, 2000);
  }
  return String(fallback || "").trim().slice(0, 2000);
}

function normalizeRecovery(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const sharedRows = Array.isArray(source.followups) ? source.followups : [];
  const sharedTemplate = String(source.cancelTemplate || "").trim().slice(0, 80);
  const noShowTemplate = String(source.noShowTemplate || "").trim().slice(0, 80);
  const cancelFollowups = twoFollowups(
    Array.isArray(source.cancelFollowups) ? source.cancelFollowups : sharedRows,
    sharedTemplate,
  );
  const noShowFollowups = Array.isArray(source.noShowFollowups)
    ? twoFollowups(source.noShowFollowups, noShowTemplate)
    : twoFollowups(sharedRows, noShowTemplate || sharedTemplate);
  const sharedInstructions = String(source.instructions || "").trim().slice(0, 2000);
  const cancelInstructions = channelText(source, "cancelInstructions", sharedInstructions);
  const noShowInstructions = channelText(source, "noShowInstructions", sharedInstructions);
  return {
    cancelEnabled: source.cancelEnabled === true,
    noShowEnabled: source.noShowEnabled === true,
    maxCount: 2,
    followups: cancelFollowups,
    cancelFollowups,
    noShowFollowups,
    instructions: cancelInstructions,
    cancelInstructions,
    noShowInstructions,
    cancelTemplate: cancelFollowups[0].template || sharedTemplate,
    noShowTemplate: noShowFollowups[0].template || noShowTemplate,
    advantagesAllowed: source.advantagesAllowed === true,
    maxDiscountPercent: clampInt(source.maxDiscountPercent, 0, 100, 0),
    freeSessions: clampInt(source.freeSessions, 0, 20, 0),
    perks: (Array.isArray(source.perks) ? source.perks : [])
      .map((item) => ({
        id: String(item?.id || item?.label || "").trim().toLowerCase().slice(0, 40),
        label: String(item?.label || "").trim().slice(0, 80),
      }))
      .filter((item) => item.id && item.label)
      .slice(0, 8),
    stackAdvantages: source.stackAdvantages === true,
    depositRequired: source.depositRequired === true,
    depositCondition: String(source.depositCondition || "").trim().slice(0, 500),
  };
}

function isStop(text) {
  return /ne m.ecrivez plus|ne plus m.ecrire|ne me contactez plus|ne m.envoyez plus|arretez|stop\b|plus de messages|plus rien/.test(plain(text));
}

function isRefusal(text) {
  return /pas interesse|plus interesse|non merci|je ne veux pas|laissez tomber|inutile de|ne reprenez pas/.test(plain(text));
}

function absenceReason(text) {
  const value = plain(text);
  if (/malade|maladie|grippe|covid|hopital|sante/.test(value)) {
    return "sante";
  }
  if (/retard|oublie|empech|travail|horaire|pas pu|imprevu|deplace/.test(value)) {
    return "emploi_du_temps";
  }
  if (/trop cher|budget|prix|tarif/.test(value)) {
    return "prix";
  }
  if (/plus besoin|change d'avis|autre chose/.test(value)) {
    return "besoin";
  }
  return "non_precisee";
}

function leadThread(text, history) {
  const earlier = (Array.isArray(history) ? history : [])
    .filter((item) => !item?.author || item.author === "lead")
    .map((item) => item?.text);
  return [text, ...earlier].filter(Boolean).join("\n");
}

function lastLeadAt(history) {
  const rows = Array.isArray(history) ? history : [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index]?.author === "lead" && rows[index]?.at) {
      const time = Date.parse(rows[index].at);
      if (Number.isFinite(time)) {
        return time;
      }
    }
  }
  return 0;
}

function dueAfter(now, days, timeZone) {
  const start = now instanceof Date ? now : new Date();
  const shifted = new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
  return quietEndIso(shifted, timeZone || "Europe/Paris");
}

function realSlots(slots) {
  return (Array.isArray(slots) ? slots : [])
    .filter((slot) => String(slot?.label || "").trim())
    .slice(0, 3)
    .map((slot) => ({ label: String(slot.label), date: String(slot.date || ""), time: String(slot.time || "") }));
}

function decideRecovery({
  recovery,
  text,
  history,
  kind,
  sentCount,
  newAppointmentRecorded,
  slots,
  depositConfirmed,
  now,
  duplicate,
  timeZone,
  serviceId,
  automationServices,
  refused,
}) {
  const raw = recovery && typeof recovery === "object" ? recovery : {};
  const rules = normalizeRecovery(recovery);
  const channelKind = kind === "no_show" ? "no_show" : "cancel";
  const granted = channelKind === "no_show" ? raw.noShowGranted !== false : raw.cancelGranted !== false;
  const enabled = (channelKind === "no_show" ? rules.noShowEnabled : rules.cancelEnabled) && granted;
  const base = {
    wrote: false,
    recorded: false,
    sent: false,
    kind: channelKind,
    dueAt: null,
    dedupeKey: "",
    slots: [],
    reason: "none",
    replyHint: "",
    channel: "none",
    template: "",
    depositRequired: false,
    advantage: null,
  };
  if (!enabled) {
    return { ...base, reason: "disabled", replyHint: "La récupération n'est pas activée pour ce cas." };
  }
  const eligibleChannel = channelKind === "no_show" ? "recovery_noshow" : "recovery_cancel";
  if (!serviceAllowed(automationServices, eligibleChannel, serviceId)) {
    return {
      ...base,
      reason: "prestation_non_eligible",
      replyHint: "Cette prestation n'est pas autorisée pour cette récupération. Aucune relance ne part.",
    };
  }
  if (newAppointmentRecorded) {
    return { ...base, reason: "rdv_pris", replyHint: "Un nouveau rendez-vous est enregistré. Les relances s'arrêtent." };
  }
  const thread = leadThread(text, history);
  if (refused === true || isStop(thread) || isRefusal(thread)) {
    return { ...base, reason: "stop", replyHint: "Le prospect refuse ou demande l'arrêt. Aucune relance." };
  }
  const sequence = channelKind === "no_show" ? rules.noShowFollowups : rules.cancelFollowups;
  const count = clampInt(sentCount, 0, 2, 0);
  if (count >= sequence.length) {
    return { ...base, reason: "plafond", replyHint: "Le nombre maximal de relances de ce centre est atteint." };
  }
  if (duplicate) {
    return { ...base, reason: "doublon", replyHint: "Cette relance est déjà prévue. Elle ne part pas une seconde fois." };
  }
  const step = sequence[count];
  const dueAt = dueAfter(now, step.afterDays, timeZone);
  const template = String(step.template || (channelKind === "no_show" ? rules.noShowTemplate : rules.cancelTemplate) || "").trim();
  const instructions = channelKind === "no_show" ? rules.noShowInstructions : rules.cancelInstructions;
  const leadAt = lastLeadAt(history);
  const withinWindow = leadAt > 0 && (now instanceof Date ? now : new Date()).getTime() - leadAt < 24 * 60 * 60 * 1000;
  const channel = withinWindow ? "session" : "template";
  if (channel === "template" && !template) {
    return {
      ...base,
      reason: "template_requis",
      replyHint: "La fenêtre WhatsApp est fermée et ce centre n'a pas de modèle pour cette relance.",
    };
  }
  const motive = absenceReason(leadThread(text, history));
  const offered = realSlots(slots);
  let advantage = null;
  if (rules.advantagesAllowed && motive === "prix") {
    const commercial = decideCommercial({
      negotiation: {
        enabled: true,
        maxDiscountPercent: rules.maxDiscountPercent,
        freeSessions: rules.freeSessions,
        perks: rules.perks,
        stackAdvantages: rules.stackAdvantages,
        followups: sequence,
      },
      text,
      proposal: { kind: "discount", percent: 50 },
      now,
      origin: "seya",
    });
    advantage = commercial.advantage || null;
  }
  const depositRequired = rules.depositRequired && depositConfirmed !== true;
  const hints = [
    motive === "prix" ? "Comprendre l'objection de prix avant de proposer un créneau." : `Motif retenu : ${motive}.`,
    offered.length ? `Créneaux réels : ${offered.map((slot) => slot.label).join(", ")}.` : "Aucun créneau réel disponible à proposer.",
    depositRequired ? (rules.depositCondition || "Un acompte est exigé avant de reposer le rendez-vous.") : "",
    advantage?.label ? `Avantage autorisé : ${advantage.label}.` : "Aucun avantage automatique.",
    step.message,
    instructions,
  ].filter(Boolean);
  return {
    ...base,
    reason: motive,
    dueAt,
    dedupeKey: `recovery:${channelKind}:${count + 1}`,
    slots: offered,
    channel,
    template: channel === "template" ? template : "",
    depositRequired,
    advantage,
    replyHint: hints.join(" "),
  };
}

function selectRecoveryDue(rows, now = new Date(), allowedCenterIds) {
  const allowed = allowedCenterIds ? new Set([...allowedCenterIds].map((id) => String(id))) : null;
  const nowMs = now.getTime();
  return (rows || []).filter((row) => {
    if (!row?.center_id) {
      return false;
    }
    if (allowed && !allowed.has(String(row.center_id))) {
      return false;
    }
    const claimed = Date.parse(row.claimed_until || "");
    if (Number.isFinite(claimed) && claimed > nowMs) {
      return false;
    }
    const due = Date.parse(row.recovery_due_at || "");
    return Number.isFinite(due) && due <= nowMs;
  });
}

module.exports = {
  decideRecovery,
  dueAfter,
  normalizeRecovery,
  selectRecoveryDue,
};
