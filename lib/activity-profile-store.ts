import { getActiveCenterContext } from "@/lib/center-access";
import {
  DEFAULT_CENTER_ACTIVITY,
  assertIndependentModuleSwitches,
  defaultModulesForProfile,
  isActivityProfile,
  normalizeCenterActivity,
  type ActivityProfile,
  type CenterActivity,
} from "@/lib/activity-profile";
import { createClient } from "@/lib/supabase";

const ACTIVITY_COLUMNS =
  "id,activity_profile,aesthetic_module_enabled,hair_module_enabled";

type ActivityRow = {
  id?: string | null;
  activity_profile?: unknown;
  aesthetic_module_enabled?: unknown;
  hair_module_enabled?: unknown;
};

function missingActivityColumns(message: string) {
  return /activity_profile|aesthetic_module_enabled|hair_module_enabled/i.test(
    message,
  );
}

export async function loadCenterActivity(
  centerId?: string,
): Promise<CenterActivity> {
  const resolvedCenterId =
    centerId ?? (await getActiveCenterContext()).centerId;
  const fallback = {
    centerId: resolvedCenterId,
    ...DEFAULT_CENTER_ACTIVITY,
  };

  try {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("centers")
      .select(ACTIVITY_COLUMNS)
      .eq("id", resolvedCenterId)
      .maybeSingle();

    if (error) {
      if (missingActivityColumns(error.message)) {
        return fallback;
      }
      throw new Error(error.message);
    }

    return normalizeCenterActivity(resolvedCenterId, data as ActivityRow | null);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (missingActivityColumns(message)) {
      return fallback;
    }
    return fallback;
  }
}

export async function saveCenterActivity(input: {
  centerId: string;
  activityProfile: ActivityProfile;
  aestheticModuleEnabled: boolean;
  hairModuleEnabled: boolean;
}): Promise<CenterActivity> {
  if (!isActivityProfile(input.activityProfile)) {
    throw new Error("Type d’activité invalide.");
  }
  assertIndependentModuleSwitches(input);

  const current = await loadCenterActivity(input.centerId);
  if (
    current.activityProfile === input.activityProfile &&
    current.aestheticModuleEnabled === input.aestheticModuleEnabled &&
    current.hairModuleEnabled === input.hairModuleEnabled
  ) {
    return current;
  }

  const supabase = createClient();
  const { data, error } = await supabase
    .from("centers")
    .update({
      activity_profile: input.activityProfile,
      aesthetic_module_enabled: input.aestheticModuleEnabled,
      hair_module_enabled: input.hairModuleEnabled,
    })
    .eq("id", input.centerId)
    .select(ACTIVITY_COLUMNS)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return normalizeCenterActivity(input.centerId, data as ActivityRow | null);
}

export async function applyActivityProfileDefaults(
  centerId: string,
  activityProfile: ActivityProfile,
) {
  const modules = defaultModulesForProfile(activityProfile);
  return saveCenterActivity({
    centerId,
    activityProfile,
    ...modules,
  });
}
