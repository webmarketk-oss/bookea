function emptyMemory() {
  return {
    cares: [],
    zones: [],
    constraints: {
      excludedWeekdays: [],
      preferredWeekdays: [],
      dayPart: "",
      afterHour: null,
      beforeHour: null,
      dates: [],
    },
    objections: [],
    hesitations: [],
    motivations: [],
    questionsAsked: [],
    factsTold: [],
    offers: [],
    stage: "",
    appointments: [],
    deposits: [],
    promises: [],
    profile: { firstName: "" },
    stopped: false,
  };
}

function unique(list) {
  const seen = new Set();
  const next = [];
  for (const item of list || []) {
    const value = String(item || "").trim();
    if (!value) {
      continue;
    }
    const key = value.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    next.push(value);
  }
  return next;
}

function applyMemoryPatch(memory, patch = {}) {
  const current = { ...emptyMemory(), ...(memory || {}) };
  const incoming = patch && typeof patch === "object" ? patch : {};
  const constraints = {
    ...current.constraints,
    ...(incoming.constraints || {}),
  };
  constraints.excludedWeekdays = unique([
    ...(current.constraints?.excludedWeekdays || []),
    ...(incoming.constraints?.excludedWeekdays || []),
  ].map(String));
  constraints.preferredWeekdays = unique([
    ...(current.constraints?.preferredWeekdays || []),
    ...(incoming.constraints?.preferredWeekdays || []),
  ].map(String));
  constraints.dates = unique([
    ...(current.constraints?.dates || []),
    ...(incoming.constraints?.dates || []),
  ]);
  if (incoming.constraints?.dayPart) {
    constraints.dayPart = String(incoming.constraints.dayPart);
  }
  if (incoming.constraints?.afterHour != null && incoming.constraints.afterHour !== "") {
    constraints.afterHour = Number(incoming.constraints.afterHour);
  }
  if (incoming.constraints?.beforeHour != null && incoming.constraints.beforeHour !== "") {
    constraints.beforeHour = Number(incoming.constraints.beforeHour);
  }
  const firstName = String(incoming.profile?.firstName || current.profile?.firstName || "").trim();
  return {
    ...current,
    profile: { firstName },
    cares: incoming.cares?.length ? unique(incoming.cares) : unique(current.cares || []),
    zones: unique([...(current.zones || []), ...(incoming.zones || [])]),
    constraints,
    objections: unique([...(current.objections || []), ...(incoming.objections || [])]),
    hesitations: unique([...(current.hesitations || []), ...(incoming.hesitations || [])]),
    motivations: unique([...(current.motivations || []), ...(incoming.motivations || [])]),
    questionsAsked: unique([...(current.questionsAsked || []), ...(incoming.questionsAsked || [])]),
    factsTold: unique([...(current.factsTold || []), ...(incoming.factsTold || [])]),
    offers: unique([...(current.offers || []), ...(incoming.offers || [])]),
    stage: incoming.stage ? String(incoming.stage) : current.stage,
    appointments: incoming.appointments || current.appointments,
    deposits: incoming.deposits || current.deposits,
    promises: unique([...(current.promises || []), ...(incoming.promises || [])]),
    stopped: incoming.stopped === true ? true : current.stopped,
  };
}

function knownSummary(memory) {
  const current = applyMemoryPatch(memory, {});
  const parts = [];
  if (current.stopped) {
    parts.push("La personne a demandé l'arrêt des messages.");
  }
  if (current.profile?.firstName) {
    parts.push(`Prénom : ${current.profile.firstName}.`);
  }
  if (current.cares.length) {
    parts.push(`Soins : ${current.cares.join(", ")}.`);
  }
  if (current.zones.length) {
    parts.push(`Zones : ${current.zones.join(", ")}.`);
  }
  if (current.objections.length) {
    parts.push(`Objections : ${current.objections.join(", ")}.`);
  }
  if (current.hesitations.length) {
    parts.push(`Hésitations : ${current.hesitations.join(", ")}.`);
  }
  if (current.motivations.length) {
    parts.push(`Motivations : ${current.motivations.join(", ")}.`);
  }
  if (current.factsTold.length) {
    parts.push(`Déjà dit : ${current.factsTold.join(" · ")}.`);
  }
  if (current.questionsAsked.length) {
    parts.push(`Questions déjà posées : ${current.questionsAsked.join(" · ")}.`);
  }
  if (current.promises.length) {
    parts.push(`Engagements : ${current.promises.join(" · ")}.`);
  }
  if (current.appointments.length) {
    parts.push("Un rendez-vous est déjà noté.");
  }
  const constraints = current.constraints || {};
  if (constraints.preferredWeekdays?.length || constraints.dayPart || constraints.afterHour != null) {
    parts.push(
      `Contraintes horaires : jours ${constraints.preferredWeekdays.join(", ") || "libres"}, moment ${constraints.dayPart || "libre"}, après ${constraints.afterHour ?? "libre"} h.`,
    );
  }
  return parts.join(" ");
}

module.exports = {
  applyMemoryPatch,
  emptyMemory,
  knownSummary,
};
