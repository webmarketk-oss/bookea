/**
 * Droits ouverts par un événement de facturation Seya V2.
 * Le checkout et les renouvellements actuels ne passent pas par ici.
 * Une écriture vise un seul centre, et seulement si l'événement change les droits.
 * Le plafond de conversations n'est jamais modifié.
 */
const { normalizeModules } = require("./modules");
const { applyUnpaidPolicy } = require("./billing-policy");
const { mutateCenterSettings } = require("../settings-write");

const CONFIRMED = new Set(["paid", "confirmed", "succeeded"]);
const KINDS = new Set(["subscribed", "renewed", "formula_changed", "cancelled", "payment_failed"]);
const FORMULAS = new Set(["essential", "performance", "business", "custom"]);

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function eventType(event) {
  return String(asRecord(event).type || asRecord(event).kind || "").trim();
}

function paymentStatus(event) {
  return String(asRecord(event).paymentStatus || asRecord(event).payment_status || "")
    .trim()
    .toLowerCase();
}

function knownFormula(value) {
  const id = String(value || "").trim();
  return FORMULAS.has(id) ? id : "";
}

function stamp(value) {
  const text = String(value || "").trim();
  return text ? text.slice(0, 40) : "";
}

function paid(event) {
  return CONFIRMED.has(paymentStatus(event));
}

function eventIsActionable(event) {
  const type = eventType(event);
  if (!KINDS.has(type)) return false;
  if (type === "cancelled") return asRecord(event).confirmed === true;
  if (type === "payment_failed") return true;
  return paid(event);
}

function withSubscription(current, subscription, formula) {
  return {
    ...current,
    ...(formula ? { formula } : {}),
    subscription,
  };
}

function nextModules(current, event) {
  const type = eventType(event);
  const at = stamp(event.at || event.paidAt || event.createdAt);
  const formula = knownFormula(event.formula);
  const renewsAt = stamp(event.renewsAt) || current.subscription.renewsAt;

  if (type === "payment_failed") {
    return withSubscription(current, {
      ...current.subscription,
      lastEvent: {
        type: "payment_failed",
        at,
        formula: formula || current.subscription.formula,
      },
    });
  }

  if (type === "cancelled") {
    if (event.confirmed !== true) return null;
    if (!current.subscription.formula && current.subscription.status !== "active") return null;
    return withSubscription(current, {
      ...current.subscription,
      status: "cancelled",
      lastEvent: {
        type: "cancelled",
        at,
        formula: current.subscription.formula,
      },
    });
  }

  if (!paid(event)) return null;

  if (type === "subscribed" || type === "formula_changed") {
    if (!formula) return null;
    return withSubscription(
      current,
      {
        formula,
        status: "active",
        paidAt: at || current.subscription.paidAt,
        renewsAt,
        lastEvent: { type, at, formula },
      },
      formula,
    );
  }

  if (type === "renewed") {
    const currentFormula = current.subscription.formula;
    if (current.subscription.status !== "active" || !currentFormula) return null;
    if (event.formula && formula !== currentFormula) return null;
    return withSubscription(current, {
      ...current.subscription,
      status: "active",
      paidAt: at || current.subscription.paidAt,
      renewsAt,
      lastEvent: { type: "renewed", at, formula: currentFormula },
    });
  }

  return null;
}

function applyBillingEvent(rawModules, event) {
  const current = normalizeModules(rawModules);
  const source = asRecord(event);
  const draft = nextModules(current, source);
  if (!draft) return { modules: current, applied: false };
  const modules = normalizeModules(draft);
  if (JSON.stringify(modules) === JSON.stringify(current)) {
    return { modules: current, applied: false };
  }
  return { modules, applied: true };
}

function settingsAfterBillingEvent(settings, event) {
  const current = asRecord(settings);
  const decision = applyBillingEvent(asRecord(current.seya).modules, event);
  const withModules = decision.applied
    ? {
        ...current,
        seya: {
          ...asRecord(current.seya),
          modules: decision.modules,
        },
      }
    : current;
  if (eventType(event) !== "payment_failed") return withModules;
  return applyUnpaidPolicy(withModules);
}

async function recordSubscriptionEvent(supabase, centerId, event) {
  const id = String(centerId || "").trim();
  if (!id || !eventIsActionable(event)) {
    return { changed: false, skipped: id ? "ignored" : "center_missing" };
  }
  const result = await mutateCenterSettings(
    supabase,
    id,
    (stored) => settingsAfterBillingEvent(stored, event),
    { settingsOnly: true },
  );
  return {
    changed: result.changed === true,
    modules: asRecord(asRecord(result.settings).seya).modules || null,
  };
}

module.exports = {
  applyBillingEvent,
  eventIsActionable,
  recordSubscriptionEvent,
  settingsAfterBillingEvent,
};
