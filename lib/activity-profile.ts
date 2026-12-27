export const ACTIVITY_PROFILES = ["esthetique", "coiffure", "mixte"] as const;

export type ActivityProfile = (typeof ACTIVITY_PROFILES)[number];

export type CenterActivity = {
  centerId: string;
  activityProfile: ActivityProfile;
  aestheticModuleEnabled: boolean;
  hairModuleEnabled: boolean;
};

export const DEFAULT_CENTER_ACTIVITY: Omit<CenterActivity, "centerId"> = {
  activityProfile: "esthetique",
  aestheticModuleEnabled: true,
  hairModuleEnabled: false,
};

export function isActivityProfile(value: unknown): value is ActivityProfile {
  return (
    typeof value === "string" &&
    (ACTIVITY_PROFILES as readonly string[]).includes(value)
  );
}

export function defaultModulesForProfile(profile: ActivityProfile) {
  if (profile === "coiffure") {
    return { aestheticModuleEnabled: false, hairModuleEnabled: true };
  }
  if (profile === "mixte") {
    return { aestheticModuleEnabled: true, hairModuleEnabled: true };
  }
  return { aestheticModuleEnabled: true, hairModuleEnabled: false };
}

export function normalizeCenterActivity(
  centerId: string,
  row?: {
    activity_profile?: unknown;
    aesthetic_module_enabled?: unknown;
    hair_module_enabled?: unknown;
  } | null,
): CenterActivity {
  const activityProfile = isActivityProfile(row?.activity_profile)
    ? row.activity_profile
    : DEFAULT_CENTER_ACTIVITY.activityProfile;

  const aestheticModuleEnabled =
    typeof row?.aesthetic_module_enabled === "boolean"
      ? row.aesthetic_module_enabled
      : DEFAULT_CENTER_ACTIVITY.aestheticModuleEnabled;

  const hairModuleEnabled =
    typeof row?.hair_module_enabled === "boolean"
      ? row.hair_module_enabled
      : DEFAULT_CENTER_ACTIVITY.hairModuleEnabled;

  return {
    centerId,
    activityProfile,
    aestheticModuleEnabled,
    hairModuleEnabled,
  };
}

export function activityNavVisibility(activity: Omit<CenterActivity, "centerId">) {
  return {
    showAestheticAgenda: activity.aestheticModuleEnabled,
    showAestheticSettings: activity.aestheticModuleEnabled,
    showHairCatalog: activity.hairModuleEnabled,
    showHairSettings: activity.hairModuleEnabled,
    showHairPlanning: activity.hairModuleEnabled,
    mixed: activity.aestheticModuleEnabled && activity.hairModuleEnabled,
  };
}

export function assertIndependentModuleSwitches(input: {
  aestheticModuleEnabled: boolean;
  hairModuleEnabled: boolean;
}) {
  if (!input.aestheticModuleEnabled && !input.hairModuleEnabled) {
    throw new Error("Au moins un module doit rester actif.");
  }
}

export function canReadHairCatalog(activity: Pick<CenterActivity, "hairModuleEnabled">) {
  return activity.hairModuleEnabled === true;
}

export function aestheticCatalogFallbackAllowed(
  activity: Pick<CenterActivity, "hairModuleEnabled" | "aestheticModuleEnabled">,
) {
  return activity.aestheticModuleEnabled === true && activity.hairModuleEnabled === false;
}
