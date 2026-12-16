const labs = new Map();

function labKey(centerId, prospectKey) {
  return `${String(centerId || "")}::${String(prospectKey || "")}`;
}

function readLabMemory(centerId, prospectKey) {
  if (!centerId || !prospectKey) {
    return null;
  }
  return labs.get(labKey(centerId, prospectKey)) || null;
}

function writeLabMemory(centerId, prospectKey, memory) {
  if (!centerId || !prospectKey) {
    return null;
  }
  labs.set(labKey(centerId, prospectKey), memory || null);
  return memory || null;
}

function clearLabMemory() {
  labs.clear();
}

module.exports = {
  clearLabMemory,
  readLabMemory,
  writeLabMemory,
};
