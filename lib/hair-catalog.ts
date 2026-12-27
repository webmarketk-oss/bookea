import { canReadHairCatalog } from "@/lib/activity-profile";
import { loadCenterActivity } from "@/lib/activity-profile-store";
import { getActiveCenterContext } from "@/lib/center-access";
import {
  hairServiceFromRow,
  type HairService,
  type HairServiceRow,
  type HairSeyaMode,
} from "@/lib/hair-catalog-model";
import { createClient } from "@/lib/supabase";

export {
  HAIR_SEYA_MODES,
  hairServiceFromRow,
  type HairService,
  type HairSeyaMode,
} from "@/lib/hair-catalog-model";

const HAIR_SERVICE_COLUMNS =
  "id,center_id,name,category,duration_minutes,price_cents,deposit_cents,seya_mode,is_active";

export async function loadHairCatalog(centerId?: string): Promise<HairService[]> {
  const resolvedCenterId =
    centerId ?? (await getActiveCenterContext()).centerId;
  const activity = await loadCenterActivity(resolvedCenterId);

  if (!canReadHairCatalog(activity)) {
    return [];
  }

  const supabase = createClient();
  const { data, error } = await supabase
    .from("hair_services")
    .select(HAIR_SERVICE_COLUMNS)
    .eq("center_id", resolvedCenterId)
    .order("name", { ascending: true });

  if (error) {
    throw new Error(error.message);
  }

  return ((data ?? []) as HairServiceRow[]).map(hairServiceFromRow);
}

export async function saveHairService(input: {
  centerId: string;
  id?: string;
  name: string;
  category: string;
  durationMinutes: number;
  priceCents: number | null;
  depositCents: number | null;
  seyaMode: HairSeyaMode;
  isActive: boolean;
}): Promise<HairService> {
  const activity = await loadCenterActivity(input.centerId);
  if (!canReadHairCatalog(activity)) {
    throw new Error("Le module coiffure est éteint pour ce centre.");
  }

  const name = input.name.trim();
  if (!name) {
    throw new Error("Le nom de la prestation est obligatoire.");
  }

  const payload = {
    center_id: input.centerId,
    name,
    category: input.category.trim() || "Coiffure",
    duration_minutes: Math.max(0, Math.round(input.durationMinutes) || 0),
    price_cents: input.priceCents,
    deposit_cents: input.depositCents,
    seya_mode: input.seyaMode,
    is_active: input.isActive,
  };

  const supabase = createClient();

  if (input.id) {
    const current = await supabase
      .from("hair_services")
      .select(HAIR_SERVICE_COLUMNS)
      .eq("id", input.id)
      .eq("center_id", input.centerId)
      .maybeSingle();

    if (current.error) {
      throw new Error(current.error.message);
    }

    const existing = current.data as HairServiceRow | null;
    if (
      existing &&
      existing.name === payload.name &&
      existing.category === payload.category &&
      existing.duration_minutes === payload.duration_minutes &&
      existing.price_cents === payload.price_cents &&
      existing.deposit_cents === payload.deposit_cents &&
      existing.seya_mode === payload.seya_mode &&
      existing.is_active === payload.is_active
    ) {
      return hairServiceFromRow(existing);
    }

    const { data, error } = await supabase
      .from("hair_services")
      .update(payload)
      .eq("id", input.id)
      .eq("center_id", input.centerId)
      .select(HAIR_SERVICE_COLUMNS)
      .maybeSingle();

    if (error || !data) {
      throw new Error(error?.message || "Prestation introuvable.");
    }
    return hairServiceFromRow(data as HairServiceRow);
  }

  const { data, error } = await supabase
    .from("hair_services")
    .insert(payload)
    .select(HAIR_SERVICE_COLUMNS)
    .maybeSingle();

  if (error || !data) {
    throw new Error(error?.message || "Impossible d’enregistrer la prestation.");
  }

  return hairServiceFromRow(data as HairServiceRow);
}
