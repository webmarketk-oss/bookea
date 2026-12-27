import { Suspense } from "react";
import AgendaBoard from "@/components/agenda/agenda-board";
import { ModuleGate } from "@/components/dashboard/module-gate";

export default function AgendaPage() {
  return (
    <ModuleGate module="esthetique">
      <Suspense fallback={null}>
        <AgendaBoard />
      </Suspense>
    </ModuleGate>
  );
}
