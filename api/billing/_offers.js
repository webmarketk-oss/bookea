const { nextRenewalPeriod } = require("./_renewal");
const { formulaPrice, optionPrice, OPTIONS } = require("../seya/v2/catalog");

const BREVO_SMS_FRANCE_UNIT = 0.045;
const SMS_PACK_QUANTITIES = [30, 50, 100, 200, 300, 800];
const CRM_PLUS_PRICE = 49;
const ADMIN_ALERTS_LIMIT = 200;
const OFFER_HISTORY_LIMIT = 200;

const WHATSAPP_LEAD_PACKS = [
  { leads: 100, price: 119.9 },
  { leads: 150, price: 159.9 },
  { leads: 200, price: 199.9 },
  { leads: 250, price: 239.9 },
  { leads: 300, price: 279.9 },
  { leads: 400, price: 349.9 },
  { leads: 500, price: 429.9 },
];

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function brevoUnitForQuantity(quantity) {
  if (quantity >= 800) return 0.038;
  if (quantity >= 300) return 0.04;
  if (quantity >= 200) return 0.042;
  return BREVO_SMS_FRANCE_UNIT;
}

function brevoSmsCost(quantity) {
  return Number((quantity * brevoUnitForQuantity(quantity)).toFixed(2));
}

function whatsappPackPrice(leads) {
  return WHATSAPP_LEAD_PACKS.find((pack) => pack.leads === leads)?.price ?? null;
}

function rememberedPackPrice(settings, leads) {
  const quantity = positiveInt(leads);
  if (!quantity) return null;
  const record = asRecord(settings);
  const rows = [
    ...asArray(record.offerHistory),
    ...asArray(record.adminAlerts).filter((item) => asRecord(item).kind === "seya_pack"),
  ];
  const match = rows
    .map(asRecord)
    .filter((item) => item.kind === "seya_pack" && positiveInt(item.quantity) === quantity)
    .sort((left, right) => (Date.parse(right.subscribedAt || right.createdAt) || 0) - (Date.parse(left.subscribedAt || left.createdAt) || 0))[0];
  const paid = Number(match?.amountEuros);
  if (Number.isFinite(paid) && paid > 0) return paid;
  const quota = asRecord(record.seyaQuota);
  const quotaLeads = positiveInt(quota.packLeads) ?? positiveInt(quota.conversationLimit);
  const quotaPrice = Number(quota.price);
  if (quotaLeads === quantity && Number.isFinite(quotaPrice) && quotaPrice > 0) return quotaPrice;
  return null;
}

function addOneMonth(from) {
  const next = new Date(from.getTime());
  const day = next.getDate();
  next.setMonth(next.getMonth() + 1);
  if (next.getDate() < day) {
    next.setDate(0);
  }
  return next;
}

function formatEuro(value) {
  return new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatOfferDate(value) {
  const time = Date.parse(String(value || ""));
  if (!Number.isFinite(time)) {
    return "";
  }
  return new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(time));
}

function positiveInt(value) {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) && number > 0 ? number : null;
}

function currentSeyaLeads(settings) {
  const quota = asRecord(asRecord(settings).seyaQuota);
  return positiveInt(quota.packLeads) ?? positiveInt(quota.conversationLimit);
}

function currentBookeaPlan(settings) {
  const plan = asRecord(asRecord(settings).bookeaPlan);
  return plan.id === "crm-plus" && plan.subscribedAt ? plan : null;
}

