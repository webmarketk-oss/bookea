type LooseMessage = {
  id?: string;
  author?: "seya" | "lead" | "centre";
  text?: unknown;
  at?: string;
  [key: string]: unknown;
};

type LooseSlot = {
  date?: string;
  time?: string;
  label?: string;
  [key: string]: unknown;
};

type LooseConversation = {
  id?: string;
  leadId?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  treatment?: string;
  status?: string;
  qualification?: Record<string, unknown>;
  proposedSlots?: unknown;
  bookedSlot?: unknown;
  messages?: unknown;
  messageCount?: number;
  updatedAt?: string;
  sendError?: unknown;
  healthTask?: Record<string, unknown>;
  [key: string]: unknown;
};

function asText(value: unknown) {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function asMessages(value: unknown): LooseMessage[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item, index) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const row = item as LooseMessage;
    return [
      {
        ...row,
        id: asText(row.id) || `msg-${index}`,
        author: row.author || "seya",
        text: asText(row.text),
        at: asText(row.at),
      },
    ];
  });
}

function asSlots(value: unknown): LooseSlot[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is LooseSlot => Boolean(item && typeof item === "object"));
}

function asQualification(value: unknown) {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    need: asText(row.need),
    zone: asText(row.zone),
    delay: asText(row.delay),
    availability: asText(row.availability),
    distance: row.distance == null ? undefined : asText(row.distance),
    tried: row.tried == null ? undefined : asText(row.tried),
  };
}

export function normalizeSeyaConversation(raw: LooseConversation | null | undefined) {
  const source = raw && typeof raw === "object" ? raw : {};
  const messages = asMessages(source.messages);
  const bookedSlot =
    source.bookedSlot && typeof source.bookedSlot === "object" ? source.bookedSlot : undefined;
  const healthTask =
    source.healthTask && typeof source.healthTask === "object"
      ? {
          ...source.healthTask,
          title: asText(source.healthTask.title),
          context: asText(source.healthTask.context),
          transferTo: asText(source.healthTask.transferTo),
        }
      : undefined;
  return {
    ...source,
    id: asText(source.id),
    leadId: asText(source.leadId),
    firstName: asText(source.firstName),
    lastName: asText(source.lastName),
    phone: asText(source.phone),
    treatment: asText(source.treatment),
    status: source.status || "En cours",
    qualification: asQualification(source.qualification),
    proposedSlots: asSlots(source.proposedSlots),
    bookedSlot,
    messages,
    messageCount: Math.max(Number(source.messageCount) || 0, messages.length),
    updatedAt: asText(source.updatedAt),
    sendError: source.sendError == null || source.sendError === "" ? null : asText(source.sendError),
    healthTask,
  };
}

export function normalizeSeyaConversations(list: unknown) {
  if (!Array.isArray(list)) {
    return [];
  }
  return list.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const conversation = normalizeSeyaConversation(item as LooseConversation);
    return conversation.id ? [conversation] : [];
  });
}

export function pickLoadedConversation(
  threads: unknown,
  conversation: { id?: string; leadId?: string; phone?: string },
) {
  const list = normalizeSeyaConversations(threads);
  const byId = list.find((item) => item.id === conversation.id);
  if (byId) {
    return byId;
  }
  if (conversation.leadId) {
    const byLead = list.filter((item) => item.leadId === conversation.leadId);
    if (byLead.length === 1) {
      return byLead[0];
    }
  }
  const digits = String(conversation.phone || "").replace(/\D/g, "").slice(-9);
  if (digits.length === 9) {
    const byPhone = list.filter((item) => String(item.phone || "").replace(/\D/g, "").slice(-9) === digits);
    if (byPhone.length === 1) {
      return byPhone[0];
    }
  }
  return null;
}
