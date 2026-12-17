import { createClient } from "@/lib/supabase";

type SupabaseClient = ReturnType<typeof createClient>;

// L'échéance est posée au moment du changement. Un échec réseau ne bloque pas l'enregistrement.
export async function requestSeyaAutomation(
  supabase: SupabaseClient,
  payload: { centerId?: string; leadId?: string | null; appointmentId?: string | null },
) {
  const centerId = String(payload.centerId || "").trim();
  const leadId = String(payload.leadId || "").trim();
  const appointmentId = String(payload.appointmentId || "").trim();
  if (!centerId || (!leadId && !appointmentId)) {
    return;
  }
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) {
      return;
    }
    await fetch("/api/seya/automation-event", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ centerId, leadId, appointmentId }),
    });
  } catch {
    // La file reprendra au prochain enregistrement du même rendez-vous.
  }
}
