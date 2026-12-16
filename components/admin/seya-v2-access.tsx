"use client";

import { useState } from "react";

import { FORMULAS, OPTIONS, formulaPrice, optionPrice } from "@/api/seya/v2/catalog";
import { MODULES } from "@/api/seya/v2/modules";
import { formatEuro } from "@/lib/bookea-tarifs";

type Access = {
  grants: Record<string, boolean>;
  formula: string | null;
  gifted: Record<string, boolean>;
  prices: Record<string, number>;
};

export function SeyaV2Access({
  access,
  saving,
  onSave,
}: {
  access: Access;
  saving: boolean;
  onSave: (payload: {
    grants?: Record<string, boolean>;
    formula?: string | null;
    gifted?: Record<string, boolean>;
    prices?: Record<string, number>;
  }) => void;
}) {
  const [formula, setFormula] = useState(access.formula || "essential");
  const [prices, setPrices] = useState<Record<string, string>>(() => {
    const next: Record<string, string> = {};
    for (const key of ["performance", "business", ...OPTIONS.map((item) => item.id)]) {
      const value = access.prices[key];
      next[key] = value == null ? "" : String(value);
    }
    return next;
  });

  function priceNumber(key: string) {
    const text = prices[key]?.trim();
    if (!text) return undefined;
    const number = Number(text.replace(",", "."));
    return Number.isFinite(number) ? number : undefined;
  }

  return (
    <div className="mt-5 border-t border-slate-200 pt-4">
      <p className="text-xs font-medium text-slate-400">Seya V2 · autorisations</p>
      <p className="mt-1 text-xs font-semibold leading-5 text-slate-500">
        La formule et les tarifs ne changent pas la facturation en cours. Une option n&apos;est active que si son autorisation est ouverte.
      </p>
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
      <div className="mt-3 grid gap-2">
        {MODULES.filter((item) => !item.comingSoon).map((item) => {
          const option = OPTIONS.find((entry) => entry.id === item.id);
          const official = option ? optionPrice(option.id, {}) : 0;
          return (
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2">
              <div>
                <p className="text-sm font-semibold text-slate-800">{item.label}</p>
                {option ? (
                  <p className="text-xs font-medium text-slate-500">
                    {access.gifted[option.id] ? "Offerte" : formatEuro(optionPrice(option.id, access.prices) || official)}
                    {option.requires ? " · avec le suivi des devis" : ""}
                  </p>
                ) : (
                  <p className="text-xs font-medium text-slate-500">Inclus dans Essential</p>
                )}
              </div>
              <div className="flex items-center gap-2">
                {option ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => onSave({ gifted: { [option.id]: !access.gifted[option.id] } })}
                    className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-slate-600"
                  >
                    {access.gifted[option.id] ? "Retirer l'offre" : "Offrir"}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => onSave({ grants: { [item.id]: !access.grants[item.id] } })}
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${access.grants[item.id] ? "bg-violet-600 text-white" : "bg-white text-slate-600"}`}
                >
                  {access.grants[item.id] ? "Autorisée" : "Fermée"}
                </button>
              </div>
            </div>
          );
        })}
        <p className="rounded-xl border border-dashed border-slate-300 px-3 py-2 text-xs font-semibold text-slate-500">
          Fidélisation intelligente · Prochainement. Aucun tarif, aucune souscription, aucun pack.
        </p>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {["performance", "business", ...OPTIONS.map((item) => item.id)].map((key) => (
          <label key={key} className="text-xs font-semibold text-slate-500">
            Tarif {key === "performance" || key === "business" ? key : OPTIONS.find((item) => item.id === key)?.label}
            <input
              value={prices[key] || ""}
              onChange={(event) => setPrices((current) => ({ ...current, [key]: event.target.value }))}
              placeholder="Tarif officiel"
              className="mt-1 h-10 w-full rounded-xl border border-slate-200 px-3 text-sm font-semibold text-slate-800"
            />
          </label>
        ))}
      </div>
      <button
        type="button"
        disabled={saving}
        onClick={() => {
          const nextPrices: Record<string, number> = {};
          for (const key of Object.keys(prices)) {
            const number = priceNumber(key);
            if (number != null) nextPrices[key] = number;
          }
          onSave({ formula, prices: nextPrices });
        }}
        className="mt-3 inline-flex h-11 items-center rounded-xl bg-slate-950 px-4 text-sm font-semibold text-white disabled:opacity-60"
      >
        {saving ? "Enregistrement..." : "Enregistrer la formule et les tarifs"}
      </button>
    </div>
  );
}
