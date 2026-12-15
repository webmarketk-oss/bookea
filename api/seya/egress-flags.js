/**
 * Interrupteurs d'économie, un par axe, un par centre.
 * Absent ou false = l'ancien chemin, sans lecture supplémentaire.
 * Plus de deux centres sur un même axe : aucun ne bascule, pour éviter
 * d'allumer le nouveau chemin sur tout le parc par erreur.
 * Revenir en arrière : retirer settings.seya.egress sur le centre.
 * Le cron suivant reprend l'ancien parcours, sans redéploiement.
 */
const MAX_PILOT_CENTERS = 2;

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

function pilotIdsForAxis(centers, axis) {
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
  if (ids.length > MAX_PILOT_CENTERS) {
    return { ids: [], refused: true, requested: ids.length };
  }
  return { ids, refused: false, requested: ids.length };
}

function centersOnLegacy(centers, pilotIds) {
  const skip = new Set((pilotIds || []).map((id) => String(id)));
  return (centers || []).filter((center) => center?.id && !skip.has(String(center.id)));
}

module.exports = {
  AXES,
  MAX_PILOT_CENTERS,
  centersOnLegacy,
  emptyFlags,
  flagsFromSettings,
  pilotIdsForAxis,
};
