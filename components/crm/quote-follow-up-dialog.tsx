"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

import {
  buildQuoteSheet,
  draftFromQuote,
  serializeQuoteSheet,
} from "@/api/seya/v2/quote-sheet";
import { loadCrmLeadQuote, saveCrmLeadQuote } from "@/lib/crm-supabase";
import type { Lead } from "@/types/lead";

export type QuoteRights = {
  quotes: boolean;
  followEnabled: boolean;
  commercial: boolean;
  followups: Array<{ afterDays: number; message: string }>;
  paymentOptions: string;
  maxDiscountPercent: number;
  freeSessions: number;
};

type QuoteDraft = {
  care: string;
  amount: string;
  sessions: string;
  payment: string;
  included: string;
  comment: string;
  details: string;
  firstFollowOn: string;
  seyaFollow: boolean;
};

type StoredQuote = QuoteDraft & {
  date?: string;
  sentCount?: number;
  nextDueOn?: string;
  amount?: string | number | null;
  sessions?: string | number | null;
};

function frenchDate(value?: string) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "";
}

function delayLine(rights: QuoteRights) {
  const days = rights.followups.map((item) => `J+${item.afterDays}`).join(", ");
  return days ? `Relances du centre : ${days}.` : "Aucun délai de relance enregistré.";
}

function negotiationLine(rights: QuoteRights) {
  if (!rights.commercial) {
    return "Négociation non autorisée pour ce centre.";
  }
  const sessions = rights.freeSessions === 1 ? "1 séance offerte" : `${rights.freeSessions} séances offertes`;
  return `Négociation autorisée : remise jusqu'à ${rights.maxDiscountPercent} %, ${sessions}.`;
}

