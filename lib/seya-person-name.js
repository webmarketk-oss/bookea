function normalizeName(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function isCenterResidueName(value) {
  const needle = normalizeName(value);
  if (!needle) {
    return true;
  }
  return /jfg|clermont|ferrand|clinique|bookea|webk|web\.k|facebook|meta|prospect|lead ads|centre|^nom$|^tel$|^mail$|^offre$/.test(
    needle,
  );
}

function separateCamelCase(value) {
  return String(value || "")
    .trim()
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2");
}

function isOfferResidueName(value) {
  const text = String(value || "").trim();
  if (!text) {
    return false;
  }
  const needle = normalizeName(text);
  if (
    /\b(offre|epilation|laser|forfait|seance|bilan|offert|hydrafacial|minceur|cryolipolyse|aisselle|definitive|definitif)\b/.test(
      needle,
    )
  ) {
    return true;
  }
  if (/\d/.test(text) && /\b(decembre|ecembre)\b/.test(needle)) {
    return true;
  }
  return /(?:^|\s)-\d{1,3}\b/.test(text) || /%|€/.test(text);
}

function looksLikeFullPersonName(value) {
  if (isCenterResidueName(value) || isOfferResidueName(value)) {
    return false;
  }
  const parts = separateCamelCase(value).split(/\s+/).filter(Boolean);
  return parts.length >= 2;
}

function splitPersonName(fullName) {
  const parts = separateCamelCase(fullName).split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return { firstName: "", lastName: "" };
  }
  if (parts.length === 1) {
    return { firstName: parts[0], lastName: "" };
  }
  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(" "),
  };
}

function sanitizePersonName(firstName, lastName) {
  const first = String(firstName || "").trim();
  const last = String(lastName || "").trim();
  return {
    firstName: isCenterResidueName(first) || isOfferResidueName(first) ? "" : first,
    lastName: isCenterResidueName(last) || isOfferResidueName(last) ? "" : last,
  };
}

function displayPersonName(firstName, lastName) {
  const cleaned = sanitizePersonName(firstName, lastName);
  return [cleaned.firstName, cleaned.lastName].filter(Boolean).join(" ");
}

function resolvePersonName(fields, pickExact) {
  const first = pickExact(fields, ["first_name", "prenom", "firstname"]);
  const last = pickExact(fields, ["last_name", "lastname"]);
  const nom = pickExact(fields, ["nom"]);
  const full = pickExact(fields, [
    "full_name",
    "fullname",
    "nom_complet",
    "prenom_nom",
  ]);

  const cleanedFirst = isCenterResidueName(first) || isOfferResidueName(first) ? "" : first;
  const cleanedLast = isCenterResidueName(last) || isOfferResidueName(last) ? "" : last;
  const cleanedNom = isCenterResidueName(nom) || isOfferResidueName(nom) ? "" : nom;
  const cleanedFull = isCenterResidueName(full) || isOfferResidueName(full) ? "" : full;

  if (cleanedFirst && cleanedLast) {
    return { firstName: cleanedFirst, lastName: cleanedLast };
  }
  if (cleanedFirst && cleanedNom && !looksLikeFullPersonName(cleanedNom)) {
    return { firstName: cleanedFirst, lastName: cleanedNom };
  }
  if (looksLikeFullPersonName(cleanedNom)) {
    return splitPersonName(cleanedNom);
  }
  if (cleanedFull) {
    const parts = splitPersonName(cleanedFull);
    return {
      firstName: cleanedFirst || parts.firstName,
      lastName:
        isCenterResidueName(parts.lastName) || isOfferResidueName(parts.lastName)
          ? ""
          : parts.lastName,
    };
  }
  return {
    firstName: cleanedFirst || cleanedNom || "",
    lastName: cleanedLast,
  };
}

module.exports = {
  displayPersonName,
  isCenterResidueName,
  resolvePersonName,
  sanitizePersonName,
  splitPersonName,
};
