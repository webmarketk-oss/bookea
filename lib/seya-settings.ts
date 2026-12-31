import { findOfferMap, naturalOfferPhrase, phraseConfiguredOffer, phraseFromCareTitle } from "@/api/seya/care-family";
import {
  COMMON_SEYA_GENERAL_BRIEF,
  resolveGeneralBrief,
} from "@/api/seya/general-brief";
import {
  isSameSeyaConversation,
  mergeSeyaConversationLists,
  persistableConversations,
} from "@/api/seya/conversation-key";

export { isSameSeyaConversation };
import {
  conversationsForCenter,
  filterOwnedConversations,
  loadOwnedPhones,
} from "@/api/seya/center-route";
import {
  applySeyaMissionFlags,
  normalizeSeyaRelances,
  resolveSeyaMission as resolveSeyaMissionFromRecord,
} from "@/api/seya/mission";
import {
  displayedMissionChoice,
  displayedSeyaSettings,
  ensureMissionChangedKey,
  mergeTreatmentBriefLists as mergeTreatmentBriefListsFromPatch,
  recordedMissionChoice,
} from "@/api/seya/settings-patch";

export { displayedMissionChoice, ensureMissionChangedKey, recordedMissionChoice };
import { normalizeAutomationServices } from "@/api/seya/v2/automation-services";
import { normalizeConfirmation } from "@/api/seya/v2/confirmation";
import { normalizeNegotiation } from "@/api/seya/v2/negotiation";
import { normalizePriceDisclosure } from "@/api/seya/v2/price-talk";
import { normalizeRecovery } from "@/api/seya/v2/recovery";
import { normalizeModules } from "@/api/seya/v2/modules";
import { mutateCenterSettings } from "@/api/seya/settings-write";
import { loadConversationList, withConversationSource } from "@/api/seya/conversation-source";
import { pickLoadedConversation } from "@/lib/seya-conversation-view";
import { ficheFromRow, SEYA_FICHE_SELECT } from "@/api/seya/fiche-select";
import { seyaFicheGaps, UNREAD_GAP } from "@/api/seya/fiche-gaps";
import {
  getActiveCenterContext,
  loadAccessibleCenters,
  readActiveCenterId,
  readStoredAccessibleCenters,
} from "@/lib/center-access";
import { sanitizePersonName } from "@/lib/seya-person-name";
import { createClient } from "@/lib/supabase";

export type SeyaMission =
  | "book"
  | "welcome_relance"
  | "welcome_relance_book"
  | "qualify_callback";

export type SeyaRelance = {
  afterDays: number;
  message: string;
  template?: string;
};

export const SEYA_MISSION_OPTIONS: Array<{
  id: SeyaMission;
  title: string;
  hint: string;
}> = [
  {
    id: "book",
    title: "Prise de rendez-vous",
    hint: "Seya mène le prospect et pose le rendez-vous dans l’agenda, comme aujourd’hui.",
  },
  {
    id: "welcome_relance",
    title: "Accueil + relances",
    hint: "Un message d’accueil, puis les 3 relances. Pas de qualification vers un rendez-vous, pas de créneau posé.",
  },
  {
    id: "welcome_relance_book",
    title: "Accueil + relances + prise de rendez-vous",
    hint: "Message d’accueil, relances, et Seya peut poser le rendez-vous dans l’agenda.",
  },
  {
    id: "qualify_callback",
    title: "Accueil + qualification + rappel expert",
    hint: "Seya identifie le besoin, présente le bilan puis propose qu’un expert ou une experte du centre rappelle la personne. Avec son accord, elle transmet la demande (besoin et préférences) à l’équipe, sans poser de RDV ni promettre d’heure de rappel.",
  },
];

export function resolveSeyaMission(
  value?: Partial<SeyaAgentSettings> | null,
): SeyaMission {
  return resolveSeyaMissionFromRecord(value) as SeyaMission;
}

export const SEYA_SETTINGS_UPDATED_EVENT = "bookea-seya-settings-updated";
export const SEYA_CONVERSATIONS_UPDATED_EVENT =
  "bookea-seya-conversations-updated";

export type SeyaHealthSheet = {
  validated: boolean;
  contraindications: string;
  precautions: string;
  professionalQuestions: string;
  transferTo: string;
};

export type SeyaPricePolicy = {
  bilan: string;
  discovery: string;
  session: string;
  package: string;
  sessionPolicy: "fixed" | "from" | "range" | "after_bilan" | "callback";
};

export type SeyaTreatmentBrief = {
  name: string;
  title?: string;
  url?: string;
  brief: string;
  opening?: string;
  price?: string;
  pricing?: SeyaPricePolicy;
  durationMinutes?: number;
  health?: SeyaHealthSheet;
};

export type SeyaOfferMap = {
  match: string;
  label: string;
  template?: string;
};

export type SeyaCenterProfile = {
  activity: string;
  extras: string;
  audience: string;
  problem: string;
  differentiation: string;
  promise: string;
  positioning: string;
  supportPhone: string;
  supportEmail: string;
};

export const emptySeyaCenterProfile: SeyaCenterProfile = {
  activity: "",
  extras: "",
  audience: "",
  problem: "",
  differentiation: "",
  promise: "",
  positioning: "",
  supportPhone: "",
  supportEmail: "",
};

export type SeyaRecovery = {
  cancelEnabled: boolean;
  noShowEnabled: boolean;
  maxCount: number;
  followups: SeyaRelance[];
  cancelFollowups: SeyaRelance[];
  noShowFollowups: SeyaRelance[];
  instructions: string;
  cancelInstructions: string;
  noShowInstructions: string;
  cancelTemplate: string;
  noShowTemplate: string;
  advantagesAllowed: boolean;
  maxDiscountPercent: number;
  freeSessions: number;
  perks: Array<{ id: string; label: string }>;
  stackAdvantages: boolean;
  depositRequired: boolean;
  depositCondition: string;
};

export type SeyaModuleOrigin =
  | "formula"
  | "gift"
  | "manual"
  | "suspended"
  | "included"
  | "closed"
  | "unavailable";

export type SeyaSubscription = {
  formula: "essential" | "performance" | "business" | "custom" | null;
  status: "active" | "cancelled" | null;
  paidAt: string | null;
  renewsAt: string | null;
  lastEvent: { type: string; at: string; formula: "essential" | "performance" | "business" | "custom" | null } | null;
};

export type SeyaModules = {
  grants: Record<string, boolean>;
  origins: Record<string, SeyaModuleOrigin>;
  manual: Record<string, boolean>;
  planId: string | null;
  formula: "essential" | "performance" | "business" | "custom" | null;
  gifted: Record<string, boolean>;
  prices: Record<string, number>;
  addons: string[];
  subscription: SeyaSubscription;
};

