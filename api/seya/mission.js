const SEYA_MISSIONS = [
  "book",
  "welcome_relance",
  "welcome_relance_book",
  "qualify_callback",
];

const DEFAULT_RELANCE_DAYS = [1, 5, 14];

function asRecord(value) {
  return value && typeof value === "object" ? value : {};
}

function resolveSeyaMission(value) {
  if (typeof value === "string") {
    return SEYA_MISSIONS.includes(value) ? value : "qualify_callback";
  }
  const record = asRecord(value);
  const raw = String(record.seyaMission || "").trim();
  if (SEYA_MISSIONS.includes(raw)) {
    return raw;
  }
  const book = record.bookAppointment;
  return book === true || book === "true" || book === 1 ? "book" : "qualify_callback";
}

function missionStepInstruction(value) {
  const mission = resolveSeyaMission(value);
  if (value && typeof value === "object" && !Array.isArray(value) && mission === "qualify_callback") {
    const { moduleAllowed } = require("./v2/modules");
    if (!moduleAllowed(value, "qualify")) {
      return "La qualification n'est pas incluse pour ce centre. Tu transmets à l'équipe sans questionnaire. La mission enregistrée reste en place.";
    }
  }
  const shared =
    "Quand le besoin est compris, tu expliques que le bilan permet d’évaluer ses besoins et de présenter les solutions adaptées, puis ";
  const tail =
    " Si elle a déjà donné un jour, une demi-journée ou une heure, tu n’y reviens pas. Pas de question sur la distance, le poids, l’alimentation ou ce qu’elle a déjà essayé, sauf consigne du centre.";
  if (mission === "qualify_callback") {
    return `${shared}tu proposes qu’un expert ou une experte du centre la rappelle, et si elle accepte tu ne redemandes pas son accord. Interdit de demander un créneau ou une disponibilité pour poser un rendez-vous.${tail}`;
  }
  if (mission === "book" || mission === "welcome_relance_book") {
    return `${shared}tu demandes ses disponibilités et tu cherches un créneau autorisé. Interdit de proposer qu’un expert ou une experte rappelle à la place du rendez-vous.${tail}`;
  }
  return `${shared}tu transmets à l’équipe. Interdit de proposer un créneau ou un rappel.${tail}`;
}

function promisesOperatorCallback(text) {
  return /op[eé]ratrice|expert(?:e|s)? du centre|vous rappeler|vous rappell/i.test(String(text || ""));
}

function asksForAppointmentSlot(text) {
  return /cr[eé]neau|rendez-vous|quel jour|quelle heure/i.test(String(text || ""));
}

/** Le texte saisi par le centre n'est envoyé que s'il respecte la mission enregistrée. */
function relanceTextFitsMission(value, text) {
  const mission = resolveSeyaMission(value);
  const body = String(text || "").trim();
  if (!body) {
    return false;
  }
  const callback = promisesOperatorCallback(body);
  const slot = asksForAppointmentSlot(body);
  if (mission === "qualify_callback") {
    return !slot;
  }
  if (mission === "welcome_relance") {
    return !callback && !slot;
  }
  if (mission === "book" || mission === "welcome_relance_book") {
    return !callback;
  }
  return true;
}

function canBookSeya(value) {
  const mission = resolveSeyaMission(value);
  if (mission !== "book" && mission !== "welcome_relance_book") {
    return false;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const { moduleAllowed } = require("./v2/modules");
    if (!moduleAllowed(value, "booking")) {
      return false;
    }
  }
  return true;
}

function isWelcomeRelanceOnly(value) {
  return resolveSeyaMission(value) === "welcome_relance";
}

function isQualifyCallback(value) {
  return resolveSeyaMission(value) === "qualify_callback";
}

function hasExplicitMission(value) {
  if (typeof value === "string") {
    return SEYA_MISSIONS.includes(value);
  }
  return SEYA_MISSIONS.includes(String(asRecord(value).seyaMission || "").trim());
}

function missionForcesWelcome(value) {
  if (!hasExplicitMission(value)) {
    return false;
  }
  const mission = resolveSeyaMission(value);
  return (
    mission === "welcome_relance" ||
    mission === "welcome_relance_book" ||
    mission === "qualify_callback"
  );
}

function missionForcesRelance(value) {
  if (!hasExplicitMission(value)) {
    return false;
  }
  const mission = resolveSeyaMission(value);
  return mission === "welcome_relance" || mission === "welcome_relance_book";
}

function clampRelanceDay(value, fallback) {
  const day = Math.floor(Number(value));
  if (!Number.isFinite(day) || day < 1) {
    return fallback;
  }
  return Math.min(365, day);
}

function normalizeSeyaRelances(value) {
  const record = asRecord(value);
  const incoming = Array.isArray(record.relances) ? record.relances : null;
  const legacy = Array.isArray(record.relanceDays)
    ? record.relanceDays.map(Number).filter((item) => item > 0)
    : [];
  return [0, 1, 2].map((index) => {
    const fallback = DEFAULT_RELANCE_DAYS[index];
    const row = incoming?.[index] && typeof incoming[index] === "object"
      ? incoming[index]
      : {};
    const fromLegacy = legacy[index];
    return {
      afterDays: clampRelanceDay(
        row.afterDays != null ? row.afterDays : fromLegacy,
        fallback,
      ),
      message: String(row.message || "").trim(),
    };
  });
}

