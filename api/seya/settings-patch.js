function normalizeTreatmentName(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function mergePricing(previous, incoming) {
  if (incoming === undefined) {
    return previous;
  }
  if (incoming === null) {
    return null;
  }
  const base =
    previous && typeof previous === "object" && !Array.isArray(previous)
      ? previous
      : {};
  const next =
    incoming && typeof incoming === "object" && !Array.isArray(incoming)
      ? incoming
      : {};
  const keys = new Set([...Object.keys(base), ...Object.keys(next)]);
  const merged = {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(next, key) && next[key] !== undefined) {
      merged[key] = next[key];
    } else {
      merged[key] = base[key];
    }
  }
  return merged;
}

function mergeTreatmentBriefLists(remote, incoming, removedNames) {
  const remoteList = Array.isArray(remote) ? remote : [];
  const incomingList = Array.isArray(incoming) ? incoming : [];
  const removed = new Set(
    (Array.isArray(removedNames) ? removedNames : [])
      .map((name) => normalizeTreatmentName(name))
      .filter(Boolean),
  );
  const remoteByName = new Map(
    remoteList
      .filter((item) => String(item?.name || "").trim())
      .map((item) => [normalizeTreatmentName(item.name), item]),
  );
  const seen = new Set();

  const merged = incomingList.filter((item) => !removed.has(normalizeTreatmentName(item?.name))).map((item) => {
    const name = String(item?.name || "").trim();
    const key = normalizeTreatmentName(name);
    if (key) {
      seen.add(key);
    }
    const previous = remoteByName.get(key);
    if (!previous) {
      return item;
    }
    return {
      ...previous,
      ...item,
      name: name || previous.name,
      title: item.title !== undefined ? item.title : previous.title,
      url: item.url !== undefined ? item.url : previous.url,
      brief: item.brief !== undefined ? item.brief : previous.brief,
      opening: item.opening !== undefined ? item.opening : previous.opening,
      price: item.price !== undefined ? item.price : previous.price,
      pricing: mergePricing(previous.pricing, item.pricing),
      durationMinutes:
        item.durationMinutes !== undefined
          ? item.durationMinutes
          : previous.durationMinutes,
      health: item.health !== undefined ? item.health : previous.health,
    };
  });

  // Conserver les prestations absentes du formulaire / de la requête.
  for (const previous of remoteList) {
    const key = normalizeTreatmentName(previous?.name);
    if (!key || seen.has(key) || removed.has(key)) {
      continue;
    }
    merged.push(previous);
  }

  return merged;
}

function profileFilled(value) {
  const profile = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return Object.values(profile).some((item) => String(item || "").trim());
}

const STICKY_SEYA_KEYS = [
  "seyaMission",
  "bookAppointment",
  "whatsappAgentEnabled",
  "autoMessageOnNewLead",
  "qualifyOnSignup",
  "askForAppointment",
  "handoffToHuman",
  "relanceEnabled",
  "relanceDays",
  "relances",
  "egress",
  "negotiation",
  "recovery",
  "confirmation",
  "modules",
  "priceDisclosure",
  "billingPolicy",
  "engine",
  "openai",
];

function keepFilledSeya(current, incoming) {
  const currentSeya =
    current && typeof current === "object" && !Array.isArray(current) ? { ...current } : {};
  const next =
    incoming && typeof incoming === "object" && !Array.isArray(incoming)
      ? { ...incoming }
      : {};
  delete currentSeya.conversations;
  delete next.conversations;
  for (const key of STICKY_SEYA_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(next, key) && currentSeya[key] != null) {
      next[key] = currentSeya[key];
    }
  }
  if (
    Array.isArray(currentSeya.treatmentBriefs) &&
    currentSeya.treatmentBriefs.length > 0 &&
    (!Array.isArray(next.treatmentBriefs) || next.treatmentBriefs.length === 0)
  ) {
    next.treatmentBriefs = currentSeya.treatmentBriefs;
  }
  if (
    Array.isArray(currentSeya.offerMaps) &&
    currentSeya.offerMaps.length > 0 &&
    (!Array.isArray(next.offerMaps) || next.offerMaps.length === 0)
  ) {
    next.offerMaps = currentSeya.offerMaps;
  }
  if (profileFilled(currentSeya.centerProfile) && !profileFilled(next.centerProfile)) {
    next.centerProfile = currentSeya.centerProfile;
  }
  if (String(currentSeya.brief || "").trim() && !String(next.brief || "").trim()) {
    next.brief = currentSeya.brief;
  }
  return next;
}

function displayedSeyaSettings(serverReadOk, remote) {
  if (serverReadOk !== true) {
    return {};
  }
  return remote && typeof remote === "object" && !Array.isArray(remote) ? remote : {};
}

function applySettingsPatch(base, settings, changedKeys, removedNames) {
  const keys =
    Array.isArray(changedKeys) && changedKeys.length > 0
      ? changedKeys
      : Object.keys(settings || {});
  const next = { ...base };
  for (const key of keys) {
    if (key === "treatmentBriefs") {
      next.treatmentBriefs = mergeTreatmentBriefLists(
        base.treatmentBriefs,
        settings.treatmentBriefs,
        removedNames,
      );
      continue;
    }
    if (key === "offerMaps") {
      const incoming = Array.isArray(settings.offerMaps) ? settings.offerMaps : [];
      const remote = Array.isArray(base.offerMaps) ? base.offerMaps : [];
      next.offerMaps = incoming.length > 0 ? incoming : remote;
      continue;
    }
    if (!(key in settings) || settings[key] === undefined) {
      continue;
    }
    if (
      key === "centerProfile" &&
      !profileFilled(settings.centerProfile) &&
      profileFilled(base.centerProfile)
    ) {
      continue;
    }
    if (
      key === "brief" &&
      !String(settings.brief || "").trim() &&
      String(base.brief || "").trim()
    ) {
      continue;
    }
    next[key] = settings[key];
  }
  return keepFilledSeya(base, next);
}

module.exports = {
  applySettingsPatch,
  displayedSeyaSettings,
  keepFilledSeya,
  mergePricing,
  mergeTreatmentBriefLists,
  normalizeTreatmentName,
  profileFilled,
};
