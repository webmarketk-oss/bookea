"use client";

import { useEffect, useState } from "react";

import type { SeyaAutomationServices } from "@/lib/seya-settings";
import { createClient } from "@/lib/supabase";

type CenterService = { id: string; name: string };

const COLUMNS: Array<{ key: keyof SeyaAutomationServices; label: string }> = [
  { key: "confirmation", label: "Confirmation WhatsApp" },
  { key: "recoveryCancel", label: "Récupération des annulations" },
  { key: "recoveryNoShow", label: "Récupération des No show" },
];

export function EligibleServices({
  centerId,
  value,
  onChange,
  onSave,
}: {
  centerId: string;
  value: SeyaAutomationServices;
  onChange: (next: SeyaAutomationServices) => void;
  onSave: () => void;
}) {
  const [services, setServices] = useState<CenterService[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!centerId) {
      setServices([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void createClient()
      .from("services")
      .select("id,name")
      .eq("center_id", centerId)
      .order("name", { ascending: true })
      .then(({ data, error }) => {
        if (cancelled) {
          return;
        }
        setLoading(false);
        if (error || !Array.isArray(data)) {
          setServices([]);
          return;
        }
        setServices(
          data
            .map((row) => ({
              id: String(row.id || "").trim(),
              name: String(row.name || "").trim(),
            }))
            .filter((row) => row.id && row.name),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [centerId]);

  function selected(key: keyof SeyaAutomationServices) {
    return Array.isArray(value?.[key]) ? value[key] : [];
  }

  function toggle(key: keyof SeyaAutomationServices, serviceId: string) {
    const current = selected(key);
    const nextIds = current.includes(serviceId)
      ? current.filter((id) => id !== serviceId)
      : [...current, serviceId];
    onChange({ ...value, [key]: nextIds });
    window.setTimeout(onSave, 0);
  }

  return (
    <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-4">
      <h3 className="text-base font-semibold">Prestations éligibles aux automatisations Seya</h3>
      <p className="mt-2 max-w-3xl text-sm font-medium leading-6 text-slate-500">
        Cochez les prestations déjà enregistrées dans Bookéa. Chaque case est indépendante.
        Sans coche, la confirmation WhatsApp, la récupération des annulations et la récupération
        des No show ne partent pas, quelle que soit l&apos;origine du rendez-vous. Le nom du soin
        ne suffit pas : seule la prestation cochée est autorisée. Les séances de soins, de cure
        et d&apos;entretien restent sur l&apos;automatisation SMS tant qu&apos;elles ne sont pas cochées.
        Une prestation cochée pour la confirmation n&apos;envoie plus le SMS automatique de rappel.
      </p>
      {loading ? (
        <p className="mt-4 text-sm font-medium text-slate-400">Chargement des prestations…</p>
      ) : services.length === 0 ? (
        <p className="mt-4 text-sm font-medium text-slate-500">
          Aucune prestation enregistrée pour ce centre. Ajoutez-les dans Bookéa, puis revenez les cocher ici.
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[640px] border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="border-b border-slate-200 px-3 py-2 text-left font-semibold text-slate-500">
                  Prestation
                </th>
                {COLUMNS.map((column) => (
                  <th
                    key={column.key}
                    className="border-b border-slate-200 px-3 py-2 text-left font-semibold text-slate-500"
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {services.map((service) => (
                <tr key={service.id}>
                  <td className="border-b border-slate-100 px-3 py-3 font-semibold text-slate-800">
                    {service.name}
                  </td>
                  {COLUMNS.map((column) => {
                    const checked = selected(column.key).includes(service.id);
                    return (
                      <td key={column.key} className="border-b border-slate-100 px-3 py-3">
                        <label className="inline-flex items-center gap-2 font-medium text-slate-600">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggle(column.key, service.id)}
                          />
                          {checked ? "Autorisée" : "Non autorisée"}
                        </label>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
