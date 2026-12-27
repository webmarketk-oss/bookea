export const HAIR_SEYA_MODES = [
  "auto",
  "conditional",
  "salon",
  "disabled",
] as const;

export type HairSeyaMode = (typeof HAIR_SEYA_MODES)[number];

export type HairService = {
  id: string;
  centerId: string;
  name: string;
  category: string;
  durationMinutes: number;
  priceCents: number | null;
  depositCents: number | null;
  seyaMode: HairSeyaMode;
  isActive: boolean;
};

export type HairServiceRow = {
  id: string;
  center_id: string;
  name: string | null;
  category: string | null;
  duration_minutes: number | null;
  price_cents: number | null;
  deposit_cents: number | null;
  seya_mode: string | null;
  is_active: boolean | null;
};

function isHairSeyaMode(value: unknown): value is HairSeyaMode {
  return (
    typeof value === "string" &&
    (HAIR_SEYA_MODES as readonly string[]).includes(value)
  );
}

export function hairServiceFromRow(row: HairServiceRow): HairService {
  return {
    id: row.id,
    centerId: row.center_id,
    name: row.name?.trim() || "Prestation coiffure",
    category: row.category?.trim() || "Coiffure",
    durationMinutes: Number(row.duration_minutes) || 0,
    priceCents:
      typeof row.price_cents === "number" ? row.price_cents : null,
    depositCents:
      typeof row.deposit_cents === "number" ? row.deposit_cents : null,
    seyaMode: isHairSeyaMode(row.seya_mode) ? row.seya_mode : "salon",
    isActive: row.is_active !== false,
  };
}
