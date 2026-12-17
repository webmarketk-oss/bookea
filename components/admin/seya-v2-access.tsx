"use client";

import { useEffect, useState } from "react";

import { FORMULAS, OPTIONS, formulaPrice, monthlyTotal, optionPrice } from "@/api/seya/v2/catalog";
import { MODULES } from "@/api/seya/v2/modules";
import { whatsappPackPrice } from "@/api/billing/_offers.js";
import { formatEuro } from "@/lib/bookea-tarifs";

type Access = {
  grants: Record<string, boolean>;
  origins?: Record<string, string>;
  manual?: Record<string, boolean>;
  formula: string | null;
  gifted: Record<string, boolean>;
  suspended?: Record<string, boolean>;
  prices: Record<string, number>;
  subscription?: {
    formula: string | null;
    status: string | null;
    lastEvent?: { type?: string } | null;
  };
};

type OptionAction = {
  authorize?: Record<string, boolean>;
  gifted?: Record<string, boolean>;
  suspend?: Record<string, boolean>;
  reactivate?: Record<string, boolean>;
  revoke?: Record<string, boolean>;
  prices?: Record<string, number | null>;
  formula?: string | null;
};

type BillingPolicy = {
  expired?: string;
  unpaid?: string;
};

type Engine = "v1" | "v2";

type UsageTotals = {
  calls?: number;
  input?: number;
  output?: number;
  cached?: number;
  reasoning?: number;
};

type OpenAiUsage = UsageTotals & {
  byFormula?: object;
  threads?: Array<UsageTotals & { id?: string; at?: string; formula?: string }>;
};

function tokenText(value: number) {
  return new Intl.NumberFormat("fr-FR").format(value || 0);
}

function formulaUsageName(id: string) {
  if (id === "essential") return "Essentiel";
  if (id === "performance") return "Performance";
  if (id === "business") return "Business";
  if (id === "custom") return "Personnalisée";
  if (id === "illimite") return "Illimité";
  if (id === "bloque") return "Bloqué";
  if (id === "sans_formule") return "Sans formule";
  if (id.startsWith("plafond_")) return `Plafond ${id.slice("plafond_".length)}`;
  return "Sans formule";
}

function formulaName(id: string | null | undefined) {
  if (id === "custom") return "Formule personnalisée";
  return FORMULAS.find((item) => item.id === id)?.label || "";
}

function accessNote(access: Access) {
  const paidName = formulaName(access.subscription?.formula);
  if (
    access.subscription?.lastEvent?.type === "payment_failed" &&
    access.subscription.status !== "cancelled"
  ) {
    return "Paiement refusé : les droits déjà confirmés restent en place.";
  }
  if (access.subscription?.status === "active" && paidName) {
    return `Abonnement confirmé : ${paidName}. Un droit offert, personnalisé ou suspendu reste en place au renouvellement.`;
  }
  if (access.subscription?.status === "cancelled" && paidName) {
    return `Abonnement résilié : ${paidName}. Les droits offerts ou personnalisés restent ouverts.`;
  }
  return "Les options d'une formule s'ouvrent au paiement confirmé. Un droit accordé ici reste identifié à part.";
}

function originText(access: Access, id: string) {
  const origin = access.origins?.[id];
  if (origin === "gift") return "Offerte · le centre l'active dans ses paramètres";
  if (origin === "manual") return "Autorisée · le centre l'active dans ses paramètres";
  if (origin === "suspended") return "Suspendue · le droit précédent est conservé";
  if (origin === "formula") return "Incluse dans l'abonnement · le centre l'active dans ses paramètres";
  if (origin === "included") return "Incluse";
  return "Non autorisée";
}

const COMMERCIAL_IDS = ["confirmation", ...OPTIONS.map((item) => item.id)];

function ActionButton({
  label,
  disabled,
  tone,
  onClick,
}: {
  label: string;
  disabled: boolean;
  tone: "primary" | "plain" | "danger";
  onClick: () => void;
}) {
  const toneClass =
    tone === "primary"
      ? "bg-violet-600 text-white"
      : tone === "danger"
        ? "bg-white text-rose-700 ring-1 ring-rose-200"
        : "bg-white text-slate-700 ring-1 ring-slate-200";
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`rounded-full px-3 py-1 text-xs font-semibold disabled:opacity-60 ${toneClass}`}
    >
      {label}
    </button>
  );
}