export type SeyaNegotiation = {
  enabled: boolean;
  commercialEnabled: boolean;
  followups: SeyaRelance[];
  maxDiscountPercent: number;
  freeSessions: number;
  perks: Array<{ id: string; label: string }>;
  stackAdvantages: boolean;
  instructions: string;
  firstSession: string;
  paymentOptions: string;
};

export type SeyaPriceDisclosure = {
  mode: "discovery_first" | "packages_on_request" | "all_relevant" | "center_instructions";
  instructions: string;
};

export type SeyaConfirmation = {
  enabled: boolean;
  delayPreset: "72h" | "48h" | "24h" | "custom";
  delayHours: number;
  secondReminder: boolean;
  allowedStart: string;
  allowedEnd: string;
  template: string;
  instructions: string;
  allowReschedule: boolean;
  allowCancel: boolean;
  cancelIfUnanswered: boolean;
  notifyCancelEmail: boolean;
  notifyMoveEmail: boolean;
};

export type SeyaAutomationServices = {
  confirmation: string[];
  recoveryCancel: string[];
  recoveryNoShow: string[];
};

export type SeyaAgentSettings = {
  whatsappAgentEnabled: boolean;
  autoMessageOnNewLead: boolean;
  seyaMission: SeyaMission;
  qualifyOnSignup: boolean;
  askForAppointment: boolean;
  bookAppointment: boolean;
  handoffToHuman: boolean;
  relanceEnabled: boolean;
  relanceDays: number[];
  relances: SeyaRelance[];
  brief: string;
  priceDisclosure: SeyaPriceDisclosure;
  centerProfile: SeyaCenterProfile;
  treatmentBriefs: SeyaTreatmentBrief[];
  offerMaps: SeyaOfferMap[];
  negotiation: SeyaNegotiation;
  recovery: SeyaRecovery;
  confirmation: SeyaConfirmation;
  automationServices: SeyaAutomationServices;
  modules: SeyaModules;
};

export type SeyaConversationStatus =
  | "À envoyer"
  | "En cours"
  | "Qualifié"
  | "RDV proposé"
  | "RDV pris"
  | "RDV confirmé"
  | "Chaud"
  | "À recontacter"
  | "Revue santé"
  | "Pas intéressé"
  | "Terminé";

export type { SeyaInboxTag } from "./seya-inbox-sort";
export {
  inboxTag,
  inboxTagLabel,
  isOngoingSeyaThread,
  sortSeyaInbox,
} from "./seya-inbox-sort";

export type SeyaAgentMessage = {
  id: string;
  author: "seya" | "lead" | "centre";
  text: string;
  at: string;
};

export type SeyaProposedSlot = {
  date: string;
  time: string;
  label: string;
};

export type SeyaQualification = {
  need: string;
  zone: string;
  delay: string;
  availability: string;
  distance?: string;
  tried?: string;
};

export type SeyaBookingState = {
  centerId: string | null;
  serviceIntent: string;
  requestedDate: string | null;
  requestedWeekday: number | null;
  rejectedDates: string[];
  rejectedWeekdays: number[];
  lastOfferedSlots: SeyaProposedSlot[];
  pendingQuestion: string | null;
  appointmentStatus: "none" | "proposed" | "confirmed";
  priceAskCount: number;
  lastPriceIntent?: string | null;
  unansweredPriceIntent?: string | null;
  lastLeadPriceText?: string;
};

export type SeyaHealthReview = {
  status: "none" | "awaiting_human_health_review" | "reviewed";
  kind: "general" | "personal" | "mixed" | null;
  note: string;
  transferTo: string;
  treatmentName: string;
  createdAt: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
};

export type SeyaHealthTask = {
  id: string;
  title: string;
  context: string;
  transferTo: string;
  status: "open" | "done";
  createdAt: string;
  kind?: string;
};

export type SeyaConversation = {
  id: string;
  leadId: string;
  firstName: string;
  lastName: string;
  phone: string;
  treatment: string;
  status: SeyaConversationStatus;
  qualification: SeyaQualification;
  proposedSlots: SeyaProposedSlot[];
  bookedSlot?: SeyaProposedSlot;
  campaign?: string;
  offerLabel?: string;
  centerId?: string;
  bookingState?: SeyaBookingState;
  healthReview?: SeyaHealthReview;
  healthTask?: SeyaHealthTask;
  messages: SeyaAgentMessage[];
  messageCount?: number;
  updatedAt: string;
  lastRelanceAt?: string | null;
  relanceCount?: number;
  sendError?: string | null;
  sentVia?: string | null;
  teamHandoff?: {
    status: "sent" | "failed";
    reason?: string;
    error?: string;
    attempts?: number;
    sentAt?: string;
    lastAttemptAt?: string;
  };
  crmStatus?: string;
  crmRecallDate?: string | null;
  crmSyncedAt?: string;
  confirmation?: {
    sent?: number;
    state?: string;
    confirmed?: boolean;
    rescheduled?: boolean;
  };
};

export const defaultTreatmentBriefs: SeyaTreatmentBrief[] = [
  {
    name: "Épilation définitive",
    durationMinutes: 45,
    price: "",
    brief:
      "Tu accueilles pour l’épilation, comme au standard. Prix seulement si on te le demande. Pacemaker, grossesse ou doute santé : tu transmets à l’équipe, tu ne poses pas de rendez-vous.",
    opening:
      "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Je peux regarder un créneau avec vous, si vous le souhaitez.",
  },
  {
    name: "Soin minceur",
    durationMinutes: 60,
    pricing: {
      bilan: "",
      discovery: "",
      session: "",
      package: "",
      sessionPolicy: "after_bilan",
    },
    price: "",
    brief:
      "Tu commences par la zone, comme tu le ferais au téléphone. Prix seulement si on te le demande. Si on te demande le tarif, tu le dis en une ou deux phrases, tu n’enchaînes pas avec des créneaux.",
    opening:
      "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Sur quelle zone souhaitez-vous que l’on regarde ?",
  },
  {
    name: "Soin visage",
    durationMinutes: 60,
    price: "",
    brief:
      "Tu t’intéresses à l’objectif pour la peau. Prix seulement si on te le demande.",
    opening:
      "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Quel est votre objectif pour la peau ?",
  },
  {
    name: "Cryolipolyse",
    durationMinutes: 75,
    pricing: {
      bilan: "",
      discovery: "",
      session: "",
      package: "",
      sessionPolicy: "after_bilan",
    },
    price: "",
    brief:
      "Tu demandes la zone, simplement. Prix seulement si on te le demande. Doute santé : tu transmets à l’équipe.",
    opening:
      "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Quelle zone souhaitez-vous traiter ?",
  },
  {
    name: "Hydrafacial",
    durationMinutes: 60,
    price: "",
    brief:
      "Tu t’intéresses à l’objectif pour la peau. Prix seulement si on te le demande.",
    opening:
      "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Quel est votre objectif pour la peau ?",
  },
];

