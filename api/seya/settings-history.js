const HISTORY_LIMIT = 8;

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function ficheSnapshot(seya) {
  const copy = { ...asRecord(seya) };
  delete copy.conversations;
  return copy;
}

function sortValue(value) {
  if (Array.isArray(value)) {
    return value.map(sortValue);
  }
  if (value && typeof value === "object") {
    return Object.keys(value)
      .sort()
      .reduce((acc, key) => {
        acc[key] = sortValue(value[key]);
        return acc;
      }, {});
  }
  return value;
}

function stable(value) {
  return JSON.stringify(sortValue(value ?? null));
}

function existingHistory(settings) {
  return (Array.isArray(settings.seyaHistory) ? settings.seyaHistory : []).filter(
    (item) => item && typeof item === "object" && asRecord(item.seya) && item.at,
  );
}

/**
 * À appeler dans la même écriture que le changement, jamais par un cron.
 * N'ajoute une entrée que si la fiche Seya change vraiment, et conserve
 * l'historique déjà présent quand l'écriture concerne un autre bloc.
 */
function rememberSeyaChange(currentSettings, nextSettings, at = new Date().toISOString()) {
  const current = asRecord(currentSettings);
  const next = { ...asRecord(nextSettings) };
  const history = existingHistory(current);
  const before = ficheSnapshot(current.seya);
  const after = ficheSnapshot(next.seya);
  const changed = stable(before) !== stable(after);
  if (!changed || Object.keys(before).length === 0) {
    if (history.length > 0 && !Array.isArray(next.seyaHistory)) {
      next.seyaHistory = history;
    }
    return next;
  }
  next.seyaHistory = [{ at, seya: before }, ...history].slice(0, HISTORY_LIMIT);
  return next;
}

module.exports = {
  HISTORY_LIMIT,
  ficheSnapshot,
  rememberSeyaChange,
};
