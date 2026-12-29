import { persistableConversations } from "@/api/seya/conversation-key";
import {
  closeConversationsForBooking,
  syncConversationsCrmStatus,
} from "@/api/seya/booking-close";
import { loadCenterThread, readsFromTable } from "@/api/seya/conversation-source";
import { writeConversationRows } from "@/api/seya/conversation-mirror";
import { patchCenterSeya } from "@/api/seya/settings-write";
import {
  mergeSeyaConversations,
  readLocalSeyaConversations,
  writeLocalSeyaConversations,
} from "@/lib/seya-settings";
import { createClient } from "@/lib/supabase";

type SupabaseClient = ReturnType<typeof createClient>;

type LeadMatch = {
  leadId?: string | null;
  phone?: string | null;
};

type ThreadUpdate = (conversations: unknown[]) => unknown[];

function conversationsChanged(before: unknown[], after: unknown[]) {
  return (
    after.length !== before.length ||
    after.some((item, index) => item !== before[index])
  );
}

function rememberLocalConversations(centerId: string, conversations: unknown[]) {
  if (typeof window === "undefined") {
    return;
  }
  writeLocalSeyaConversations(
    centerId,
    mergeSeyaConversations(
      readLocalSeyaConversations(centerId),
      conversations as Parameters<typeof mergeSeyaConversations>[0],
    ),
    { notify: false },
  );
}

async function writeTableThread(
  supabase: SupabaseClient,
  centerId: string,
  match: LeadMatch,
  update: ThreadUpdate,
) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const loaded = await loadCenterThread(supabase, centerId, {
      leadId: match.leadId,
      phone: match.phone,
    });
    if (loaded.failed) {
      return false;
    }
    if (!loaded.conversation) {
      return true;
    }
    const current = [loaded.conversation];
    const next = update(current);
    if (!conversationsChanged(current, next) || !next[0]) {
      return true;
    }
    const versions = new Map<string, string>();
    if (loaded.key && loaded.updatedAt) {
      versions.set(loaded.key, loaded.updatedAt);
    }
    const wrote = await writeConversationRows(
      supabase,
      centerId,
      versions,
      next,
    );
    if (wrote?.conflict) {
      continue;
    }
    if (!wrote?.ok) {
      throw new Error(wrote?.error?.message || "seya_conversations_write_failed");
    }
    rememberLocalConversations(centerId, next);
    return true;
  }
  throw new Error("seya_conversations_write_conflict");
}

async function updateSeyaThreads(
  supabase: SupabaseClient,
  centerId: string,
  match: LeadMatch,
  update: ThreadUpdate,
) {
  if (await readsFromTable(supabase, centerId)) {
    const wrote = await writeTableThread(supabase, centerId, match, update);
    if (wrote) {
      return;
    }
  }

  let persistable: unknown[] | null = null;
  await patchCenterSeya(supabase, centerId, (seya) => {
    const conversations = Array.isArray(seya.conversations)
      ? seya.conversations
      : [];
    const next = update(conversations);
    if (!conversationsChanged(conversations, next)) {
      persistable = null;
      return seya;
    }
    persistable = persistableConversations(next);
    return {
      ...seya,
      conversations: persistable,
    };
  });

  if (persistable) {
    rememberLocalConversations(centerId, persistable);
  }
}

// Deux synchros d'un même centre ne doivent pas se croiser.
const seyaSyncByCenter = new Map<string, Promise<void>>();

export function enqueueSeyaSync(centerId: string, label: string, work: () => Promise<void>) {
  const previous = seyaSyncByCenter.get(centerId) ?? Promise.resolve();
  const next = previous.then(work);
  const queued = next.catch((error) => {
    console.error(`[seya] ${label} skipped`, error);
  });
  seyaSyncByCenter.set(centerId, queued);
  void queued.finally(() => {
    if (seyaSyncByCenter.get(centerId) === queued) {
      seyaSyncByCenter.delete(centerId);
    }
  });
  return next;
}

export async function closeSeyaThreadsForBookedLead(
  supabase: SupabaseClient,
  centerId: string,
  match: LeadMatch & {
    date?: string;
    start?: string;
    status?: string;
  },
) {
  return enqueueSeyaSync(centerId, "close after CRM booking", () =>
    updateSeyaThreads(supabase, centerId, match, (conversations) =>
      closeConversationsForBooking(
        conversations,
        { leadId: match.leadId, phone: match.phone },
        { date: match.date, start: match.start, status: match.status },
      ),
    ),
  );
}

export async function closeSeyaThreadsForCrmStatus(
  supabase: SupabaseClient,
  centerId: string,
  match: LeadMatch,
  crmStatus: string,
  recallDate?: string | null,
  booking?: { date?: string; start?: string; status?: string } | null,
) {
  return enqueueSeyaSync(centerId, "close after CRM status", () =>
    updateSeyaThreads(supabase, centerId, match, (conversations) => {
      const booked =
        booking || crmStatus === "RDV pris" || crmStatus === "RDV confirmé"
          ? closeConversationsForBooking(
              conversations,
              { leadId: match.leadId, phone: match.phone },
              {
                date: booking?.date,
                start: booking?.start,
                status: booking?.status || crmStatus,
              },
            )
          : conversations;
      return syncConversationsCrmStatus(booked, match, crmStatus, recallDate);
    }),
  );
}
