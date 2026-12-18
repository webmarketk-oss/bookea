/**
 * Options Seya, centre par centre.
 * Une clé absente laisse les fonctions déjà en service (accueil, qualification,
 * rendez-vous, relances). Les options nouvelles restent fermées.
 * Un refus explicite suspend l'automatisation et conserve les textes du centre.
 * La formule affichée n'ouvre rien à elle seule. Les options s'ouvrent avec
 * l'abonnement payé. Un droit offert, personnalisé ou suspendu reste prioritaire.
 */
const { OPTIONS, LOYALTY, grantsForFormula } = require("./catalog");

const MODULES = [
  { id: "welcome", label: "Accueil WhatsApp", legacy: true, comingSoon: false },
  { id: "qualify", label: "Qualification", legacy: true, comingSoon: false },
  { id: "booking", label: "Prise de rendez-vous", legacy: true, comingSoon: false },
  { id: "relance", label: "Relances classiques", legacy: true, comingSoon: false },
  { id: "confirmation", label: "Confirmation des rendez-vous", legacy: false, comingSoon: false },
  ...OPTIONS.map((item) => ({ id: item.id, label: item.label, legacy: false, comingSoon: false, requires: item.requires || "" })),
  { id: LOYALTY.id, label: LOYALTY.label, legacy: false, comingSoon: true },
];

const PRICE_KEYS = ["performance", "business", ...OPTIONS.map((item) => item.id)];
const FORMULA_IDS = ["essential", "performance", "business", "custom"];

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function textOrNull(value) {
  const text = String(value || "").trim();
  return text ? text.slice(0, 40) : null;
}

function manualMap(source) {
  const manual = {};
  const raw = source.manual;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const item of MODULES) {
      if (item.comingSoon) continue;
      if (raw[item.id] === true || raw[item.id] === false) {
        manual[item.id] = raw[item.id];
      }
    }
    return manual;
  }
  const stored = asRecord(source.grants);
  for (const item of MODULES) {
    if (item.comingSoon) continue;
    if (item.legacy) {
      if (stored[item.id] === false) manual[item.id] = false;
    } else if (stored[item.id] === true) {
      manual[item.id] = true;
    }
  }
  return manual;
}

function subscriptionFrom(raw) {
  const source = asRecord(raw);
  const formula = FORMULA_IDS.includes(source.formula) ? source.formula : null;
  const status = source.status === "active" || source.status === "cancelled" ? source.status : null;
  const last = asRecord(source.lastEvent);
  const lastType = String(last.type || "").trim().slice(0, 40);
  return {
    formula,
    status,
    paidAt: textOrNull(source.paidAt),
    renewsAt: textOrNull(source.renewsAt),
    lastEvent: lastType
      ? {
          type: lastType,
          at: textOrNull(last.at) || "",
          formula: FORMULA_IDS.includes(last.formula) ? last.formula : null,
        }
      : null,
  };
}

function cleanSuspended(raw) {
  const source = asRecord(raw);
  const suspended = {};
  for (const item of MODULES) {
    if (item.comingSoon) continue;
    if (source[item.id] === true) suspended[item.id] = true;
  }
  return suspended;
}

function resolveAccess(source) {
  const input = asRecord(source);
  const manual = manualMap(input);
  const gifted = cleanGifted(input.gifted);
  const suspended = cleanSuspended(input.suspended);
  const subscription = subscriptionFrom(input.subscription);
  const purchased = new Set(
    (Array.isArray(input.addons) ? input.addons : [])
      .map((item) => String(item || "").trim())
      .filter(Boolean),
  );
  const included =
    subscription.status === "active" && subscription.formula
      ? grantsForFormula(subscription.formula)
      : null;
  const grants = {};
  const origins = {};
  for (const item of MODULES) {
    if (item.comingSoon) {
      grants[item.id] = false;
      origins[item.id] = "unavailable";
      continue;
    }
    if (suspended[item.id] === true || manual[item.id] === false) {
      grants[item.id] = false;
      origins[item.id] = "suspended";
      continue;
    }
    if (gifted[item.id] === true) {
      grants[item.id] = true;
      origins[item.id] = "gift";
      continue;
    }
    if (manual[item.id] === true) {
      grants[item.id] = true;
      origins[item.id] = "manual";
      continue;
    }
    if (included && included[item.id] === true) {
      grants[item.id] = true;
      origins[item.id] = "formula";
      continue;
    }
    if (purchased.has(item.id)) {
      grants[item.id] = true;
      origins[item.id] = "addon";
      continue;
    }
    if (item.legacy === true) {
      grants[item.id] = true;
      origins[item.id] = "included";
      continue;
    }
    grants[item.id] = false;
    origins[item.id] = "closed";
  }
  return { grants, origins, manual, gifted, suspended, subscription };
}