function FormulaTotal({
  leads,
  formula,
  prices,
  subscribedPrice,
}: {
  leads?: number | null;
  formula: string;
  prices: Record<string, string>;
  subscribedPrice?: number | null;
}) {
  const catalog = leads != null && leads > 0 ? whatsappPackPrice(leads) : null;
  if (formula === "custom") {
    return (
      <p className="mt-3 text-xs font-semibold leading-5 text-slate-500">
        Formule personnalisée : les tarifs saisis pour ce centre restent les leurs.
      </p>
    );
  }
  if (catalog == null) {
    return (
      <p className="mt-3 text-xs font-semibold leading-5 text-slate-500">
        Le total se calcule quand le centre a un volume de leads.
      </p>
    );
  }
  const draft: Record<string, number> = {};
  for (const [key, value] of Object.entries(prices)) {
    const text = value.trim();
    if (!text) continue;
    const number = Number(text.replace(",", "."));
    if (Number.isFinite(number) && number >= 0) draft[key] = number;
  }
  const total = monthlyTotal(catalog, formula, draft) ?? catalog;
  const kept =
    subscribedPrice != null && subscribedPrice > 0 && subscribedPrice !== catalog;
  return (
    <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs font-semibold leading-5 text-slate-600">
      {leads} leads · {formulaName(formula) || "Essential"} · total grille {formatEuro(total)} / mois.
      {kept ? ` Abonnement en cours conservé : ${formatEuro(subscribedPrice)} / mois.` : ""}
    </p>
  );
}

