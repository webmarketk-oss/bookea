"use client";

import { moduleAllowed } from "@/api/seya/v2/modules";
import { EligibleServices } from "@/components/seya/eligible-services";
import { Bot, ChevronsUpDown } from "lucide-react";
import { NotificationsBell } from "@/components/layout/notifications-bell";
import { useEffect, useMemo, useRef, useState } from "react";
import { cabins, practitioners } from "@/lib/agenda-data";
import {
  createCrmAppointment,
  isPersistedAppointmentId,
  loadCrmAppointments,
  persistCrmAppointment,
} from "@/lib/agenda-supabase";
import {
  defaultCenterDepositLinks,
  readCenterSettings,
  type CenterDepositLinkSetting,
} from "@/lib/center-settings";
import { defaultCenterDayHours, loadCenterHours } from "@/lib/center-hours";
import {
  loadAccessibleCenters,
  loadIsBookeaAdmin,
  readActiveCenterId,
  saveActiveCenterId,
  type AccessibleCenter,
} from "@/lib/center-access";
import { todayIso } from "@/lib/crm-stats";
import {
  addCrmLeadActivity,
  loadCrmClients,
  loadCrmLeads,
  updateCrmLeadNextAction,
  updateCrmLeadStatus,
} from "@/lib/crm-supabase";
import { inactiveLeadStatuses } from "@/lib/lead-statuses";
import {
  applyLeadReply,
  createSeyaMessage,
  suggestAvailableSlots,
  whatsappHref,
} from "@/lib/seya-agent";
import { applyCentreMessage } from "@/api/seya/conversation";
import {
  careLabelForFamily,
  findOfferMap,
  inferCareFamily,
  pickApprovedTemplate,
} from "@/api/seya/care-family";
import { previewTemplateBody } from "@/api/seya/template-slots";
import {
  blankNewSeyaAgentSettings,
  changedSeyaSettingKeys,
  defaultSeyaAgentSettings,
  emptySeyaCenterProfile,
  loadSeyaAgentSettings,
  displayedMissionChoice,
  ensureMissionChangedKey,
  loadSeyaConversationBody,
  mergeInboxRefresh,
  refreshSeyaConversations,
  SEYA_MISSION_OPTIONS,
  mergeSeyaConversations,
  isSameSeyaConversation,
  readLocalSeyaConversations,
  saveSeyaAgentSettings,
  seyaSettingsSaveErrorMessage,
  saveSeyaConversations,
  markSeyaHealthReviewed,
  sortSeyaInbox,
  writeLocalSeyaConversations,
  type SeyaAgentSettings,
  type SeyaMission,
  type SeyaCenterProfile,
  type SeyaConversation,
  type SeyaHealthSheet,
  type SeyaPricePolicy,
  type SeyaTreatmentBrief,
} from "@/lib/seya-settings";
import {
  BOOKEA_SHARED_WHATSAPP_NUMBER,
  formatSharedWhatsAppNumber,
  newTextsFromAuthor,
} from "@/lib/seya-whatsapp";
import { displayPersonName } from "@/lib/seya-person-name";
import { SeyaInbox } from "@/components/seya/seya-inbox";
import { SeyaInboxBoundary } from "@/components/seya/seya-inbox-boundary";
import { normalizeSeyaConversation } from "@/lib/seya-conversation-view";
import { staffAuthHeaders } from "@/lib/send-whatsapp";
import type { Appointment } from "@/types/agenda";
import type { Lead } from "@/types/lead";

type TaskStatus = "À valider" | "Prêt" | "Envoyé";
type Priority = "Haute" | "Moyenne" | "Basse";

type SeyaTask = {
  id: number;
  title: string;
  client: string;
  phone: string;
  channel: "WhatsApp" | "SMS" | "Email" | "Agenda";
  priority: Priority;
  status: TaskStatus;
  suggestion: string;
};

function patchBriefPricing(
  brief: SeyaTreatmentBrief,
  field: keyof Omit<SeyaPricePolicy, "sessionPolicy">,
  value: string,
): SeyaTreatmentBrief {
  const pricing: SeyaPricePolicy = {
    bilan: brief.pricing?.bilan || "",
    discovery: brief.pricing?.discovery || "",
    session: brief.pricing?.session || "",
    package: brief.pricing?.package || "",
    sessionPolicy: brief.pricing?.sessionPolicy || "after_bilan",
  };
  pricing[field] = value;
  return { ...brief, pricing };
}

function patchBriefHealth(
  brief: SeyaTreatmentBrief,
  field: keyof Omit<SeyaHealthSheet, "validated">,
  value: string,
): SeyaTreatmentBrief {
  const health: SeyaHealthSheet = {
    validated: brief.health?.validated === true,
    contraindications: brief.health?.contraindications || "",
    precautions: brief.health?.precautions || "",
    professionalQuestions: brief.health?.professionalQuestions || "",
    transferTo: brief.health?.transferTo || "",
  };
  health[field] = value;
  return { ...brief, health };
}

function patchCenterProfile(
  settings: SeyaAgentSettings,
  field: keyof SeyaCenterProfile,
  value: string,
): SeyaAgentSettings {
  return {
    ...settings,
    centerProfile: {
      ...emptySeyaCenterProfile,
      ...settings.centerProfile,
      [field]: value,
    },
  };
}

const CENTER_PROFILE_FIELDS: Array<{
  key: keyof SeyaCenterProfile;
  label: string;
  hint: string;
  placeholder: string;
  rows?: number;
}> = [
  {
    key: "activity",
    label: "Résumé de l’activité",
    hint: "Ce que fait CE centre, pas un autre.",
    placeholder:
      "Centre de technologies minceur, soins visage et épilation définitive, avec un suivi personnalisé.",
    rows: 3,
  },
  {
    key: "extras",
    label: "Autres informations",
    hint: "Parking, accès, bâtiment, bornes… Seya le dit si on lui demande.",
    placeholder:
      "Parking devant l’établissement, bâtiment au 1er étage avec ascenseur.",
    rows: 3,
  },
  {
    key: "audience",
    label: "Vos cibles",
    hint: "À qui s’adresse le centre.",
    placeholder:
      "Femmes et hommes qui souhaitent perdre du poids, raffermir, ou une épilation définitive.",
    rows: 3,
  },
  {
    key: "problem",
    label: "Le problème que vous résolvez",
    hint: "Objectifs pris en charge ici.",
    placeholder:
      "Silhouette, rétention d’eau, cellulite, imperfections visage, poils indésirables.",
    rows: 3,
  },
  {
    key: "differentiation",
    label: "Votre différenciation",
    hint: "Ce qui distingue CE centre.",
    placeholder:
      "Accompagnement en centre, technologies ciblées et suivi personnalisé.",
    rows: 3,
  },
  {
    key: "promise",
    label: "Vos résultats ou promesse",
    hint: "Sans inventer de résultat médical.",
    placeholder:
      "Programmes personnalisés après un diagnostic, pour des résultats visibles et durables.",
    rows: 3,
  },
  {
    key: "positioning",
    label: "Votre positionnement",
    hint: "Comment le centre se présente.",
    placeholder:
      "Centre de technologies et de bien-être, solutions non invasives.",
    rows: 3,
  },
];

function isBirthdayToday(value?: string | null) {
  if (!value) {
    return false;
  }

  const isoMatch = value.match(/(\d{4})-(\d{2})-(\d{2})/);
  const frMatch = value.match(/(\d{2})\/(\d{2})(?:\/\d{4})?/);
  const monthDay = isoMatch
    ? `${isoMatch[2]}-${isoMatch[3]}`
    : frMatch
      ? `${frMatch[2]}-${frMatch[1]}`
      : "";

  return Boolean(monthDay) && todayIso().slice(5) === monthDay;
}

function buildSeyaTasks({
  leads,
  appointments,
  clients,
}: {
  leads: Awaited<ReturnType<typeof loadCrmLeads>>["leads"];
  appointments: Awaited<ReturnType<typeof loadCrmAppointments>>;
  clients: Awaited<ReturnType<typeof loadCrmClients>>["clients"];
}): SeyaTask[] {
  const today = todayIso();
  const tasks: SeyaTask[] = [];
  let nextId = 1;

  for (const client of clients.filter((item) => item.balanceDue > 0).slice(0, 4)) {
    tasks.push({
      id: nextId++,
      title: "Relancer acompte en attente",
      client: displayPersonName(client.firstName, client.lastName),
      phone: client.phone,
      channel: "SMS",
      priority: "Haute",
      status: "À valider",
      suggestion: `Bonjour ${client.firstName}, un reste dû de ${client.balanceDue.toLocaleString("fr-FR", { style: "currency", currency: "EUR" })} est encore ouvert. Vous pouvez régler l'acompte pour sécuriser votre soin.`,
    });
  }

  for (const appointment of appointments
    .filter(
      (item) =>
        item.date === today &&
        item.status === "À confirmer" &&
        (!item.kind || item.kind === "Rendez-vous"),
    )
    .slice(0, 4)) {
    tasks.push({
      id: nextId++,
      title: "Confirmer le rendez-vous du jour",
      client: appointment.personName,
      phone: appointment.phone,
      channel: "SMS",
      priority: "Moyenne",
      status: "Prêt",
      suggestion: `Rappel Bookea : votre rendez-vous est prévu aujourd'hui à ${appointment.start} pour ${appointment.treatment}.`,
    });
  }

  for (const lead of leads
    .filter(
      (item) =>
        item.reminderDate === today && !inactiveLeadStatuses.includes(item.status),
    )
    .slice(0, 4)) {
    tasks.push({
      id: nextId++,
      title: "Relancer le prospect prévu aujourd'hui",
      client: displayPersonName(lead.firstName, lead.lastName),
      phone: lead.phone,
      channel: "WhatsApp",
      priority: "Haute",
      status: "À valider",
      suggestion: `Bonjour ${lead.firstName}, je reviens vers vous concernant ${lead.treatment || "votre projet"}. Souhaitez-vous que je vous propose un créneau ?`,
    });
  }

  for (const client of clients.filter((item) => isBirthdayToday(item.birthDate)).slice(0, 2)) {
    tasks.push({
      id: nextId++,
      title: "Anniversaire cliente",
      client: displayPersonName(client.firstName, client.lastName),
      phone: client.phone,
      channel: "Email",
      priority: "Basse",
      status: "Prêt",
      suggestion: `Joyeux anniversaire ${client.firstName}. Votre centre vous offre une attention sur votre prochain soin.`,
    });
  }

  return tasks;
}

function lastOutgoingMessage(conversation: SeyaConversation) {
  return [...(conversation.messages || [])]
    .reverse()
    .find((item) => item.author === "seya" || item.author === "centre");
}

function prefersWelcomeTemplate(conversation: SeyaConversation, _text: string) {
  return !(conversation.messages || []).some((item) => item.author === "lead");
}

type WaTemplate = {
  name: string;
  status: string;
  language: string;
  variables: number;
  body?: string;
};

const WA_STATUS_LABELS: Record<string, string> = {
  PENDING: "en attente de validation Meta",
  REJECTED: "refusé par Meta",
  PAUSED: "en pause chez Meta",
  DISABLED: "désactivé chez Meta",
};

function OfferMapCheck({
  offer,
  briefs,
  templates,
}: {
  offer: { match: string; label: string; template?: string };
  briefs: { name: string }[];
  templates: WaTemplate[] | null;
}) {
  if (!offer.match.trim()) {
    return null;
  }
  const family = inferCareFamily(`${offer.label} ${offer.match}`);
  const brief = family
    ? briefs.find((item) => inferCareFamily(item.name) === family)
    : null;
  const wanted = String(offer.template || "").trim();
  const found = wanted ? templates?.find((item) => item.name === wanted) : null;
  const auto = templates ? pickApprovedTemplate(templates, family) : null;

  const soin = !family
    ? { ok: false, text: "Soin non reconnu : ajoute minceur, laser ou visage dans le texte." }
    : !brief
      ? { ok: false, text: `${careLabelForFamily(family)} : aucune fiche soin correspondante plus bas.` }
      : { ok: true, text: `${careLabelForFamily(family)} → fiche « ${brief.name} »` };

  const modele = !templates
    ? { ok: false, text: "Modèles WhatsApp non vérifiés (Meta injoignable)." }
    : wanted
      ? !found
        ? {
            ok: false,
            text: `« ${wanted} » introuvable chez Meta. L’ancien modèle ne part pas à la place.`,
          }
        : found.status !== "APPROVED"
          ? {
              ok: false,
              text: `« ${wanted} » ${WA_STATUS_LABELS[found.status] || found.status.toLowerCase()}. Le 1er WhatsApp attend ce modèle.`,
            }
          : { ok: true, text: `1er WhatsApp : ${wanted} (approuvé)` }
      : auto
        ? { ok: true, text: `1er WhatsApp automatique : ${auto.name} (approuvé)` }
        : { ok: false, text: "Aucun modèle WhatsApp approuvé pour ce soin." };
  const sent = found?.status === "APPROVED" ? found : auto;
  const preview = previewTemplateBody(sent?.body, offer.label);

  return (
    <div className="grid gap-2 md:col-span-4">
      <div className="flex flex-wrap gap-2 text-[11px] font-semibold">
        {[soin, modele].map((item) => (
          <span
            key={item.text}
            className={`rounded-full px-2.5 py-1 ${
              item.ok ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"
            }`}
          >
            {item.ok ? "✓ " : "⚠ "}
            {item.text}
          </span>
        ))}
      </div>
      {preview ? (
        <p className="rounded-xl bg-white px-3 py-2 text-xs font-medium leading-5 text-slate-500">
          {preview}
        </p>
      ) : null}
    </div>
  );
}

