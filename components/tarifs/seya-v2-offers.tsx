import { FORMULAS, LOYALTY, OPTIONS, packSavings } from "@/api/seya/v2/catalog";
import { formatEuro } from "@/lib/bookea-tarifs";

import { FeatureTicks } from "./feature-ticks";
import { PriceCard } from "./price-card";

export function SeyaV2Offers() {
  const paidFormulas = FORMULAS.filter((item) => item.extra > 0);

  return (
    <div className="space-y-5">
      <div className="grid gap-4 lg:grid-cols-2">
        {paidFormulas.map((formula) => {
          const savings = packSavings(formula.id);
          return (
            <PriceCard
              key={formula.id}
              title={formula.label}
              price={`+ ${formatEuro(formula.extra)}`}
              period="/ mois"
              detail={formula.description}
              highlight={formula.id === "business"}
            >
              <FeatureTicks items={formula.points} />
              <p className="mt-4 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">
                {formatEuro(savings.saved)} d&apos;économie par mois face aux options séparées ({formatEuro(savings.alone)}).
              </p>
              <p className="mt-3 text-xs font-medium leading-5 text-slate-500">
                S&apos;ajoute au tarif Essential. La souscription n&apos;est pas encore envoyée à la facturation en cours.
              </p>
            </PriceCard>
          );
        })}
      </div>

      <div>
        <h3 className="text-lg font-semibold">Options individuelles</h3>
        <p className="mt-1 max-w-3xl text-sm font-medium text-slate-500">
          Le même service, à l&apos;unité. Un pack reste plus avantageux.
        </p>
        <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {OPTIONS.map((option) => (
            <PriceCard
              key={option.id}
              title={option.label}
              price={formatEuro(option.price)}
              period="/ mois"
              detail={option.description}
            >
              {option.requires ? (
                <p className="mt-4 text-xs font-semibold text-violet-700">
                  Nécessite le suivi des devis.
                </p>
              ) : null}
            </PriceCard>
          ))}
        </div>
      </div>

      <article className="rounded-2xl border border-dashed border-slate-300 bg-white p-5 shadow-sm">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
          Prochainement
        </p>
        <h3 className="mt-2 text-lg font-semibold">{LOYALTY.label}</h3>
        <p className="mt-2 max-w-3xl text-sm font-medium leading-6 text-slate-600">
          {LOYALTY.description} Elle n&apos;est incluse dans aucun pack.
        </p>
      </article>
    </div>
  );
}