function grantsFrom(seya) {
  return resolveAccess(asRecord(asRecord(seya).modules)).grants;
}

function moduleAllowed(seya, id) {
  const item = MODULES.find((entry) => entry.id === id);
  if (!item || item.comingSoon) {
    return false;
  }
  const grants = grantsFrom(seya);
  if (item.requires && grants[item.requires] !== true) {
    return false;
  }
  return grants[id] === true;
}

function cleanPrices(raw) {
  const source = asRecord(raw);
  const prices = {};
  for (const key of PRICE_KEYS) {
    const number = Number(source[key]);
    if (Number.isFinite(number) && number >= 0 && number <= 999) {
      prices[key] = Math.round(number * 100) / 100;
    }
  }
  return prices;
}

function cleanGifted(raw) {
  const source = asRecord(raw);
  const gifted = {};
  for (const option of OPTIONS) {
    if (source[option.id] === true) {
      gifted[option.id] = true;
    }
  }
  if (source.confirmation === true) {
    gifted.confirmation = true;
  }
  return gifted;
}

function normalizeModules(raw) {
  const source = asRecord(raw);
  const access = resolveAccess(source);
  const formula = FORMULA_IDS.includes(source.formula) ? source.formula : null;
  return {
    grants: access.grants,
    origins: access.origins,
    manual: access.manual,
    planId: String(source.planId || "").trim().slice(0, 40) || null,
    formula,
    gifted: access.gifted,
    suspended: access.suspended,
    prices: cleanPrices(source.prices),
    addons: (Array.isArray(source.addons) ? source.addons : [])
      .map((item) => String(item || "").trim())
      .filter((item) => OPTIONS.some((option) => option.id === item))
      .slice(0, 8),
    subscription: access.subscription,
  };
}

function keepSwitch(granted, currentValue, incomingValue) {
  if (granted || incomingValue !== true || currentValue === true) {
    return incomingValue === true;
  }
  return false;
}

function missionNeeds(mission) {
  if (mission === "book" || mission === "welcome_relance_book") {
    return ["booking"];
  }
  if (mission === "welcome_relance") {
    return ["welcome", "relance"];
  }
  if (mission === "qualify_callback") {
    return ["qualify"];
  }
  return [];
}

function lockCenterSettings(current, incoming) {
  const base = asRecord(current);
  const next = { ...asRecord(incoming) };
  const grants = grantsFrom(base);
  next.modules = normalizeModules(base.modules);
  next.autoMessageOnNewLead = keepSwitch(grants.welcome, base.autoMessageOnNewLead === true, next.autoMessageOnNewLead === true);
  next.relanceEnabled = keepSwitch(grants.relance, base.relanceEnabled === true, next.relanceEnabled === true);
  next.bookAppointment = keepSwitch(grants.booking, base.bookAppointment === true, next.bookAppointment === true);
  const mission = String(next.seyaMission || "");
  const storedMission = String(base.seyaMission || "");
  if (mission && mission !== storedMission && missionNeeds(mission).some((id) => !grants[id])) {
    next.seyaMission = storedMission;
  }
  const recovery = { ...asRecord(next.recovery) };
  const storedRecovery = asRecord(base.recovery);
  recovery.cancelEnabled = keepSwitch(grants.recovery_cancel, storedRecovery.cancelEnabled === true, recovery.cancelEnabled === true);
  recovery.noShowEnabled = keepSwitch(grants.recovery_noshow, storedRecovery.noShowEnabled === true, recovery.noShowEnabled === true);
  next.recovery = recovery;
  const negotiation = { ...asRecord(next.negotiation) };
  const storedNegotiation = asRecord(base.negotiation);
  negotiation.enabled = keepSwitch(grants.quotes, storedNegotiation.enabled === true, negotiation.enabled === true);
  negotiation.commercialEnabled = keepSwitch(
    grants.negotiation && grants.quotes,
    storedNegotiation.commercialEnabled === true,
    negotiation.commercialEnabled === true && negotiation.enabled === true,
  );
  next.negotiation = negotiation;
  const confirmation = { ...asRecord(next.confirmation) };
  const storedConfirmation = asRecord(base.confirmation);
  confirmation.enabled = keepSwitch(
    grants.confirmation,
    storedConfirmation.enabled === true,
    confirmation.enabled === true,
  );
  next.confirmation = confirmation;
  delete next.reactivation;
  return next;
}

