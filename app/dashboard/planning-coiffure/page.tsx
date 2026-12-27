"use client";

import { ModuleGate } from "@/components/dashboard/module-gate";
import { Card, CardContent } from "@/components/ui/card";

export default function PlanningCoiffurePage() {
  return (
    <ModuleGate module="coiffure">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 lg:p-6">
        <h1 className="text-2xl font-semibold text-slate-900">Planning coiffure</h1>
        <Card>
          <CardContent className="p-4 text-sm text-slate-600">
            Le planning multiphase sera branché en phase 2. L’agenda esthétique
            reste inchangé.
          </CardContent>
        </Card>
      </div>
    </ModuleGate>
  );
}
