"use client";

import Link from "next/link";

import { useCenterActivity } from "@/hooks/use-center-activity";

export function ModuleGate({
  module,
  children,
}: {
  module: "esthetique" | "coiffure";
  children: React.ReactNode;
}) {
  const { activity, ready } = useCenterActivity();
  const allowed =
    module === "coiffure"
      ? activity.hairModuleEnabled
      : activity.aestheticModuleEnabled;

  if (!ready) {
    return (
      <div className="p-6 text-sm text-slate-500">Chargement du module…</div>
    );
  }

  if (!allowed) {
    return (
      <div className="mx-auto max-w-xl p-6">
        <h1 className="text-xl font-semibold text-slate-900">
          Module indisponible
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Ce module est éteint pour l’établissement actif.
        </p>
        <Link
          href="/dashboard"
          className="mt-4 inline-flex text-sm font-medium text-blue-700"
        >
          Retour au tableau de bord
        </Link>
      </div>
    );
  }

  return <>{children}</>;
}