const SEYA_VIEW_KEY = "bookea-seya-view";

function readSeyaView(): "inbox" | "settings" {
  if (typeof window === "undefined") {
    return "inbox";
  }
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get("reglages") === "1" || params.get("view") === "settings") {
      return "settings";
    }
    const stored = window.sessionStorage.getItem(SEYA_VIEW_KEY);
    if (stored === "settings" || stored === "inbox") {
      return stored;
    }
  } catch {
    return "inbox";
  }
  return "inbox";
}

function readSettingsPane(): "general" | "negotiation" | "recovery" | "confirmation" {
  if (typeof window === "undefined") {
    return "general";
  }
  const pane = new URLSearchParams(window.location.search).get("panneau");
  if (pane === "negotiation" || pane === "recovery" || pane === "confirmation") {
    return pane;
  }
  return "general";
}

function writeSeyaView(next: "inbox" | "settings") {
  try {
    window.sessionStorage.setItem(SEYA_VIEW_KEY, next);
  } catch {
    return;
  }
}

export default function SeyaCrmPage() {
  const [tasks, setTasks] = useState<SeyaTask[]>([]);
  const [prompt, setPrompt] = useState(
    "Prépare les relances prioritaires du jour et évite les doublons.",
  );
  const [summary, setSummary] = useState("Analyse du centre en cours…");
  const [depositLinks, setDepositLinks] =
    useState<CenterDepositLinkSetting[]>(defaultCenterDepositLinks);
  const [selectedDepositLinkId, setSelectedDepositLinkId] = useState(
    String(defaultCenterDepositLinks[0]?.id ?? ""),
  );
  const [centerId, setCenterId] = useState("");
  const [centerName, setCenterName] = useState("le centre");
  const [leads, setLeads] = useState<Lead[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [hours, setHours] = useState(defaultCenterDayHours);
  const [agentSettings, setAgentSettings] = useState<SeyaAgentSettings>(
    defaultSeyaAgentSettings,
  );
  const agentSettingsRef = useRef(agentSettings);
  agentSettingsRef.current = agentSettings;
  const savedAgentSettingsRef = useRef<SeyaAgentSettings | null>(null);
  const persistSeqRef = useRef(0);
  const persistTailRef = useRef(Promise.resolve());
  const removedTreatmentNamesRef = useRef<string[]>([]);
  const persistConversationsSeqRef = useRef(0);
  const loadSeqRef = useRef(0);
  const bodyLoadSeqRef = useRef(0);
  const settingsCenterIdRef = useRef("");
  const settingsReadableRef = useRef(false);
  const [settingsReadable, setSettingsReadable] = useState(false);
  const settingsEmptyRef = useRef(false);
  const [settingsEmpty, setSettingsEmpty] = useState(false);
  const storedSeyaRef = useRef<Record<string, unknown>>({});
  const missionChoiceRef = useRef<SeyaMission | null>(null);
  const [missionChoice, setMissionChoice] = useState<SeyaMission | null>(null);
  const [conversations, setConversations] = useState<SeyaConversation[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(
    null,
  );
  const [reply, setReply] = useState("");
  const [savingAgent, setSavingAgent] = useState(false);
  const [agentFeedback, setAgentFeedback] = useState("");
  const [ficheGaps, setFicheGaps] = useState<Array<{ code: string; message: string }>>([]);
  const [sharedNumber, setSharedNumber] = useState(
    formatSharedWhatsAppNumber(BOOKEA_SHARED_WHATSAPP_NUMBER),
  );
  const [whatsappConnected, setWhatsappConnected] = useState(false);
  const [waTemplates, setWaTemplates] = useState<WaTemplate[] | null>(null);
  const [replying, setReplying] = useState(false);
  const [notifyTesting, setNotifyTesting] = useState(false);
  const [notifyFeedback, setNotifyFeedback] = useState("");
  const [view, setView] = useState<"inbox" | "settings">(readSeyaView);
  const [settingsPane, setSettingsPane] = useState<"general" | "negotiation" | "recovery" | "confirmation">(readSettingsPane);
  const [settingsReady, setSettingsReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminCenters, setAdminCenters] = useState<AccessibleCenter[]>([]);

  function setSeyaView(next: "inbox" | "settings") {
    setView(next);
    writeSeyaView(next);
  }

  const stats = useMemo(
    () => ({
      urgent: tasks.filter((task) => task.priority === "Haute").length,
      ready: tasks.filter((task) => task.status === "Prêt").length,
      sent: tasks.filter((task) => task.status === "Envoyé").length,
      pending: tasks.filter((task) => task.status !== "Envoyé").length,
    }),
    [tasks],
  );

  const inbox = useMemo(() => sortSeyaInbox(conversations), [conversations]);

  const selectedConversation =
    inbox.find((item) => item.id === selectedConversationId) ??
    inbox[0] ??
    null;

  const availableSlots = useMemo(
    () =>
      suggestAvailableSlots({
        appointments,
        hours,
      }),
    [appointments, hours],
  );

  useEffect(() => {
    const refreshDepositLinks = () => {
      const settings = readCenterSettings();
      const nextLinks =
        settings?.depositLinks?.filter((link) => link.active) ??
        defaultCenterDepositLinks;

      setDepositLinks(nextLinks.length > 0 ? nextLinks : defaultCenterDepositLinks);
      setSelectedDepositLinkId((current) => {
        const hasCurrent = nextLinks.some((link) => String(link.id) === current);
        return hasCurrent ? current : String(nextLinks[0]?.id ?? "");
      });
    };

    refreshDepositLinks();
    window.addEventListener("bookea-center-settings-updated", refreshDepositLinks);
    return () =>
      window.removeEventListener(
        "bookea-center-settings-updated",
        refreshDepositLinks,
      );
  }, []);

  useEffect(() => {
    let cancelled = false;
    let loaded = false;
    let refreshInFlight = false;
    const loadSeq = ++loadSeqRef.current;

    const params = new URLSearchParams(window.location.search);
    const requestedCenterId = String(
      params.get("center") || params.get("centerId") || "",
    ).trim();
    if (requestedCenterId) {
      saveActiveCenterId(requestedCenterId);
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.delete("center");
      nextUrl.searchParams.delete("centerId");
      window.history.replaceState(
        {},
        "",
        `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`,
      );
    }
    const savedCenterId = requestedCenterId || readActiveCenterId() || "";
    if (savedCenterId) {
      const localConversations = readLocalSeyaConversations(savedCenterId);
      setCenterId(savedCenterId);
      settingsCenterIdRef.current = savedCenterId;
      if (localConversations.length > 0) {
        setConversations(localConversations);
        setSelectedConversationId(localConversations[0]?.id ?? null);
      }
    }
    const openSettings = readSeyaView() === "settings";
    void loadIsBookeaAdmin()
      .then(async (allowed) => {
        if (cancelled) {
          return;
        }
        setIsAdmin(allowed);
        if (!allowed) {
          return;
        }
        const centers = await loadAccessibleCenters();
        if (!cancelled) {
          setAdminCenters(centers);
        }
      })
      .catch(() => undefined);

    async function loadInbox() {
      try {
        if (!openSettings) {
          // Rangement des fils entre centres : lourd (toute la plateforme), jamais bloquant,
          // au plus une fois par heure depuis ce navigateur.
          const REHOME_KEY = "bookea-seya-rehome-at";
          const lastRehome = Number(window.localStorage.getItem(REHOME_KEY) || 0);
          if (Date.now() - lastRehome > 60 * 60 * 1000) {
            window.localStorage.setItem(REHOME_KEY, String(Date.now()));
            void fetch("/api/seya/rehome", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            }).catch(() => null);
          }
        }
        const seya = await loadSeyaAgentSettings({
          includeConversations: false,
          centerId: savedCenterId || undefined,
        });
        if (cancelled || loadSeq !== loadSeqRef.current) {
          return;
        }
        const storedConversations = seya.conversations?.length
          ? seya.conversations
          : seya.centerId
            ? readLocalSeyaConversations(seya.centerId)
            : [];
        if (seya.centerId) {
          writeLocalSeyaConversations(seya.centerId, storedConversations, {
            notify: false,
          });
        }
        setCenterId(seya.centerId);
        settingsCenterIdRef.current = seya.centerId;
        setCenterName(seya.centerName);
        settingsReadableRef.current = seya.settingsReadable !== false;
        setSettingsReadable(settingsReadableRef.current);
        settingsEmptyRef.current = seya.settingsEmpty === true;
        setSettingsEmpty(settingsEmptyRef.current);
        storedSeyaRef.current =
          seya.storedSeya && typeof seya.storedSeya === "object"
            ? seya.storedSeya
            : {};
        const storedMission = displayedMissionChoice(seya.storedSeya);
        const nextMission = storedMission ? (storedMission as SeyaMission) : null;
        missionChoiceRef.current = nextMission;
        setMissionChoice(nextMission);
        setFicheGaps(Array.isArray(seya.gaps) ? seya.gaps : []);
        if (settingsReadableRef.current && !settingsEmptyRef.current) {
          savedAgentSettingsRef.current = seya.settings;
          setAgentSettings(seya.settings);
          setAgentFeedback("");
        } else if (settingsReadableRef.current && settingsEmptyRef.current) {
          const blank = blankNewSeyaAgentSettings();
          savedAgentSettingsRef.current = null;
          setAgentSettings(blank);
          agentSettingsRef.current = blank;
          setAgentFeedback("");
        } else {
          savedAgentSettingsRef.current = null;
          setAgentFeedback(
            "Les réglages de ce centre n’ont pas pu être chargés. Le formulaire est bloqué : rien ne sera enregistré.",
          );
        }
        setSettingsReady(true);
        setConversations(storedConversations);
        // Lien « Voir dans Seya CRM » depuis la fiche prospect : ?lead=… ou ?phone=…
        const params = new URLSearchParams(window.location.search);
        const linkedLead = String(params.get("lead") || "").trim();
        const linkedPhone = String(params.get("phone") || "").replace(/\D/g, "").slice(-9);
        const wantsLinked = Boolean(linkedLead || linkedPhone.length === 9);
        const linked = storedConversations.find(
          (item) =>
            (linkedLead && item.leadId === linkedLead) ||
            (linkedPhone.length === 9 &&
              String(item.phone || "").replace(/\D/g, "").slice(-9) === linkedPhone),
        );
        if (wantsLinked && !linked) {
          setSelectedConversationId(null);
          setSummary("Aucune conversation WhatsApp pour ce prospect.");
        } else {
          setSelectedConversationId((current) =>
            linked
              ? linked.id
              : current && storedConversations.some((item) => item.id === current)
                ? current
                : (storedConversations[0]?.id ?? null),
          );
        }
        loaded = true;
      } catch {
        if (!cancelled && loadSeq === loadSeqRef.current) {
          settingsReadableRef.current = false;
          setSettingsReadable(false);
          settingsEmptyRef.current = false;
          setSettingsEmpty(false);
          missionChoiceRef.current = null;
          setMissionChoice(null);
          savedAgentSettingsRef.current = null;
          setSettingsReady(true);
          setAgentFeedback(
            "Les réglages de ce centre n’ont pas pu être chargés. Le formulaire est bloqué : rien ne sera enregistré.",
          );
          setSummary(
            openSettings
              ? "Impossible de charger les réglages Seya de ce centre."
              : "Impossible de charger les conversations Seya de ce centre.",
          );
        }
      }
    }

    async function loadTasks() {
      try {
        const [leadData, appointmentData, clientData, centerHours] =
          await Promise.all([
            loadCrmLeads().catch(() => ({ leads: [] as Lead[] })),
            loadCrmAppointments().catch(() => [] as Appointment[]),
            loadCrmClients().catch(() => ({ clients: [] })),
            loadCenterHours().catch(() => defaultCenterDayHours),
          ]);
        if (cancelled) {
          return;
        }
        setLeads(leadData.leads);
        setAppointments(appointmentData);
        setHours(centerHours);
        const nextTasks = buildSeyaTasks({
          leads: leadData.leads,
          appointments: appointmentData,
          clients: clientData.clients,
        });
        setTasks(nextTasks);
        setSummary(
          nextTasks.length === 0
            ? "Aucune action prioritaire détectée sur ce centre pour aujourd'hui."
            : `${nextTasks.length} action${nextTasks.length > 1 ? "s" : ""} détectée${nextTasks.length > 1 ? "s" : ""} à partir des leads, rendez-vous et soldes du centre.`,
        );
      } catch {
        if (!cancelled) {
          setTasks([]);
        }
      }
    }

    async function refreshConversations() {
      if (cancelled || !loaded || refreshInFlight) {
        return;
      }
      refreshInFlight = true;
      try {
        const seya = await refreshSeyaConversations();
        const activeId = readActiveCenterId();
        if (
          cancelled ||
          loadSeq !== loadSeqRef.current ||
          !seya.centerId ||
          (activeId && seya.centerId !== activeId) ||
          (settingsCenterIdRef.current &&
            seya.centerId !== settingsCenterIdRef.current)
        ) {
          return;
        }
        const next = seya.conversations || [];
        writeLocalSeyaConversations(seya.centerId, next, { notify: false });
        setConversations((current) => mergeInboxRefresh(current, next));
      } catch {
        return;
      } finally {
        refreshInFlight = false;
      }
    }

    void loadInbox();
    if (!openSettings) {
      void loadTasks();
    }
    const poll = openSettings
      ? 0
      : window.setInterval(() => {
          if (document.visibilityState === "visible") {
            void refreshConversations();
          }
        }, 30000);
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") {
        void refreshConversations();
      }
    };
    const reloadOnCenterChange = () => {
      window.location.reload();
    };
    const cancelPersistOnSwitch = () => {
      persistSeqRef.current += 1;
      loadSeqRef.current += 1;
      setSavingAgent(false);
      setAgentFeedback(
        "Changement de centre : enregistrement interrompu pour éviter tout mélange.",
      );
    };
    window.addEventListener("bookea-center-will-switch", cancelPersistOnSwitch);
    window.addEventListener("bookea-active-center-changed", reloadOnCenterChange);
    if (!openSettings) {
      window.addEventListener("focus", refreshConversations);
      document.addEventListener("visibilitychange", refreshIfVisible);
    }
    void fetch("/api/seya/whatsapp")
      .then((response) => response.json())
      .then((payload) => {
        if (cancelled) {
          return;
        }
        setSharedNumber(
          payload?.number
            ? formatSharedWhatsAppNumber(String(payload.number))
            : "Numéro Bookea unique",
        );
        setWhatsappConnected(Boolean(payload?.connected));
      })
      .catch(() => null);
    void fetch("/api/seya/whatsapp?templates=1")
      .then((response) => response.json())
      .then((payload) => {
        if (!cancelled && payload?.ok && Array.isArray(payload.templates)) {
          setWaTemplates(payload.templates as WaTemplate[]);
        }
      })
      .catch(() => null);

    return () => {
      cancelled = true;
      if (poll) {
        window.clearInterval(poll);
      }
      window.removeEventListener(
        "bookea-center-will-switch",
        cancelPersistOnSwitch,
      );
      window.removeEventListener(
        "bookea-active-center-changed",
        reloadOnCenterChange,
      );
      window.removeEventListener("focus", refreshConversations);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, []);

  useEffect(() => {
    if (view !== "inbox" || !centerId) {
      return;
    }
    let cancelled = false;
    void refreshSeyaConversations()
      .then((seya) => {
        if (cancelled || seya.centerId !== settingsCenterIdRef.current) {
          return;
        }
        setConversations(seya.conversations || []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [view, centerId]);

  const selectedDepositLink =
    depositLinks.find((link) => String(link.id) === selectedDepositLinkId) ??
    depositLinks[0] ??
    defaultCenterDepositLinks[0];

  function persistConversations(next: SeyaConversation[]) {
    setConversations(next);
    if (!centerId) {
      return;
    }
    writeLocalSeyaConversations(centerId, next, { notify: false });
    const seq = ++persistConversationsSeqRef.current;
    void saveSeyaConversations(next, centerId)
      .then((saved) => {
        if (seq !== persistConversationsSeqRef.current) {
          return;
        }
        setConversations((current) =>
          mergeSeyaConversations(
            saved,
            current.filter((item) =>
              saved.some((remoteItem) => isSameSeyaConversation(remoteItem, item)),
            ),
          ),
        );
      })
      .catch(() => null);
  }

  function updateConversation(next: SeyaConversation) {
    persistConversations(
      conversations.map((item) => (item.id === next.id ? next : item)),
    );
  }

  async function persistAgentSettings(next: SeyaAgentSettings) {
    if (settingsEmptyRef.current) {
      setAgentFeedback(
        "Seul le Super Admin Bookéa peut créer la fiche initiale de ce centre.",
      );
      return;
    }
    if (!settingsReadableRef.current) {
      setAgentFeedback(
        "Les réglages enregistrés n’ont pas pu être lus. Rien n’a été modifié.",
      );
      return;
    }
    const savedNow = savedAgentSettingsRef.current;
    const typed = agentSettingsRef.current;
    let nextSettings = next;
    if (savedNow && typed && typed !== next) {
      const nextKeys = new Set(changedSeyaSettingKeys(savedNow, next));
      const localKeys = changedSeyaSettingKeys(savedNow, typed);
      const kept = Object.fromEntries(
        localKeys
          .filter((key) => !nextKeys.has(key))
          .map((key) => [key, typed[key]]),
      );
      if (Object.keys(kept).length > 0) {
        nextSettings = { ...next, ...kept };
      }
    }
    agentSettingsRef.current = nextSettings;
    setAgentSettings(nextSettings);
    const targetCenterId = centerId || settingsCenterIdRef.current;
    if (!targetCenterId) {
      setAgentFeedback("Centre introuvable : réglages non enregistrés.");
      return;
    }
    if (
      settingsCenterIdRef.current &&
      settingsCenterIdRef.current !== targetCenterId
    ) {
      setAgentFeedback(
        "Centre différent de la fiche chargée : réglages non enregistrés.",
      );
      return;
    }
    const activeId = readActiveCenterId();
    if (activeId && activeId !== targetCenterId) {
      setAgentFeedback(
        "Le centre actif a changé : réglages non enregistrés.",
      );
      return;
    }
    const saved = savedAgentSettingsRef.current;
    if (!saved) {
      setAgentFeedback("Réglages en cours de chargement : réessayez dans un instant.");
      return;
    }
    if (
      Array.isArray(saved.treatmentBriefs) &&
      saved.treatmentBriefs.length > 0 &&
      Array.isArray(nextSettings.treatmentBriefs) &&
      nextSettings.treatmentBriefs.length === 0
    ) {
      setAgentSettings(saved);
      agentSettingsRef.current = saved;
      setAgentFeedback("Les soins de ce centre ne peuvent pas être effacés.");
      return;
    }
    const seq = ++persistSeqRef.current;
    const job = persistTailRef.current
      .catch(() => undefined)
      .then(async () => {
        if (seq !== persistSeqRef.current) {
          return;
        }
        const latest = agentSettingsRef.current;
        const baseline = savedAgentSettingsRef.current;
        if (!baseline) {
          return;
        }
        const changedKeys = ensureMissionChangedKey(
          storedSeyaRef.current,
          missionChoiceRef.current,
          changedSeyaSettingKeys(baseline, latest),
        );
        if (changedKeys.length === 0) {
          return;
        }
        const settingsToSave =
          missionChoiceRef.current && changedKeys.includes("seyaMission")
            ? { ...latest, seyaMission: missionChoiceRef.current }
            : latest;
        setSavingAgent(true);
        setAgentFeedback("Enregistrement…");
        const removedTreatmentNames = [...removedTreatmentNamesRef.current];
        try {
          const result = await saveSeyaAgentSettings(
            settingsToSave,
            targetCenterId,
            changedKeys as (keyof SeyaAgentSettings)[],
            { removedTreatmentNames },
          );
          if (seq !== persistSeqRef.current) {
            return;
          }
          if (result.centerId !== targetCenterId) {
            setAgentFeedback(
              "Centre différent après sauvegarde : modifications conservées dans le formulaire, rien n’a été mélangé.",
            );
            return;
          }
          savedAgentSettingsRef.current = result.settings;
          if (missionChoiceRef.current) {
            storedSeyaRef.current = {
              ...storedSeyaRef.current,
              seyaMission: missionChoiceRef.current,
            };
          }
          if (Array.isArray(result.gaps)) {
            setFicheGaps(result.gaps);
          }
          removedTreatmentNamesRef.current = removedTreatmentNamesRef.current.filter(
            (name) => !removedTreatmentNames.includes(name),
          );
          if (agentSettingsRef.current === latest) {
            setAgentSettings(result.settings);
            agentSettingsRef.current = result.settings;
          }
          setAgentFeedback(
            `Enregistré pour ${result.centerName || centerName} uniquement.`,
          );
        } catch (error) {
          if (seq !== persistSeqRef.current) {
            return;
          }
          setAgentFeedback(seyaSettingsSaveErrorMessage(error));
        } finally {
          if (seq === persistSeqRef.current) {
            setSavingAgent(false);
          }
        }
      });
    persistTailRef.current = job;
    await job;
  }

  function persistCurrentAgentSettings() {
    window.setTimeout(() => {
      void persistAgentSettings(agentSettingsRef.current);
    }, 0);
  }

  async function sendCenterNotifyTest() {
    const email = String(agentSettings.centerProfile?.supportEmail || "").trim();
    if (!centerId) {
      setNotifyFeedback("Centre introuvable.");
      return;
    }
    if (!email) {
      setNotifyFeedback("Indiquez l’email du centre, puis renvoyez un test.");
      return;
    }
    setNotifyTesting(true);
    setNotifyFeedback("Envoi du test…");
    try {
      await persistAgentSettings(agentSettingsRef.current);
      const response = await fetch("/api/seya/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ centerId, email }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        recipients?: string[];
      };
      if (payload.ok) {
        const to = payload.recipients?.join(", ") || email;
        setNotifyFeedback(`Test envoyé à ${to}. Vérifiez la boîte mail.`);
        return;
      }
      setNotifyFeedback(
        payload.error || "Impossible d’envoyer le test.",
      );
    } catch {
      setNotifyFeedback("Impossible d’envoyer le test.");
    } finally {
      setNotifyTesting(false);
    }
  }

  function removeOfferMap(index: number) {
    const current = agentSettingsRef.current;
    void persistAgentSettings({
      ...current,
      offerMaps: current.offerMaps.filter((_, offerIndex) => offerIndex !== index),
    });
  }

  function removeTreatmentBrief(index: number) {
    const current = agentSettingsRef.current;
    const name = String(current.treatmentBriefs[index]?.name || "").trim();
    if (name) {
      removedTreatmentNamesRef.current = [...removedTreatmentNamesRef.current, name];
    }
    void persistAgentSettings({
      ...current,
      treatmentBriefs: current.treatmentBriefs.filter(
        (_, briefIndex) => briefIndex !== index,
      ),
    });
  }

  async function postWhatsAppSend(
    conversation: SeyaConversation,
    text: string,
    preferTemplate: boolean,
  ) {
    const response = await fetch("/api/seya/whatsapp", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await staffAuthHeaders()) },
      body: JSON.stringify({
        action: "send",
        centerId: centerId || readActiveCenterId() || "",
        phone: conversation.phone,
        text,
        firstName: conversation.firstName,
        centerName,
        treatment:
          conversation.offerLabel ||
          conversation.qualification?.need ||
          conversation.treatment ||
          "",
        campaign: conversation.campaign || "",
        offerLabel: conversation.offerLabel || "",
        templateName:
          findOfferMap(
            agentSettingsRef.current,
            conversation.campaign || "",
            conversation.treatment || "",
          )?.template || "",
        preferTemplate,
      }),
    });
    return (await response.json().catch(() => ({}))) as {
      sent?: boolean;
      reason?: string;
      error?: string;
      via?: string;
      text?: string;
    };
  }

  function explainWhatsAppFailure(payload: {
    reason?: string;
    error?: string;
  }) {
    if (payload.reason === "template_required") {
      return (
        payload.error ||
        "Le premier WhatsApp part via le modèle générique (prénom, centre, offre). Il doit être Approuvé une fois dans Meta."
      );
    }
    return payload.error || "L’envoi Bookea a échoué. Réessaie dans une minute.";
  }

  async function deliverWhatsAppTexts(
    conversation: SeyaConversation,
    texts: string[],
    onTemplateText?: (draft: string, sent: string) => void,
  ) {
    if (!conversation.phone.trim()) {
      setAgentFeedback("Ce prospect n’a pas de numéro WhatsApp.");
      return false;
    }
    const outgoing = texts.map((item) => item.trim()).filter(Boolean);
    if (outgoing.length === 0) {
      return true;
    }

    if (!whatsappConnected) {
      window.open(whatsappHref(conversation.phone, outgoing.join("\n\n")), "_blank");
      return true;
    }

    setAgentFeedback("Envoi depuis le numéro Bookea…");
    try {
      for (const text of outgoing) {
        const payload = await postWhatsAppSend(
          conversation,
          text,
          prefersWelcomeTemplate(conversation, text),
        );
        if (!payload.sent) {
          updateConversation({
            ...conversation,
            sendError: payload.error || payload.reason || "échec WhatsApp",
            updatedAt: new Date().toISOString(),
          });
          setAgentFeedback(explainWhatsAppFailure(payload));
          return false;
        }
        if (payload.via === "template" && payload.text?.trim()) {
          onTemplateText?.(text, payload.text.trim());
        }
      }
      setAgentFeedback(
        `Message envoyé depuis ${formatSharedWhatsAppNumber()} (Bookea).`,
      );
      return true;
    } catch {
      setAgentFeedback("Impossible de joindre l’API WhatsApp Bookea.");
      return false;
    }
  }

  async function sendWhatsApp(conversation: SeyaConversation) {
    const message = lastOutgoingMessage(conversation);
    if (!message || !conversation.phone.trim()) {
      setAgentFeedback("Ce prospect n’a pas de numéro WhatsApp.");
      return;
    }

    let sentText = message.text;
    const sent = await deliverWhatsAppTexts(
      conversation,
      [message.text],
      (_draft, templateText) => {
        sentText = templateText;
      },
    );
    if (!sent) {
      return;
    }

    const next: SeyaConversation = {
      ...conversation,
      messages: conversation.messages.map((item) =>
        item.id === message.id ? { ...item, text: sentText } : item,
      ),
      status: conversation.status === "À envoyer" ? "En cours" : conversation.status,
      sendError: null,
      sentVia: "whatsapp",
      updatedAt: new Date().toISOString(),
    };
    updateConversation(next);

    const lead = leads.find((item) => item.id === conversation.leadId);
    try {
      await addCrmLeadActivity(
        conversation.leadId,
        `Seya WhatsApp : ${sentText}`,
      );
      await updateCrmLeadNextAction(conversation.leadId, "Agent Seya WhatsApp");
      if (lead && lead.status === "Nouveau") {
        await updateCrmLeadStatus(lead, "Message WhatsApp envoyé");
      }
    } catch {
      // The WhatsApp window still opens even if the CRM note fails.
    }
  }

  async function sendCentreReply() {
    if (!selectedConversation || replying) {
      return;
    }

    const text = reply.trim();
    if (!text) {
      return;
    }

    setReplying(true);
    setReply("");
    const sent = await deliverWhatsAppTexts(selectedConversation, [text]);
    setReplying(false);
    if (!sent) {
      setReply(text);
      return;
    }

    const patched = applyCentreMessage(
      {
        ...selectedConversation,
        messages: [
          ...selectedConversation.messages,
          createSeyaMessage("centre", text),
        ],
      },
      text,
      new Date(),
    );
    const next: SeyaConversation = {
      ...patched,
      status:
        patched.status === "À envoyer" ? "En cours" : patched.status,
      sendError: null,
      sentVia: "whatsapp",
      updatedAt: new Date().toISOString(),
    };
    updateConversation(next);

    const lead = leads.find((item) => item.id === selectedConversation.leadId);
    try {
      await addCrmLeadActivity(
        selectedConversation.leadId,
        `Seya WhatsApp : ${text}`,
      );
      await updateCrmLeadNextAction(
        selectedConversation.leadId,
        "Agent Seya WhatsApp",
      );
      if (lead && lead.status === "Nouveau") {
        await updateCrmLeadStatus(lead, "Message WhatsApp envoyé");
      }
    } catch {
      // The WhatsApp send already succeeded.
    }
  }

  async function submitLeadReply(nextReply?: string) {
    if (!selectedConversation || replying) {
      return;
    }

    const text = (nextReply ?? reply).trim();
    if (!text) {
      return;
    }

    setReplying(true);
    setReply("");
    setAgentFeedback("Seya réfléchit…");

    let result = applyLeadReply(
      selectedConversation,
      text,
      agentSettings,
      availableSlots,
    );

    try {
      const response = await fetch("/api/seya/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversation: selectedConversation,
          text,
          centerId,
          slots: availableSlots,
          appointments,
          hours,
          centerName,
          centerAddress: [
            readCenterSettings()?.center?.address,
            readCenterSettings()?.center?.postalCode,
            readCenterSettings()?.center?.city,
          ]
            .filter(Boolean)
            .join(", "),
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        conversation?: SeyaConversation;
        shouldBook?: { date: string; time: string; label: string } | null;
        via?: string;
        ai?: boolean;
      };
      if (payload.conversation) {
        result = {
          conversation: payload.conversation,
          shouldBook: payload.shouldBook ?? null,
        };
        setAgentFeedback(
          payload.via === "ai" ? "Réponse IA Seya." : "Réponse Seya (règles).",
        );
      } else {
        setAgentFeedback("Réponse Seya (règles).");
      }
    } catch {
      setAgentFeedback("Réponse Seya (règles).");
    } finally {
      setReplying(false);
    }

    updateConversation(result.conversation);

    const seyaTexts = newTextsFromAuthor(
      selectedConversation.messages,
      result.conversation.messages,
      "seya",
    );
    if (seyaTexts.length > 0) {
      const sent = await deliverWhatsAppTexts(result.conversation, seyaTexts);
      if (sent) {
        updateConversation({
          ...result.conversation,
          sendError: null,
          sentVia: "whatsapp",
          updatedAt: new Date().toISOString(),
        });
      }
    }

    if (!result.shouldBook) {
      return;
    }

    const lead = leads.find((item) => item.id === selectedConversation.leadId);
    const treatment =
      result.conversation.qualification.need ||
      selectedConversation.treatment ||
      "Soin à préciser";

    try {
      const previous = selectedConversation.bookedSlot;
      const digits = (value: string) => String(value || "").replace(/\D/g, "").slice(-9);
      const phoneKey = digits(selectedConversation.phone);
      const sameSlot = previous?.date && previous?.time
        ? appointments.filter((item) => {
            if (/annul/i.test(String(item.status || ""))) {
              return false;
            }
            return (
              String(item.date).slice(0, 10) === String(previous.date).slice(0, 10) &&
              String(item.start).slice(0, 5) === String(previous.time).slice(0, 5)
            );
          })
        : [];
      const existingAppointment =
        sameSlot.find((item) => phoneKey.length >= 9 && digits(item.phone) === phoneKey) ||
        (sameSlot.length === 1 ? sameSlot[0] : undefined);

      let saved: Appointment;
      if (existingAppointment && isPersistedAppointmentId(existingAppointment.id)) {
        saved = {
          ...existingAppointment,
          date: result.shouldBook.date,
          start: result.shouldBook.time,
          notes: `RDV Seya décalé · ${treatment}`,
        };
        await persistCrmAppointment(saved);
        setAppointments((current) =>
          current.map((item) => (item.id === saved.id ? saved : item)),
        );
      } else {
        saved = await createCrmAppointment({
          id: `seya-${Date.now()}`,
          personName: displayPersonName(
            selectedConversation.firstName,
            selectedConversation.lastName,
          ),
          phone: selectedConversation.phone,
          treatment,
          practitionerId: practitioners[0]?.id ?? "samantha",
          cabinId: cabins[0]?.id ?? "cabine-1",
          date: result.shouldBook.date,
          start: result.shouldBook.time,
          duration: 60,
          status: "À confirmer",
          source: "Seya",
          notes: "RDV pris par l’agent Seya WhatsApp",
        });
        setAppointments((current) => [...current, saved]);
      }
      if (lead) {
        await updateCrmLeadStatus(lead, "RDV pris");
      }
      await addCrmLeadActivity(
        selectedConversation.leadId,
        existingAppointment
          ? `RDV Seya décalé au ${result.shouldBook.label}.`
          : `RDV Seya posé le ${result.shouldBook.label}.`,
      );
      setAgentFeedback(`Rendez-vous posé dans l’agenda : ${result.shouldBook.label}.`);
    } catch {
      setAgentFeedback("L’agent a validé le créneau, mais le rendez-vous n’a pas pu être écrit dans l’agenda.");
    }
  }

  function validateTask(id: number) {
    setTasks((current) =>
      current.map((task) =>
        task.id === id ? { ...task, status: "Prêt" } : task,
      ),
    );
  }

  function sendTask(id: number) {
    setTasks((current) =>
      current.map((task) =>
        task.id === id ? { ...task, status: "Envoyé" } : task,
      ),
    );
  }

  function sendDepositSms(task: SeyaTask) {
    if (!selectedDepositLink) return;
    const message = `${selectedDepositLink.message} ${selectedDepositLink.url}`.trim();
    const phone = task.phone.replace(/\s+/g, "");
    window.location.assign(`sms:${phone}?&body=${encodeURIComponent(message)}`);
    sendTask(task.id);
  }

  function runSeya() {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt) return;
    setSummary(
      `Seya a analysé la demande : "${cleanPrompt}". Les actions ont été priorisées et attendent validation humaine avant envoi automatique.`,
    );
  }

  return (
    <main
      className={`bg-[#eef3f9] px-4 py-4 text-slate-950 sm:px-6 ${
        view === "inbox"
          ? "flex h-full min-h-0 flex-1 flex-col overflow-hidden"
          : "min-h-full"
      }`}
      data-sidebar-collapse-area="true"
    >
      <section className="mb-4 flex shrink-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-violet-600">
            {centerName} · {sharedNumber}
          </p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight">Seya</h1>
        </div>
        <div className="flex items-center gap-3">
        <NotificationsBell />
        <div className="flex rounded-2xl bg-white p-1 shadow-sm ring-1 ring-slate-200">
          <button
            type="button"
            onClick={() => setSeyaView("inbox")}
            className={`rounded-xl px-4 py-2 text-sm font-semibold ${
              view === "inbox" ? "bg-slate-950 text-white" : "text-slate-600"
            }`}
          >
            Messagerie
          </button>
          <button
            type="button"
            onClick={() => setSeyaView("settings")}
            className={`rounded-xl px-4 py-2 text-sm font-semibold ${
              view === "settings" ? "bg-slate-950 text-white" : "text-slate-600"
            }`}
          >
            Réglages
          </button>
        </div>
        </div>
      </section>

      {view === "inbox" ? (
        <div className="min-h-0 flex-1">
        <SeyaInboxBoundary>
        <SeyaInbox
          inbox={inbox}
          selected={selectedConversation}
          leads={leads}
          appointments={appointments}
          settings={{
            ...agentSettings,
            whatsappAgentEnabled: agentSettings.whatsappAgentEnabled,
          }}
          reply={reply}
          feedback={agentFeedback}
          busy={replying}
          onSelect={(id) => {
            setSelectedConversationId(id);
            setReply("");
            const conversation = conversations.find((item) => item.id === id);
            const known = conversation?.messageCount ?? conversation?.messages?.length ?? 0;
            if (!conversation || known <= (conversation.messages?.length || 0)) {
              return;
            }
            const seq = bodyLoadSeqRef.current + 1;
            bodyLoadSeqRef.current = seq;
            void loadSeyaConversationBody(conversation)
              .then((full) => {
                if (seq !== bodyLoadSeqRef.current) {
                  return;
                }
                if (!full?.messages?.length) {
                  setAgentFeedback("Cette conversation n’a pas pu être chargée en entier.");
                  return;
                }
                setConversations((current) =>
                  current.map((item) =>
                    item.id === id
                          ? (normalizeSeyaConversation({
                          ...item,
                          ...full,
                          id: item.id,
                          messages: full.messages,
                          proposedSlots: Array.isArray(full.proposedSlots)
                            ? full.proposedSlots
                            : item.proposedSlots,
                          qualification: full.qualification || item.qualification,
                        }) as SeyaConversation)
                      : item,
                  ),
                );
              })
              .catch(() => {
                if (seq === bodyLoadSeqRef.current) {
                  setAgentFeedback("Cette conversation n’a pas pu être chargée en entier.");
                }
              });
          }}
          onReplyChange={setReply}
          onSendReply={() => void sendCentreReply()}
          onSendWhatsApp={() => {
            if (selectedConversation) {
              void sendWhatsApp(selectedConversation);
            }
          }}
          onPickSlot={(index) => void submitLeadReply(index)}
          onMarkHealthReviewed={() => {
            if (!selectedConversation) {
              return;
            }
            updateConversation(markSeyaHealthReviewed(selectedConversation));
            setAgentFeedback("Vérification santé marquée comme faite.");
          }}
        />
        </SeyaInboxBoundary>
        </div>
      ) : null}

      {view === "settings" ? (
      <section className="mb-6 rounded-3xl border border-violet-200 bg-white p-5 shadow-sm">
        <div className="flex items-start gap-4">
          <div className="grid h-12 w-12 place-items-center rounded-2xl bg-violet-50 text-violet-700">
            <Bot className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-base font-semibold">Agent WhatsApp Seya</h2>
            <SeyaUnmatchedSearches />
            {isAdmin && adminCenters.length > 0 ? (
              <label className="mt-2 block max-w-xl">
                <span className="text-xs font-semibold uppercase tracking-wide text-violet-600">
                  Ouvrir les réglages d’un centre
                </span>
                <span className="relative mt-1 block">
                  <select
                    value={centerId}
                    onChange={(event) => {
                      const nextCenterId = event.target.value;
                      if (!nextCenterId || nextCenterId === centerId) {
                        return;
                      }
                      window.location.assign(
                        `/dashboard/seya-crm?reglages=1&center=${encodeURIComponent(nextCenterId)}`,
                      );
                    }}
                    className="h-11 w-full appearance-none rounded-2xl border border-violet-200 bg-white px-3 pr-10 text-sm font-semibold text-slate-950 outline-none focus:border-violet-500"
                  >
                    {(centerId &&
                    !adminCenters.some((center) => center.id === centerId)
                      ? [
                          {
                            id: centerId,
                            name: centerName || "le centre",
                            slug: "",
                            city: "",
                          },
                          ...adminCenters,
                        ]
                      : adminCenters
                    ).map((center) => (
                      <option key={center.id} value={center.id}>
                        {center.name}
                      </option>
                    ))}
                  </select>
                  <ChevronsUpDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-violet-400" />
                </span>
              </label>
            ) : (
              <p className="mt-1 text-sm font-semibold text-violet-800">
                Centre : {centerName || "—"}
              </p>
            )}
            <p className="mt-1 max-w-3xl text-sm font-medium text-slate-500">
              Ces réglages valent uniquement pour ce centre. Off, 99 € ou
              offert ici ne s’appliquent jamais à un autre établissement.
            </p>
          </div>
        </div>

        {!settingsReady ? (
          <p className="mt-4 rounded-2xl border border-violet-100 bg-violet-50 px-4 py-3 text-sm font-medium text-violet-800">
            Chargement des réglages de {centerName}…
          </p>
        ) : null}
        {settingsReady && !settingsReadable ? (
          <p className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-900">
            Les réglages de {centerName} n’ont pas pu être chargés. Le formulaire est bloqué pour ne pas enregistrer une fiche vide à la place de celle du centre.
          </p>
        ) : null}
        {settingsReady && settingsReadable && settingsEmpty ? (
          <div className="mt-4 rounded-2xl border border-violet-200 bg-violet-50 px-4 py-4">
            <p className="text-sm font-semibold text-violet-950">
              Aucune configuration Seya n’est enregistrée pour {centerName}.
            </p>
            <p className="mt-1 text-sm font-medium text-violet-800">
              La lecture a réussi : la fiche est vide. Seul le Super Admin Bookéa peut la créer. Le client ne peut pas l’initialiser, et WhatsApp n’est pas activé.
            </p>
            {isAdmin && centerId ? (
              <a
                href={`/dashboard/admin-centres#center-${centerId}`}
                className="mt-3 inline-flex h-11 items-center rounded-2xl bg-slate-950 px-4 text-sm font-semibold text-white"
              >
                Initialiser dans le Super Admin
              </a>
            ) : null}
          </div>
        ) : null}
        <fieldset
          disabled={!settingsReady || !settingsReadable || settingsEmpty}
          className={
            !settingsReadable
              ? "opacity-50"
              : settingsEmpty
                ? "hidden"
                : undefined
          }
        >
        <div className="mt-5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setSettingsPane("general")}
            className={`rounded-full px-4 py-2 text-sm font-semibold ${settingsPane === "general" ? "bg-slate-950 text-white" : "bg-slate-100 text-slate-600"}`}
          >
            Réglages Seya
          </button>
          <button
            type="button"
            onClick={() => setSettingsPane("negotiation")}
            className={`rounded-full px-4 py-2 text-sm font-semibold ${settingsPane === "negotiation" ? "bg-slate-950 text-white" : "bg-slate-100 text-slate-600"}`}
          >
            Négociation commerciale
          </button>
          <button
            type="button"
            onClick={() => setSettingsPane("recovery")}
            className={`rounded-full px-4 py-2 text-sm font-semibold ${settingsPane === "recovery" ? "bg-slate-950 text-white" : "bg-slate-100 text-slate-600"}`}
          >
            Récupération
          </button>
          <button
            type="button"
            onClick={() => setSettingsPane("confirmation")}
            className={`rounded-full px-4 py-2 text-sm font-semibold ${settingsPane === "confirmation" ? "bg-slate-950 text-white" : "bg-slate-100 text-slate-600"}`}
          >
            Confirmation
          </button>
        </div>
        {settingsPane === "general" || settingsPane === "confirmation" || settingsPane === "recovery" ? (
          <EligibleServices
            centerId={centerId}
            value={agentSettings.automationServices}
            onChange={(automationServices) => {
              const next = { ...agentSettingsRef.current, automationServices };
              setAgentSettings(next);
              agentSettingsRef.current = next;
            }}
            onSave={persistCurrentAgentSettings}
          />
        ) : null}
        {settingsPane === "confirmation" ? (
          <ConfirmationSettings
            settings={agentSettings}
            onChange={(confirmation) => {
              setAgentSettings((current) => ({ ...current, confirmation }));
              agentSettingsRef.current = { ...agentSettingsRef.current, confirmation };
            }}
            onSave={persistCurrentAgentSettings}
          />
        ) : null}
        {settingsPane === "recovery" ? (
          <RecoverySettings
            settings={agentSettings}
            onChange={(recovery) => {
              setAgentSettings((current) => ({ ...current, recovery }));
              agentSettingsRef.current = { ...agentSettingsRef.current, recovery };
            }}
            onSave={persistCurrentAgentSettings}
          />
        ) : null}
        {settingsPane === "negotiation" ? (
          <NegotiationSettings
            settings={agentSettings}
            templates={waTemplates}
            onChange={(negotiation) => {
              setAgentSettings((current) => ({ ...current, negotiation }));
              agentSettingsRef.current = { ...agentSettingsRef.current, negotiation };
            }}
            onSave={persistCurrentAgentSettings}
          />
        ) : null}
        {settingsPane === "general" ? (
        <>
        {ficheGaps.length > 0 ? (
          <div className="mt-5 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3">
            <p className="text-sm font-semibold text-amber-950">
              Configuration incomplète pour ce centre
            </p>
            <ul className="mt-2 grid gap-1">
              {ficheGaps.map((gap) => (
                <li key={gap.code} className="text-sm font-medium text-amber-950">
                  {gap.message}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="mt-5 rounded-2xl border border-violet-100 bg-violet-50 px-4 py-3">
          <p className="text-sm font-semibold text-violet-800">{sharedNumber}</p>
          <p className="mt-1 text-xs font-medium text-violet-700">
            Numéro partagé connecté.
          </p>
        </div>

        <div className="mt-5">
          <p className="text-xs font-medium text-slate-500">
            Description du centre
          </p>
          <p className="mt-1 text-xs font-medium leading-4 text-slate-400">
            Fiche de {centerName || "ce centre"} uniquement. Seya ne recopie
            pas tout ça à chaque message : elle s’en sert pour parler de CET
            établissement, jamais d’un autre. Les horaires viennent du
            Planning.
          </p>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {CENTER_PROFILE_FIELDS.map((field) => (
              <label key={field.key} className="grid gap-1">
                <span className="text-xs font-semibold text-slate-600">
                  {field.label}
                </span>
                <span className="text-[11px] font-medium leading-4 text-slate-400">
                  {field.hint}
                </span>
                <textarea
                  value={agentSettings.centerProfile?.[field.key] || ""}
                  onChange={(event) =>
                    setAgentSettings((current) =>
                      patchCenterProfile(current, field.key, event.target.value),
                    )
                  }
                  onBlur={persistCurrentAgentSettings}
                  rows={field.rows || 3}
                  placeholder={field.placeholder}
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium leading-5 text-slate-700 outline-none focus:border-violet-500"
                />
              </label>
            ))}
            <label className="grid gap-1">
              <span className="text-xs font-semibold text-slate-600">
                Téléphone du centre
              </span>
              <span className="text-[11px] font-medium leading-4 text-slate-400">
                Uniquement si on lui demande un numéro.
              </span>
              <input
                value={agentSettings.centerProfile?.supportPhone || ""}
                onChange={(event) =>
                  setAgentSettings((current) =>
                    patchCenterProfile(current, "supportPhone", event.target.value),
                  )
                }
                onBlur={persistCurrentAgentSettings}
                placeholder="02 28 10 79 76"
                className="h-11 rounded-2xl border border-slate-200 bg-slate-50 px-3 text-sm font-medium outline-none focus:border-violet-500"
              />
            </label>
            <label className="grid gap-1">
              <span className="text-xs font-semibold text-slate-600">
                Email du centre
              </span>
              <span className="text-[11px] font-medium leading-4 text-slate-400">
                Seya y envoie un mail quand elle pose un RDV, ou quand
                une opératrice doit rappeler. Si vide, elle utilise la
                boîte connectée dans Mailing. Envoyez un test pour
                vérifier.
              </span>
              <input
                value={agentSettings.centerProfile?.supportEmail || ""}
                onChange={(event) =>
                  setAgentSettings((current) =>
                    patchCenterProfile(current, "supportEmail", event.target.value),
                  )
                }
                onBlur={persistCurrentAgentSettings}
                placeholder="contact@centre.fr"
                className="h-11 rounded-2xl border border-slate-200 bg-slate-50 px-3 text-sm font-medium outline-none focus:border-violet-500"
              />
              <button
                type="button"
                disabled={notifyTesting}
                onClick={() => void sendCenterNotifyTest()}
                className="mt-1 h-11 cursor-pointer rounded-2xl border border-violet-200 bg-violet-50 px-3 text-sm font-semibold text-violet-800 disabled:opacity-60"
              >
                {notifyTesting ? "Envoi…" : "Envoyer un mail test"}
              </button>
              {notifyFeedback ? (
                <span className="text-[11px] font-medium leading-4 text-slate-500">
                  {notifyFeedback}
                </span>
              ) : null}
            </label>
          </div>
        </div>

        <div className="mt-5 grid gap-3">
          <ToggleRow
            title="WhatsApp Seya activé"
            hint="Si c’est off, aucun WhatsApp aux nouveaux leads (Meta, SaveMyLeads, relances)."
            enabled={agentSettings.whatsappAgentEnabled}
            locked={false}
            onToggle={() =>
              void persistAgentSettings({
                ...agentSettings,
                whatsappAgentEnabled: !agentSettings.whatsappAgentEnabled,
              })
            }
          />
          <ToggleRow
            title="Message dès qu’un lead arrive"
            hint={
              missionChoice === "book"
                ? "Seya ouvre la conversation dès qu’un prospect avec téléphone entre dans le CRM."
                : missionChoice
                  ? "Inclus dans la mission choisie."
                  : "Reste éteint tant qu’aucune mission n’est choisie."
            }
            enabled={agentSettings.autoMessageOnNewLead}
            locked={missionChoice !== "book"}
            onToggle={() =>
              void persistAgentSettings({
                ...agentSettings,
                autoMessageOnNewLead: !agentSettings.autoMessageOnNewLead,
              })
            }
          />
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <p className="font-semibold">Mission de Seya</p>
            <p className="mt-1 text-xs font-medium leading-4 text-slate-500">
              Une seule mission à la fois. Seya ne mélange pas prise de
              rendez-vous, accueil, et rappel opératrice.
            </p>
            <div className="mt-3 grid gap-2">
              {SEYA_MISSION_OPTIONS.map((option) => {
                const selected = missionChoice === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      missionChoiceRef.current = option.id;
                      setMissionChoice(option.id);
                      void persistAgentSettings({
                        ...agentSettings,
                        seyaMission: option.id,
                      });
                    }}
                    className={`rounded-2xl border px-4 py-3 text-left ${
                      selected
                        ? "border-violet-300 bg-violet-50"
                        : "border-slate-200 bg-white"
                    }`}
                  >
                    <p className="text-sm font-semibold text-slate-800">
                      {option.title}
                    </p>
                    <p className="mt-1 text-xs font-medium leading-4 text-slate-500">
                      {option.hint}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
          <ToggleRow
            title="Relances"
            hint="Trois relances maximum, aux jours J+ saisis ci-dessous. Stop si refus, stop, ou RDV confirmé. Jamais entre 20 h et 7 h (heure de Paris). Le premier message peut partir la nuit."
            enabled={agentSettings.relanceEnabled}
            locked={
              missionChoice === "welcome_relance" ||
              missionChoice === "welcome_relance_book"
            }
            onToggle={() =>
              void persistAgentSettings({
                ...agentSettings,
                relanceEnabled: !agentSettings.relanceEnabled,
              })
            }
          />
          <div className="grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs font-semibold text-slate-600">
              Calendrier des 3 relances
            </p>
            <p className="text-[11px] font-medium leading-4 text-slate-400">
              J+ se compte après le dernier message du fil. Laissez le texte
              vide pour garder le message automatique. Variables : {"{prenom}"},{" "}
              {"{centre}"}, {"{offre}"}.
            </p>
            {(agentSettings.relances || []).map((item, index) => (
              <div
                key={`relance-${index}`}
                className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-3 md:grid-cols-[88px_1fr]"
              >
                <label className="grid gap-1">
                  <span className="text-[11px] font-semibold text-slate-500">
                    Relance {index + 1} · J+
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={item.afterDays}
                    onChange={(event) =>
                      setAgentSettings((current) => ({
                        ...current,
                        relances: current.relances.map((relance, relanceIndex) =>
                          relanceIndex === index
                            ? {
                                ...relance,
                                afterDays: Number(event.target.value) || 1,
                              }
                            : relance,
                        ),
                      }))
                    }
                    onBlur={persistCurrentAgentSettings}
                    className="h-11 rounded-2xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold outline-none focus:border-violet-500"
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-[11px] font-semibold text-slate-500">
                    Message
                  </span>
                  <textarea
                    value={item.message}
                    onChange={(event) =>
                      setAgentSettings((current) => ({
                        ...current,
                        relances: current.relances.map((relance, relanceIndex) =>
                          relanceIndex === index
                            ? { ...relance, message: event.target.value }
                            : relance,
                        ),
                      }))
                    }
                    onBlur={persistCurrentAgentSettings}
                    rows={3}
                    placeholder="Laisser vide pour le texte automatique"
                    className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium leading-5 text-slate-700 outline-none focus:border-violet-500"
                  />
                </label>
              </div>
            ))}
          </div>
        </div>

        <label className="mt-5 block">
          <span className="mb-2 block text-xs font-medium text-slate-500">
            Consignes générales — communes à tous les centres
          </span>
          <p className="mb-2 text-xs font-medium leading-4 text-slate-400">
            Seya lit ce texte avant chaque réponse. Les offres, tarifs,
            horaires et fiches soin restent ceux du centre.
          </p>
          <textarea
            value={agentSettings.brief}
            onChange={(event) =>
              setAgentSettings((current) => ({
                ...current,
                brief: event.target.value,
              }))
            }
            onBlur={persistCurrentAgentSettings}
            rows={18}
            placeholder="Consignes communes Seya"
            className="w-full rounded-2xl border border-slate-200 px-4 py-3 text-sm font-medium leading-6 text-slate-700 outline-none focus:border-violet-500"
          />
        </label>

        <div className="mt-5">
          <p className="text-xs font-medium text-slate-500">
            Offres campagne → texte WhatsApp
          </p>
          <p className="mt-1 text-xs font-medium text-slate-400">
            Laisse 1 ligne par code campagne (99€, 49€, offert…). Ces lignes
            valent seulement pour ce centre : Gap ne reprend jamais Clermont.
            Ne clique pas « Ajouter une offre » pour le prix : ça va plus bas.
            Modèle WA : nom exact du modèle Meta de CE centre ({"{{1}}"} prénom,{" "}
            {"{{2}}"} centre, {"{{3}}"} offre). Un champ vide n’utilise jamais
            le modèle d’un autre centre.
          </p>
          <div className="mt-3 grid gap-3">
            {agentSettings.offerMaps.map((item, index) => (
              <div
                key={`${item.match}-${index}`}
                className="grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 md:grid-cols-[180px_1fr_220px_auto]"
              >
                <input
                  value={item.match}
                  onChange={(event) =>
                    setAgentSettings((current) => ({
                      ...current,
                      offerMaps: current.offerMaps.map((offer, offerIndex) =>
                        offerIndex === index
                          ? { ...offer, match: event.target.value }
                          : offer,
                      ),
                    }))
                  }
                  onBlur={persistCurrentAgentSettings}
                  placeholder="cryo 99"
                  className="h-11 min-w-0 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold outline-none focus:border-violet-500"
                />
                <input
                  value={item.label}
                  onChange={(event) =>
                    setAgentSettings((current) => ({
                      ...current,
                      offerMaps: current.offerMaps.map((offer, offerIndex) =>
                        offerIndex === index
                          ? { ...offer, label: event.target.value }
                          : offer,
                      ),
                    }))
                  }
                  onBlur={persistCurrentAgentSettings}
                  placeholder="bilan + séance découverte offerte"
                  className="h-11 min-w-0 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-medium outline-none focus:border-violet-500"
                />
                <input
                  value={item.template || ""}
                  onChange={(event) =>
                    setAgentSettings((current) => ({
                      ...current,
                      offerMaps: current.offerMaps.map((offer, offerIndex) =>
                        offerIndex === index
                          ? { ...offer, template: event.target.value.trim() }
                          : offer,
                      ),
                    }))
                  }
                  onBlur={persistCurrentAgentSettings}
                  placeholder="modèle WA (ex. seya_accueil_minceur)"
                  title="Nom exact du modèle WhatsApp envoyé en premier message pour cette offre"
                  className="h-11 min-w-0 rounded-2xl border border-slate-200 bg-white px-3 font-mono text-xs font-medium outline-none focus:border-violet-500"
                />
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => removeOfferMap(index)}
                  className="h-11 shrink-0 cursor-pointer px-2 text-sm font-semibold text-rose-500 hover:text-rose-700"
                >
                  Retirer
                </button>
                <OfferMapCheck
                  offer={item}
                  briefs={agentSettings.treatmentBriefs}
                  templates={waTemplates}
                />
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              const current = agentSettingsRef.current;
              void persistAgentSettings({
                ...current,
                offerMaps: [...current.offerMaps, { match: "", label: "" }],
              });
            }}
            className="mt-3 cursor-pointer rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700"
          >
            Ajouter une offre
          </button>
        </div>

        <div className="mt-5 rounded-2xl border border-violet-100 bg-violet-50/40 p-4">
          <p className="text-xs font-semibold text-violet-900">Communication des tarifs</p>
          <p className="mt-1 text-xs font-medium leading-4 text-slate-500">
            Seya part de l&apos;offre du formulaire. Un bilan ou une séance découverte est annoncé en premier.
            Le prix d&apos;une cure, d&apos;un forfait ou d&apos;un traitement complet n&apos;est donné que s&apos;il est demandé,
            sauf si ce centre choisit de tout annoncer.
          </p>
          <label className="mt-3 grid gap-1">
            <span className="text-xs font-medium text-slate-500">Règle de ce centre</span>
            <select
              value={agentSettings.priceDisclosure?.mode || "packages_on_request"}
              onChange={(event) =>
                setAgentSettings((current) => ({
                  ...current,
                  priceDisclosure: {
                    mode: event.target.value as NonNullable<SeyaAgentSettings["priceDisclosure"]>["mode"],
                    instructions: current.priceDisclosure?.instructions || "",
                  },
                }))
              }
              onBlur={persistCurrentAgentSettings}
              className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-medium outline-none focus:border-violet-500"
            >
              <option value="discovery_first">Communiquer d&apos;abord uniquement le tarif de l&apos;offre découverte</option>
              <option value="packages_on_request">Communiquer les tarifs des cures seulement sur demande explicite</option>
              <option value="all_relevant">Communiquer directement tous les tarifs pertinents</option>
              <option value="center_instructions">Suivre les instructions commerciales de ce centre</option>
            </select>
          </label>
          <label className="mt-3 grid gap-1">
            <span className="text-xs font-medium text-slate-500">Instructions commerciales sur les tarifs</span>
            <textarea
              value={agentSettings.priceDisclosure?.instructions || ""}
              onChange={(event) =>
                setAgentSettings((current) => ({
                  ...current,
                  priceDisclosure: {
                    mode: current.priceDisclosure?.mode || "packages_on_request",
                    instructions: event.target.value,
                  },
                }))
              }
              onBlur={persistCurrentAgentSettings}
              rows={3}
              placeholder="Exemple : annoncer le bilan offert, puis proposer un rappel. Ne pas citer la cure tant qu'on ne la demande pas."
              className="w-full rounded-2xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium leading-5 text-slate-700 outline-none focus:border-violet-500"
            />
          </label>
        </div>

        <div className="mt-5">
          <p className="text-xs font-medium text-slate-500">
            Prix et discours par soin
          </p>
          <p className="mt-1 text-xs font-medium text-slate-400">
            Ce texte, Seya ne le dit que si on lui demande le prix. Elle ne le
            sort jamais toute seule.
          </p>
          {!settingsReady ? (
            <p className="mt-3 rounded-2xl border border-violet-100 bg-violet-50 px-4 py-3 text-sm font-medium text-violet-800">
              Chargement de la fiche {centerName}…
            </p>
          ) : agentSettings.treatmentBriefs.length === 0 ? (
            <p className="mt-3 rounded-2xl border border-amber-100 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
              Aucun soin enregistré pour {centerName}. La messagerie WhatsApp
              de ce centre n’est pas touchée. Tu peux ajouter un soin ci-dessous.
            </p>
          ) : null}
          <div className="mt-3 grid gap-3">
            {agentSettings.treatmentBriefs.map((item, index) => (
              <div
                key={`${item.name}-${index}`}
                className="grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <input
                    value={item.name}
                    onChange={(event) =>
                      setAgentSettings((current) => ({
                        ...current,
                        treatmentBriefs: current.treatmentBriefs.map((brief, briefIndex) =>
                          briefIndex === index
                            ? { ...brief, name: event.target.value }
                            : brief,
                        ),
                      }))
                    }
                    onBlur={persistCurrentAgentSettings}
                    placeholder="Soin minceur"
                    className="h-11 min-w-0 flex-1 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold outline-none focus:border-violet-500"
                  />
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => removeTreatmentBrief(index)}
                    className="h-11 shrink-0 cursor-pointer px-2 text-sm font-semibold text-rose-500 hover:text-rose-700"
                  >
                    Retirer
                  </button>
                </div>
                <div className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-3 md:grid-cols-2">
                  <label className="grid gap-1">
                    <span className="text-xs font-semibold text-slate-600">
                      Titre pour WhatsApp
                    </span>
                    <span className="text-[11px] font-medium leading-4 text-slate-400">
                      Si un lead arrive pour ce soin, Seya s’en sert dans le
                      premier message. Pas besoin de coller tout le texte
                      produit.
                    </span>
                    <input
                      value={item.title || ""}
                      onChange={(event) =>
                        setAgentSettings((current) => ({
                          ...current,
                          treatmentBriefs: current.treatmentBriefs.map(
                            (brief, briefIndex) =>
                              briefIndex === index
                                ? { ...brief, title: event.target.value }
                                : brief,
                          ),
                        }))
                      }
                      onBlur={persistCurrentAgentSettings}
                      placeholder="Soins visage anti-âge"
                      className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-medium outline-none focus:border-violet-500"
                    />
                  </label>
                  <label className="grid gap-1">
                    <span className="text-xs font-semibold text-slate-600">
                      URL du soin
                    </span>
                    <span className="text-[11px] font-medium leading-4 text-slate-400">
                      Seya ne l’envoie que si on lui demande le site ou le
                      lien.
                    </span>
                    <input
                      value={item.url || ""}
                      onChange={(event) =>
                        setAgentSettings((current) => ({
                          ...current,
                          treatmentBriefs: current.treatmentBriefs.map(
                            (brief, briefIndex) =>
                              briefIndex === index
                                ? { ...brief, url: event.target.value }
                                : brief,
                          ),
                        }))
                      }
                      onBlur={persistCurrentAgentSettings}
                      placeholder="https://…"
                      className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-medium outline-none focus:border-violet-500"
                    />
                  </label>
                </div>
                <div className="grid gap-3 rounded-2xl border border-violet-100 bg-white p-3">
                  <p className="text-xs font-semibold text-violet-900">
                    Politique de prix — {item.name}
                  </p>
                  <p className="text-[11px] font-medium leading-4 text-slate-400">
                    Même si le devis final est personnalisé, dites à Seya ce
                    qu’elle a le droit d’annoncer : tarif à la séance,
                    fourchette, « à partir de », ou seulement un rappel
                    conseillère.
                  </p>
                  {(
                    [
                      ["bilan", "Prix du bilan"],
                      ["discovery", "Prix de la séance découverte"],
                      ["session", "Prix d’une séance suivante"],
                      ["package", "Prix d’un forfait / d’une cure"],
                    ] as const
                  ).map(([field, label]) => (
                    <label key={field} className="grid gap-1">
                      <span className="text-xs font-medium text-slate-500">
                        {label}
                      </span>
                      <input
                        value={item.pricing?.[field] || ""}
                        onChange={(event) =>
                          setAgentSettings((current) => ({
                            ...current,
                            treatmentBriefs: current.treatmentBriefs.map(
                              (brief, briefIndex) =>
                                briefIndex === index
                                  ? patchBriefPricing(
                                      brief,
                                      field,
                                      event.target.value,
                                    )
                                  : brief,
                            ),
                          }))
                        }
                        onBlur={persistCurrentAgentSettings}
                        placeholder={
                          field === "package"
                            ? "à partir de 500€, jusqu’en 10 fois"
                            : field === "session"
                              ? "à partir de 90€"
                              : "offert"
                        }
                        className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-medium outline-none focus:border-violet-500"
                      />
                    </label>
                  ))}
                  <label className="grid gap-1">
                    <span className="text-xs font-medium text-slate-500">
                      Ce que Seya peut dire sur les séances suivantes
                    </span>
                    <select
                      value={item.pricing?.sessionPolicy || "after_bilan"}
                      onChange={(event) =>
                        setAgentSettings((current) => ({
                          ...current,
                          treatmentBriefs: current.treatmentBriefs.map(
                            (brief, briefIndex) =>
                              briefIndex === index
                                ? {
                                    ...brief,
                                    pricing: {
                                      bilan: brief.pricing?.bilan || "",
                                      discovery: brief.pricing?.discovery || "",
                                      session: brief.pricing?.session || "",
                                      package: brief.pricing?.package || "",
                                      sessionPolicy: event.target.value as NonNullable<
                                        typeof brief.pricing
                                      >["sessionPolicy"],
                                    },
                                  }
                                : brief,
                          ),
                        }))
                      }
                      onBlur={persistCurrentAgentSettings}
                      className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-medium outline-none focus:border-violet-500"
                    >
                      <option value="after_bilan">
                        Dépend du protocole après le bilan
                      </option>
                      <option value="fixed">Tarif à la séance</option>
                      <option value="from">« À partir de »</option>
                      <option value="range">Fourchette</option>
                      <option value="callback">
                        Une conseillère rappelle
                      </option>
                    </select>
                  </label>
                </div>
                <label className="grid gap-1">
                  <span className="text-xs font-medium text-slate-500">
                    Premier message — {"{centre}"} {"{offre}"}
                  </span>
                  <textarea
                    value={item.opening || ""}
                    onChange={(event) =>
                      setAgentSettings((current) => ({
                        ...current,
                        treatmentBriefs: current.treatmentBriefs.map((brief, briefIndex) =>
                          briefIndex === index
                            ? { ...brief, opening: event.target.value }
                            : brief,
                        ),
                      }))
                    }
                    onBlur={persistCurrentAgentSettings}
                    rows={2}
                    placeholder="Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}."
                    className="rounded-2xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium leading-5 text-slate-700 outline-none focus:border-violet-500"
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-xs font-medium text-slate-500">
                    Consigne pour ce soin
                  </span>
                  <textarea
                    value={item.brief}
                    onChange={(event) =>
                      setAgentSettings((current) => ({
                        ...current,
                        treatmentBriefs: current.treatmentBriefs.map((brief, briefIndex) =>
                          briefIndex === index
                            ? { ...brief, brief: event.target.value }
                            : brief,
                        ),
                      }))
                    }
                    onBlur={persistCurrentAgentSettings}
                    rows={2}
                    placeholder="Tu parles comme au téléphone. Prix seulement si on te le demande. Si on te le demande, tu le dis, tu n’enchaînes pas avec des créneaux."
                    className="rounded-2xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium leading-5 text-slate-700 outline-none focus:border-violet-500"
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-xs font-medium text-slate-500">
                    Durée du rendez-vous (minutes)
                  </span>
                  <span className="text-[11px] font-medium leading-4 text-slate-400">
                    Seya cherche et pose le créneau avec cette durée, pour
                    ce soin uniquement.
                  </span>
                  <input
                    type="number"
                    min={15}
                    step={5}
                    value={item.durationMinutes || ""}
                    onChange={(event) =>
                      setAgentSettings((current) => ({
                        ...current,
                        treatmentBriefs: current.treatmentBriefs.map(
                          (brief, briefIndex) =>
                            briefIndex === index
                              ? {
                                  ...brief,
                                  durationMinutes: Number(event.target.value) || undefined,
                                }
                              : brief,
                        ),
                      }))
                    }
                    onBlur={persistCurrentAgentSettings}
                    placeholder="45"
                    className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-medium outline-none focus:border-violet-500"
                  />
                </label>
                <div className="grid gap-3 rounded-2xl border border-amber-100 bg-white p-3">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs font-semibold text-amber-900">
                      Fiche santé — {item.name}
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        void persistAgentSettings({
                          ...agentSettings,
                          treatmentBriefs: agentSettings.treatmentBriefs.map(
                            (brief, briefIndex) =>
                              briefIndex === index
                                ? {
                                    ...brief,
                                    health: {
                                      validated: !(brief.health?.validated === true),
                                      contraindications:
                                        brief.health?.contraindications || "",
                                      precautions: brief.health?.precautions || "",
                                      professionalQuestions:
                                        brief.health?.professionalQuestions || "",
                                      transferTo: brief.health?.transferTo || "",
                                    },
                                  }
                                : brief,
                          ),
                        })
                      }
                      className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
                        item.health?.validated
                          ? "bg-amber-900 text-white"
                          : "bg-slate-100 text-slate-500"
                      }`}
                    >
                      {item.health?.validated ? "Validée" : "Non validée"}
                    </button>
                  </div>
                  <p className="text-[11px] font-medium leading-4 text-slate-400">
                    Seya ne lit que la fiche de ce soin, jamais celle d’un autre
                    centre ou d’une autre technologie.
                  </p>
                  {(
                    [
                      ["contraindications", "Contre-indications générales"],
                      ["precautions", "Précautions avant séance"],
                      ["professionalQuestions", "Questions à faire valider"],
                      ["transferTo", "Transférer à"],
                    ] as const
                  ).map(([field, label]) => (
                    <label key={field} className="grid gap-1">
                      <span className="text-xs font-medium text-slate-500">
                        {label}
                      </span>
                      {field === "transferTo" ? (
                        <input
                          value={item.health?.[field] || ""}
                          onChange={(event) =>
                            setAgentSettings((current) => ({
                              ...current,
                              treatmentBriefs: current.treatmentBriefs.map(
                                (brief, briefIndex) =>
                                  briefIndex === index
                                    ? patchBriefHealth(
                                        brief,
                                        field,
                                        event.target.value,
                                      )
                                    : brief,
                              ),
                            }))
                          }
                          onBlur={persistCurrentAgentSettings}
                          placeholder="l’esthéticienne cryolipolyse"
                          className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-medium outline-none focus:border-violet-500"
                        />
                      ) : (
                        <textarea
                          value={item.health?.[field] || ""}
                          onChange={(event) =>
                            setAgentSettings((current) => ({
                              ...current,
                              treatmentBriefs: current.treatmentBriefs.map(
                                (brief, briefIndex) =>
                                  briefIndex === index
                                    ? patchBriefHealth(
                                        brief,
                                        field,
                                        event.target.value,
                                      )
                                    : brief,
                              ),
                            }))
                          }
                          onBlur={persistCurrentAgentSettings}
                          rows={2}
                          className="rounded-2xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium leading-5 text-slate-700 outline-none focus:border-violet-500"
                        />
                      )}
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              const current = agentSettingsRef.current;
              void persistAgentSettings({
                ...current,
                treatmentBriefs: [
                  ...current.treatmentBriefs,
                  {
                    name: "Nouveau soin",
                    title: "",
                    url: "",
                    price: "",
                    durationMinutes: 60,
                    brief:
                      "Prix seulement si on te le demande. Si on te le demande, tu dis le tarif comme au comptoir.",
                    opening:
                      "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}.",
                    health: {
                      validated: false,
                      contraindications: "",
                      precautions: "",
                      professionalQuestions: "",
                      transferTo: "",
                    },
                  },
                ],
              });
            }}
            className="mt-3 cursor-pointer rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700"
          >
            Ajouter un soin
          </button>
        </div>
        </>
        ) : null}
        </fieldset>
        <p className="mt-2 text-xs font-semibold text-violet-600">
          Enregistrement protégé — ce centre uniquement
        </p>
        <p className="mt-1 text-xs font-medium text-slate-400">
          {savingAgent ? "Enregistrement…" : agentFeedback || `Centre : ${centerName}`}
        </p>
      </section>
      ) : null}
    </main>
  );
}

function NegotiationSettings({
  settings,
  templates,
  onChange,
  onSave,
}: {
  settings: SeyaAgentSettings;
  templates: WaTemplate[] | null;
  onChange: (negotiation: SeyaAgentSettings["negotiation"]) => void;
  onSave: () => void;
}) {
  const negotiation = settings.negotiation;
  function patch(partial: Partial<SeyaAgentSettings["negotiation"]>) {
    onChange({ ...negotiation, ...partial });
  }
  return (
    <div className="mt-5 grid gap-3">
      <p className="text-sm font-medium text-slate-500">
        Ces limites valent pour ce centre. Seya ne peut pas les dépasser : le serveur refuse toute remise, séance offerte ou avantage hors cadre.
      </p>
      <ToggleRow
        title="Suivi automatique des devis"
        hint={rightHint(settings, "quotes", "Seya relance un devis ouvert selon les délais ci-dessous. Rien n'est envoyé tant que Seya V2 n'est pas en service.")}
        enabled={negotiation.enabled}
        locked={!optionAllowed(settings, "quotes")}
        onToggle={() => {
          patch({ enabled: !negotiation.enabled });
          window.setTimeout(onSave, 0);
        }}
        />
      <ToggleRow
        title="Négociation commerciale"
        hint={settings.modules.grants.negotiation && settings.modules.grants.quotes ? "Remises et séances offertes, seulement dans les plafonds du centre. Le suivi des devis doit rester actif." : rightHint(settings, "negotiation", "Le suivi des devis doit aussi être autorisé.")}
        enabled={negotiation.commercialEnabled}
        locked={!optionAllowed(settings, "negotiation") || !negotiation.enabled}
        onToggle={() => {
          patch({ commercialEnabled: !negotiation.commercialEnabled });
          window.setTimeout(onSave, 0);
        }}
      />
      <div className="grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <p className="text-xs font-semibold text-slate-600">Relances du devis</p>
        <p className="text-xs font-medium text-slate-500">
          Dans la fenêtre de 24 h, le texte part tel quel. Au-delà, seul le modèle approuvé choisi pour cette relance part, avec le prénom, le centre et le soin. Le modèle d&apos;accueil n&apos;est jamais utilisé à la place. Sans modèle, aucune tentative n&apos;est lancée.
        </p>
        {negotiation.followups.map((item, index) => {
          const approved = (templates || []).filter((entry) => String(entry.status || "").toUpperCase() === "APPROVED");
          const selected = String(item.template || "");
          const known = !selected || approved.some((entry) => entry.name === selected);
          return (
          <div key={`devis-relance-${index}`} className="grid gap-3 md:grid-cols-[88px_1fr]">
            <label className="grid gap-1">
              <span className="text-[11px] font-semibold text-slate-500">J+</span>
              <input
                type="number"
                min={1}
                max={365}
                value={item.afterDays}
                onChange={(event) =>
                  patch({
                    followups: negotiation.followups.map((row, rowIndex) =>
                      rowIndex === index ? { ...row, afterDays: Number(event.target.value) || 1 } : row,
                    ),
                  })
                }
                onBlur={onSave}
                className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold outline-none focus:border-violet-500"
              />
            </label>
            <label className="grid gap-1">
              <span className="text-[11px] font-semibold text-slate-500">Message</span>
              <textarea
                value={item.message}
                onChange={(event) =>
                  patch({
                    followups: negotiation.followups.map((row, rowIndex) =>
                      rowIndex === index ? { ...row, message: event.target.value } : row,
                    ),
                  })
                }
                onBlur={onSave}
                rows={2}
                placeholder="Laisser vide pour ne pas imposer de texte"
                className="w-full rounded-2xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium outline-none focus:border-violet-500"
              />
            </label>
            <label className="grid gap-1 md:col-start-2">
              <span className="text-[11px] font-semibold text-slate-500">Modèle WhatsApp approuvé</span>
              {approved.length > 0 ? (
              <select
                value={selected}
                onChange={(event) =>
                  patch({
                    followups: negotiation.followups.map((row, rowIndex) =>
                      rowIndex === index ? { ...row, template: event.target.value } : row,
                    ),
                  })
                }
                onBlur={onSave}
                className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold outline-none focus:border-violet-500"
              >
                <option value="">Choisir un modèle approuvé</option>
                {!known ? <option value={selected}>{selected} — à vérifier chez Meta</option> : null}
                {approved.map((entry) => (
                  <option key={entry.name} value={entry.name}>
                    {entry.name}
                  </option>
                ))}
              </select>
              ) : (
              <input
                value={selected}
                placeholder="Nom exact du modèle Meta"
                onChange={(event) =>
                  patch({
                    followups: negotiation.followups.map((row, rowIndex) =>
                      rowIndex === index ? { ...row, template: event.target.value.trim() } : row,
                    ),
                  })
                }
                onBlur={onSave}
                className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold outline-none focus:border-violet-500"
              />
              )}
              {item.message.trim() && !selected ? (
                <span className="text-[11px] font-semibold text-amber-700">
                  Configuration incomplète : cette relance ne part pas tant qu&apos;un modèle approuvé n&apos;est pas choisi.
                </span>
              ) : null}
            </label>
          </div>
          );
        })}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-1 text-sm">
          Remise maximale (%)
          <input
            type="number"
            min={0}
            max={100}
            value={negotiation.maxDiscountPercent}
            onChange={(event) => patch({ maxDiscountPercent: Number(event.target.value) })}
            onBlur={onSave}
            className="h-11 rounded-2xl border border-slate-200 px-3"
          />
        </label>
        <label className="grid gap-1 text-sm">
          Séances pouvant être offertes
          <input
            type="number"
            min={0}
            max={20}
            value={negotiation.freeSessions}
            onChange={(event) => patch({ freeSessions: Number(event.target.value) })}
            onBlur={onSave}
            className="h-11 rounded-2xl border border-slate-200 px-3"
          />
        </label>
      </div>
      <label className="grid gap-1 text-sm">
        Autres avantages autorisés, un par ligne
        <textarea
          value={negotiation.perks.map((item) => item.label).join("\n")}
          onChange={(event) =>
            patch({
              perks: event.target.value
                .split("\n")
                .map((label) => label.trim())
                .filter(Boolean)
                .map((label) => ({ id: label.toLowerCase(), label })),
            })
          }
          onBlur={onSave}
          rows={3}
          placeholder="Bilan offert"
          className="rounded-2xl border border-slate-200 px-3 py-2"
        />
      </label>
      <ToggleRow
        title="Cumuler les avantages"
        hint="Si c'est off, Seya s'arrête au premier avantage accordé."
        enabled={negotiation.stackAdvantages}
        onToggle={() => {
          patch({ stackAdvantages: !negotiation.stackAdvantages });
          window.setTimeout(onSave, 0);
        }}
      />
      <label className="grid gap-1 text-sm">
        Facilités de paiement
        <textarea
          value={negotiation.paymentOptions}
          onChange={(event) => patch({ paymentOptions: event.target.value })}
          onBlur={onSave}
          rows={2}
          className="rounded-2xl border border-slate-200 px-3 py-2"
        />
      </label>
      <label className="grid gap-1 text-sm">
        Conditions pour réserver la première séance
        <textarea
          value={negotiation.firstSession}
          onChange={(event) => patch({ firstSession: event.target.value })}
          onBlur={onSave}
          rows={2}
          className="rounded-2xl border border-slate-200 px-3 py-2"
        />
      </label>
      <label className="grid gap-1 text-sm">
        Instructions de négociation
        <textarea
          value={negotiation.instructions}
          onChange={(event) => patch({ instructions: event.target.value })}
          onBlur={onSave}
          rows={4}
          placeholder="Ne jamais commencer par une remise. Valoriser le bilan, puis les facilités de paiement."
          className="rounded-2xl border border-slate-200 px-3 py-2"
        />
      </label>
    </div>
  );
}

function optionAllowed(settings: SeyaAgentSettings, id: string) {
  return moduleAllowed({ modules: settings.modules }, id) === true;
}

function rightHint(settings: SeyaAgentSettings, id: string, whenOpen: string) {
  const origin = settings.modules?.origins?.[id];
  if (origin === "suspended") {
    return "Suspendue par Bookéa. Les textes restent enregistrés. Le centre pourra l'activer après réactivation.";
  }
  if (!optionAllowed(settings, id)) {
    return "Bookéa ne l'a pas encore autorisée. Les textes restent enregistrés.";
  }
  if (origin === "gift") return `Offerte par Bookéa. ${whenOpen}`;
  if (origin === "manual") return `Autorisée par Bookéa. ${whenOpen}`;
  if (origin === "formula") return `Incluse dans l'abonnement. ${whenOpen}`;
  return whenOpen;
}

function ConfirmationSettings({
  settings,
  onChange,
  onSave,
}: {
  settings: SeyaAgentSettings;
  onChange: (confirmation: SeyaAgentSettings["confirmation"]) => void;
  onSave: () => void;
}) {
  const confirmation = settings.confirmation;
  const granted = optionAllowed(settings, "confirmation");
  function patch(partial: Partial<SeyaAgentSettings["confirmation"]>) {
    onChange({ ...confirmation, ...partial });
  }
  return (
    <div className="mt-5 grid gap-3">
      <p className="text-sm font-medium text-slate-500">
        Bookéa autorise ou offre cette option. Ce centre l&apos;active ici, avec ses horaires et son modèle. Rien n&apos;est envoyé tant que Seya V2 n&apos;est pas en service. Un silence laisse le rendez-vous en place.
      </p>
      <ToggleRow
        title="Confirmation des rendez-vous"
        hint={rightHint(settings, "confirmation", "Seya demande la confirmation dans les horaires et avec le modèle choisis ici.")}
        enabled={confirmation.enabled}
        locked={!granted}
        onToggle={() => {
          patch({ enabled: !confirmation.enabled });
          window.setTimeout(onSave, 0);
        }}
      />
      <label className="grid gap-1 text-sm">
        Délai avant le rendez-vous
        <select
          value={confirmation.delayPreset}
          onChange={(event) => patch({ delayPreset: event.target.value as SeyaAgentSettings["confirmation"]["delayPreset"] })}
          onBlur={onSave}
          className="h-11 rounded-2xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-violet-500"
        >
          <option value="72h">72 h</option>
          <option value="48h">48 h</option>
          <option value="24h">24 h</option>
          <option value="custom">Délai personnalisé</option>
        </select>
      </label>
      {confirmation.delayPreset === "custom" ? (
        <label className="grid gap-1 text-sm">
          Délai en heures
          <input
            type="number"
            min={1}
            max={168}
            value={confirmation.delayHours}
            onChange={(event) => patch({ delayHours: Number(event.target.value) || 1 })}
            onBlur={onSave}
            className="h-11 rounded-2xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-violet-500"
          />
        </label>
      ) : null}
      <ToggleRow
        title="Second rappel sans confirmation"
        hint="Ce rappel part seulement si la cliente n'a pas confirmé."
        enabled={confirmation.secondReminder}
        onToggle={() => {
          patch({ secondReminder: !confirmation.secondReminder });
          window.setTimeout(onSave, 0);
        }}
      />
      <div className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-1 text-sm">
          À partir de
          <input
            type="time"
            value={confirmation.allowedStart}
            onChange={(event) => patch({ allowedStart: event.target.value })}
            onBlur={onSave}
            className="h-11 rounded-2xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-violet-500"
          />
        </label>
        <label className="grid gap-1 text-sm">
          Jusqu&apos;à
          <input
            type="time"
            value={confirmation.allowedEnd}
            onChange={(event) => patch({ allowedEnd: event.target.value })}
            onBlur={onSave}
            className="h-11 rounded-2xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-violet-500"
          />
        </label>
      </div>
      <label className="grid gap-1 text-sm">
        Modèle WhatsApp approuvé
        <input
          value={confirmation.template}
          onChange={(event) => patch({ template: event.target.value })}
          onBlur={onSave}
          placeholder="confirmation_rdv"
          className="h-11 rounded-2xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-violet-500"
        />
      </label>
      <label className="grid gap-1 text-sm">
        Instructions
        <textarea
          value={confirmation.instructions}
          onChange={(event) => patch({ instructions: event.target.value })}
          onBlur={onSave}
          rows={3}
          className="rounded-2xl border border-slate-200 px-3 py-2"
        />
      </label>
      <ToggleRow
        title="Autoriser le déplacement"
        hint="Seya ne change l'heure qu'après avoir réservé un créneau réel."
        enabled={confirmation.allowReschedule}
        onToggle={() => {
          const enabling = !confirmation.allowReschedule;
          patch(enabling ? { allowReschedule: true, notifyMoveEmail: true } : { allowReschedule: false });
          window.setTimeout(onSave, 0);
        }}
      />
      <ToggleRow
        title="Notification e-mail après déplacement"
        hint="Oui envoie un e-mail au centre une fois le déplacement enregistré dans le CRM et le planning. Les destinataires sont ceux déjà configurés pour ce centre."
        enabled={confirmation.notifyMoveEmail}
        onToggle={() => {
          patch({ notifyMoveEmail: !confirmation.notifyMoveEmail });
          window.setTimeout(onSave, 0);
        }}
      />
      <ToggleRow
        title="Autoriser l'annulation demandée"
        hint="Seya transmet l'annulation seulement si la cliente la demande."
        enabled={confirmation.allowCancel}
        onToggle={() => {
          const enabling = !confirmation.allowCancel;
          patch(enabling ? { allowCancel: true, notifyCancelEmail: true } : { allowCancel: false });
          window.setTimeout(onSave, 0);
        }}
      />
      <ToggleRow
        title="Notification e-mail après annulation"
        hint="Oui envoie un e-mail au centre une fois l'annulation enregistrée dans le CRM et le planning. Les destinataires sont ceux déjà configurés pour ce centre."
        enabled={confirmation.notifyCancelEmail}
        onToggle={() => {
          patch({ notifyCancelEmail: !confirmation.notifyCancelEmail });
          window.setTimeout(onSave, 0);
        }}
      />
      <ToggleRow
        title="Annuler si la cliente ne répond pas"
        hint="Cette autorisation est coupée par défaut. Sans elle, le rendez-vous reste en place."
        enabled={confirmation.cancelIfUnanswered}
        onToggle={() => {
          patch({ cancelIfUnanswered: !confirmation.cancelIfUnanswered });
          window.setTimeout(onSave, 0);
        }}
      />
    </div>
  );
}

function recoveryLines(lines: SeyaAgentSettings["recovery"]["cancelFollowups"]) {
  const source = Array.isArray(lines) ? lines : [];
  return [0, 1].map((index) => ({
    afterDays: source[index]?.afterDays || (index === 0 ? 1 : 3),
    message: source[index]?.message || "",
    template: source[index]?.template || "",
  }));
}

function RecoveryBlock({
  title,
  enabled,
  locked,
  hint,
  onToggle,
  lines,
  instructions,
  onLines,
  onInstructions,
  onSave,
}: {
  title: string;
  enabled: boolean;
  locked: boolean;
  hint: string;
  onToggle: () => void;
  lines: SeyaAgentSettings["recovery"]["cancelFollowups"];
  instructions: string;
  onLines: (lines: SeyaAgentSettings["recovery"]["cancelFollowups"]) => void;
  onInstructions: (value: string) => void;
  onSave: () => void;
}) {
  const rows = recoveryLines(lines);
  const labels = ["Première relance", "Deuxième relance"];
  return (
    <section className="grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
      <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
      <ToggleRow title="Activation" hint={hint} enabled={enabled} locked={locked} onToggle={onToggle} />
      {rows.map((item, index) => (
        <div key={`${title}-${index}`} className="grid gap-3 md:grid-cols-[120px_1fr]">
          <label className="grid gap-1">
            <span className="text-[11px] font-semibold text-slate-500">{labels[index]} · J+</span>
            <input
              type="number"
              min={1}
              max={365}
              value={item.afterDays}
              onChange={(event) =>
                onLines(rows.map((row, rowIndex) =>
                  rowIndex === index ? { ...row, afterDays: Number(event.target.value) || 1 } : row,
                ))
              }
              onBlur={onSave}
              className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold outline-none focus:border-violet-500"
            />
          </label>
          <label className="grid gap-1">
            <span className="text-[11px] font-semibold text-slate-500">Modèle WhatsApp approuvé</span>
            <input
              value={item.template}
              placeholder="Nom exact du modèle Meta"
              onChange={(event) =>
                onLines(rows.map((row, rowIndex) =>
                  rowIndex === index ? { ...row, template: event.target.value } : row,
                ))
              }
              onBlur={onSave}
              className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-semibold outline-none focus:border-violet-500"
            />
          </label>
        </div>
      ))}
      <label className="grid gap-1 text-sm">
        Instructions personnalisées
        <textarea
          value={instructions}
          onChange={(event) => onInstructions(event.target.value)}
          onBlur={onSave}
          rows={3}
          className="rounded-2xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium outline-none focus:border-violet-500"
        />
      </label>
    </section>
  );
}

function RecoverySettings({
  settings,
  onChange,
  onSave,
}: {
  settings: SeyaAgentSettings;
  onChange: (recovery: SeyaAgentSettings["recovery"]) => void;
  onSave: () => void;
}) {
  const recovery = settings.recovery;
  function patch(partial: Partial<SeyaAgentSettings["recovery"]>) {
    onChange({ ...recovery, ...partial });
  }
  return (
    <div className="mt-5 grid gap-3">
      <p className="text-sm font-medium text-slate-500">
        Chaque parcours a ses propres délais, modèles et instructions. Deux relances maximum. Un nouveau rendez-vous, un refus ou une demande d&apos;arrêt les coupe.
      </p>
      <RecoveryBlock
        title="Relances après une annulation"
        enabled={recovery.cancelEnabled}
        locked={!optionAllowed(settings, "recovery_cancel")}
        hint={rightHint(settings, "recovery_cancel", "Seya reprend contact seulement si ce centre active ce parcours.")}
        onToggle={() => {
          patch({ cancelEnabled: !recovery.cancelEnabled });
          window.setTimeout(onSave, 0);
        }}
        lines={recovery.cancelFollowups}
        instructions={recovery.cancelInstructions}
        onLines={(cancelFollowups) => patch({
          cancelFollowups,
          followups: cancelFollowups,
          cancelTemplate: cancelFollowups[0]?.template || "",
        })}
        onInstructions={(cancelInstructions) => patch({ cancelInstructions, instructions: cancelInstructions })}
        onSave={onSave}
      />
      <RecoveryBlock
        title="Relances après un No show"
        enabled={recovery.noShowEnabled}
        locked={!optionAllowed(settings, "recovery_noshow")}
        hint={rightHint(settings, "recovery_noshow", "Ce parcours ne change pas les relances d'annulation.")}
        onToggle={() => {
          patch({ noShowEnabled: !recovery.noShowEnabled });
          window.setTimeout(onSave, 0);
        }}
        lines={recovery.noShowFollowups}
        instructions={recovery.noShowInstructions}
        onLines={(noShowFollowups) => patch({
          noShowFollowups,
          noShowTemplate: noShowFollowups[0]?.template || "",
        })}
        onInstructions={(noShowInstructions) => patch({ noShowInstructions })}
        onSave={onSave}
      />
      <ToggleRow
        title="Avantages commerciaux autorisés"
        hint="Utilisés seulement si le motif est le prix, dans les plafonds ci-dessous."
        enabled={recovery.advantagesAllowed}
        onToggle={() => {
          patch({ advantagesAllowed: !recovery.advantagesAllowed });
          window.setTimeout(onSave, 0);
        }}
      />
      <div className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-1 text-sm">
          Remise maximale (%)
          <input type="number" min={0} max={100} value={recovery.maxDiscountPercent} onChange={(event) => patch({ maxDiscountPercent: Number(event.target.value) || 0 })} onBlur={onSave} className="h-11 rounded-2xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-violet-500" />
        </label>
        <label className="grid gap-1 text-sm">
          Séances pouvant être offertes
          <input type="number" min={0} max={20} value={recovery.freeSessions} onChange={(event) => patch({ freeSessions: Number(event.target.value) || 0 })} onBlur={onSave} className="h-11 rounded-2xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-violet-500" />
        </label>
      </div>
      <ToggleRow
        title="Cumul des avantages"
        hint="Sinon un seul avantage peut être noté."
        enabled={recovery.stackAdvantages}
        onToggle={() => {
          patch({ stackAdvantages: !recovery.stackAdvantages });
          window.setTimeout(onSave, 0);
        }}
      />
      <ToggleRow
        title="Acompte pour reposer le rendez-vous"
        hint="Seya rappelle la condition et ne confirme pas le rendez-vous sans l'encaissement réel."
        enabled={recovery.depositRequired}
        onToggle={() => {
          patch({ depositRequired: !recovery.depositRequired });
          window.setTimeout(onSave, 0);
        }}
      />
      <label className="grid gap-1 text-sm">
        Condition d&apos;acompte
        <textarea value={recovery.depositCondition} onChange={(event) => patch({ depositCondition: event.target.value })} onBlur={onSave} rows={2} className="rounded-2xl border border-slate-200 px-3 py-2 text-sm font-medium outline-none focus:border-violet-500" />
      </label>
    </div>
  );
}

function ToggleRow({
  title,
  hint,
  enabled,
  onToggle,
  locked = false,
}: {
  title: string;
  hint: string;
  enabled: boolean;
  onToggle: () => void;
  locked?: boolean;
}) {
  return (
    <div className="grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 md:grid-cols-[1fr_auto] md:items-center">
      <div>
        <p className="font-semibold">{title}</p>
        <p className="mt-1 text-xs font-medium leading-4 text-slate-500">{hint}</p>
      </div>
      <button
        type="button"
        onClick={() => {
          if (!locked) {
            onToggle();
          }
        }}
        disabled={locked}
        className={`h-12 rounded-2xl px-5 text-sm font-semibold ${
          enabled ? "bg-violet-100 text-violet-700" : "bg-white text-slate-500"
        } ${locked ? "cursor-default opacity-80" : ""}`}
      >
        {enabled ? "Oui" : "Non"}
      </button>
    </div>
  );
}

function SeyaUnmatchedSearches() {
  const [items, setItems] = useState<Array<{ query: string; count: number }>>([]);
  useEffect(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem("bookea-seya-unmatched") || "[]");
      setItems(Array.isArray(stored) ? stored.slice(0, 8) : []);
    } catch {
      setItems([]);
    }
  }, []);
  return (
    <div className="mt-4 max-w-xl rounded-2xl border border-violet-100 bg-violet-50 px-4 py-3 text-sm text-violet-950">
      <p className="font-semibold">Recherches publiques sans résultat</p>
      {items.length === 0 ? (
        <p className="mt-1 text-violet-800">
          Seya note ici les demandes fréquentes qui ne trouvent pas de prestation, pour compléter les synonymes.
        </p>
      ) : (
        <ul className="mt-2 space-y-1">
          {items.map((item) => (
            <li key={item.query}>
              {item.query} · {item.count}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

