"use client";

import { FormEvent, useEffect, useState } from "react";

import { ModuleGate } from "@/components/dashboard/module-gate";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { getActiveCenterContext } from "@/lib/center-access";
import {
  loadHairCatalog,
  saveHairService,
  type HairService,
} from "@/lib/hair-catalog";

function CatalogueCoiffureContent() {
  const [services, setServices] = useState<HairService[]>([]);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("Coupe");
  const [durationMinutes, setDurationMinutes] = useState("45");
  const [priceEuros, setPriceEuros] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function refresh() {
    const rows = await loadHairCatalog();
    setServices(rows);
  }

  useEffect(() => {
    void refresh().catch((err: unknown) => {
      setError(err instanceof Error ? err.message : "Catalogue indisponible.");
    });
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const context = await getActiveCenterContext();
      const euros = priceEuros.trim() === "" ? null : Number(priceEuros.replace(",", "."));
      await saveHairService({
        centerId: context.centerId,
        name,
        category,
        durationMinutes: Number(durationMinutes) || 0,
        priceCents: euros == null || Number.isNaN(euros) ? null : Math.round(euros * 100),
        depositCents: null,
        seyaMode: "salon",
        isActive: true,
      });
      setName("");
      setPriceEuros("");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Enregistrement impossible.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 lg:p-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Catalogue coiffure</h1>
        <p className="mt-1 text-sm text-slate-600">
          Prestations du salon, séparées du catalogue esthétique.
        </p>
      </div>

      <Card>
        <CardContent className="p-4">
          <form className="grid gap-3 md:grid-cols-2" onSubmit={(event) => void onSubmit(event)}>
            <label className="text-sm">
              Nom
              <input
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </label>
            <label className="text-sm">
              Catégorie
              <input
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2"
                value={category}
                onChange={(event) => setCategory(event.target.value)}
              />
            </label>
            <label className="text-sm">
              Durée (minutes)
              <input
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2"
                type="number"
                min={0}
                value={durationMinutes}
                onChange={(event) => setDurationMinutes(event.target.value)}
              />
            </label>
            <label className="text-sm">
              Tarif (€)
              <input
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2"
                value={priceEuros}
                onChange={(event) => setPriceEuros(event.target.value)}
              />
            </label>
            <div className="md:col-span-2">
              <Button type="submit" disabled={saving}>
                {saving ? "Enregistrement…" : "Ajouter la prestation"}
              </Button>
            </div>
          </form>
          {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
        </CardContent>
      </Card>

      <div className="grid gap-3">
        {services.length === 0 ? (
          <p className="text-sm text-slate-500">Aucune prestation coiffure pour ce salon.</p>
        ) : (
          services.map((service) => (
            <Card key={service.id}>
              <CardContent className="flex items-center justify-between p-4">
                <div>
                  <p className="font-medium text-slate-900">{service.name}</p>
                  <p className="text-sm text-slate-500">
                    {service.category} · {service.durationMinutes} min
                  </p>
                </div>
                <p className="text-sm font-medium text-slate-700">
                  {service.priceCents == null
                    ? "Sur devis"
                    : `${(service.priceCents / 100).toFixed(2)} €`}
                </p>
              </CardContent>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}

export default function CatalogueCoiffurePage() {
  return (
    <ModuleGate module="coiffure">
      <CatalogueCoiffureContent />
    </ModuleGate>
  );
}
