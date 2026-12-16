/**
 * Conduite choisie par le super admin pour une échéance ou un impayé.
 * Sans choix enregistré : une échéance prévient, un impayé laisse les droits.
 * Le plafond d'un centre déjà en place n'est pas réécrit.
 */

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function normalizeBillingPolicy(raw) {
  const source = asRecord(raw);
  return {
    expired: source.expired === "keep" || source.expired === "close_new" ? source.expired : "alert",
    unpaid: source.unpaid === "alert" || source.unpaid === "close_new" ? source.unpaid : "keep",
  };
}

function closeNewConversations(settings, reason, at) {
  const current = asRecord(settings);
  const quota = asRecord(current.seyaQuota);
  if (quota.conversationLimit === 0 || quota.conversationLimit === "0") {
    return current;
  }
  const from = quota.conversationLimit == null || quota.conversationLimit === ""
    ? null
    : Math.max(0, Math.floor(Number(quota.conversationLimit)));
  return {
    ...current,
    seya: {
      ...asRecord(current.seya),
      whatsappAgentEnabled: false,
    },
    seyaQuota: {
      ...quota,
      conversationLimit: 0,
      explicitUnlimited: false,
      explicitBlock: true,
      reason,
      updatedAt: at,
      lastChange: {
        at,
        author: "facturation",
        reason,
        from: Number.isFinite(from) ? from : null,
        to: 0,
      },
    },
  };
}

function applyExpiredPolicy(settings, now = new Date()) {
  const current = asRecord(settings);
  if (normalizeBillingPolicy(asRecord(current.seya).billingPolicy).expired !== "close_new") {
    return current;
  }
  return closeNewConversations(current, "abonnement_expire", now.toISOString());
}

function applyUnpaidPolicy(settings, now = new Date()) {
  const current = asRecord(settings);
  if (normalizeBillingPolicy(asRecord(current.seya).billingPolicy).unpaid !== "close_new") {
    return current;
  }
  return closeNewConversations(current, "impaye", now.toISOString());
}

module.exports = {
  applyExpiredPolicy,
  applyUnpaidPolicy,
  normalizeBillingPolicy,
};
