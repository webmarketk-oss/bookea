function foldCenterName(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

// Le plafond Admin et l’interrupteur du centre décident.
// Cette liste n’empêche plus un centre d’utiliser Seya.
function isSeyaLiveCenter(name) {
  const value = foldCenterName(name);
  return Boolean(value.trim());
}

module.exports = {
  isSeyaLiveCenter,
};
