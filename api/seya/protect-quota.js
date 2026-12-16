/**
 * Règle JS appliquée aux écritures Seya : un centre Bloqué
 * (conversationLimit 0) ne redevient pas Illimité, et Seya reste coupée.
 * Pas de client Postgres ici : ce fichier est aussi importé par le tableau de bord.
 */

function quotaRecord(settings) {
  const quota = settings && typeof settings === "object" ? settings.seyaQuota : null;
  return quota && typeof quota === "object" && !Array.isArray(quota) ? quota : null;
}

function limitText(settings) {
  const quota = quotaRecord(settings);
  if (!quota || !Object.prototype.hasOwnProperty.call(quota, "conversationLimit")) {
    return "";
  }
  const value = quota.conversationLimit;
  if (value == null || value === "") {
    return "";
  }
  return String(value);
}

function applySeyaBlockProtection(stored, next) {
  const previous =
    stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  const draft =
    next && typeof next === "object" && !Array.isArray(next) ? { ...next } : {};
  const oldLimit = limitText(previous);
  const newLimit = limitText(draft);

  const incomingQuota = quotaRecord(draft);
  const explicitUnlimited = incomingQuota?.explicitUnlimited === true;
  const explicitBlock = incomingQuota?.explicitBlock === true;
  // Une valeur vide, nulle ou plus récente ne devient pas Illimité toute seule.
  if (oldLimit && !newLimit && !explicitUnlimited && quotaRecord(previous)) {
    draft.seyaQuota = previous.seyaQuota;
  }
  // Un zéro n'est un blocage que s'il est demandé explicitement.
  if (newLimit === "0" && oldLimit !== "0" && !explicitBlock && quotaRecord(previous)) {
    draft.seyaQuota = previous.seyaQuota;
  }

  if (limitText(draft) === "0") {
    const seya =
      draft.seya && typeof draft.seya === "object" && !Array.isArray(draft.seya)
        ? { ...draft.seya }
        : {};
    if (seya.whatsappAgentEnabled !== false) {
      seya.whatsappAgentEnabled = false;
      draft.seya = seya;
    }
  }

  return draft;
}

module.exports = {
  applySeyaBlockProtection,
};
