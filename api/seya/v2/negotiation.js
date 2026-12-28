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

function normalizeNegotiation(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const rows = Array.isArray(source.followups) ? source.followups : [];
  return {
    enabled: source.enabled === true,
    commercialEnabled: source.commercialEnabled === true,
    followups: [2, 7, 21].map((fallback, index) => {
      const row = rows[index] && typeof rows[index] === "object" ? rows[index] : {};
      return {
        afterDays: clampInt(row.afterDays, 1, 365, fallback),
        message: String(row.message || "").trim().slice(0, 500),
        template: String(row.template || "").trim().slice(0, 80),
      };
    }),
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
    instructions: String(source.instructions || "").trim().slice(0, 2000),
    firstSession: String(source.firstSession || "").trim().slice(0, 500),
    paymentOptions: String(source.paymentOptions || "Paiement en plusieurs fois, selon les facilités enregistrées par le centre.").trim().slice(0, 300),
  };
}

function emptyQuote() {
  return {
    care: "",
    amount: null,
    sessions: null,
    date: "",
    payment: "",
    comment: "",
    advantages: [],
  };
}

function parisDate(now) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(now instanceof Date ? now : new Date());
}

function isPriceQuestion(text) {
  const value = plain(text);
  return /combien|quel prix|quel tarif|\bprix\b|\btarif\b/.test(value) && !isPriceObjection(text);
}

function isPriceObjection(text) {
  return /trop cher|un peu cher|c'est cher|cest cher|budget|moins cher|remise|reduction|concurrent|ailleurs|hors de prix/.test(plain(text));
}

function wantsPaymentPlan(text) {
  return /plusieurs fois|mensual|facilite de paiement|echelon|payer en \d|paiement en/.test(plain(text));
}

function wantsFreeSession(text) {
  return /seance offerte|seances offertes|offrir une seance|seance gratuite/.test(plain(text));
}

function grantedPercent(quote) {
  return (quote?.advantages || [])
    .filter((item) => item.kind === "discount")
    .reduce((sum, item) => sum + Number(item.percent || 0), 0);
}

function grantedSessions(quote) {
  return (quote?.advantages || [])
    .filter((item) => item.kind === "sessions")
    .reduce((sum, item) => sum + Number(item.sessions || 0), 0);
}

function withService(quote, service, sessions, comment, now) {
  const next = {
    ...emptyQuote(),
    ...(quote || {}),
    advantages: Array.isArray(quote?.advantages) ? quote.advantages.slice() : [],
  };
  const keepSheetAmount = next.source === "sheet" && next.amount != null && next.amount !== "";
  if (service?.name) {
    next.care = String(service.name);
  }
  const count = Math.floor(Number(sessions));
  const sessionsChanged = Number.isFinite(count) && count > 0;
  if (sessionsChanged) {
    next.sessions = Math.min(100, count);
  }
  const unit = service?.price == null || service?.price === "" ? NaN : Number(service.price);
  if ((!keepSheetAmount || sessionsChanged) && Number.isFinite(unit) && unit >= 0) {
    next.amount = next.sessions ? Math.round(unit * next.sessions * 100) / 100 : unit;
  }
  if (comment) {
    next.comment = String(comment).trim().slice(0, 500);
  }
  if (!next.date) {
    next.date = parisDate(now);
  }
  return next;
}

function netAmount(quote) {
  const amount = Number(quote?.amount);
  if (!Number.isFinite(amount)) {
    return null;
  }
  const percent = Math.min(100, grantedPercent(quote));
  return Math.round(amount * (100 - percent)) / 100;
}

function installmentCount(payment) {
  const text = plain(payment);
  const digit = text.match(/(\d+)\s*(?:fois|x|mensual)/i);
  const words = {
    deux: 2,
    trois: 3,
    quatre: 4,
    cinq: 5,
    six: 6,
    dix: 10,
  };
  const word = text.match(/\b(deux|trois|quatre|cinq|six|dix)\s*(?:fois|mensual)/);
  const count = digit ? Math.floor(Number(digit[1])) : word ? words[word[1]] : 0;
  return count >= 2 && count <= 24 ? count : 0;
}

