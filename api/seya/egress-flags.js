/**
 * Ancien plafond par centre. Le cron des échéances, la boîte Seya et la page
 * prospects ne le consultent plus : le chemin court s'applique dès que l'index
 * répond, sinon l'ancien chemin. Les statistiques gardent l'interrupteur.
 * Les rappels du jour sont déjà dans le résumé. Le détail par praticienne
 * est une seconde fonction : tant qu'elle ne répond pas, la page relit les
 * fiches. L'interrupteur reste éteint tant que ce détail n'est pas validé.
 * Le palier reste à 2 pour les interrupteurs encore lus, comme
 * la réservation.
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