function listedIds(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function clearHold(manual, suspended, id) {
  delete suspended[id];
  if (manual[id] === false) delete manual[id];
}

function applyGrantPatch(seya, patch) {
  const current = normalizeModules(asRecord(seya).modules);
  const manual = { ...current.manual };
  const suspended = { ...asRecord(current.suspended) };
  const incoming = asRecord(patch && patch.grants);
  for (const item of MODULES) {
    if (item.comingSoon) continue;
    if (incoming[item.id] === true) {
      manual[item.id] = true;
      delete suspended[item.id];
    } else if (incoming[item.id] === false) {
      manual[item.id] = false;
    }
  }
  for (const item of MODULES) {
    if (item.comingSoon) continue;
    if (listedIds(patch && patch.authorize)[item.id] === true) {
      manual[item.id] = true;
      clearHold(manual, suspended, item.id);
      manual[item.id] = true;
    }
    if (listedIds(patch && patch.suspend)[item.id] === true) {
      suspended[item.id] = true;
    }
    if (listedIds(patch && patch.reactivate)[item.id] === true) {
      clearHold(manual, suspended, item.id);
    }
    if (listedIds(patch && patch.revoke)[item.id] === true) {
      if (manual[item.id] === true) delete manual[item.id];
      clearHold(manual, suspended, item.id);
    }
  }
  const requestedPlan = patch && Object.prototype.hasOwnProperty.call(patch, "planId")
    ? String(patch.planId || "").trim().slice(0, 40) || null
    : current.planId;
  const requestedAddons = patch && Array.isArray(patch.addons) ? patch.addons : current.addons;
  const formula = patch && Object.prototype.hasOwnProperty.call(patch, "formula")
    ? (FORMULA_IDS.includes(patch.formula) ? patch.formula : null)
    : current.formula;
  const gifted = patch && patch.gifted ? { ...current.gifted, ...cleanGifted(patch.gifted) } : { ...current.gifted };
  if (patch && patch.gifted) {
    for (const option of OPTIONS) {
      if (patch.gifted[option.id] === false) delete gifted[option.id];
      if (patch.gifted[option.id] === true) clearHold(manual, suspended, option.id);
    }
    if (patch.gifted.confirmation === false) delete gifted.confirmation;
    if (patch.gifted.confirmation === true) clearHold(manual, suspended, "confirmation");
  }
  if (patch && patch.revoke) {
    for (const option of OPTIONS) {
      if (patch.revoke[option.id] === true) delete gifted[option.id];
    }
    if (patch.revoke.confirmation === true) delete gifted.confirmation;
  }
  let prices = current.prices;
  if (patch && patch.prices) {
    const merged = { ...current.prices };
    for (const [key, value] of Object.entries(asRecord(patch.prices))) {
      if (!PRICE_KEYS.includes(key)) continue;
      if (value == null || value === "") delete merged[key];
      else merged[key] = value;
    }
    prices = cleanPrices(merged);
  }
  return normalizeModules({
    manual,
    suspended,
    planId: requestedPlan,
    formula,
    gifted,
    prices,
    addons: requestedAddons,
    subscription: current.subscription,
  });
}

module.exports = {
  MODULES,
  applyGrantPatch,
  grantsFrom,
  lockCenterSettings,
  moduleAllowed,
  normalizeModules,
  resolveAccess,
};
