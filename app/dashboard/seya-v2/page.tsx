"use client";

import { useEffect, useState } from "react";
import { loadAccessibleCenters, loadIsBookeaAdmin } from "@/lib/center-access";
import { createClient } from "@/lib/supabase";

type Center = { id: string; name: string; slug: string };
type CrmNotice = {
  deliver?: boolean;
  duplicate?: boolean;
  reason?: string;
  to?: string[];
  subject?: string;
  text?: string;
};
type CrmPlan = {
  wrote?: boolean;
  applied?: boolean;
  reason?: string;
  status?: string;
  previousStatus?: string;
  recallDate?: string | null;
  recallTime?: string;
  appointmentDate?: string;
  appointmentTime?: string;
  comment?: string;
  relance?: { mode?: string; until?: string | null };
  notification?: CrmNotice | null;
  lead?: { history?: Array<{ at?: string; origin?: string; from?: string; to?: string; note?: string }> };
};
type Line = {
  author: "lead" | "v2" | "v1";
  text: string;
  model?: string;
  ms?: number;
  modelError?: string;
};
type QuoteAdvantage = { at?: string; origin?: string; kind?: string; label?: string; percent?: number; amount?: number | null; sessions?: number };
type QuoteSheet = {
  care?: string;
  amount?: number | null;
  sessions?: number | null;
  date?: string;
  payment?: string;
  comment?: string;
  advantages?: QuoteAdvantage[];
};
type Commercial = { reason?: string; replyHint?: string; net?: number | null; wrote?: boolean; recorded?: boolean; followups?: Array<{ afterDays?: number; date?: string }> };
type Turn = {
  v1?: { reply?: string; ms?: number };
  v2?: { ok?: boolean; reply?: string; ms?: number; action?: string; preview?: boolean; model?: string; modelError?: string };
  memory?: Record<string, unknown> | null;
  slots?: Array<{ label?: string; time?: string }>;
  hold?: { label?: string; recorded?: boolean } | null;
  crm?: CrmPlan | null;
  quote?: QuoteSheet | null;
  commercial?: Commercial | null;
  recovery?: {
    reason?: string;
    dueAt?: string | null;
    replyHint?: string;
    channel?: string;
    template?: string;
    sent?: boolean;
    slots?: Array<{ label?: string }>;
  } | null;
  confirmation?: {
    reason?: string;
    dueAt?: string | null;
    replyHint?: string;
    channel?: string;
    template?: string;
    sent?: boolean;
    wrote?: boolean;
    recorded?: boolean;
    confirmed?: boolean;
    moved?: boolean;
    cancelled?: boolean;
    crmStatus?: string;
    agendaStatus?: string;
  } | null;
  wroteCrm?: boolean;
};

const LAB_KEY = "seya-v2-memory-lab";
const THREAD_KEY = "seya-v2-thread";
const SCENE_KEY = "seya-v2-scene";
const SUPABASE_READY = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL) && !String(process.env.NEXT_PUBLIC_SUPABASE_URL).includes("placeholder");

function readLab(centerId: string) {
  try {
    const all = JSON.parse(sessionStorage.getItem(LAB_KEY) || "{}") as Record<string, Record<string, unknown>>;
    return all[centerId] || null;
  } catch {
    return null;
  }
}

function readThread(centerId: string): Line[] {
  try {
    const all = JSON.parse(sessionStorage.getItem(THREAD_KEY) || "{}") as Record<string, Line[]>;
    return Array.isArray(all[centerId]) ? all[centerId] : [];
  } catch {
    return [];
  }
}

function writeThread(centerId: string, lines: Line[]) {
  try {
    const all = JSON.parse(sessionStorage.getItem(THREAD_KEY) || "{}") as Record<string, unknown>;
    all[centerId] = lines;
    sessionStorage.setItem(THREAD_KEY, JSON.stringify(all));
  } catch {
    // Le fil reste affiché dans la page.
  }
}

