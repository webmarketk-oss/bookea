"use client";

import { useEffect, useState } from "react";
import { loadAccessibleCenters, loadIsBookeaAdmin } from "@/lib/center-access";
import { createClient } from "@/lib/supabase";

type Center = { id: string; name: string; slug: string };
type Turn = {
  v1?: { reply?: string; ms?: number };
  v2?: { ok?: boolean; reply?: string; ms?: number; action?: string; preview?: boolean; model?: string; modelError?: string };
  memory?: Record<string, unknown> | null;
  slots?: Array<{ label?: string; time?: string }>;
  hold?: { label?: string; recorded?: boolean } | null;
};

const LAB_KEY = "seya-v2-memory-lab";
const SUPABASE_READY = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL) && !String(process.env.NEXT_PUBLIC_SUPABASE_URL).includes("placeholder");

function readLab(centerId: string) {
  try {
    const all = JSON.parse(sessionStorage.getItem(LAB_KEY) || "{}") as Record<string, Record<string, unknown>>;
    return all[centerId] || null;
  } catch {
    return null;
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
    if (!centerId || allowed !== true) return;
    let alive = true;
    void post({ action: "center", centerId }).then((payload) => {
      if (!alive || !payload?.policy) return;
      const names = payload.policy.services?.length ? payload.policy.services : payload.policy.offers || [];
      setOffers(names);
      setOffer(names[0] || "");
      setMission(payload.policy.mission || "");
      setMemory(readLab(centerId));
      setTurn(null);
    });
    return () => {
      alive = false;
    };
  }, [centerId, allowed]);

  async function send() {
    setBusy(true);
    setError("");
    const payload = await post({
      action: "turn",
      centerId,
      offer,
      text,
      memory,
      prospectKey: "session-navigateur",
      messages: [],
    });
    setBusy(false);
    if (!payload?.ok) {
      setError(payload?.error || "Le simulateur n'a pas répondu.");
      return;
    }
    setTurn(payload);
    const nextMemory = (payload.memory as Record<string, unknown> | null) || null;
    setMemory(nextMemory);
    writeLab(centerId, nextMemory);
  }

  return (
    <main className="min-h-screen bg-[#f4f7fb] text-slate-950">
      <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
        <header>
          <p className="text-sm font-medium text-violet-600">Bookéa Admin</p>
          <h1 className="mt-1 text-xl font-semibold sm:text-2xl">Simulateur Seya V2</h1>
          <p className="mt-3 max-w-3xl text-sm text-slate-500">
            Conversation fictive. Aucun WhatsApp, aucun acompte et aucun rendez-vous réel n&apos;est créé.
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
              <p className="text-sm text-slate-500">Mission enregistrée : {mission || "…"}</p>
              <label className="block text-sm">
                Message de la cliente
                <textarea className="mt-1 h-32 w-full rounded-xl border border-slate-200 p-2 text-base" value={text} onChange={(event) => setText(event.target.value)} />
              </label>
              <button className="w-full rounded-full bg-violet-600 px-4 py-3 text-sm text-white disabled:opacity-50 sm:w-auto" type="button" disabled={busy || !text.trim()} onClick={() => void send()}>
                {busy ? "Simulation…" : "Envoyer dans le simulateur"}
              </button>
              {error ? <p className="text-sm text-red-600">{error}</p> : null}
            </section>
            <section className="space-y-4">
              <article className="rounded-3xl border border-slate-200 bg-white p-5">
                <h2 className="font-medium">Seya V2 {turn?.v2?.preview ? "· aperçu sans clé modèle" : ""}</h2>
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
