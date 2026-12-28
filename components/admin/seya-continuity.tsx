"use client";

import { useState } from "react";

import { createClient } from "@/lib/supabase";

type Issue = {
  kind: string;
  reason: string;
  cause: string;
  resume: boolean;
  human: boolean;
  attempts: number;
  phoneTail: string;
  leadId: string;
  at: string;
};

type Report = {
  unanswered: Issue[];
  relanceDue: Issue[];
  relanceFailed: Issue[];
  blocked: Issue[];
  legitimate: Issue[];
  resume: Issue[];
  human: Issue[];
  counts: Record<string, number>;
};

function IssueList({ title, items }: { title: string; items: Issue[] }) {
  if (!items.length) {
    return null;
  }
  return (
    <div className="mt-3">
      <p className="text-xs font-semibold text-slate-600">{title}</p>
      <ul className="mt-1 space-y-1">
        {items.map((item, index) => (
          <li key={`${item.leadId}-${item.reason}-${index}`} className="rounded-lg bg-white px-3 py-2 text-xs text-slate-700 ring-1 ring-slate-200">
            <span className="font-semibold">{item.cause}</span>
            <span className="mt-0.5 block text-slate-500">
              {item.phoneTail ? `…${item.phoneTail}` : "centre"}
              {item.leadId ? ` · fiche ${item.leadId}` : ""}
              {item.resume ? " · reprise automatique prévue" : ""}
              {item.human ? " · intervention humaine" : ""}
              {item.attempts ? ` · ${item.attempts} reprise${item.attempts > 1 ? "s" : ""}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SeyaContinuity({ centerId }: { centerId: string }) {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const supabase = createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const response = await fetch(`/api/admin/seya-continuity?centerId=${encodeURIComponent(centerId)}`, {
        headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
      });
      const body = (await response.json().catch(() => ({}))) as Report & { error?: string };
      if (!response.ok) {
        setError(body.error || "Continuité indisponible.");
        setReport(null);
        return;
      }
      setReport(body);
    } catch {
      setError("Continuité indisponible.");
      setReport(null);
    } finally {
      setLoading(false);
    }
  }

  const counts = report?.counts;
  const anomalies =
    (counts?.unanswered || 0) +
    (counts?.relanceDue || 0) +
    (counts?.relanceFailed || 0) +
    (counts?.blocked || 0);

  return (
    <div className="mt-5 border-t border-slate-200 pt-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-medium text-slate-400">Continuité Seya</p>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex h-9 items-center rounded-xl bg-white px-3 text-xs font-semibold text-slate-800 ring-1 ring-slate-200 disabled:opacity-60"
        >
          {loading ? "Lecture..." : report ? "Actualiser" : "Voir les anomalies"}
        </button>
      </div>
      <p className="mt-2 text-xs font-semibold leading-5 text-slate-500">
        Uniquement ce centre. Les arrêts légitimes sont séparés des pannes.
      </p>
      {error ? <p className="mt-2 text-xs font-semibold text-rose-600">{error}</p> : null}
      {report ? (
        <div className="mt-3 rounded-xl bg-slate-50 p-3">
          <p className="text-xs font-semibold text-slate-700">
            {anomalies
              ? `${anomalies} anomalie${anomalies > 1 ? "s" : ""} à traiter`
              : "Aucune anomalie technique visible"}
            {counts?.legitimate ? ` · ${counts.legitimate} arrêt${counts.legitimate > 1 ? "s" : ""} légitime${counts.legitimate > 1 ? "s" : ""}` : ""}
          </p>
          <IssueList title="Messages sans réponse" items={report.unanswered} />
          <IssueList title="Relances dues non envoyées" items={report.relanceDue} />
          <IssueList title="Relances échouées" items={report.relanceFailed} />
          <IssueList title="Conversations bloquées" items={report.blocked} />
          <IssueList title="Reprises automatiques possibles" items={report.resume} />
          <IssueList title="Intervention humaine" items={report.human} />
          <IssueList title="Arrêts légitimes" items={report.legitimate} />
        </div>
      ) : null}
    </div>
  );
}