function readScene(centerId: string) {
  const fallback = { trial: "recorded", engine: "preview", appointmentDate: "", appointmentTime: "" };
  try {
    const all = JSON.parse(sessionStorage.getItem(SCENE_KEY) || "{}") as Record<string, typeof fallback>;
    const scene = all[centerId];
    if (!scene) return fallback;
    return {
      trial: scene.trial === "performance" || scene.trial === "business" ? scene.trial : "recorded",
      engine: scene.engine === "premium" ? "premium" : "preview",
      appointmentDate: String(scene.appointmentDate || ""),
      appointmentTime: String(scene.appointmentTime || ""),
    };
  } catch {
    return fallback;
  }
}

function writeScene(
  centerId: string,
  scene: { trial: string; engine: string; appointmentDate: string; appointmentTime: string },
) {
  if (!centerId) return;
  try {
    const all = JSON.parse(sessionStorage.getItem(SCENE_KEY) || "{}") as Record<string, unknown>;
    all[centerId] = scene;
    sessionStorage.setItem(SCENE_KEY, JSON.stringify(all));
  } catch {
    // Le choix reste dans la page.
  }
}

function writeLab(centerId: string, memory: Record<string, unknown> | null) {
  try {
    const all = JSON.parse(sessionStorage.getItem(LAB_KEY) || "{}") as Record<string, unknown>;
    all[centerId] = memory;
    sessionStorage.setItem(LAB_KEY, JSON.stringify(all));
  } catch {
    // La mémoire reste dans la page si le navigateur bloque le stockage.
  }
}

