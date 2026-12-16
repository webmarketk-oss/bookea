/**
 * Options Seya, centre par centre.
 * Une clé absente laisse les fonctions déjà en service (accueil, qualification,
 * rendez-vous, relances). Les options nouvelles restent fermées.
 * Un refus explicite suspend l'automatisation et conserve les textes du centre.
 * La formule attribuée ne donne aucun droit : les autorisations sont à part.
 */
const { OPTIONS, LOYALTY } = require("./catalog");

const MODULES = [
  { id: "welcome", label: "Accueil WhatsApp", legacy: true, comingSoon: false },
  { id: "qualify", label: "Qualification", legacy: true, comingSoon: false },
  { id: "booking", label: "Prise de rendez-vous", legacy: true, comingSoon: false },
  { id: "relance", label: "Relances classiques", legacy: true, comingSoon: false },
  ...OPTIONS.map((item) => ({ id: item.id, label: item.label, legacy: false, comingSoon: false, requires: item.requires || "" })),
  { id: LOYALTY.id, label: LOYALTY.label, legacy: false, comingSoon: true },
];

const PRICE_KEYS = ["performance", "business", ...OPTIONS.map((item) => item.id)];
const FORMULA_IDS = ["essential", "performance", "business", "custom"];

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function grantsFrom(seya) {
  const modules = asRecord(asRecord(seya).modules);
  const stored = asRecord(modules.grants);
  const grants = {};
  for (const item of MODULES) {
    if (item.comingSoon) {
      grants[item.id] = false;
      continue;
    }
    if (typeof stored[item.id] === "boolean") {
      grants[item.id] = stored[item.id];
    } else {
      grants[item.id] = item.legacy === true;
    }
  }
  return grants;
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
  return gifted;
}

function normalizeModules(raw) {
  const source = asRecord(raw);
  const formula = FORMULA_IDS.includes(source.formula) ? source.formula : null;
  return {
    grants: grantsFrom({ modules: source }),
    planId: String(source.planId || "").trim().slice(0, 40) || null,
    formula,
    gifted: cleanGifted(source.gifted),
    prices: cleanPrices(source.prices),
    addons: (Array.isArray(source.addons) ? source.addons : [])
      .map((item) => String(item || "").trim())
      .filter((item) => OPTIONS.some((option) => option.id === item))
      .slice(0, 8),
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
  delete next.reactivation;
  return next;
}

function applyGrantPatch(seya, patch) {
  const current = normalizeModules(asRecord(seya).modules);
  const grants = { ...current.grants };
  const incoming = asRecord(patch && patch.grants);
  for (const item of MODULES) {
    if (typeof incoming[item.id] === "boolean") {
      grants[item.id] = incoming[item.id];
    }
  }
  const requestedPlan = patch && Object.prototype.hasOwnProperty.call(patch, "planId")
    ? String(patch.planId || "").trim().slice(0, 40) || null
    : current.planId;
  const requestedAddons = patch && Array.isArray(patch.addons) ? patch.addons : current.addons;
  const formula = patch && Object.prototype.hasOwnProperty.call(patch, "formula")
    ? (FORMULA_IDS.includes(patch.formula) ? patch.formula : null)
    : current.formula;
  const gifted = patch && patch.gifted ? { ...current.gifted, ...cleanGifted(patch.gifted) } : current.gifted;
  if (patch && patch.gifted) {
    for (const option of OPTIONS) {
      if (patch.gifted[option.id] === false) {
        delete gifted[option.id];
      }
    }
  }
  const prices = patch && patch.prices ? cleanPrices({ ...current.prices, ...asRecord(patch.prices) }) : current.prices;
  delete grants.loyalty;
  return {
    grants,
    planId: requestedPlan,
    formula,
    gifted,
    prices,
    addons: normalizeModules({ addons: requestedAddons }).addons,
  };
}

module.exports = {
  MODULES,
  applyGrantPatch,
  grantsFrom,
  lockCenterSettings,
  moduleAllowed,
  normalizeModules,
};
