/**
 * Interrupteurs d'économie, un par axe, un par centre.
 * Absent ou false = l'ancien chemin, sans lecture supplémentaire.
 * Au-delà du palier actif, aucun centre ne bascule, y compris ceux déjà
 * allumés : on ne généralise pas par accident.
 * Paliers prévus : 2, puis 5, puis 10, puis 20, puis tous.
 * Le palier actif reste 2 jusqu'à la validation du matin.
 * Passer au suivant : changer ACTIVE_EGRESS_TIER, puis publier.
 * Revenir en arrière : retirer settings.seya.egress sur le centre.
 * Le cron suivant reprend l'ancien parcours, sans redéploiement.
 */
const EGRESS_TIERS = [2, 5, 10, 20];
const ACTIVE_EGRESS_TIER = 2;

function egressCeiling(tier = ACTIVE_EGRESS_TIER) {
  if (tier === "all") {
    return Number.POSITIVE_INFINITY;
  }
  const value = Number(tier);
  return EGRESS_TIERS.includes(value) ? value : EGRESS_TIERS[0];
}

const MAX_PILOT_CENTERS = egressCeiling();

const AXES = ["dueQueue", "singleThread", "inboxList", "crmPage", "sqlStats"];

function emptyFlags() {
  return {
    dueQueue: false,
    singleThread: false,
    inboxList: false,
    crmPage: false,
    sqlStats: false,
  };
}

function flagsFromSettings(settings) {
  const flags = emptyFlags();
  const raw = settings && settings.seya && settings.seya.egress;
  if (!raw || typeof raw !== "object") {
    return flags;
  }
  for (const axis of AXES) {
    flags[axis] = raw[axis] === true;
  }
  return flags;
}

function pilotIdsForAxis(centers, axis, tier = ACTIVE_EGRESS_TIER) {
  if (!AXES.includes(axis)) {
    return { ids: [], refused: false, requested: 0 };
  }
  const ids = [];
  for (const center of centers || []) {
    if (!center?.id) {
      continue;
    }
    if (flagsFromSettings(center.settings)[axis] === true) {
      ids.push(String(center.id));
    }
  }
  const ceiling = egressCeiling(tier);
  if (ids.length > ceiling) {
    return { ids: [], refused: true, requested: ids.length };
  }
  return { ids, refused: false, requested: ids.length };
}

function centersOnLegacy(centers, pilotIds) {
  const skip = new Set((pilotIds || []).map((id) => String(id)));
  return (centers || []).filter((center) => center?.id && !skip.has(String(center.id)));
}

module.exports = {
  ACTIVE_EGRESS_TIER,
  AXES,
  EGRESS_TIERS,
  MAX_PILOT_CENTERS,
  centersOnLegacy,
  egressCeiling,
  emptyFlags,
  flagsFromSettings,
  pilotIdsForAxis,
};
