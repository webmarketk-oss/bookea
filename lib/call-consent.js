/** « oui » ou « non » lu dans le commentaire SaveMyLeads / Systeme.io. */
function callConsentFromText(value) {
  const match = String(value || "").match(
    /Consentement téléphone\s*:\s*(oui|non)\b/i,
  );
  if (!match) {
    return "";
  }
  return match[1].toLowerCase();
}

function callConsentFromNotes(parts) {
  const list = Array.isArray(parts) ? parts : [];
  for (const part of list) {
    if (part && typeof part === "object" && part.event_type === "call_consent") {
      const marked = callConsentFromText(
        `Consentement téléphone : ${part.to_value || ""}`,
      );
      if (marked) {
        return marked;
      }
    }
  }
  for (const part of list) {
    const text =
      part && typeof part === "object" ? part.note || part.text || "" : part;
    const found = callConsentFromText(text);
    if (found) {
      return found;
    }
  }
  return "";
}

module.exports = {
  callConsentFromText,
  callConsentFromNotes,
};