function resolveOffer(settings, request) {
  const type = String(asRecord(request).type || "");
  if (type === "seya") {
    const leads = positiveInt(request.leads);
    const price = whatsappPackPrice(leads);
    return price == null
      ? null
      : { type, kind: "seya_pack", quantity: leads, price, label: `Pack WhatsApp ${leads} conversations Seya` };
  }
  if (type === "sms") {
    const quantity = positiveInt(request.quantity);
    return SMS_PACK_QUANTITIES.includes(quantity)
      ? { type, kind: "sms_pack", quantity, price: brevoSmsCost(quantity), label: `Pack SMS ${quantity} crédits` }
      : null;
  }
  if (type === "crm") {
    return { type, kind: "crm_pack", quantity: 1, price: CRM_PLUS_PRICE, label: "Bookea CRM + SMS" };
  }
  if (type === "renew_seya") {
    const leads = currentSeyaLeads(settings);
    const price = rememberedPackPrice(settings, leads) ?? whatsappPackPrice(leads);
    return price == null
      ? null
      : { type, kind: "seya_pack", quantity: leads, price, label: `Renouvellement WhatsApp ${leads} conversations Seya` };
  }
  if (type === "renew_crm") {
    const plan = currentBookeaPlan(settings);
    return plan
      ? { type, kind: "crm_pack", quantity: 1, price: Number(plan.price) || CRM_PLUS_PRICE, label: "Renouvellement Bookea CRM + SMS" }
      : null;
  }
  if (type === "performance" || type === "business") {
    const prices = asRecord(asRecord(asRecord(settings.seya).modules).prices);
    const price = formulaPrice(type, prices);
    if (!(price > 0)) return null;
    const label = type === "performance" ? "Seya Performance" : "Seya Business";
    return {
      type,
      kind: "seya_formula",
      quantity: 1,
      price,
      formula: type,
      label: `${label} — supplément mensuel`,
    };
  }
  if (OPTIONS.some((item) => item.id === type)) {
    const prices = asRecord(asRecord(asRecord(settings.seya).modules).prices);
    const price = optionPrice(type, prices);
    const option = OPTIONS.find((item) => item.id === type);
    if (!(price > 0) || !option) return null;
    return {
      type: "option",
      kind: "seya_option",
      quantity: 1,
      price,
      moduleId: option.id,
      label: `${option.label} — option mensuelle`,
    };
  }
  return null;
}

function smsQuotaWithCredit(quota, quantity) {
  return {
    remaining: quota.remaining + quantity,
    lastGrantMonth: quota.lastGrantMonth,
    monthlyGrant: quota.monthlyGrant,
    usedThisMonth: quota.usedThisMonth,
  };
}

