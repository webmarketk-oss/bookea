"use client";

import Link from "next/link";
import { Clock3 } from "lucide-react";
import type { MarketplacePage } from "@/lib/marketplace-catalog";

function money(value: number) {
  return `${value} €`;
}

function photoFor(src: string, fallback: string) {
  return src || fallback;
}

export function CategoryBoard({
  page,
  offersOnly = false,
  onOffer,
  onService,
  onSlot,
}: {
  page: MarketplacePage;
  offersOnly?: boolean;
  onOffer: (service: string, center: string) => void;
  onService: (service: string, center: string) => void;
  onSlot: (slot: string, service: string, center: string) => void;
}) {
  const category = page.category;
  if (!category) {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 py-10">
        <p className="text-sm text-slate-500">Cette catégorie n’existe pas.</p>
      </div>
    );
  }
  const preview = offersOnly ? page.offers : page.offers.slice(0, 8);
  const fallback = category.photo;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-8 px-4 py-6 sm:px-6 lg:px-8">
      <section className="grid overflow-hidden rounded-[22px] bg-[#e7e5fb] sm:grid-cols-[1.2fr_0.8fr]">
        <div className="px-5 py-5 sm:px-7">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#5410d6]">
            {page.city || "Près de chez vous"}
          </p>
          <h1 className="mt-2 font-heading text-3xl font-extrabold tracking-tight text-[#17133a]">
            {category.title}
          </h1>
          <p className="mt-2 max-w-md text-sm text-[#3a3568]">
            Prestations, promotions et créneaux {category.title.toLowerCase()}
            {page.city ? ` à ${page.city}` : ""}.
          </p>
        </div>
        <img src={category.photo} alt="" className="h-40 w-full object-cover sm:h-full" />
      </section>

      <section id="offres">
        <div className="flex items-end justify-between gap-3">
          <h2 className="font-heading text-xl font-extrabold tracking-tight text-[#1a1440] sm:text-2xl">
            Les offres du moment <span aria-hidden>🔥</span>
          </h2>
          {page.offers.length > 0 && !offersOnly ? (
            <Link
              href={page.seeAllHref}
              className="shrink-0 text-sm font-semibold text-[#5410d6]"
            >
              Voir toutes les offres
            </Link>
          ) : null}
        </div>
        {preview.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">Aucune offre en cours</p>
        ) : (
          <div className="mt-4 flex gap-3 overflow-x-auto pb-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {preview.map((offer) => (
              <button
                key={offer.id}
                type="button"
                onClick={() => onOffer(offer.service, offer.center)}
                className="w-[210px] shrink-0 overflow-hidden rounded-[22px] border border-slate-100 bg-white text-left shadow-sm"
              >
                <div className="relative h-32">
                  <img
                    src={photoFor(offer.photo, fallback)}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                  {offer.badge ? (
                    <span className="absolute left-2 top-2 rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-[#5410d6] shadow-sm">
                      {offer.badge}
                    </span>
                  ) : null}
                </div>
                <div className="px-3 py-3">
                  <p className="font-heading text-sm font-bold text-[#17133a]">{offer.title}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    {offer.center} · {offer.city}
                  </p>
                  <p className="mt-2 flex items-baseline gap-2">
                    <span className="font-heading text-xl font-extrabold text-[#5410d6]">
                      {money(offer.price)}
                    </span>
                    {offer.oldPrice > offer.price ? (
                      <span className="text-xs text-[#b7b4c9] line-through">
                        {money(offer.oldPrice)}
                      </span>
                    ) : null}
                  </p>
                  <span className="mt-3 inline-flex rounded-full bg-[#f1ecff] px-2.5 py-1 text-[11px] font-semibold text-[#5410d6]">
                    Voir les créneaux
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {offersOnly ? null : (
        <>
          <section>
            <h2 className="flex items-center gap-2 font-heading text-xl font-extrabold tracking-tight text-[#1a1440] sm:text-2xl">
              Derniers créneaux disponibles <span aria-hidden>⏱️</span>
            </h2>
            {page.slots.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">Aucun créneau à afficher.</p>
            ) : (
              <div className="mt-4 flex gap-3 overflow-x-auto pb-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {page.slots.map((slot) => (
                  <button
                    key={slot.id}
                    type="button"
                    onClick={() => onSlot(slot.label, slot.service, slot.center)}
                    className="flex w-[220px] shrink-0 items-center gap-3 rounded-2xl border border-slate-100 bg-white px-4 py-3 text-left shadow-sm"
                  >
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#f4f1ff] text-[#5410d6]">
                      <Clock3 className="h-4 w-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-bold text-[#1a1440]">
                        {slot.label}
                      </span>
                      <span className="block truncate text-xs text-slate-500">
                        {slot.service} · {slot.city}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {page.popular.length > 0 ? (
            <section>
              <h2 className="font-heading text-xl font-extrabold tracking-tight text-[#1a1440] sm:text-2xl">
                Les prestations les plus réservées
              </h2>
              <ServiceRow
                items={page.popular}
                fallback={fallback}
                onService={onService}
              />
            </section>
          ) : null}

          <section>
            <h2 className="font-heading text-xl font-extrabold tracking-tight text-[#1a1440] sm:text-2xl">
              Toutes les prestations
            </h2>
            {page.services.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">
                Aucune prestation publiée dans cette catégorie.
              </p>
            ) : (
              <ServiceRow
                items={page.services}
                fallback={fallback}
                onService={onService}
              />
            )}
          </section>
        </>
      )}
    </div>
  );
}

function ServiceRow({
  items,
  fallback,
  onService,
}: {
  items: MarketplacePage["services"];
  fallback: string;
  onService: (service: string, center: string) => void;
}) {
  return (
    <div className="mt-4 flex gap-3 overflow-x-auto pb-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {items.map((service) => (
        <button
          key={service.id}
          type="button"
          onClick={() => onService(service.name, service.center)}
          className="w-[210px] shrink-0 overflow-hidden rounded-[22px] border border-slate-100 bg-white text-left shadow-sm"
        >
          <img
            src={photoFor(service.photo, fallback)}
            alt=""
            className="h-28 w-full object-cover"
          />
          <div className="px-3 py-3">
            <p className="font-heading text-sm font-bold text-[#17133a]">{service.name}</p>
            <p className="mt-1 text-xs text-slate-500">
              {service.center} · {service.city}
            </p>
            <p className="mt-2 font-heading text-xl font-extrabold text-[#5410d6]">
              {money(service.price)}
            </p>
            <span className="mt-3 inline-flex rounded-full bg-[#f1ecff] px-2.5 py-1 text-[11px] font-semibold text-[#5410d6]">
              Voir les créneaux
            </span>
          </div>
        </button>
      ))}
    </div>
  );
}
