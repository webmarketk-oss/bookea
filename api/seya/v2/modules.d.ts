export type SeyaFormulaId = "essential" | "performance" | "business" | "custom";

export type SeyaModuleAccess = {
  grants: Record<string, boolean>;
  origins: Record<string, "formula" | "gift" | "manual" | "suspended" | "included" | "closed" | "unavailable">;
  manual: Record<string, boolean>;
  planId: string | null;
  formula: SeyaFormulaId | null;
  gifted: Record<string, boolean>;
  suspended?: Record<string, boolean>;
  prices: Record<string, number>;
  addons: string[];
  subscription: {
    formula: SeyaFormulaId | null;
    status: "active" | "cancelled" | null;
    paidAt: string | null;
    renewsAt: string | null;
    lastEvent: {
      type: string;
      at: string;
      formula: SeyaFormulaId | null;
    } | null;
  };
};

export function normalizeModules(raw?: unknown): SeyaModuleAccess;

export function moduleAllowed(
  seya: { modules?: unknown } | null | undefined,
  id: string,
): boolean;

export const MODULES: Array<{
  id: string;
  label: string;
  legacy: boolean;
  comingSoon: boolean;
  requires?: string;
}>;