export function SeyaV2Access({
  access,
  billingPolicy,
  engine,
  openaiUsage,
  leads,
  subscribedPrice,
  saving,
  onSave,
}: {
  access: Access;
  billingPolicy?: BillingPolicy | null;
  engine?: Engine | null;
  openaiUsage?: OpenAiUsage | null;
  leads?: number | null;
  subscribedPrice?: number | null;
  saving: boolean;
  onSave: (payload: OptionAction & {
    billingPolicy?: BillingPolicy;
    engine?: Engine;
  }) => void;
}) {
  const [formula, setFormula] = useState(access.formula || "essential");
  const [chosenEngine, setChosenEngine] = useState<Engine>(engine === "v2" ? "v2" : "v1");
  const [expired, setExpired] = useState(billingPolicy?.expired || "alert");
  const [unpaid, setUnpaid] = useState(billingPolicy?.unpaid || "keep");
  const [prices, setPrices] = useState<Record<string, string>>(() => {
    const next: Record<string, string> = {};
    for (const key of ["performance", "business", ...OPTIONS.map((item) => item.id)]) {
      const value = access.prices[key];
      next[key] = value == null ? "" : String(value);
    }
    return next;
  });

  useEffect(() => {
    setExpired(billingPolicy?.expired || "alert");
    setUnpaid(billingPolicy?.unpaid || "keep");
  }, [billingPolicy?.expired, billingPolicy?.unpaid]);

  useEffect(() => {
    setChosenEngine(engine === "v2" ? "v2" : "v1");
  }, [engine]);

  useEffect(() => {
    setFormula(access.formula || "essential");
  }, [access.formula]);

  useEffect(() => {
    setPrices((current) => {
      const next = { ...current };
      for (const key of ["performance", "business", ...OPTIONS.map((item) => item.id)]) {
        const value = access.prices[key];
        next[key] = value == null ? "" : String(value);
      }
      return next;
    });
  }, [access.prices]);

  function priceNumber(key: string) {
    const text = prices[key]?.trim();
    if (!text) return undefined;
    const number = Number(text.replace(",", "."));
    return Number.isFinite(number) ? number : undefined;
  }

  return (
    <div className="mt-5 border-t border-slate-200 pt-4">
      <p className="text-xs font-medium text-slate-400">Seya V2 · autorisations</p>
      <label className="mt-3 block text-sm font-medium text-slate-500">
        Moteur WhatsApp de ce centre
        <select
          value={chosenEngine}
          onChange={(event) => setChosenEngine(event.target.value === "v2" ? "v2" : "v1")}
          className="mt-2 h-12 w-full rounded-xl border border-slate-200 bg-white px-3 font-bold text-slate-950 outline-none"
        >
          <option value="v1">V1 · moteur actuel</option>
          <option value="v2">V2 · moteur validé dans le simulateur</option>
        </select>
      </label>
      <p className="mt-1 text-xs font-semibold leading-5 text-slate-500">
        Sans choix, le centre reste en V1. Le retour à V1 concerne uniquement ce centre et s&apos;applique au message suivant. Si V2 ne répond pas, ce message reprend V1.
      </p>
      <div className="mt-3 rounded-xl bg-slate-50 px-3 py-2">
        <p className="text-xs font-medium text-slate-400">Consommation OpenAI mesurée</p>
        {openaiUsage && (openaiUsage.calls || 0) > 0 ? (
          <>
            <p className="mt-1 text-xs font-semibold leading-5 text-slate-600">
              {tokenText(openaiUsage.calls || 0)} appel{(openaiUsage.calls || 0) > 1 ? "s" : ""} · {tokenText(openaiUsage.input || 0)} jetons entrants · {tokenText(openaiUsage.output || 0)} sortants
              {(openaiUsage.cached || 0) > 0 ? ` · ${tokenText(openaiUsage.cached || 0)} déjà en cache` : ""}
              {(openaiUsage.reasoning || 0) > 0 ? ` · ${tokenText(openaiUsage.reasoning || 0)} de raisonnement` : ""}
            </p>
            <div className="mt-1 grid gap-1">
              {Object.entries((openaiUsage.byFormula || {}) as Record<string, UsageTotals>).map(([formula, totals]) => (
                <p key={formula} className="text-xs font-medium text-slate-500">
                  {formulaUsageName(formula)} · {tokenText(totals?.calls || 0)} appel{(totals?.calls || 0) > 1 ? "s" : ""} · {tokenText(totals?.input || 0)} entrants · {tokenText(totals?.output || 0)} sortants
                </p>
              ))}
              {(openaiUsage.threads || []).slice(0, 8).map((thread) => (
                <p key={`${thread.id}-${thread.at}`} className="text-xs font-medium text-slate-500">
                  Conversation {thread.id} · {formulaUsageName(thread.formula || "")} · {tokenText(thread.calls || 0)} appel{(thread.calls || 0) > 1 ? "s" : ""} · {tokenText(thread.input || 0)} entrants
                </p>
              ))}
            </div>
          </>
        ) : (
          <p className="mt-1 text-xs font-semibold leading-5 text-slate-500">
            Aucune consommation mesurée. Elle s&apos;inscrit quand OpenAI répond, sur la conversation déjà enregistrée.
          </p>
        )}
      </div>
      <button
        type="button"
        disabled={saving || chosenEngine === (engine === "v2" ? "v2" : "v1")}
        onClick={() => onSave({ engine: chosenEngine })}
        className="mt-2 inline-flex h-11 items-center rounded-xl bg-slate-950 px-4 text-sm font-semibold text-white disabled:opacity-60"
      >
        {saving ? "Enregistrement..." : "Enregistrer ce moteur"}
      </button>
      <p className="mt-3 text-xs font-semibold leading-5 text-slate-500">
        {accessNote(access)} Changer la formule ici n&apos;envoie aucun prélèvement.
      </p>
      <FormulaTotal
        leads={leads}
        formula={formula}
        prices={prices}
        subscribedPrice={subscribedPrice}
      />
      <label className="mt-3 block text-sm font-medium text-slate-500">
        Formule attribuée
        <select
          value={formula}
          onChange={(event) => setFormula(event.target.value)}
          className="mt-2 h-12 w-full rounded-xl border border-slate-200 bg-white px-3 font-bold text-slate-950 outline-none"
        >
          {FORMULAS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
              {item.extra > 0 ? ` · + ${formatEuro(formulaPrice(item.id, access.prices))}` : ""}
            </option>
          ))}
          <option value="custom">Formule personnalisée</option>
        </select>
      </label>
      <p className="mt-3 text-xs font-semibold leading-5 text-slate-500">
        Autoriser, offrir, suspendre ou retirer un droit ne change ni le quota, ni la mission, ni les réglages du centre. Le centre allume ensuite l&apos;option dans ses paramètres Seya.
      </p>
      <button
        type="button"
        disabled={saving}
        onClick={() => onSave({ formula })}
        className="mt-3 inline-flex h-11 items-center rounded-xl bg-slate-950 px-4 text-sm font-semibold text-white disabled:opacity-60"
      >
        {saving ? "Enregistrement..." : "Enregistrer la formule"}
      </button>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-slate-800">Options de ce centre</p>
        <ActionButton
          label="Offrir toutes les options"
          disabled={saving}
          tone="primary"
          onClick={() => {
            const gifted: Record<string, boolean> = {};
            for (const id of COMMERCIAL_IDS) gifted[id] = true;
            onSave({ gifted });
          }}
        />
      </div>
      <div className="mt-3 grid gap-2">
        {MODULES.filter((item) => !item.comingSoon).map((item) => {
          const option = OPTIONS.find((entry) => entry.id === item.id);
          const commercial = COMMERCIAL_IDS.includes(item.id);
          const origin = access.origins?.[item.id] || "closed";
          const suspended = origin === "suspended";
          const gifted = access.gifted[item.id] === true;
          const authorized = access.manual?.[item.id] === true;
          const official = option ? optionPrice(option.id, {}) : 0;
          const shownPrice = option ? optionPrice(option.id, access.prices) : 0;
          return (
            <div key={item.id} className="rounded-xl bg-slate-50 px-3 py-3">
              <p className="text-sm font-semibold text-slate-800">{item.label}</p>
              <p className="mt-1 text-xs font-medium text-slate-500">
                {originText(access, item.id)}
                {option ? ` · ${formatEuro(shownPrice || official)}` : ""}
                {access.prices[item.id] != null ? " · tarif personnalisé" : ""}
                {option?.requires && access.grants[item.id] && access.grants[option.requires] !== true
                  ? " · le suivi des devis doit aussi être autorisé"
                  : ""}
              </p>
              {commercial ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {suspended ? (
                    <ActionButton
                      label="Réactiver"
                      disabled={saving}
                      tone="primary"
                      onClick={() => onSave({ reactivate: { [item.id]: true } })}
                    />
                  ) : origin !== "closed" ? (
                    <ActionButton
                      label="Suspendre"
                      disabled={saving}
                      tone="plain"
                      onClick={() => onSave({ suspend: { [item.id]: true } })}
                    />
                  ) : null}
                  {!authorized ? (
                    <ActionButton
                      label="Autoriser"
                      disabled={saving}
                      tone="plain"
                      onClick={() => onSave({ authorize: { [item.id]: true } })}
                    />
                  ) : null}
                  {!gifted ? (
                    <ActionButton
                      label="Offrir gratuitement"
                      disabled={saving}
                      tone="plain"
                      onClick={() => onSave({ gifted: { [item.id]: true } })}
                    />
                  ) : null}
                  {gifted || authorized ? (
                    <ActionButton
                      label="Retirer l'autorisation"
                      disabled={saving}
                      tone="danger"
                      onClick={() => onSave({ revoke: { [item.id]: true } })}
                    />
                  ) : null}
                </div>
              ) : suspended ? (
                <div className="mt-2">
                  <ActionButton
                    label="Réactiver"
                    disabled={saving}
                    tone="primary"
                    onClick={() => onSave({ reactivate: { [item.id]: true } })}
                  />
                </div>
              ) : null}
              {option ? (
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <label className="text-xs font-semibold text-slate-500">
                    Tarif personnalisé
                    <input
                      value={prices[option.id] || ""}
                      onChange={(event) => setPrices((current) => ({ ...current, [option.id]: event.target.value }))}
                      placeholder={formatEuro(official)}
                      className="mt-1 h-10 w-36 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-800"
                    />
                  </label>
                  <ActionButton
                    label="Enregistrer ce tarif"
                    disabled={saving}
                    tone="plain"
                    onClick={() => onSave({ prices: { [option.id]: priceNumber(option.id) ?? null } })}
                  />
                </div>
              ) : null}
            </div>
          );
        })}
        <p className="rounded-xl border border-dashed border-slate-300 px-3 py-2 text-xs font-semibold text-slate-500">
          Fidélisation intelligente · Prochainement. Aucun tarif, aucune souscription, aucun pack.
        </p>
      </div>
      <div className="mt-4 grid gap-2 border-t border-slate-200 pt-4">
        <p className="text-xs font-medium text-slate-400">Échéance et impayé</p>
        <p className="text-xs font-semibold leading-5 text-slate-500">
          Sans choix, une échéance dépassée prévient seulement et un impayé laisse les droits en place. Aucun plafond existant n&apos;est modifié.
        </p>
        <label className="text-sm font-medium text-slate-500">
          Abonnement expiré
          <select
            value={expired}
            onChange={(event) => setExpired(event.target.value)}
            className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 font-semibold text-slate-950"
          >
            <option value="alert">Prévenir, et laisser l&apos;accès</option>
            <option value="keep">Conserver l&apos;accès, sans alerte supplémentaire</option>
            <option value="close_new">Fermer les nouvelles conversations</option>
          </select>
        </label>
        <label className="text-sm font-medium text-slate-500">
          Impayé
          <select
            value={unpaid}
            onChange={(event) => setUnpaid(event.target.value)}
            className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 font-semibold text-slate-950"
          >
            <option value="keep">Conserver les droits</option>
            <option value="alert">Prévenir, et laisser l&apos;accès</option>
            <option value="close_new">Fermer les nouvelles conversations</option>
          </select>
        </label>
        <button
          type="button"
          disabled={saving}
          onClick={() => onSave({ billingPolicy: { expired, unpaid } })}
          className="inline-flex h-11 items-center rounded-xl bg-white px-4 text-sm font-semibold text-slate-800 ring-1 ring-slate-200 disabled:opacity-60"
        >
          {saving ? "Enregistrement..." : "Enregistrer cette conduite"}
        </button>
      </div>
    </div>
  );
}