function installmentPlan(net, payment) {
  const count = installmentCount(payment);
  const amount = Number(net);
  if (!count || !Number.isFinite(amount) || amount < 0) {
    return null;
  }
  const cents = Math.round(amount * 100);
  const base = Math.floor(cents / count);
  const remainder = cents - base * count;
  const amounts = Array.from({ length: count }, (_, index) => (base + (index < remainder ? 1 : 0)) / 100);
  return {
    count,
    amounts,
    monthly: amounts[0],
    label: `${count} mensualités : ${amounts.map((item) => `${item.toFixed(2).replace(".", ",")} €`).join(" + ")}`,
  };
}

function followupsFor(quote, negotiation) {
  const rules = normalizeNegotiation(negotiation);
  if (!rules.enabled || !quote?.date) {
    return [];
  }
  const start = new Date(`${quote.date}T12:00:00.000Z`);
  if (Number.isNaN(start.getTime())) {
    return [];
  }
  return rules.followups.map((item) => {
    const due = new Date(start.getTime() + item.afterDays * 24 * 60 * 60 * 1000);
    return {
      afterDays: item.afterDays,
      date: due.toISOString().slice(0, 10),
      message: item.message,
      template: item.template || "",
    };
  });
}

function result(rules, quote, extra) {
  return {
    wrote: false,
    recorded: false,
    enabled: rules.enabled,
    quote,
    net: netAmount(quote),
    installments: installmentPlan(netAmount(quote), quote?.payment || rules.paymentOptions),
    followups: followupsFor(quote, rules),
    advantage: null,
    reason: "none",
    replyHint: "",
    ...extra,
  };
}

function quoteFollowUpActive(sheet) {
  return sheet?.seyaFollow === true && Number(sheet?.sentCount) > 0;
}

