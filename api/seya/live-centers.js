function foldCenterName(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

// Aujourd’hui Seya ne parle que pour ces trois centres.
// Un autre nom, même avec l’agent coché ou un plafond illimité, reste coupé.
function isSeyaLiveCenter(name) {
  const value = foldCenterName(name);
  if (!value.includes("jfg")) {
    return false;
  }
  return (
    value.includes("gaillard") ||
    value.includes("sallanches") ||
    value.includes("clermont")
  );
}

module.exports = {
  isSeyaLiveCenter,
};
