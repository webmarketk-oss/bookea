import { withSettingsBaseline } from "@/api/seya/guard-center-update";
import { getActiveCenterContext } from "@/lib/center-access";
import { createClient } from "@/lib/supabase";

export type CenterDayHours = {
  weekday: number;
  label: string;
  startTime: string;
  endTime: string;
  closed: boolean;
};

const weekDays = [
  { label: "Lun", value: 1 },
  { label: "Mar", value: 2 },
  { label: "Mer", value: 3 },
  { label: "Jeu", value: 4 },
  { label: "Ven", value: 5 },
  { label: "Sam", value: 6 },
  { label: "Dim", value: 0 },
];

export const defaultCenterDayHours: CenterDayHours[] = weekDays.map((day) => ({
  weekday: day.value,
  label: day.label,
  startTime: "08:00",
  endTime: "19:00",
  closed: false,
}));

function asRecord(value: unknown) {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

export function normalizeCenterDayHours(value: unknown): CenterDayHours[] {
  const list = Array.isArray(value) ? value : [];

  return defaultCenterDayHours.map((fallback) => {
    const found = list.find(
      (item) =>
        item &&
        typeof item === "object" &&
        Number((item as { weekday?: unknown; day?: unknown }).weekday ??
          (item as { day?: unknown }).day) === fallback.weekday,
    ) as
      | {
          startTime?: string;
          start?: string;
          endTime?: string;
          end?: string;
          closed?: boolean;
        }
      | undefined;

    if (!found) {
      return fallback;
    }

    return {
      weekday: fallback.weekday,
      label: fallback.label,
      startTime: String(found.startTime || found.start || fallback.startTime).slice(
        0,
        5,
      ),
      endTime: String(found.endTime || found.end || fallback.endTime).slice(0, 5),
      closed: Boolean(found.closed),
    };
  });
}

export function explicitCenterHours(settings: unknown): CenterDayHours[] | null {
  const record = asRecord(settings);
  const agenda = asRecord(record.agenda);
  const raw = agenda.hours ?? record.hours ?? record.agendaHours;
  if (!Array.isArray(raw) || raw.length === 0) {
    return null;
  }
  return normalizeCenterDayHours(raw);
}

export function nextPublicSlots(
  hours: CenterDayHours[],
  now = new Date(),
  count = 3,
) {
  const labels = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"];
  const slots: string[] = [];
  for (let offset = 0; offset < 14 && slots.length < count; offset += 1) {
    const date = new Date(now);
    date.setDate(date.getDate() + offset);
    const day = hours.find(
      (item) => item.weekday === date.getDay() && !item.closed && item.startTime,
    );
    if (!day) {
      continue;
    }
    const [hour = 0, minute = 0] = day.startTime.split(":").map(Number);
    if (
      offset === 0 &&
      now.getHours() * 60 + now.getMinutes() >= hour * 60 + minute
    ) {
      continue;
    }
    const prefix = offset === 0 ? "Auj" : offset === 1 ? "Dem" : labels[date.getDay()];
    slots.push(`${prefix} ${day.startTime}`);
  }
  return slots;
}

export function readCenterHoursFromSettings(settings: unknown) {
  const record = asRecord(settings);
  const agenda = asRecord(record.agenda);

  return normalizeCenterDayHours(
    agenda.hours ?? record.hours ?? record.agendaHours,
  );
}

export async function loadCenterHours() {
  const context = await getActiveCenterContext();
  const supabase = createClient();
  const { data, error } = await supabase
    .from("centers")
    .select("settings")
    .eq("id", context.centerId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return readCenterHoursFromSettings(data?.settings);
}

const rememberedAgendaHours = new Map<string, CenterDayHours[]>();

export function rememberAgendaHours(centerId: string, hours: CenterDayHours[]) {
  if (!centerId) {
    return;
  }
  rememberedAgendaHours.set(centerId, normalizeCenterDayHours(hours));
}

export function settingsWithRememberedHours(
  centerId: string,
  settings: Record<string, unknown>,
) {
  const hours = rememberedAgendaHours.get(centerId);
  if (!hours) {
    return settings;
  }

  const agenda = asRecord(settings.agenda);
  return {
    ...settings,
    agenda: {
      ...agenda,
      hours,
    },
  };
}

export async function saveCenterHours(hours: CenterDayHours[]) {
  const context = await getActiveCenterContext();
  const nextHours = normalizeCenterDayHours(hours);
  const supabase = createClient();
  const { data, error } = await supabase
    .from("centers")
    .select("settings")
    .eq("id", context.centerId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  if (!data) {
    throw new Error("Centre introuvable : les horaires n'ont pas été enregistrés.");
  }

  const currentSettings = asRecord(data.settings);
  const currentAgenda = asRecord(currentSettings.agenda);
  const { data: updated, error: updateError } = await supabase
    .from("centers")
    .update({
      settings: withSettingsBaseline({
        ...currentSettings,
        agenda: {
          ...currentAgenda,
          hours: nextHours,
        },
      }, currentSettings),
    })
    .eq("id", context.centerId)
    .select("id")
    .maybeSingle();

  if (updateError) {
    throw new Error(updateError.message);
  }

  if (!updated) {
    throw new Error("Les horaires n'ont pas été enregistrés.");
  }

  rememberAgendaHours(context.centerId, nextHours);
  return nextHours;
}