function applyPaidOffer(settings, input) {
  const { centerName, offer, alertId, readSmsQuota } = input;
  const now = input.now || new Date();
  const nowIso = now.toISOString();
  const current = asRecord(settings);
  const next = { ...current };
  let title;
  let message;
  let historyLabel;
  let subscribedAt = nowIso;
  let renewsAt = addOneMonth(now).toISOString();
  let alertOffer;

  if (offer.type === "seya" || offer.type === "renew_seya") {
    if (offer.type === "renew_seya") {
      const period = nextRenewalPeriod(asRecord(current.seyaQuota).renewsAt, now);
      subscribedAt = period.renewedAt;
      renewsAt = period.renewsAt;
      alertOffer = "seya";
    }
    const quantity = positiveInt(offer.quantity);
    if (quantity) {
      const previousQuota = asRecord(current.seyaQuota);
      const previousLimit = positiveInt(previousQuota.conversationLimit);
      const reason = offer.type === "renew_seya" ? "renouvellement" : "paiement";
      next.seyaQuota = {
        ...previousQuota,
        conversationLimit: quantity,
        packLeads: quantity,
        price: offer.price,
        subscribedAt,
        renewsAt,
        updatedAt: subscribedAt,
        explicitUnlimited: false,
        explicitBlock: false,
        reason,
        ...(previousLimit !== quantity
          ? {
              lastChange: {
                at: subscribedAt,
                author: "paiement",
                reason,
                from: previousQuota.conversationLimit ?? null,
                to: quantity,
              },
            }
          : {}),
      };
    }
    const verb = offer.type === "renew_seya" ? "renouvelé" : "souscrit";
    title = `${centerName} a ${verb} ${offer.quantity} conversations Seya`;
    message = `${title} — ${formatEuro(offer.price)}${
      offer.type === "renew_seya" ? ` — jusqu’au ${formatOfferDate(renewsAt)}` : ""
    }`;
    historyLabel = `WhatsApp ${offer.quantity} leads`;
  } else if (offer.type === "sms") {
    const sms = asRecord(current.sms);
    next.sms = { ...sms, quota: smsQuotaWithCredit(readSmsQuota(sms), offer.quantity) };
    title = `${centerName} a rechargé ${offer.quantity} SMS`;
    message = `${title} — ${formatEuro(offer.price)} — à recharger côté opérateur`;
    historyLabel = `${offer.quantity} SMS`;
    renewsAt = null;
  } else if (offer.kind === "seya_formula" || offer.kind === "seya_option") {
    const seya = asRecord(current.seya);
    const modules = asRecord(seya.modules);
    const subscription = asRecord(modules.subscription);
    const addons = (Array.isArray(modules.addons) ? modules.addons : [])
      .map((item) => String(item || ""))
      .filter(Boolean);
    const nextModules = {
      ...modules,
      subscription: { ...subscription },
      addons,
    };
    if (offer.kind === "seya_formula") {
      nextModules.subscription = {
        ...subscription,
        formula: offer.formula,
        status: "active",
        paidAt: nowIso,
        renewsAt,
        lastEvent: { type: "paid", at: nowIso, formula: offer.formula },
      };
      historyLabel = offer.label;
      title = `${centerName} a souscrit ${offer.label}`;
    } else {
      if (!addons.includes(offer.moduleId)) {
        nextModules.addons = [...addons, offer.moduleId];
      }
      historyLabel = offer.label;
      title = `${centerName} a souscrit ${offer.label}`;
    }
    next.seya = { ...seya, modules: nextModules };
    message = `${title} — ${formatEuro(offer.price)}`;
    alertOffer = offer.kind === "seya_formula" ? offer.formula : offer.moduleId;
  } else {
    const plan = currentBookeaPlan(current);
    if (offer.type === "renew_crm") {
      const period = nextRenewalPeriod(plan?.renewsAt, now);
      subscribedAt = period.renewedAt;
      renewsAt = period.renewsAt;
      alertOffer = "crm";
    }
    if (offer.type === "renew_crm" && plan) {
      next.bookeaPlan = { ...plan, subscribedAt, renewsAt };
    } else {
      next.bookeaPlan = {
        id: "crm-plus",
        title: "CRM + SMS",
        price: CRM_PLUS_PRICE,
        subscribedAt,
        renewsAt,
      };
    }
    const verb = offer.type === "renew_crm" ? "renouvelé" : "souscrit";
    title = `${centerName} a ${verb} Bookea CRM + SMS`;
    message = `${title} — ${offer.price} € / mois${
      offer.type === "renew_crm" ? ` — jusqu’au ${formatOfferDate(renewsAt)}` : ""
    }`;
    historyLabel = "Bookea CRM + SMS";
  }

  const alert = {
    id: alertId,
    kind: offer.kind,
    createdAt: nowIso,
    readAt: null,
    title,
    message,
    amountEuros: offer.price,
    quantity: offer.quantity,
    billingStatus: "to_invoice",
    ...(alertOffer ? { offer: alertOffer } : {}),
    autoInvoice: true,
    paidAt: nowIso,
  };
  next.adminAlerts = [alert, ...asArray(current.adminAlerts)].slice(0, ADMIN_ALERTS_LIMIT);
  next.offerHistory = [
    {
      id: alertId,
      kind: offer.kind,
      label: historyLabel,
      amountEuros: offer.price,
      quantity: offer.quantity,
      subscribedAt,
      renewsAt,
    },
    ...asArray(current.offerHistory),
  ].slice(0, OFFER_HISTORY_LIMIT);
  delete next.seyaAccessHistory;
  return { settings: next, alert };
}

module.exports = {
  BREVO_SMS_FRANCE_UNIT,
  CRM_PLUS_PRICE,
  SMS_PACK_QUANTITIES,
  WHATSAPP_LEAD_PACKS,
  applyPaidOffer,
  brevoSmsCost,
  rememberedPackPrice,
  resolveOffer,
  whatsappPackPrice,
};