function decideCommercial({ negotiation, quote, text, proposal, now, origin, service, quoteFollowUp }) {
  const raw = negotiation && typeof negotiation === "object" ? negotiation : {};
  const rules = normalizeNegotiation(negotiation);
  if (raw.quotesGranted === false) {
    rules.enabled = false;
  }
  if (raw.commercialGranted === false || (raw.commercialGranted === true && raw.commercialEnabled !== true)) {
    rules.maxDiscountPercent = 0;
    rules.freeSessions = 0;
    rules.perks = [];
  }
  const request = proposal && typeof proposal === "object" ? proposal : {};
  const next = withService(quote, service, request.sessionsCount, request.comment, now);
  if (!rules.enabled) {
    return result(rules, next, {
      reason: "disabled",
      replyHint: "Le suivi des devis n'est pas activé pour ce centre.",
    });
  }
  if (isPriceQuestion(text)) {
    return result(rules, next, {
      reason: "valoriser",
      replyHint: "Annoncer le tarif de la fiche et la valeur du soin, sans remise.",
    });
  }
  if (wantsPaymentPlan(text)) {
    next.payment = rules.paymentOptions;
    return result(rules, next, {
      reason: "paiement",
      replyHint: rules.paymentOptions,
    });
  }
  if (/premiere seance|commencer|reserver/.test(plain(text)) && rules.firstSession && !isPriceObjection(text) && !wantsFreeSession(text)) {
    return result(rules, next, {
      reason: "premiere_seance",
      replyHint: rules.firstSession,
    });
  }
  const asksDiscount = isPriceObjection(text) || /\d+\s*%/.test(plain(text));
  const kind = wantsFreeSession(text) ? "sessions" : String(request.kind || "") === "perk" ? "perk" : asksDiscount ? "discount" : "";
  if (!kind) {
    return result(rules, next, {
      reason: "aucune_concession",
      replyHint: "Aucun avantage : la demande ne justifie pas une concession.",
    });
  }
  if (next.advantages.length > 0 && !rules.stackAdvantages) {
    return result(rules, next, {
      reason: "non_cumulable",
      replyHint: "Un avantage est déjà noté. Ce centre n'autorise pas le cumul.",
    });
  }
  const at = (now instanceof Date ? now : new Date()).toISOString();
  if (kind === "discount") {
    if (quoteFollowUp !== true) {
      return result(rules, next, {
        reason: "hors_relance_devis",
        replyHint: "Aucune remise pendant une conversation classique. Valoriser le soin et le paiement enregistré.",
      });
    }
    const room = rules.maxDiscountPercent - grantedPercent(next);
    if (room <= 0) {
      const payment = rules.paymentOptions ? ` ${rules.paymentOptions}` : "";
      return result(rules, next, {
        reason: "plafond",
        replyHint: `${rules.maxDiscountPercent ? `Le plafond de ${rules.maxDiscountPercent} % est déjà atteint.` : "Ce centre n'autorise aucune remise."}${payment}`.trim(),
      });
    }
    const asked = Math.floor(Number(request.percent));
    const modest = Math.max(1, Math.ceil(rules.maxDiscountPercent / 2));
    const step = Math.min(room, modest, Number.isFinite(asked) && asked > 0 ? asked : modest);
    const advantage = {
      at,
      origin: origin === "equipe" ? "equipe" : "seya",
      kind: "discount",
      label: `Remise ${step} %`,
      percent: step,
      amount: next.amount == null ? null : Math.round(next.amount * step) / 100,
      sessions: 0,
    };
    next.advantages = [...next.advantages, advantage];
    return result(rules, next, {
      advantage,
      reason: "remise",
      replyHint: `Remise accordée : ${step} %. Plafond du centre : ${rules.maxDiscountPercent} %.`,
    });
  }
  if (kind === "sessions") {
    const room = rules.freeSessions - grantedSessions(next);
    if (room <= 0) {
      return result(rules, next, {
        reason: "plafond",
        replyHint: rules.freeSessions ? "Le nombre de séances offertes est déjà atteint." : "Ce centre n'autorise pas de séance offerte.",
      });
    }
    const asked = Math.floor(Number(request.sessions));
    const step = Math.min(room, Number.isFinite(asked) && asked > 0 ? asked : 1);
    const advantage = {
      at,
      origin: origin === "equipe" ? "equipe" : "seya",
      kind: "sessions",
      label: step > 1 ? `${step} séances offertes` : "1 séance offerte",
      percent: 0,
      amount: null,
      sessions: step,
    };
    next.advantages = [...next.advantages, advantage];
    return result(rules, next, {
      advantage,
      reason: "seances",
      replyHint: `${advantage.label}. Plafond du centre : ${rules.freeSessions}.`,
    });
  }
  const perk = rules.perks.find((item) => item.id === String(request.perkId || "").trim().toLowerCase())
    || rules.perks.find((item) => plain(text).includes(plain(item.label)));
  if (!perk) {
    return result(rules, next, {
      reason: "avantage_interdit",
      replyHint: "Cet avantage n'est pas autorisé par le centre.",
    });
  }
  const advantage = {
    at,
    origin: origin === "equipe" ? "equipe" : "seya",
    kind: "perk",
    label: perk.label,
    percent: 0,
    amount: null,
    sessions: 0,
  };
  next.advantages = [...next.advantages, advantage];
  return result(rules, next, {
    advantage,
    reason: "avantage",
    replyHint: `Avantage accordé : ${perk.label}.`,
  });
}

module.exports = {
  decideCommercial,
  emptyQuote,
  quoteFollowUpActive,
  followupsFor,
  grantedPercent,
  grantedSessions,
  installmentPlan,
  isPriceObjection,
  netAmount,
  normalizeNegotiation,
};