const treatmentAliases: Array<{ keys: string[]; name: string }> = [
  {
    keys: [
      "epilation",
      "épilation",
      "laser",
      "definitive",
      "définitive",
      "epil",
    ],
    name: "Épilation définitive",
  },
  {
    keys: [
      "minceur",
      "cellulite",
      "ventre",
      "poids",
      "graisse",
    ],
    name: "Soin minceur",
  },
  {
    keys: ["cryotherapie"],
    name: "Cryothérapie",
  },
  {
    keys: ["cryolipolyse", "cryo"],
    name: "Cryo",
  },
  {
    keys: ["visage", "hydrafacial", "peau", "glow", "acne", "acné"],
    name: "Soin visage",
  },
];

export const defaultSeyaOfferMaps: SeyaOfferMap[] = [];

export function blankNewSeyaAgentSettings(): SeyaAgentSettings {
  const settings = normalizeSeyaAgentSettings({
    whatsappAgentEnabled: false,
    autoMessageOnNewLead: false,
    relanceEnabled: false,
    qualifyOnSignup: false,
    askForAppointment: false,
    bookAppointment: false,
    handoffToHuman: false,
    treatmentBriefs: [],
    offerMaps: [],
    relances: [
      { afterDays: 1, message: "" },
      { afterDays: 5, message: "" },
      { afterDays: 14, message: "" },
    ],
  });
  return {
    ...settings,
    brief: "",
    treatmentBriefs: [],
    offerMaps: [],
    autoMessageOnNewLead: false,
    relanceEnabled: false,
    whatsappAgentEnabled: false,
    qualifyOnSignup: false,
    askForAppointment: false,
    bookAppointment: false,
  };
}

export const NEW_SEYA_FICHE_KEYS = [
  "whatsappAgentEnabled",
  "autoMessageOnNewLead",
  "relanceEnabled",
  "treatmentBriefs",
  "offerMaps",
] as const;

export const defaultSeyaAgentSettings: SeyaAgentSettings = {
  whatsappAgentEnabled: true,
  autoMessageOnNewLead: true,
  seyaMission: "qualify_callback",
  qualifyOnSignup: true,
  askForAppointment: false,
  bookAppointment: false,
  handoffToHuman: true,
  relanceEnabled: true,
  relanceDays: [1, 5, 14],
  relances: normalizeSeyaRelances({}),
  brief: COMMON_SEYA_GENERAL_BRIEF,
  priceDisclosure: normalizePriceDisclosure({}) as SeyaPriceDisclosure,
  centerProfile: { ...emptySeyaCenterProfile },
  treatmentBriefs: defaultTreatmentBriefs,
  offerMaps: defaultSeyaOfferMaps,
  negotiation: normalizeNegotiation({}) as SeyaNegotiation,
  recovery: normalizeRecovery({}) as SeyaRecovery,
  confirmation: normalizeConfirmation({}) as SeyaConfirmation,
  automationServices: normalizeAutomationServices({}) as SeyaAutomationServices,
  modules: normalizeModules({}) as SeyaModules,
};

export function isJunkTreatmentName(value?: string | null) {
  const needle = normalizeTreatmentName(value || "");
  return (
    !needle ||
    /lead meta|meta lead|webhook|soin a preciser|a preciser/.test(needle) ||
    /^offre\s*\d+$/.test(needle)
  );
}

export function isSeyaOptOut(text: string) {
  const raw = String(text || "").trim();
  const needle = normalizeTreatmentName(raw).replace(/[!?.]+$/g, "");
  if (/^(stop|stoppez|arrete|arretez|stop svp)$/.test(needle)) {
    return true;
  }
  if (/pas int[eé]ress/.test(raw)) {
    return true;
  }
  if (/ne donne(rai)? pas (la )?suite|pas (la )?peine/i.test(raw)) {
    return true;
  }
  if (/ne (me )?(plus )?(e[cç]rire|contacter|d[eé]ranger|appeler)/i.test(raw)) {
    return true;
  }
  return /^(non merci|plus jamais)$/i.test(raw);
}

export function asksSeyaPrice(text: string) {
  return /prix|tarif|combien|co[uû]te|\bcout\b/i.test(String(text || ""));
}

export function resolveTreatmentPrice(
  settings: SeyaAgentSettings,
  treatment?: string | null,
) {
  const brief = findTreatmentBrief(settings, treatment);
  return String(brief?.price || "").trim();
}