export default function SeyaV2Page() {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [centers, setCenters] = useState<Center[]>([]);
  const [centerId, setCenterId] = useState("");
  const [offers, setOffers] = useState<string[]>([]);
  const [offer, setOffer] = useState("");
  const [mission, setMission] = useState("");
  const [relances, setRelances] = useState<number[]>([]);
  const [relanceMessages, setRelanceMessages] = useState<string[]>([]);
  const [notifyCount, setNotifyCount] = useState<number | null>(null);
  const [hours, setHours] = useState("");
  const [city, setCity] = useState("");
  const [canBook, setCanBook] = useState<boolean | null>(null);
  const [templates, setTemplates] = useState<string[]>([]);
  const [whatsappEnabled, setWhatsappEnabled] = useState<boolean | null>(null);
  const [hasInstructions, setHasInstructions] = useState(false);
  const [negotiation, setNegotiation] = useState<{ enabled?: boolean; maxDiscountPercent?: number; freeSessions?: number; stackAdvantages?: boolean } | null>(null);
  const [confirmationSettings, setConfirmationSettings] = useState<{ enabled?: boolean; delayHours?: number; secondReminder?: boolean; allowReschedule?: boolean; allowCancel?: boolean; template?: string } | null>(null);
  const [priceDisclosure, setPriceDisclosure] = useState("");
  const [recoverySettings, setRecoverySettings] = useState<{ cancelEnabled?: boolean; noShowEnabled?: boolean } | null>(null);
  const [quotesEnabled, setQuotesEnabled] = useState<boolean | null>(null);
  const [negotiationEnabled, setNegotiationEnabled] = useState<boolean | null>(null);
  const [trial, setTrial] = useState("recorded");
  const [engine, setEngine] = useState("preview");
  const [appointmentDate, setAppointmentDate] = useState("");
  const [appointmentTime, setAppointmentTime] = useState("");
  const [thread, setThread] = useState<Line[]>([]);
  const [text, setText] = useState("C'est combien, et je peux venir jeudi après 18h ?");
  const [memory, setMemory] = useState<Record<string, unknown> | null>(null);
  const [turn, setTurn] = useState<Turn | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!SUPABASE_READY) {
      setAllowed(false);
      return;
    }
    let alive = true;
    void (async () => {
      const admin = await loadIsBookeaAdmin();
      if (!alive) return;
      setAllowed(admin);
      if (!admin) return;
      const rows = await loadAccessibleCenters();
      if (!alive) return;
      setCenters(rows);
      if (rows[0]) setCenterId(rows[0].id);
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!centerId) return;
    const scene = readScene(centerId);
    setTrial(scene.trial);
    setEngine(scene.engine);
    setAppointmentDate(scene.appointmentDate);
    setAppointmentTime(scene.appointmentTime);
  }, [centerId]);

  useEffect(() => {
    if (!centerId || allowed !== true) return;
    let alive = true;
    void post({ action: "center", centerId }).then((payload) => {
      if (!alive || !payload?.policy) return;
      const names = payload.policy.services?.length ? payload.policy.services : payload.policy.offers || [];
      setOffers(names);
      setOffer(names[0] || "");
      setMission(payload.policy.mission || "");
      setRelances(Array.isArray(payload.policy.relances) ? payload.policy.relances : []);
      setRelanceMessages(Array.isArray(payload.policy.relanceMessages) ? payload.policy.relanceMessages : []);
      setNotifyCount(typeof payload.policy.notifyCount === "number" ? payload.policy.notifyCount : null);
      setHours(String(payload.policy.hours || ""));
      setCity(String(payload.policy.city || ""));
      setCanBook(typeof payload.policy.canBook === "boolean" ? payload.policy.canBook : null);
      setTemplates(Array.isArray(payload.policy.templates) ? payload.policy.templates : []);
      setWhatsappEnabled(typeof payload.policy.whatsappEnabled === "boolean" ? payload.policy.whatsappEnabled : null);
      setHasInstructions(payload.policy.hasInstructions === true);
      setNegotiation(payload.policy.negotiation || null);
      setConfirmationSettings(payload.policy.confirmation || null);
      setPriceDisclosure(String(payload.policy.priceDisclosure || ""));
      setRecoverySettings(payload.policy.recovery || null);
      setQuotesEnabled(payload.policy.quotesEnabled === true);
      setNegotiationEnabled(payload.policy.negotiationEnabled === true);
      setMemory(readLab(centerId));
      setThread(readThread(centerId));
      setTurn(null);
    });
    return () => {
      alive = false;
    };
  }, [centerId, allowed]);

  function asDialogue(lines: Line[], side: "v2" | "v1") {
    return lines
      .filter((item) => item.author === "lead" || item.author === side)
      .map((item) => ({ author: item.author === "lead" ? "lead" : "seya", text: item.text }));
  }

  async function send() {
    const message = text.trim();
    if (!message || busy) return;
    setBusy(true);
    setError("");
    const payload = await post({
      action: "turn",
      centerId,
      offer,
      text: message,
      memory,
      trial,
      engine,
      appointmentDate,
      appointmentTime,
      prospectKey: "session-navigateur",
      v2Messages: asDialogue(thread, "v2"),
      v1Messages: asDialogue(thread, "v1"),
    });
    setBusy(false);
    if (!payload?.ok) {
      setError(payload?.error || "Le simulateur n'a pas répondu.");
      return;
    }
    const nextThread = [
      ...thread,
      { author: "lead" as const, text: message },
      {
        author: "v2" as const,
        text: String(payload.v2?.reply || ""),
        model: String(payload.v2?.model || ""),
        ms: typeof payload.v2?.ms === "number" ? payload.v2.ms : undefined,
        modelError: payload.v2?.modelError ? String(payload.v2.modelError) : undefined,
      },
      { author: "v1" as const, text: String(payload.v1?.reply || ""), ms: typeof payload.v1?.ms === "number" ? payload.v1.ms : undefined },
    ];
    setThread(nextThread);
    writeThread(centerId, nextThread);
    setText("");
    setTurn(payload);
    const nextMemory = (payload.memory as Record<string, unknown> | null) || null;
    setMemory(nextMemory);
    writeLab(centerId, nextMemory);
  }

  function clearTalk() {
    setThread([]);
    setTurn(null);
    setMemory(null);
    writeThread(centerId, []);
    writeLab(centerId, null);
  }

  const conversationOpen = thread.some((line) => line.author === "lead");
  const trialLabel = trial === "business" ? "Essai Business" : trial === "performance" ? "Essai Performance" : "Réglages enregistrés";
  const engineLabel = engine === "premium" ? "Modèle premium" : "Aperçu rapide";

  return (
    <main className="min-h-screen bg-[#f4f7fb] text-slate-950">
      <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
        <header>
          <p className="text-sm font-medium text-violet-600">Bookéa Admin</p>
          <h1 className="mt-1 text-xl font-semibold sm:text-2xl">Simulateur Seya V2</h1>
          <p className="mt-3 max-w-3xl text-sm text-slate-500">
            Conversation fictive. Aucun WhatsApp, aucun acompte, aucun rendez-vous et aucun statut CRM réel n&apos;est créé.
            La mémoire de test reste dans cet onglet, pas dans la base de production.
          </p>
        </header>
        {!SUPABASE_READY ? (
          <p className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            Ce Preview n&apos;a pas encore la configuration Supabase. La connexion administrateur et le modèle ne peuvent pas démarrer.
          </p>
        ) : null}
        {SUPABASE_READY && allowed === null ? <p className="text-sm text-slate-500">Vérification de l&apos;accès…</p> : null}
        {SUPABASE_READY && allowed === false ? <p className="text-sm text-slate-500">Cet espace est réservé aux administrateurs Bookéa.</p> : null}
        {SUPABASE_READY && allowed ? (
          <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
            <section className="space-y-4 rounded-3xl border border-slate-200 bg-white p-5">
              <label className="block text-sm">
                Centre
                <select className="mt-1 w-full rounded-xl border border-slate-200 p-2 text-base" value={centerId} onChange={(event) => setCenterId(event.target.value)}>
                  {centers.map((center) => (
                    <option key={center.id} value={center.id}>{center.name}</option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                Offre
                <select className="mt-1 w-full rounded-xl border border-slate-200 p-2 text-base" value={offer} onChange={(event) => setOffer(event.target.value)}>
                  {offers.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </label>
              <p className="text-sm text-slate-500">Mission enregistrée : {mission || "…"}{city ? ` · ${city}` : ""}</p>
              <p className="text-sm text-slate-500">
                Prise de rendez-vous : {canBook == null ? "…" : canBook ? "oui, sur les créneaux réels" : "non, le centre a choisi un autre mode"}
              </p>
              <p className="text-sm text-slate-500">WhatsApp : {whatsappEnabled == null ? "…" : whatsappEnabled ? "activé" : "désactivé"}</p>
              <p className="text-sm text-slate-500">Horaires enregistrés : {hours || "…"}</p>
              <p className="text-sm text-slate-500">
                Relances du centre : {relances.length ? relances.map((day) => `J+${day}`).join(", ") : "…"}
              </p>
              {relanceMessages.some(Boolean) ? (
                <ul className="space-y-1 text-xs text-slate-500">
                  {relanceMessages.map((message, index) => (
                    <li key={`relance-${index}`}>{message ? `J+${relances[index] ?? index + 1} : ${message}` : `J+${relances[index] ?? index + 1} : texte par défaut`}</li>
                  ))}
                </ul>
              ) : null}
              <p className="text-sm text-slate-500">
                Modèles WhatsApp : {templates.length ? templates.join(", ") : "aucun modèle propre enregistré"}
              </p>
              <p className="text-sm text-slate-500">Consignes du centre : {hasInstructions ? "oui" : "aucune consigne propre"}</p>
              <p className="text-sm text-slate-500">
                Devis : {quotesEnabled == null ? "…" : quotesEnabled ? "suivi ouvert" : "fermé sur ce centre"}
                {" · "}
                Négociation : {negotiationEnabled ? `active, remise max ${negotiation?.maxDiscountPercent ?? 0} %` : "fermée, le plafond enregistré reste en place"}
              </p>
              <p className="text-sm text-slate-500">
                Récupération enregistrée : annulations {recoverySettings?.cancelEnabled ? "oui" : "non"}, absences {recoverySettings?.noShowEnabled ? "oui" : "non"}
              </p>
              <label className="block text-sm">
                Scène d&apos;essai
                <select
                  className="mt-1 w-full rounded-xl border border-slate-200 p-2 text-base disabled:bg-slate-50"
                  value={trial}
                  disabled={conversationOpen}
                  onChange={(event) => {
                    const next = event.target.value;
                    setTrial(next);
                    writeScene(centerId, { trial: next, engine, appointmentDate, appointmentTime });
                  }}
                >
                  <option value="recorded">Réglages enregistrés</option>
                  <option value="performance">Essai Performance</option>
                  <option value="business">Essai Business</option>
                </select>
              </label>
              <label className="block text-sm">
                Moteur
                <select
                  className="mt-1 w-full rounded-xl border border-slate-200 p-2 text-base disabled:bg-slate-50"
                  value={engine}
                  disabled={conversationOpen}
                  onChange={(event) => {
                    const next = event.target.value;
                    setEngine(next);
                    writeScene(centerId, { trial, engine: next, appointmentDate, appointmentTime });
                  }}
                >
                  <option value="preview">Aperçu rapide, sans appel au modèle</option>
                  <option value="premium">Modèle premium, pour toute la conversation</option>
                </select>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-sm">
                  Rendez-vous fictif
                  <input
                    className="mt-1 w-full rounded-xl border border-slate-200 p-2 text-base"
                    type="date"
                    value={appointmentDate}
                    onChange={(event) => {
                      const next = event.target.value;
                      setAppointmentDate(next);
                      writeScene(centerId, { trial, engine, appointmentDate: next, appointmentTime });
                    }}
                  />
                </label>
                <label className="block text-sm">
                  Heure
                  <input
                    className="mt-1 w-full rounded-xl border border-slate-200 p-2 text-base"
                    type="time"
                    value={appointmentTime}
                    onChange={(event) => {
                      const next = event.target.value;
                      setAppointmentTime(next);
                      writeScene(centerId, { trial, engine, appointmentDate, appointmentTime: next });
                    }}
                  />
                </label>
              </div>
              <p className="text-xs text-slate-500">
                {conversationOpen
                  ? `${trialLabel} et ${engineLabel} restent actifs pour tous les messages. Efface l'essai pour en changer.`
                  : trial === "recorded"
                    ? "Seya utilise les droits enregistrés. Ce choix vaudra pour toute la conversation."
                    : "Cette scène ouvre les options de la formule pour toute la conversation. Les plafonds, horaires et textes restent ceux du centre. Rien n'est enregistré."}
              </p>
              <p className="text-sm text-slate-500">
                Confirmation : {confirmationSettings?.enabled ? `active, ${confirmationSettings.delayHours ?? 48} h avant, second rappel ${confirmationSettings.secondReminder ? "oui" : "non"}, déplacement ${confirmationSettings.allowReschedule ? "oui" : "non"}, annulation ${confirmationSettings.allowCancel ? "oui" : "non"}` : "désactivée pour ce centre"}
              </p>
              <p className="text-sm text-slate-500">
                Tarifs : {priceDisclosure === "discovery_first" ? "d'abord l'offre découverte" : priceDisclosure === "all_relevant" ? "tous les tarifs pertinents" : priceDisclosure === "center_instructions" ? "consignes du centre" : "cures seulement sur demande"}
              </p>
              <p className="text-sm text-slate-500">
                Destinataires e-mail : {notifyCount == null ? "…" : notifyCount}
              </p>
              <label className="block text-sm">
                Message de la cliente
                <textarea
                  className="mt-1 h-32 w-full rounded-xl border border-slate-200 p-2 text-base"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                />
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button className="w-full rounded-full bg-violet-600 px-4 py-3 text-sm text-white disabled:opacity-50 sm:w-auto" type="button" disabled={busy || !text.trim()} onClick={() => void send()}>
                  {busy ? "Simulation…" : "Envoyer dans le simulateur"}
                </button>
                <button className="w-full rounded-full border border-slate-200 px-4 py-3 text-sm text-slate-600 sm:w-auto" type="button" onClick={clearTalk}>
                  Effacer cet essai
                </button>
              </div>
              {error ? <p className="text-sm text-red-600">{error}</p> : null}
            </section>
            <section className="space-y-4">
              <article className="rounded-3xl border border-slate-200 bg-white p-5">
                <h2 className="font-medium">Conversation</h2>
                <div className="mt-3 space-y-3">
                  {thread.length ? thread.map((line, index) => (
                    <p key={`${line.author}-${index}`} className="whitespace-pre-wrap text-sm">
                      <span className="font-medium">{line.author === "lead" ? "Prospect" : line.author === "v2" ? "Seya V2" : "Seya V1"}.</span> {line.text}
                      {line.author !== "lead" && (line.model || line.ms != null) ? (
                        <span className="mt-1 block text-xs text-slate-500">
                          {line.model ? line.model : line.author === "v1" ? "Seya actuelle" : "modèle non indiqué"}
                          {line.ms != null ? ` · ${line.ms} ms` : ""}
                        </span>
                      ) : null}
                      {line.modelError ? <span className="mt-1 block text-xs text-amber-700">{line.modelError}</span> : null}
                    </p>
                  )) : <p className="text-sm text-slate-500">Le fil de l&apos;essai apparaîtra ici, tour après tour.</p>}
                </div>
              </article>
              <article className="rounded-3xl border border-slate-200 bg-white p-5">
                <h2 className="font-medium">Seya V2 {turn?.v2?.preview ? "· aperçu rapide" : "· modèle premium"}</h2>
                <p className="mt-2 whitespace-pre-wrap text-sm">{turn?.v2?.reply || "La réponse apparaîtra ici."}</p>
                <p className="mt-3 text-xs text-slate-500">
                  {turn?.v2?.ms != null ? `${turn.v2.ms} ms` : ""} {turn?.v2?.model ? `· ${turn.v2.model}` : ""} {turn?.v2?.action ? `· ${turn.v2.action}` : ""}
                </p>
                {turn?.v2?.modelError ? <p className="mt-2 text-xs text-amber-700">{turn.v2.modelError}</p> : null}
              </article>
              <article className="rounded-3xl border border-slate-200 bg-white p-5">
                <h2 className="font-medium">Seya V1</h2>
                <p className="mt-2 whitespace-pre-wrap text-sm">{turn?.v1?.reply || "La réponse actuelle apparaîtra ici."}</p>
                <p className="mt-3 text-xs text-slate-500">{turn?.v1?.ms != null ? `${turn.v1.ms} ms` : ""}</p>
              </article>
              <article className="rounded-3xl border border-slate-200 bg-white p-5">
                <h2 className="font-medium">Créneaux proposés</h2>
                <ul className="mt-2 space-y-1 text-sm">
                  {(turn?.slots || []).map((slot) => (
                    <li key={`${slot.label}-${slot.time}`}>{slot.label}</li>
                  ))}
                  {!turn?.slots?.length ? <li className="text-slate-500">Aucun créneau proposé.</li> : null}
                </ul>
                {turn?.hold ? <p className="mt-2 text-sm">Blocage simulé : {turn.hold.label}. Enregistré : {turn.hold.recorded ? "oui" : "non"}.</p> : null}
              </article>
              <article className="rounded-3xl border border-slate-200 bg-white p-5">
                <h2 className="font-medium">CRM simulé</h2>
                <p className="mt-2 text-sm">
                  {turn?.crm?.status ? `Statut : ${turn.crm.status}` : "Le statut apparaîtra ici."}
                  {turn?.crm?.previousStatus && turn.crm.previousStatus !== turn.crm.status ? ` (avant : ${turn.crm.previousStatus})` : ""}
                </p>
                <p className="mt-1 text-sm text-slate-600">
                  {turn?.crm?.recallDate ? `Rappel : ${turn.crm.recallDate}${turn.crm.recallTime ? ` à ${turn.crm.recallTime}` : ""}` : "Pas de date de rappel."}
                </p>
                {turn?.crm?.appointmentDate ? (
                  <p className="mt-1 text-sm text-slate-600">
                    Rendez-vous confirmé dans l&apos;agenda : {turn.crm.appointmentDate}{turn.crm.appointmentTime ? ` à ${turn.crm.appointmentTime}` : ""}
                  </p>
                ) : null}
                {turn?.crm?.comment ? <p className="mt-1 text-sm">{turn.crm.comment}</p> : null}
                <p className="mt-1 text-sm text-slate-600">{relanceLabel(turn?.crm?.relance)}</p>
                <p className="mt-2 text-sm">{noticeLabel(turn?.crm?.notification)}</p>
                {turn?.crm?.notification?.subject ? <p className="mt-1 text-xs text-slate-500">{turn.crm.notification.subject}</p> : null}
                <ul className="mt-3 space-y-1 text-xs text-slate-500">
                  {(turn?.crm?.lead?.history || []).map((event, index) => (
                    <li key={`${event.at}-${index}`}>
                      {event.at} · {event.origin} · {event.from} → {event.to} · {event.note}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-slate-500">Écriture dans le CRM réel : {turn?.wroteCrm ? "oui" : "non"}.</p>
              </article>
              <article className="rounded-3xl border border-slate-200 bg-white p-5">
                <h2 className="font-medium">Récupération</h2>
                <p className="mt-2 text-sm">{turn?.recovery?.replyHint || "Une annulation ou un No show apparaîtra ici."}</p>
                <p className="mt-1 text-sm text-slate-600">
                  {turn?.recovery?.dueAt ? `Échéance prévue : ${turn.recovery.dueAt}` : "Pas d'échéance."}
                  {turn?.recovery?.channel ? ` · canal ${turn.recovery.channel}` : ""}
                  {turn?.recovery?.template ? ` · modèle ${turn.recovery.template}` : ""}
                </p>
                <p className="mt-1 text-sm text-slate-600">
                  {(turn?.recovery?.slots || []).map((slot) => slot.label).filter(Boolean).join(" · ") || "Aucun créneau proposé."}
                </p>
                <p className="mt-2 text-xs text-slate-500">Message envoyé : {turn?.recovery?.sent ? "oui" : "non"}.</p>
              </article>
              <article className="rounded-3xl border border-slate-200 bg-white p-5">
                <h2 className="font-medium">Confirmation</h2>
                <p className="mt-2 text-sm">{turn?.confirmation?.replyHint || "Une confirmation de présence apparaîtra ici."}</p>
                <p className="mt-1 text-sm text-slate-600">
                  {turn?.confirmation?.crmStatus ? `CRM : ${turn.confirmation.crmStatus}` : "Pas de changement de statut."}
                  {turn?.confirmation?.agendaStatus ? ` · agenda ${turn.confirmation.agendaStatus}` : ""}
                </p>
                <p className="mt-1 text-sm text-slate-600">
                  {turn?.confirmation?.dueAt ? `Échéance prévue : ${turn.confirmation.dueAt}` : "Pas d'échéance."}
                  {turn?.confirmation?.channel ? ` · canal ${turn.confirmation.channel}` : ""}
                  {turn?.confirmation?.template ? ` · modèle ${turn.confirmation.template}` : ""}
                </p>
                <p className="mt-2 text-xs text-slate-500">
                  Message envoyé : {turn?.confirmation?.sent ? "oui" : "non"}. Écriture : {turn?.confirmation?.wrote || turn?.confirmation?.recorded ? "oui" : "non"}.
                </p>
              </article>
              <article className="rounded-3xl border border-slate-200 bg-white p-5">
                <h2 className="font-medium">Fiche devis</h2>
                <p className="mt-2 text-sm">{turn?.quote?.care ? `Soin : ${turn.quote.care}` : "Le devis apparaîtra ici."}</p>
                <p className="mt-1 text-sm text-slate-600">
                  {turn?.quote?.amount != null ? `Montant : ${turn.quote.amount} €` : "Montant : —"}
                  {turn?.quote?.sessions ? ` · ${turn.quote.sessions} séance${turn.quote.sessions > 1 ? "s" : ""}` : ""}
                  {turn?.commercial?.net != null ? ` · net ${turn.commercial.net} €` : ""}
                </p>
                <p className="mt-1 text-sm text-slate-600">{turn?.quote?.date ? `Date : ${turn.quote.date}` : "Pas de date de devis."}</p>
                <p className="mt-1 text-sm text-slate-600">{turn?.quote?.payment ? `Paiement : ${turn.quote.payment}` : "Pas de facilité de paiement notée."}</p>
                {turn?.quote?.comment ? <p className="mt-1 text-sm">{turn.quote.comment}</p> : null}
                <p className="mt-2 text-sm">{turn?.commercial?.replyHint || "Aucune concession pour l'instant."}</p>
                <ul className="mt-3 space-y-1 text-xs text-slate-500">
                  {(turn?.quote?.advantages || []).map((item, index) => (
                    <li key={`${item.at}-${index}`}>
                      {item.at} · {item.origin} · {item.label}{item.amount != null ? ` · ${item.amount} €` : ""}
                    </li>
                  ))}
                </ul>
                <ul className="mt-2 space-y-1 text-xs text-slate-500">
                  {(turn?.commercial?.followups || []).map((item) => (
                    <li key={`${item.date}-${item.afterDays}`}>Relance devis J+{item.afterDays} · {item.date}</li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-slate-500">Écriture dans le CRM réel : {turn?.commercial?.wrote || turn?.commercial?.recorded ? "oui" : "non"}.</p>
              </article>
              <article className="rounded-3xl border border-slate-200 bg-white p-5">
                <h2 className="font-medium">Mémoire</h2>
                <pre className="mt-2 overflow-auto text-xs text-slate-600">{JSON.stringify(memory, null, 2) || "Vide."}</pre>
              </article>
            </section>
          </div>
        ) : null}
      </div>
    </main>
  );
}

function relanceLabel(relance?: { mode?: string; until?: string | null }) {
  if (relance?.mode === "hold_until" && relance.until) {
    return `Relances automatiques en attente jusqu'au ${relance.until}.`;
  }
  if (relance?.mode === "hold") {
    return "Relances automatiques en pause pour ce statut.";
  }
  if (relance?.mode === "continue") {
    return "Relances automatiques inchangées.";
  }
  return "";
}

function noticeLabel(notice?: CrmNotice | null) {
  if (!notice) {
    return "Aucune notification e-mail.";
  }
  if (notice.duplicate) {
    return "Notification déjà prévue : pas de second e-mail.";
  }
  if (notice.reason === "no_recipient") {
    return "Aucun destinataire e-mail enregistré pour ce centre.";
  }
  if (notice.deliver) {
    return `E-mail préparé pour ${(notice.to || []).join(", ")}. Il n'est pas envoyé depuis le simulateur.`;
  }
  return "Aucune notification e-mail.";
}

async function post(body: Record<string, unknown>) {
  const { data } = await createClient().auth.getSession();
  const token = data.session?.access_token || "";
  const response = await fetch("/api/seya/v2/simulate", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return response.json().catch(() => ({ error: "reponse_illisible" }));
}
