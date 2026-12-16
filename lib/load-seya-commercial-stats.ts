import { createClient } from "@/lib/supabase";
import {
  commercialComparisonFrom,
  commercialMonthPeriod,
  emptyCommercialMetrics,
  type SeyaCommercialComparison,
} from "@/lib/seya-commercial-stats";

export async function loadSeyaCommercialStats(
  centerId: string,
  now = new Date(),
  timeZone = "Europe/Paris",
): Promise<SeyaCommercialComparison> {
  const period = commercialMonthPeriod(now);
  const empty = {
    ready: false,
    currentLabel: period.currentLabel,
    previousLabel: period.previousLabel,
    current: emptyCommercialMetrics(),
    previous: emptyCommercialMetrics(),
  };
  if (!centerId) {
    return empty;
  }
  try {
    const supabase = createClient();
    const { data, error } = await supabase.rpc("bookea_seya_commercial_stats", {
      p_center_id: centerId,
      p_now: now.toISOString(),
      p_timezone: timeZone || "Europe/Paris",
    });
    if (error || data == null) {
      return empty;
    }
    return commercialComparisonFrom(data, now);
  } catch {
    return empty;
  }
}
