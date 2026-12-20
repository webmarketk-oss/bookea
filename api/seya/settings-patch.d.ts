export function normalizeTreatmentName(value?: string | null): string;
export function mergeTreatmentBriefLists<T extends { name?: string }>(
  remote: T[] | null | undefined,
  incoming: T[] | null | undefined,
  removedNames?: string[],
): T[];
export function applySettingsPatch<T extends Record<string, unknown>>(
  base: T,
  settings: T,
  changedKeys?: string[],
): T;
export function keepFilledSeya<T extends Record<string, unknown>>(
  current?: T | null,
  incoming?: T | null,
): T;
export function displayedSeyaSettings(
  serverReadOk: boolean,
  remote?: Record<string, unknown> | null,
): Record<string, unknown>;
export function recordedMissionChoice(stored?: Record<string, unknown> | null): string;
export function displayedMissionChoice(stored?: Record<string, unknown> | null): string;
export function ensureMissionChangedKey(
  stored: Record<string, unknown> | null | undefined,
  chosenMission: string | null | undefined,
  changedKeys?: string[],
): string[];
