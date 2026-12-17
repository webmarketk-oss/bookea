const MISSIONS = [
  "book",
  "welcome_relance",
  "welcome_relance_book",
  "qualify_callback",
];

const UNREAD_GAP = {
  code: "unread",
  message:
    "Les réglages enregistrés n’ont pas pu être lus. Rien n’a été modifié. Réessayez avant d’enregistrer.",
};

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/** Écarts entre la fiche réellement enregistrée et ce dont Seya a besoin. */
function seyaFicheGaps(value) {
  const record = asRecord(value);
  const gaps = [];
  const mission = String(record.seyaMission || "").trim();
  if (!MISSIONS.includes(mission)) {
    gaps.push({
      code: "mission",
      message:
        record.whatsappAgentEnabled === false
          ? "Aucune mission n’est enregistrée. Seya n’envoie rien tant que vous ne choisissez pas une mission."
          : "Aucune mission n’est enregistrée pour ce centre. Seya reste sur le rappel expert jusqu’à ce qu’une mission soit choisie et enregistrée.",
    });
  }
  if (record.whatsappAgentEnabled === false) {
    return gaps;
  }
  const maps = Array.isArray(record.offerMaps) ? record.offerMaps : [];
  const named = maps.filter((item) => String(item?.match || item?.label || "").trim());
  const missingTemplate = named.some((item) => !String(item?.template || "").trim());
  if (missingTemplate) {
    gaps.push({
      code: "template",
      message:
        "Une offre de ce centre n’a pas de modèle WhatsApp. Renseignez le modèle de CE centre : le modèle d’un autre centre ne sera pas utilisé.",
    });
  } else if (named.length === 0) {
    gaps.push({
      code: "template",
      message:
        "Aucun modèle WhatsApp n’est associé aux offres de ce centre. Enregistrez le nom du modèle de CE centre.",
    });
  }
  return gaps;
}

module.exports = {
  UNREAD_GAP,
  seyaFicheGaps,
};