export function normalizeTreatmentName(value: string) {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function resolveTreatmentBrief(
  settings: SeyaAgentSettings,
  treatment?: string | null,
) {
  const needle = normalizeTreatmentName(treatment || "");
  if (!needle) {
    return "";
  }

  const exact = settings.treatmentBriefs.find(
    (item) => normalizeTreatmentName(item.name) === needle,
  );
  if (exact?.brief.trim()) {
    return exact.brief.trim();
  }

  const brief = findTreatmentBrief(settings, treatment);
  return brief?.brief.trim() || "";
}

function asRecord(value: unknown) {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function seyaSettingsStorageKey(centerId: string) {
  return `bookea-seya-settings:${centerId}`;
}

function seyaConversationsStorageKey(centerId: string) {
  return `bookea-seya-conversations:${centerId}`;
}

export function resolveSeyaOpening(
  settings: SeyaAgentSettings,
  {
    firstName,
    centerName,
    campaign,
    treatment,
  }: {
    firstName?: string | null;
    centerName?: string | null;
    campaign?: string | null;
    treatment?: string | null;
  },
) {
  const hay = `${campaign || ""} ${treatment || ""}`;
  const family = inferFamilyFromSettings(settings, campaign, treatment);
  const offer = openingOfferFromSettings(settings, campaign, treatment);
  const brief =
    findTreatmentBrief(settings, hay) ||
    findTreatmentBrief(
      settings,
      family === "minceur"
        ? "Soin minceur"
        : family === "visage"
          ? "Soin visage"
          : family === "epilation"
            ? "Épilation définitive"
            : "",
    );
  const stored = brief?.opening?.trim() || "";
  const mission = resolveSeyaMission(settings);
  const template =
    mission === "welcome_relance"
      ? defaultOpeningForFamily(family, mission)
      : looksRoboticOpening(stored)
        ? defaultOpeningForFamily(family, mission)
        : stored || defaultOpeningForFamily(family, mission);
  const center = String(centerName || "").trim() || "le centre";
  return fillSeyaTemplate(template, {
    prenom: greetingName(firstName),
    centre: center,
    offre: offer,
  });
}

function findTreatmentBrief(settings: SeyaAgentSettings, treatment?: string | null) {
  const needle = normalizeTreatmentName(treatment || "");
  if (!needle) {
    return null;
  }

  const exact = settings.treatmentBriefs.find(
    (item) => normalizeTreatmentName(item.name) === needle,
  );
  if (exact) {
    return exact;
  }

  const partial = settings.treatmentBriefs
    .filter((item) => {
      const name = normalizeTreatmentName(item.name);
      if (!name) {
        return false;
      }
      const namePattern = new RegExp(`(?:^|[^a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z0-9])`);
      const needlePattern = new RegExp(`(?:^|[^a-z0-9])${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z0-9])`);
      return (name.length >= 4 && namePattern.test(needle)) || (needle.length >= 4 && needlePattern.test(name));
    })
    .sort((left, right) => normalizeTreatmentName(right.name).length - normalizeTreatmentName(left.name).length)[0];
  if (partial) {
    return partial;
  }

  const alias = treatmentAliases.find((item) =>
    item.keys.some((key) => needle.includes(normalizeTreatmentName(key))),
  );
  if (!alias) {
    return null;
  }

  const aliased =
    settings.treatmentBriefs.find(
      (item) => normalizeTreatmentName(item.name) === normalizeTreatmentName(alias.name),
    ) || null;
  if (aliased) {
    return aliased;
  }
  if (alias.name === "Cryo" || alias.name === "Cryothérapie") {
    return (
      settings.treatmentBriefs.find((item) => normalizeTreatmentName(item.name) === "soin minceur") ||
      null
    );
  }
  return null;
}

export function inferFamilyFromSettings(
  settings: SeyaAgentSettings,
  campaign?: string | null,
  treatment?: string | null,
) {
  const fromCampaign = familyFromTreatment(campaign);
  if (fromCampaign) {
    return fromCampaign;
  }
  const offer = resolveOfferLabel(settings, campaign, treatment);
  const fromOffer = familyFromTreatment(offer);
  if (fromOffer) {
    return fromOffer;
  }
  return familyFromTreatment(treatment);
}

function familyFromTreatment(treatment?: string | null) {
  const needle = normalizeTreatmentName(treatment || "");
  if (!needle) {
    return "";
  }
  if (treatmentAliases[0].keys.some((key) => needle.includes(normalizeTreatmentName(key)))) {
    return "epilation";
  }
  if (
    treatmentAliases[1].keys.some((key) => needle.includes(normalizeTreatmentName(key))) ||
    /cryo|cryolipolyse/.test(needle)
  ) {
    return "minceur";
  }
  if (treatmentAliases.some((item) => item.name === "Soin visage" && item.keys.some((key) => needle.includes(normalizeTreatmentName(key))))) {
    return "visage";
  }
  return "";
}

function defaultOfferForFamily(family: string, rawOffer?: string | null) {
  return naturalOfferPhrase(family, rawOffer);
}

function greetingName(value?: string | null) {
  const name = String(value || "").trim();
  if (!name || /^(bonjour|hello|hi|bonsoir)$/i.test(name)) {
    return "";
  }
  return name;
}

function looksRoboticOpening(value?: string | null) {
  const text = String(value || "");
  return (
    /bonjour,?\s+je suis seya/i.test(text) ||
    /votre demande\s*\(/i.test(text) ||
    /le minceur/i.test(text)
  );
}

function defaultOpeningForFamily(family: string, mission?: SeyaMission) {
  if (mission === "welcome_relance") {
    return "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Je suis là si vous avez une question.";
  }
  if (family === "minceur") {
    return "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Sur quelle zone souhaitez-vous que l’on regarde ?";
  }
  if (family === "visage") {
    return "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Quel est votre objectif pour la peau ?";
  }
  if (family === "epilation") {
    return "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Je peux regarder un créneau avec vous, si vous le souhaitez.";
  }
  return "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande. Je peux regarder un créneau avec vous, si vous le souhaitez.";
}

function fillSeyaTemplate(
  template: string,
  vars: { prenom: string; centre: string; offre: string },
) {
  const repaired = String(template || "")
    .replace(/notre offre\s+\{centre\}/gi, "notre offre {offre}")
    .replace(/votre demande pour\s+\{centre\}/gi, "votre demande pour {offre}")
    .replace(/pour (?:notre |l['’])?offre\s+\{centre\}/gi, "pour notre offre {offre}");
  return repaired
    .replace(/\{prenom\}/gi, vars.prenom)
    .replace(/\{firstName\}/gi, vars.prenom)
    .replace(/\{centre\}/gi, vars.centre)
    .replace(/\{center\}/gi, vars.centre)
    .replace(/\{offre\}/gi, vars.offre || "")
    .replace(/\{offer\}/gi, vars.offre || "")
    .replace(/Bonjour\s+,/g, "Bonjour,")
    .replace(/\(\s*\)/g, "")
    .replace(/ pour \./g, ".")
    .replace(/demande pour\s+\./gi, "demande.")
    .replace(/  +/g, " ")
    .trim();
}

export function resolveOfferLabel(
  settings: SeyaAgentSettings,
  campaign?: string | null,
  treatment?: string | null,
) {
  return String(
    findOfferMap(settings, campaign, treatment)?.label || "",
  ).trim();
}

export function openingOfferFromSettings(
  settings: SeyaAgentSettings,
  campaign?: string | null,
  treatment?: string | null,
) {
  const family = inferFamilyFromSettings(settings, campaign, treatment);
  const mapped = resolveOfferLabel(settings, campaign, treatment);
  if (mapped) {
    return phraseConfiguredOffer(mapped);
  }
  const brief =
    findTreatmentBrief(settings, `${campaign || ""} ${treatment || ""}`) ||
    findTreatmentBrief(
      settings,
      family === "minceur"
        ? "Soin minceur"
        : family === "visage"
          ? "Soin visage"
          : family === "epilation"
            ? "Épilation définitive"
            : "",
    );
  const fromTitle = phraseFromCareTitle(brief?.title);
  if (fromTitle) {
    return fromTitle;
  }
  return naturalOfferPhrase(family, campaign || treatment);
}

export function resolveTreatmentUrl(
  settings: SeyaAgentSettings,
  campaign?: string | null,
  treatment?: string | null,
) {
  const brief =
    findTreatmentBrief(settings, `${campaign || ""} ${treatment || ""}`) ||
    findTreatmentBrief(settings, treatment);
  return String(brief?.url || "").trim();
}


export function markSeyaHealthReviewed(
  conversation: SeyaConversation,
  reviewedBy = "équipe du centre",
): SeyaConversation {
  const current = conversation.healthReview;
  return {
    ...conversation,
    status: conversation.qualification?.need ? "Qualifié" : "En cours",
    healthReview: {
      status: "reviewed",
      kind: current?.kind || "personal",
      note: current?.note || "",
      transferTo: current?.transferTo || "",
      treatmentName: current?.treatmentName || conversation.treatment || "",
      createdAt: current?.createdAt || null,
      reviewedAt: new Date().toISOString(),
      reviewedBy,
    },
    healthTask: conversation.healthTask
      ? { ...conversation.healthTask, status: "done" }
      : conversation.healthTask,
    messages: [
      ...conversation.messages,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        author: "centre",
        text: "Vérification santé faite. Seya peut reprendre la conversation.",
        at: new Date().toISOString(),
      },
    ],
    updatedAt: new Date().toISOString(),
  };
}


const LEGACY_TREATMENT_BRIEFS = new Set([
  "Parle comme une réceptionniste. Ne parle de prix que si on te le demande. Contre-indication (pacemaker, grossesse…) : transmets à l’équipe, ne booke pas.",
  "Parle comme une réceptionniste. Demande la zone. Ne parle de prix que si on te le demande. Pas de liste de créneaux à la place du tarif.",
  "Parle comme une réceptionniste. Ne parle de prix que si on te le demande.",
  "Parle comme une réceptionniste. Ne parle de prix que si on te le demande. Contre-indication : transmets à l’équipe.",
]);

function normalizeGeneralBrief(value?: string | null) {
  return resolveGeneralBrief(value);
}

function refreshLegacyTreatmentBrief(name: string, brief: string) {
  if (!LEGACY_TREATMENT_BRIEFS.has(brief)) {
    return brief;
  }
  const fresh = defaultTreatmentBriefs.find(
    (item) => normalizeTreatmentName(item.name) === normalizeTreatmentName(name),
  );
  return fresh?.brief || brief;
}

export function normalizeSeyaAgentSettings(
  value?: Partial<SeyaAgentSettings> | null,
): SeyaAgentSettings {
  const flags = applySeyaMissionFlags(value);

  return {
    whatsappAgentEnabled: value?.whatsappAgentEnabled !== false,
    autoMessageOnNewLead: flags.autoMessageOnNewLead,
    seyaMission: flags.seyaMission as SeyaMission,
    qualifyOnSignup: flags.qualifyOnSignup,
    askForAppointment: flags.askForAppointment,
    bookAppointment: flags.bookAppointment,
    handoffToHuman: value?.handoffToHuman !== false,
    relanceEnabled: flags.relanceEnabled,
    relanceDays: flags.relanceDays,
    relances: flags.relances,
    brief: normalizeGeneralBrief(value?.brief),
    priceDisclosure: normalizePriceDisclosure(value?.priceDisclosure) as SeyaPriceDisclosure,
    centerProfile: normalizeCenterProfile(value?.centerProfile),
    treatmentBriefs: normalizeTreatmentBriefs(value?.treatmentBriefs),
    offerMaps: normalizeOfferMaps(value?.offerMaps),
    negotiation: normalizeNegotiation(value?.negotiation) as SeyaNegotiation,
    recovery: normalizeRecovery(value?.recovery) as SeyaRecovery,
    confirmation: normalizeConfirmation(value?.confirmation) as SeyaConfirmation,
    automationServices: normalizeAutomationServices(value?.automationServices) as SeyaAutomationServices,
    modules: normalizeModules(value?.modules) as SeyaModules,
  };
}

export function normalizeCenterProfile(
  value?: Partial<SeyaCenterProfile> | null,
): SeyaCenterProfile {
  const current = value && typeof value === "object" ? value : {};
  return {
    activity: String(current.activity || "").trim(),
    extras: String(current.extras || "").trim(),
    audience: String(current.audience || "").trim(),
    problem: String(current.problem || "").trim(),
    differentiation: String(current.differentiation || "").trim(),
    promise: String(current.promise || "").trim(),
    positioning: String(current.positioning || "").trim(),
    supportPhone: String(current.supportPhone || "").trim(),
    supportEmail: String(current.supportEmail || "").trim(),
  };
}

function normalizeTreatmentBriefs(value?: SeyaTreatmentBrief[] | null) {
  const incoming = Array.isArray(value) ? value : defaultTreatmentBriefs;
  const merged = new Map<string, SeyaTreatmentBrief>();

  for (const item of incoming) {
    const name = String(item?.name || "").trim();
    if (!name) {
      continue;
    }
    const previous = merged.get(normalizeTreatmentName(name));
    const duration = Number(
      item?.durationMinutes ?? previous?.durationMinutes ?? 0,
    );
    merged.set(normalizeTreatmentName(name), {
      name,
      title: String(item?.title || previous?.title || "").trim(),
      url: String(item?.url || previous?.url || "").trim(),
      brief: refreshLegacyTreatmentBrief(name, String(item?.brief || "").trim()),
      opening: String(item?.opening || previous?.opening || "").trim(),
      price: String(item?.price || previous?.price || "").trim(),
      pricing: normalizePricePolicy(item?.pricing || previous?.pricing, item?.price || previous?.price),
      durationMinutes: Number.isFinite(duration) && duration > 0 ? duration : undefined,
      health: normalizeHealthSheet(item?.health || previous?.health),
    });
  }

  return [...merged.values()];
}

function normalizePricePolicy(
  value?: SeyaPricePolicy | null,
  fallbackPrice?: string,
): SeyaPricePolicy {
  const current: Partial<SeyaPricePolicy> =
    value && typeof value === "object" ? value : {};
  const legacy = String(fallbackPrice || "").trim();
  const allowed = ["fixed", "from", "range", "after_bilan", "callback"] as const;
  const sessionPolicy = current.sessionPolicy;
  // Ne jamais inventer un forfait « 500 € » à la normalisation des réglages :
  // ça mélangeait les fiches (ex. laser) et écrasait les grilles centre.
  return {
    bilan: String(
      current.bilan ||
        (/bilan/i.test(legacy) && /gratuit|offert/i.test(legacy) ? "offert" : ""),
    ).trim(),
    discovery: String(
      current.discovery ||
        (/découverte|decouverte|test laser/i.test(legacy) &&
        /gratuit|offert/i.test(legacy)
          ? "offerte"
          : ""),
    ).trim(),
    session: String(current.session || "").trim(),
    package: String(current.package || "").trim(),
    sessionPolicy:
      sessionPolicy && allowed.includes(sessionPolicy)
        ? sessionPolicy
        : "after_bilan",
  };
}

function normalizeHealthSheet(value?: SeyaHealthSheet | null): SeyaHealthSheet {
  const current: Partial<SeyaHealthSheet> =
    value && typeof value === "object" ? value : {};
  return {
    validated: current.validated === true,
    contraindications: String(current.contraindications || "").trim(),
    precautions: String(current.precautions || "").trim(),
    professionalQuestions: String(current.professionalQuestions || "").trim(),
    transferTo: String(current.transferTo || "").trim(),
  };
}

function normalizeOfferMaps(value?: SeyaOfferMap[] | null) {
  if (!Array.isArray(value)) {
    return [];
  }

  const merged = new Map<string, SeyaOfferMap>();
  const emptyRows: SeyaOfferMap[] = [];
  for (const item of value) {
    const match = String(item?.match || "").trim();
    const label = String(item?.label || "").trim();
    const template = String(item?.template || "").trim();
    const row = template ? { match, label, template } : { match, label };
    if (!match) {
      emptyRows.push({ ...row, match: "" });
      continue;
    }
    merged.set(normalizeTreatmentName(match), row);
  }
  return [...merged.values(), ...emptyRows];
}

export function readLocalSeyaSettings(centerId: string) {
  if (typeof window === "undefined" || !centerId) {
    return null;
  }

  try {
    const stored = window.localStorage.getItem(seyaSettingsStorageKey(centerId));
    return stored
      ? normalizeSeyaAgentSettings(JSON.parse(stored) as Partial<SeyaAgentSettings>)
      : null;
  } catch {
    return null;
  }
}

export function writeLocalSeyaSettings(
  centerId: string,
  settings: SeyaAgentSettings,
) {
  if (typeof window === "undefined" || !centerId) {
    return;
  }

  try {
    window.localStorage.setItem(
      seyaSettingsStorageKey(centerId),
      JSON.stringify(normalizeSeyaAgentSettings(settings)),
    );
    window.dispatchEvent(new Event(SEYA_SETTINGS_UPDATED_EVENT));
  } catch (error) {
    console.error("[seya] local settings cache skipped", error);
  }
}

export function readLocalSeyaConversations(centerId: string): SeyaConversation[] {
  if (typeof window === "undefined" || !centerId) {
    return [];
  }

  try {
    const stored = window.localStorage.getItem(
      seyaConversationsStorageKey(centerId),
    );
    const parsed = stored ? (JSON.parse(stored) as SeyaConversation[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeLocalSeyaConversations(
  centerId: string,
  conversations: SeyaConversation[],
  options?: { notify?: boolean },
) {
  if (typeof window === "undefined" || !centerId) {
    return;
  }

  try {
    window.localStorage.setItem(
      seyaConversationsStorageKey(centerId),
      JSON.stringify(conversations),
    );
    if (options?.notify !== false) {
      window.dispatchEvent(new Event(SEYA_CONVERSATIONS_UPDATED_EVENT));
    }
  } catch (error) {
    console.error("[seya] local conversations too large, skipped cache", error);
  }
}

export function bindSeyaSettingsToCenter(
  remote?: Partial<SeyaAgentSettings> | null,
  local?: Partial<SeyaAgentSettings> | null,
): SeyaAgentSettings {
  if (remote != null) {
    const remoteBriefs = Array.isArray(remote.treatmentBriefs)
      ? remote.treatmentBriefs
      : [];
    const localBriefs = Array.isArray(local?.treatmentBriefs)
      ? local.treatmentBriefs
      : [];
    const remoteMaps = Array.isArray(remote.offerMaps) ? remote.offerMaps : [];
    const localMaps = Array.isArray(local?.offerMaps) ? local.offerMaps : [];
    return normalizeSeyaAgentSettings({
      ...local,
      ...remote,
      centerProfile: remote.centerProfile || local?.centerProfile,
      treatmentBriefs: remoteBriefs.length > 0 ? remoteBriefs : localBriefs,
      offerMaps: remoteMaps.length > 0 ? remoteMaps : localMaps,
    });
  }
  return normalizeSeyaAgentSettings(local ?? {});
}

function assertExpectedCenter(expectedCenterId: string | undefined, actualCenterId: string) {
  if (expectedCenterId && expectedCenterId !== actualCenterId) {
    throw new Error("Centre actif différent : réglages non enregistrés.");
  }
}

async function resolveSeyaCenterContext(centerId?: string) {
  const requested = String(centerId || readActiveCenterId() || "").trim();
  if (!requested) {
    return getActiveCenterContext();
  }
  const stored = readStoredAccessibleCenters().find(
    (center) => center.id === requested,
  );
  if (stored) {
    return {
      centerId: stored.id,
      centerName: stored.name,
      centerSlug: stored.slug,
    };
  }
  try {
    const found = (await loadAccessibleCenters()).find(
      (center) => center.id === requested,
    );
    if (found) {
      return {
        centerId: found.id,
        centerName: found.name,
        centerSlug: found.slug,
      };
    }
  } catch {
    // Le centre demandé reste prioritaire : on n’ouvre pas un autre établissement.
  }
  return { centerId: requested, centerName: "le centre", centerSlug: "" };
}

export async function loadSeyaAgentSettings(options?: {
  includeConversations?: boolean;
  centerId?: string;
}) {
  const includeConversations = options?.includeConversations === true;
  const context = await resolveSeyaCenterContext(options?.centerId);
  const localConversations = readLocalSeyaConversations(context.centerId);
  const supabase = createClient();

  let remote: Record<string, unknown> | null = null;
  let storedSeya: Record<string, unknown> = {};
  let settingsEmpty = false;
  let serverReadOk = false;
  let serverAnswered = false;
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const url = new URL(
      seyaAgentSettingsUrl(),
      typeof window === "undefined"
        ? "https://www.bookeai.fr"
        : window.location.origin,
    );
    url.searchParams.set("centerId", context.centerId);
    const response = await fetch(url.toString(), {
      credentials: "include",
      headers: session?.access_token
        ? { Authorization: `Bearer ${session.access_token}` }
        : {},
    });
    serverAnswered = true;
    const payload = (await response.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    if (response.ok && payload.ok === true && payload.complete !== false) {
      serverReadOk = true;
      if (payload.empty === true) {
        settingsEmpty = true;
        storedSeya = {};
      } else if (
        payload.settings &&
        Object.keys(asRecord(payload.settings)).length > 0
      ) {
        remote = asRecord(payload.settings);
        storedSeya = remote;
      }
    }
  } catch {
    remote = null;
    serverAnswered = false;
  }

  if (!serverAnswered) {
    const { data, error } = await supabase
      .from("centers")
      .select(SEYA_FICHE_SELECT)
      .eq("id", context.centerId)
      .maybeSingle();
    if (!error) {
      remote = ficheFromRow(data);
    }
    serverReadOk = false;
  }

  const settingsReadable = serverReadOk;
  const gaps = settingsEmpty
    ? []
    : settingsReadable
      ? seyaFicheGaps(remote || {})
      : [UNREAD_GAP];
  const settings = settingsEmpty
    ? blankNewSeyaAgentSettings()
    : normalizeSeyaAgentSettings(
        displayedSeyaSettings(settingsReadable, remote) as Partial<SeyaAgentSettings>,
      );
  if (
    !settingsEmpty &&
    remote &&
    !String(remote.brief || "").trim() &&
    recordedMissionChoice(remote) === ""
  ) {
    settings.brief = "";
  }
  if (settingsReadable && remote && !settingsEmpty) {
    writeLocalSeyaSettings(context.centerId, settings);
  }

  if (!includeConversations || !remote) {
    return {
      centerId: context.centerId,
      centerName: context.centerName,
      settings,
      settingsReadable,
      settingsEmpty,
      storedSeya,
      gaps,
      conversations: localConversations,
    };
  }

  const ownedPhones = await loadOwnedPhones(supabase, context.centerId).catch(
    () => new Set<string>(),
  );
  const sourced = asRecord(
    await withConversationSource(supabase, context.centerId, remote),
  );
  const remoteConversations = filterOwnedConversations(
    Array.isArray(sourced.conversations)
      ? (sourced.conversations as SeyaConversation[])
      : [],
    context.centerId,
    ownedPhones,
  );
  const localOwned = filterOwnedConversations(
    readLocalSeyaConversations(context.centerId),
    context.centerId,
    ownedPhones,
  ).filter((item) =>
    remoteConversations.some((remoteItem) =>
      isSameSeyaConversation(remoteItem, item),
    ),
  );
  const merged = mergeSeyaConversations(remoteConversations, localOwned);
  const conversations = merged.length > 0 ? merged : remoteConversations;
  writeLocalSeyaConversations(context.centerId, conversations, { notify: false });

  return {
    centerId: context.centerId,
    centerName: context.centerName,
    settings,
    settingsReadable,
    settingsEmpty,
    storedSeya,
    gaps,
    conversations,
  };
}

const OWNED_PHONES_TTL_MS = 5 * 60 * 1000;
let ownedPhonesCache: { centerId: string; at: number; phones: Set<string> } | null = null;

function conversationPhoneKey(phone: unknown) {
  return String(phone || "").replace(/\D/g, "").slice(-9);
}

async function ownedPhonesFor(
  supabase: ReturnType<typeof createClient>,
  centerId: string,
  conversations: SeyaConversation[],
) {
  const cached =
    ownedPhonesCache?.centerId === centerId &&
    Date.now() - ownedPhonesCache.at < OWNED_PHONES_TTL_MS
      ? ownedPhonesCache.phones
      : null;
  // Un numéro inconnu du cache (nouveau prospect) force une relecture : il ne doit pas être masqué.
  const missing =
    cached &&
    cached.size > 0 &&
    conversations.some((item) => {
      const key = conversationPhoneKey(item?.phone);
      return key.length >= 9 && !cached.has(key);
    });
  if (cached && !missing) {
    return cached;
  }
  const phones = await loadOwnedPhones(supabase, centerId).catch(() => new Set<string>());
  ownedPhonesCache = { centerId, at: Date.now(), phones };
  return phones;
}

/** Garde le fil ouvert en entier quand le rafraîchissement ne ramène que l'aperçu. */
export function mergeInboxRefresh(
  current: SeyaConversation[],
  incoming: SeyaConversation[],
) {
  const previous = new Map(current.map((item) => [item.id, item]));
  return incoming.map((item) => {
    const prior = previous.get(item.id);
    if (!prior) {
      return item;
    }
    const priorMessages = prior.messages || [];
    const nextMessages = item.messages || [];
    if (priorMessages.length <= nextMessages.length) {
      return item;
    }
    const seen = new Set(
      priorMessages.map((message) => `${message.at || ""}|${message.text || ""}|${message.author || ""}`),
    );
    const extras = nextMessages.filter(
      (message) => !seen.has(`${message.at || ""}|${message.text || ""}|${message.author || ""}`),
    );
    const messages = extras.length ? [...priorMessages, ...extras] : priorMessages;
    return {
      ...item,
      messages,
      messageCount: Math.max(item.messageCount ?? messages.length, messages.length),
    };
  });
}

/** Une conversation complète, au clic. */
export async function loadSeyaConversationBody(conversation: Pick<SeyaConversation, "id" | "leadId" | "phone">) {
  const context = await getActiveCenterContext();
  const supabase = createClient();
  const digits = String(conversation.phone || "").replace(/\D/g, "").slice(-9);
  const filters = [
    conversation.leadId ? `lead_id.eq.${conversation.leadId}` : "",
    digits.length === 9 ? `phone_last9.eq.${digits}` : "",
  ].filter(Boolean);
  if (!filters.length || !context.centerId) {
    return null;
  }
  const { data, error } = await supabase
    .from("seya_conversations")
    .select("data")
    .eq("center_id", context.centerId)
    .or(filters.join(","))
    .order("last_activity_at", { ascending: false })
    .limit(8);
  if (error) {
    throw new Error(error.message);
  }
  const threads = (data || [])
    .map((row) => (row as { data?: SeyaConversation }).data)
    .filter((item): item is SeyaConversation => Boolean(item));
  return pickLoadedConversation(threads, conversation) as SeyaConversation | null;
}

/** Rafraîchissement de la boîte Seya : seulement les conversations, pas toute la fiche de réglages. */
export async function refreshSeyaConversations() {
  const context = await getActiveCenterContext();
  const supabase = createClient();
  const { count, error: uncheckedError } = await supabase
      .from("seya_conversations")
      .select("id", { count: "exact", head: true })
      .eq("center_id", context.centerId)
      .is("schedule_checked_at", null);
    if (!uncheckedError && count === 0) {
      const list = await loadConversationList(supabase, context.centerId);
      if (list) {
        const preview = list as SeyaConversation[];
        const ownedPhones = await ownedPhonesFor(supabase, context.centerId, preview);
        return {
          centerId: context.centerId,
          conversations: filterOwnedConversations(preview, context.centerId, ownedPhones),
        };
      }
    }
  const { data, error } = await supabase
    .from("centers")
    .select("conversations:settings->seya->conversations")
    .eq("id", context.centerId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  const raw = (data as { conversations?: unknown } | null)?.conversations;
  const sourced = asRecord(
    await withConversationSource(supabase, context.centerId, {
      conversations: Array.isArray(raw) ? raw : [],
    }),
  );
  const remote = Array.isArray(sourced.conversations)
    ? (sourced.conversations as SeyaConversation[])
    : [];
  const ownedPhones = await ownedPhonesFor(supabase, context.centerId, remote);
  const remoteConversations = filterOwnedConversations(remote, context.centerId, ownedPhones);
  const localOwned = filterOwnedConversations(
    readLocalSeyaConversations(context.centerId),
    context.centerId,
    ownedPhones,
  ).filter((item) =>
    remoteConversations.some((remoteItem) => isSameSeyaConversation(remoteItem, item)),
  );
  const merged = mergeSeyaConversations(remoteConversations, localOwned);
  const conversations = merged.length > 0 ? merged : remoteConversations;
  writeLocalSeyaConversations(context.centerId, conversations, { notify: false });

  return { centerId: context.centerId, conversations };
}

export function mergeSeyaConversations(
  ...lists: SeyaConversation[][]
): SeyaConversation[] {
  const cleaned = lists.map((list) =>
    (list || []).flatMap((item) => {
      if (!item) {
        return [];
      }
      const person = sanitizePersonName(item.firstName, item.lastName);
      const { _seya, ...rest } = item as SeyaConversation & { _seya?: unknown };
      return [
        {
          ...rest,
          firstName: person.firstName,
          lastName: person.lastName,
        } as SeyaConversation,
      ];
    }),
  );
  return persistableConversations(
    mergeSeyaConversationLists(...cleaned),
  ) as SeyaConversation[];
}

export async function saveSeyaConversations(
  conversations: SeyaConversation[],
  expectedCenterId?: string,
) {
  const context = await getActiveCenterContext();
  assertExpectedCenter(expectedCenterId, context.centerId);

  const supabase = createClient();
  const { data } = await supabase
    .from("centers")
    .select("settings")
    .eq("id", context.centerId)
    .maybeSingle();

  const currentSettings = asRecord(data?.settings);
  const currentSeya = asRecord(currentSettings.seya);
  const remoteConversations = Array.isArray(currentSeya.conversations)
    ? (currentSeya.conversations as SeyaConversation[])
    : [];
  const ownedPhones = await loadOwnedPhones(supabase, context.centerId).catch(
    () => new Set<string>(),
  );
  const next = filterOwnedConversations(
    mergeSeyaConversations(remoteConversations, conversations),
    context.centerId,
    ownedPhones,
  );
  if (next.length === 0 && remoteConversations.length > 0 && ownedPhones.size === 0) {
    writeLocalSeyaConversations(context.centerId, remoteConversations, {
      notify: false,
    });
    return remoteConversations;
  }
  writeLocalSeyaConversations(context.centerId, next, { notify: false });
  let saved = next;
  await mutateCenterSettings(supabase, context.centerId, (latestSettings) => {
    assertExpectedCenter(expectedCenterId, context.centerId);
    const latestSeya = asRecord(latestSettings.seya);
    const remoteConversations = Array.isArray(latestSeya.conversations)
      ? (latestSeya.conversations as SeyaConversation[])
      : [];
    saved = filterOwnedConversations(
      mergeSeyaConversations(remoteConversations, conversations),
      context.centerId,
      ownedPhones,
    );
    if (saved.length === 0 && remoteConversations.length > 0 && ownedPhones.size === 0) {
      saved = remoteConversations;
      return latestSettings;
    }
    return {
      ...latestSettings,
      seya: {
        ...latestSeya,
        conversations: saved,
      },
    };
  });

  return saved;
}

export function changedSeyaSettingKeys(
  before: SeyaAgentSettings,
  after: SeyaAgentSettings,
) {
  return (Object.keys(after) as (keyof SeyaAgentSettings)[]).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
}

export function mergeTreatmentBriefLists(
  remote: SeyaTreatmentBrief[] | null | undefined,
  incoming: SeyaTreatmentBrief[] | null | undefined,
  removedNames?: string[],
) {
  return mergeTreatmentBriefListsFromPatch(
    remote,
    incoming,
    removedNames,
  ) as SeyaTreatmentBrief[];
}

export function mergeSeyaSettingsPatch(
  remote: Partial<SeyaAgentSettings> | null,
  settings: SeyaAgentSettings,
  changedKeys?: (keyof SeyaAgentSettings)[],
  removedTreatmentNames?: string[],
) {
  if (!changedKeys) {
    return normalizeSeyaAgentSettings(settings);
  }
  const base = bindSeyaSettingsToCenter(remote, null);
  const patch = Object.fromEntries(
    changedKeys.map((key) => {
      if (key === "treatmentBriefs") {
        return [
          key,
          mergeTreatmentBriefLists(
            base.treatmentBriefs,
            settings.treatmentBriefs,
            removedTreatmentNames,
          ),
        ];
      }
      return [key, settings[key]];
    }),
  ) as Partial<SeyaAgentSettings>;
  return normalizeSeyaAgentSettings({
    ...base,
    ...patch,
  });
}

function seyaAgentSettingsUrl() {
  if (typeof window === "undefined") {
    return "/api/seya/agent-settings";
  }
  const url = new URL("/api/seya/agent-settings", window.location.origin);
  if (url.hostname === "bookeai.fr") {
    url.hostname = "www.bookeai.fr";
  }
  return url.toString();
}

export function seyaSettingsSaveErrorMessage(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error || "");
  const code = raw.toLowerCase();
  if (code.includes("failed to fetch") || code.includes("network") || code.includes("joindre")) {
    return "Seya n’a pas pu joindre le serveur. Recharge la page (Cmd+Shift+R) puis réessaie.";
  }
  if (
    code.includes("connexion requise") ||
    code.includes("401") ||
    code.includes("session")
  ) {
    return "Reconnectez-vous pour enregistrer les réglages. Tes modifications restent dans le formulaire.";
  }
  if (code.includes("forbidden") || code.includes("n’a pas le droit") || code.includes("403")) {
    return "Ce compte n’a pas le droit d’enregistrer les réglages de ce centre. Tes modifications restent dans le formulaire.";
  }
  if (code.includes("conflict") || code.includes("en même temps")) {
    return "Un autre enregistrement a eu lieu en même temps. Réessaie. Tes modifications restent dans le formulaire.";
  }
  if (code.includes("trop de temps")) {
    return "L’enregistrement a pris trop de temps. Recharge la page puis réessaie. Tes modifications restent dans le formulaire.";
  }
  if (raw && raw.trim()) {
    return `Seya : ${raw.replace(/\.*$/, "").slice(0, 160)}. Tes modifications restent dans le formulaire.`;
  }
  return "Seya n’a pas enregistré (erreur vide). Recharge la page puis réessaie.";
}

export async function saveSeyaAgentSettings(
  settings: SeyaAgentSettings,
  expectedCenterId?: string,
  changedKeys?: (keyof SeyaAgentSettings)[],
  options?: { removedTreatmentNames?: string[] },
) {
  const context = await getActiveCenterContext();
  const centerId = String(expectedCenterId || context.centerId || "").trim();
  if (!centerId) {
    throw new Error("Centre introuvable : réglages non enregistrés.");
  }

  const {
    data: { session },
  } = await createClient().auth.getSession();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let response: Response;
  const endpoint = seyaAgentSettingsUrl();
  try {
    response = await fetch(endpoint, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
      },
      body: JSON.stringify({
        centerId,
        settings,
        changedKeys,
        removedTreatmentNames: options?.removedTreatmentNames,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    const aborted =
      (error instanceof DOMException && error.name === "AbortError") ||
      (error instanceof Error && error.name === "AbortError");
    throw new Error(
      aborted
        ? "L’enregistrement a pris trop de temps. Recharge la page puis réessaie."
        : "Impossible de joindre Bookea pour enregistrer les réglages.",
    );
  } finally {
    clearTimeout(timer);
  }
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || payload.ok !== true) {
    throw new Error(
      typeof payload.error === "string" && payload.error
        ? payload.error
        : `Impossible d’enregistrer les réglages (${response.status}).`,
    );
  }

  const savedRaw = (payload.settings || {}) as Partial<SeyaAgentSettings>;
  const nextSettings = normalizeSeyaAgentSettings(savedRaw);
  if (!String(savedRaw.brief || "").trim() && recordedMissionChoice(savedRaw) === "") {
    nextSettings.brief = "";
  }
  writeLocalSeyaSettings(centerId, nextSettings);

  return {
    centerId: String(payload.centerId || centerId),
    centerName: String(payload.centerName || context.centerName),
    settings: nextSettings,
    gaps: seyaFicheGaps(savedRaw),
  };
}
