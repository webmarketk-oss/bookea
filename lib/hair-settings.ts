import { canReadHairCatalog } from "@/lib/activity-profile";
import { loadCenterActivity } from "@/lib/activity-profile-store";
import { getActiveCenterContext } from "@/lib/center-access";
import { createClient } from "@/lib/supabase";

export type HairSettings = {
  centerId: string;
  allowPoseOverlap: boolean;
  notes: string;
};

const DEFAULT_HAIR_SETTINGS: Omit<HairSettings, "centerId"> = {
  allowPoseOverlap: false,
  notes: "",
};

export async function loadHairSettings(centerId?: string): Promise<HairSettings> {
  const resolvedCenterId =
    centerId ?? (await getActiveCenterContext()).centerId;
  const activity = await loadCenterActivity(resolvedCenterId);
  const fallback = { centerId: resolvedCenterId, ...DEFAULT_HAIR_SETTINGS };

  if (!canReadHairCatalog(activity)) {
    return fallback;
  }

  const supabase = createClient();
  const { data, error } = await supabase
    .from("hair_settings")
    .select("center_id,allow_pose_overlap,notes")
    .eq("center_id", resolvedCenterId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  if (!data) {
    return fallback;
  }

  return {
    centerId: resolvedCenterId,
    allowPoseOverlap: data.allow_pose_overlap === true,
    notes: typeof data.notes === "string" ? data.notes : "",
  };
}

export async function saveHairSettings(input: HairSettings): Promise<HairSettings> {
  const activity = await loadCenterActivity(input.centerId);
  if (!canReadHairCatalog(activity)) {
    throw new Error("Le module coiffure est éteint pour ce centre.");
  }

  const current = await loadHairSettings(input.centerId);
  if (
    current.allowPoseOverlap === input.allowPoseOverlap &&
    current.notes === input.notes
  ) {
    return current;
  }

  const supabase = createClient();
  const { data, error } = await supabase
    .from("hair_settings")
    .upsert(
      {
        center_id: input.centerId,
        allow_pose_overlap: input.allowPoseOverlap,
        notes: input.notes,
      },
      { onConflict: "center_id" },
    )
    .select("center_id,allow_pose_overlap,notes")
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return {
    centerId: input.centerId,
    allowPoseOverlap: data?.allow_pose_overlap === true,
    notes: typeof data?.notes === "string" ? data.notes : "",
  };
}
