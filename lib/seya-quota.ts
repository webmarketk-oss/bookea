import { periodConversationCount } from "../api/billing/_renewal.js";

export const SEYA_PACK_LIMITS = [100, 150, 200, 250, 300, 400, 500] as const;

export type SeyaQuota = {
  conversationLimit: number | null;
  packLeads: number | null;
  subscribedAt: string | null;
  renewsAt: string | null;
  updatedAt: string | null;
  explicitUnlimited: boolean;
  explicitBlock: boolean;
  reason: string;
  lastChange: SeyaQuotaChange | null;
};

export type SeyaQuotaChange = {
  at: string;
  author: string;
  reason: string;
  from: number | null;
  to: number | null;
};

export type SeyaAccessEvent = {
  at: string;
  author: string;
  reason: string;
  from: number | null;
  to: number | null;
};

function asRecord(value: unknown) {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

export function conversationLimitFromValue(value: unknown): number | null {
  if (value == null || value === "" || value === "unlimited") {
    return null;
  }

  const limit = Number(value);
  if (!Number.isFinite(limit)) {
    return null;
  }

  return Math.max(0, Math.floor(limit));
}

export function normalizeSeyaQuota(value?: unknown): SeyaQuota {
  const record = asRecord(value);
  return {
    conversationLimit: conversationLimitFromValue(record.conversationLimit),
    packLeads: conversationLimitFromValue(record.packLeads),
    subscribedAt: record.subscribedAt ? String(record.subscribedAt) : null,
    renewsAt: record.renewsAt ? String(record.renewsAt) : null,
    updatedAt: record.updatedAt ? String(record.updatedAt) : null,
    explicitUnlimited: record.explicitUnlimited === true,
    explicitBlock: record.explicitBlock === true,
    reason: String(record.reason || "").trim(),
    lastChange: quotaChangeFrom(record.lastChange),
  };
}

export function quotaChangeRecord(input: {
  from: number | null;
  to: number | null;
  at: string;
  author: string;
  reason: string;
}): SeyaQuotaChange | null {
  if (input.from === input.to) {
    return null;
  }
  return {
    at: input.at,
    author: input.author,
    reason: input.reason,
    from: input.from,
    to: input.to,
  };
}

function quotaChangeFrom(value: unknown): SeyaQuotaChange | null {
  const record = asRecord(value);
  const at = String(record.at || "").trim();
  if (!at) {
    return null;
  }
  return {
    at,
    author: String(record.author || "").trim(),
    reason: String(record.reason || "").trim(),
    from: conversationLimitFromValue(record.from),
    to: conversationLimitFromValue(record.to),
  };
}

export function settingsForNewCenter() {
  return {
    seya: { whatsappAgentEnabled: false },
    seyaQuota: {
      conversationLimit: 0,
      explicitUnlimited: false,
      explicitBlock: false,
      reason: "centre_nouveau",
    },
  };
}

export function describeLoadedSeyaAccess(quota: unknown, seya: unknown) {
  const described = describeSeyaAccess(quota);
  const fiche =
    seya && typeof seya === "object" && !Array.isArray(seya)
      ? (seya as Record<string, unknown>)
      : {};
  const keys = Object.keys(fiche).filter((key) => key !== "conversations");
  if (quota == null && keys.length === 0) {
    return {
      status: "blocked" as const,
      label: "Bloqué",
      reason: "Le quota et la fiche sont absents. Aucun envoi ne part.",
    };
  }
  // Seya coupée explicitement : un quota absent ne doit pas s'afficher Illimité.
  if (
    fiche.whatsappAgentEnabled === false &&
    described.status !== "blocked" &&
    described.status !== "pack" &&
    described.status !== "pending" &&
    asRecord(quota).explicitUnlimited !== true
  ) {
    return {
      status: "blocked" as const,
      label: "Bloqué",
      reason: "Seya est coupée. Un quota absent ne la passe pas en Illimité.",
    };
  }
  return described;
}

/** Valeur du menu admin. Illimité n'est présélectionné que s'il est vraiment enregistré. */
export function quotaMenuValue(input: {
  limit: number | null;
  explicitBlock?: boolean;
  explicitUnlimited?: boolean;
  agentEnabled?: boolean | null;
}) {
  if (input.explicitBlock === true || input.limit === 0) {
    return "0";
  }
  if (input.limit == null && input.explicitUnlimited === true) {
    return "unlimited";
  }
  if (input.limit == null && input.agentEnabled === false) {
    return "0";
  }
  if (input.limit == null) {
    return "unlimited";
  }
  return String(input.limit);
}

export function describeSeyaAccess(value?: unknown) {
  const quota = normalizeSeyaQuota(value);
  if (
    quota.conversationLimit === 0 &&
    quota.reason === "centre_nouveau" &&
    !quota.explicitBlock
  ) {
    return {
      status: "pending" as const,
      label: "En attente d'autorisation",
      reason: "Nouveau centre : aucune autorisation Illimité ni aucun pack n'est enregistré.",
    };
  }
  if (quota.conversationLimit === 0) {
    return {
      status: "blocked" as const,
      label: "Bloqué",
      reason: quota.explicitBlock
        ? quota.reason || "Blocage demandé par le super admin."
        : "Plafond à zéro sans demande explicite enregistrée.",
    };
  }
  if (quota.conversationLimit == null) {
    return quota.explicitUnlimited
      ? {
          status: "unlimited" as const,
          label: "Illimité",
          reason: quota.reason || "Autorisé explicitement par le super admin.",
        }
      : {
          status: "untraced" as const,
          label: "Illimité non tracé",
          reason: quota.packLeads
            ? `Pack souscrit de ${quota.packLeads} conversations, sans plafond confirmé.`
            : "Aucune autorisation Illimité n’est enregistrée. Le droit en place n’est pas modifié.",
        };
  }
  return {
    status: "pack" as const,
    label: `${quota.conversationLimit} conversations`,
    reason: quota.reason || "Plafond enregistré.",
  };
}

export function auditSeyaAccess(input: {
  quota?: unknown;
  whatsappAgentEnabled?: boolean | null;
}) {
  const quota = normalizeSeyaQuota(input.quota);
  const issues: string[] = [];
  if (quota.conversationLimit == null && !quota.explicitUnlimited) {
    issues.push("illimité sans autorisation enregistrée");
  }
  if (quota.conversationLimit === 0 && !quota.explicitBlock) {
    issues.push("bloqué sans demande explicite");
  }
  if (
    quota.packLeads != null &&
    quota.conversationLimit != null &&
    quota.packLeads !== quota.conversationLimit
  ) {
    issues.push("le pack souscrit et le plafond diffèrent");
  }
  if (quota.packLeads != null && quota.conversationLimit == null) {
    issues.push("pack souscrit sans plafond");
  }
  if (quota.conversationLimit === 0 && input.whatsappAgentEnabled !== false) {
    issues.push("bloqué alors que l’agent reste marqué actif");
  }
  if (
    quota.conversationLimit != null &&
    quota.conversationLimit > 0 &&
    input.whatsappAgentEnabled === false
  ) {
    issues.push("plafond actif alors que l’agent est coupé");
  }
  return issues;
}

export function seyaConversationCount(
  seya: unknown,
  quota?: unknown,
): number {
  const conversations = asRecord(seya).conversations;
  if (!Array.isArray(conversations)) {
    return 0;
  }
  return quota === undefined
    ? conversations.length
    : periodConversationCount(conversations, quota);
}

export function seyaRemainingConversations(
  used: number,
  limit: number | null,
): number | null {
  if (limit == null) {
    return null;
  }

  return Math.max(0, limit - used);
}

export function isNewSeyaConversationBlocked(
  settings: unknown,
  conversations: unknown,
  existing?: unknown,
): boolean {
  if (existing) {
    return false;
  }

  const limit = normalizeSeyaQuota(asRecord(settings).seyaQuota).conversationLimit;
  if (limit == null) {
    return false;
  }

  return (
    periodConversationCount(conversations, asRecord(settings).seyaQuota) >= limit
  );
}