function applySeyaMissionFlags(value) {
  const record = asRecord(value);
  const mission = resolveSeyaMission(record);
  const relances = normalizeSeyaRelances(record);
  const book = canBookSeya(mission);
  const welcomeOnly = mission === "welcome_relance";
  return {
    seyaMission: mission,
    qualifyOnSignup: !welcomeOnly,
    askForAppointment: !welcomeOnly,
    bookAppointment: book,
    autoMessageOnNewLead: missionForcesWelcome(mission)
      ? true
      : record.autoMessageOnNewLead !== false,
    relanceEnabled: missionForcesRelance(mission)
      ? true
      : record.relanceEnabled !== false,
    relances,
    relanceDays: relances.map((item) => item.afterDays),
  };
}

function formatCallbackWhen(date, time) {
  const iso = String(date || "").slice(0, 10);
  const parsed = new Date(`${iso}T12:00:00`);
  const weekdays = [
    "dimanche",
    "lundi",
    "mardi",
    "mercredi",
    "jeudi",
    "vendredi",
    "samedi",
  ];
  const clock = String(time || "")
    .slice(0, 5)
    .replace(":", "h");
  if (Number.isNaN(parsed.getTime())) {
    return clock ? `${iso || "ce jour"} à ${clock}` : iso || "ce jour";
  }
  const day = weekdays[parsed.getDay()];
  const dd = String(parsed.getDate()).padStart(2, "0");
  const mm = String(parsed.getMonth() + 1).padStart(2, "0");
  return `${day} ${dd}/${mm} à ${clock}`;
}

function operatorCallbackReply(slot) {
  const when = formatCallbackWhen(slot?.date, slot?.time);
  return `Parfait, c’est noté. Une opératrice vous rappellera ${when}.`;
}

function welcomeRelanceHandoffReply() {
  return "Je transmets votre demande à l’équipe. Une conseillère reprendra avec vous.";
}

function fillRelanceTemplate(template, vars) {
  return String(template || "")
    .replace(/\{prenom\}|\[pr[ée]nom\]/gi, vars.prenom || "")
    .replace(/\{firstName\}/gi, vars.prenom || "")
    .replace(/\{centre\}|\[centre\]/gi, vars.centre || "")
    .replace(/\{center\}/gi, vars.centre || "")
    .replace(/\{offre\}|\[offre\]/gi, vars.offre || "")
    .replace(/\{offer\}/gi, vars.offre || "")
    .replace(/Bonjour\s+,/g, "Bonjour,")
    .replace(/  +/g, " ")
    .trim();
}

function seyaMissionPrompt(value) {
  const mission = resolveSeyaMission(value);
  if (mission === "welcome_relance") {
    return [
      "Mission de CE centre : message d’accueil puis relances seulement.",
      "Interdit de proposer un créneau, de poser un rendez-vous, de demander un jour pour venir, de qualifier vers un RDV.",
      "Si elle veut un rendez-vous, tu transmets à l’équipe. Tu ne dis jamais qu’une opératrice rappellera à une heure précise.",
    ].join(" ");
  }
  if (mission === "qualify_callback") {
    return [
      "Mission de CE centre : accueil + qualification, puis rappel par un expert ou une experte du centre.",
      "Tu identifies le besoin (zone ou objectif), tu expliques que le bilan permet d’évaluer ses besoins et de présenter les solutions adaptées, puis tu proposes qu’un expert ou une experte du centre la rappelle.",
      "Si elle accepte, tu ne redemandes pas son accord : la demande est transmise avec son besoin et ses préférences éventuelles.",
      "Si elle demande un rendez-vous, l’équipe l’organise : tu proposes le rappel, sans créneau.",
      "Interdit de bloquer un créneau, d’inventer un horaire, de promettre un rappel à une heure précise ou de proposer des disponibilités agenda.",
    ].join(" ");
  }
  if (mission === "welcome_relance_book") {
    return "Mission de CE centre : accueil, relances, et prise de rendez-vous. Tu peux proposer et confirmer un créneau autorisé. Tu ne promets jamais qu'une opératrice rappellera, et tu ne recopies pas un texte de relance qui le promet.";
  }
  return "Mission de CE centre : prise de rendez-vous. Tu peux proposer et confirmer un créneau autorisé. Tu ne promets jamais qu'une opératrice rappellera.";
}

module.exports = {
  DEFAULT_RELANCE_DAYS,
  SEYA_MISSIONS,
  applySeyaMissionFlags,
  canBookSeya,
  fillRelanceTemplate,
  formatCallbackWhen,
  isQualifyCallback,
  isWelcomeRelanceOnly,
  missionForcesRelance,
  missionForcesWelcome,
  missionStepInstruction,
  normalizeSeyaRelances,
  operatorCallbackReply,
  relanceTextFitsMission,
  resolveSeyaMission,
  seyaMissionPrompt,
  welcomeRelanceHandoffReply,
};