export function QuoteFollowUpDialog({
  lead,
  rights,
  onClose,
  onSaved,
}: {
  lead: Lead;
  rights: QuoteRights;
  onClose: () => void;
  onSaved: (sheet: { amount: number | null; nextDueOn: string }) => void;
}) {
  const [draft, setDraft] = useState<QuoteDraft | null>(null);
  const [previous, setPrevious] = useState<StoredQuote | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    void loadCrmLeadQuote(lead.id)
      .then((stored) => {
        if (!alive) return;
        const quote = (stored || null) as StoredQuote | null;
        setPrevious(quote);
        setDraft(draftFromQuote(quote, lead, rights) as QuoteDraft);
      })
      .catch(() => {
        if (!alive) return;
        setPrevious(null);
        setDraft(draftFromQuote(null, lead, rights) as QuoteDraft);
      });
    return () => {
      alive = false;
    };
  }, [lead, rights]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  if (typeof document === "undefined") return null;

  async function save() {
    if (!draft || saving) return;
    setSaving(true);
    setError("");
    const sheet = buildQuoteSheet({ draft, rights, now: new Date(), previous });
    try {
      await saveCrmLeadQuote(lead.id, {
        note: serializeQuoteSheet(sheet),
        nextDueOn: sheet.nextDueOn,
        amount: sheet.amount,
      });
      onSaved({ amount: sheet.amount, nextDueOn: sheet.nextDueOn });
    } catch (caught) {
      setSaving(false);
      setError(caught instanceof Error ? caught.message : "Le devis n'a pas pu être enregistré.");
    }
  }

  const followLocked = !rights.followEnabled;

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Devis"
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Devis</h2>
            <p className="mt-0.5 text-sm text-slate-500">
              {lead.firstName} {lead.lastName}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {draft ? (
          <div className="space-y-3 px-5 py-4">
            <label className="grid gap-1 text-xs font-semibold text-slate-500">
              Soin ou cure proposée
              <input
                value={draft.care}
                onChange={(event) => setDraft({ ...draft, care: event.target.value })}
                className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-800 outline-none focus:border-blue-400"
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-xs font-semibold text-slate-500">
                Montant du devis
                <input
                  inputMode="decimal"
                  value={draft.amount}
                  onChange={(event) => setDraft({ ...draft, amount: event.target.value })}
                  className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-800 outline-none focus:border-blue-400"
                />
              </label>
              <label className="grid gap-1 text-xs font-semibold text-slate-500">
                Nombre de séances
                <input
                  inputMode="numeric"
                  value={draft.sessions}
                  onChange={(event) => setDraft({ ...draft, sessions: event.target.value })}
                  className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-800 outline-none focus:border-blue-400"
                />
              </label>
            </div>
            <label className="grid gap-1 text-xs font-semibold text-slate-500">
              Prestations comprises
              <textarea
                value={draft.included}
                rows={2}
                onChange={(event) => setDraft({ ...draft, included: event.target.value })}
                className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-800 outline-none focus:border-blue-400"
              />
            </label>
            <label className="grid gap-1 text-xs font-semibold text-slate-500">
              Modalités de paiement
              <input
                value={draft.payment}
                onChange={(event) => setDraft({ ...draft, payment: event.target.value })}
                className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-800 outline-none focus:border-blue-400"
              />
            </label>
            <label className="grid gap-1 text-xs font-semibold text-slate-500">
              Objections éventuelles du prospect
              <textarea
                value={draft.comment}
                rows={2}
                onChange={(event) => setDraft({ ...draft, comment: event.target.value })}
                className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-800 outline-none focus:border-blue-400"
              />
            </label>
            <label className="grid gap-1 text-xs font-semibold text-slate-500">
              Informations complémentaires
              <textarea
                value={draft.details}
                rows={2}
                onChange={(event) => setDraft({ ...draft, details: event.target.value })}
                className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-800 outline-none focus:border-blue-400"
              />
            </label>
            <label className="flex items-start gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-sm font-semibold text-slate-700">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={draft.seyaFollow && !followLocked}
                disabled={followLocked}
                onChange={(event) => setDraft({ ...draft, seyaFollow: event.target.checked })}
              />
              <span>
                Autoriser la relance par Seya
                <span className="mt-1 block text-xs font-medium text-slate-500">
                  {followLocked
                    ? "Le suivi automatique est fermé dans les réglages Seya de ce centre."
                    : "Seya reprend ces informations dans les limites déjà enregistrées par le centre."}
                </span>
              </span>
            </label>
            <label className="grid gap-1 text-xs font-semibold text-slate-500">
              Date de la première relance
              <input
                type="date"
                value={draft.firstFollowOn}
                onChange={(event) => setDraft({ ...draft, firstFollowOn: event.target.value })}
                className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-800 outline-none focus:border-blue-400"
              />
            </label>
            <p className="text-xs font-medium leading-5 text-slate-500">{delayLine(rights)}</p>
            <p className="text-xs font-medium leading-5 text-slate-500">{negotiationLine(rights)}</p>
            {error ? <p className="text-sm font-semibold text-rose-600">{error}</p> : null}
            <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600"
              >
                Fermer
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void save()}
                className="rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
              >
                {saving ? "Enregistrement…" : "Enregistrer le devis"}
              </button>
            </div>
          </div>
        ) : (
          <p className="px-5 py-6 text-sm font-semibold text-slate-400">Chargement…</p>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function QuoteFollowUpSummary({
  leadId,
  reloadKey,
  onEdit,
}: {
  leadId: string;
  reloadKey: number;
  onEdit: () => void;
}) {
  const [quote, setQuote] = useState<StoredQuote | null | "loading">("loading");

  useEffect(() => {
    let alive = true;
    setQuote("loading");
    void loadCrmLeadQuote(leadId).then((stored) => {
      if (alive) setQuote((stored || null) as StoredQuote | null);
    });
    return () => {
      alive = false;
    };
  }, [leadId, reloadKey]);

  if (quote === "loading") {
    return <p className="text-sm font-semibold text-slate-400">Chargement…</p>;
  }

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-slate-800">Fiche devis</p>
        <button
          type="button"
          onClick={onEdit}
          className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700"
        >
          Modifier
        </button>
      </div>
      {quote ? (
        <div className="space-y-1 text-sm font-medium text-slate-700">
          <p>{quote.care || "Soin non précisé"}</p>
          <p>
            {quote.amount != null && quote.amount !== "" ? `${quote.amount} €` : "Montant non précisé"}
            {quote.sessions ? ` · ${quote.sessions} séances` : ""}
          </p>
          {quote.payment ? <p>{quote.payment}</p> : null}
          {quote.comment ? <p className="text-slate-500">{quote.comment}</p> : null}
          <p className="text-xs font-semibold text-slate-500">
            {quote.seyaFollow
              ? quote.nextDueOn
                ? `Suivi Seya actif. Prochaine relance le ${frenchDate(quote.nextDueOn)}.`
                : "Suivi Seya actif. Toutes les relances prévues sont passées."
              : "Suivi Seya inactif pour ce devis."}
          </p>
        </div>
      ) : (
        <p className="text-sm font-medium text-slate-500">Aucun devis enregistré pour ce prospect.</p>
      )}
    </div>
  );
}
