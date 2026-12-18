const {
  mergeSeyaConversationLists,
  persistableConversations,
} = require("./conversation-key");
const { conversationsForCenter } = require("./center-route");
const { missionForcesWelcome } = require("./mission");
const { periodConversationCount } = require("../billing/_renewal");
const { asRecord, patchCenterSeya } = require("./settings-write");
const { withConversationSource } = require("./conversation-source");
const {
  assignUsageFormula,
  clearPending,
  conversationsForStore,
  foldCenterUsage,
  snapshotPending,
  usageFormula,
} = require("./openai-usage");
function isExplicitFalse(value) {
  return value === false || value === "false" || value === 0 || value === "0";
}

function ficheKeys(seya) {
  return Object.keys(asRecord(seya)).filter((key) => key !== "conversations");
}

function quotaRecordPresent(settings) {
  const quota = asRecord(settings).seyaQuota;
  return Boolean(quota) && typeof quota === "object" && !Array.isArray(quota);
}

function closedBecauseUnread(seya, settings) {
  // Un quota absent ne devient pas Illimité. Sans fiche non plus, aucun envoi.
  return settings != null && !quotaRecordPresent(settings) && ficheKeys(seya).length === 0;
}

function isSeyaOff(seya, centerName, settings) {
  if (centerName !== undefined && !String(centerName || "").trim()) {
    return true;
  }
  // Bloqué = plafond 0. Un vieux réglage peut rallumer le flag sans rouvrir Seya.
  if (conversationLimitFromSettings(settings) === 0) {
    return true;
  }
  if (closedBecauseUnread(seya, settings)) {
    return true;
  }
  return isExplicitFalse(asRecord(seya).whatsappAgentEnabled);
}

function isSeyaWelcomeOff(seya, centerName, settings) {
  const record = asRecord(seya);
  if (isSeyaOff(record, centerName, settings)) {
    return true;
  }
  if (missionForcesWelcome(record)) {
    return false;
  }
  return isExplicitFalse(record.autoMessageOnNewLead);
}

async function readCenterSeya(supabase, centerId) {
  const { data, error } = await supabase
    .from("centers")
    .select("settings")
    .eq("id", centerId)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  const settings = asRecord(data?.settings);
  return {
    settings,
    seya: await withConversationSource(supabase, centerId, asRecord(settings.seya)),
  };
}

function isolateSeyaFromRemote(remote, local) {
  if (remote != null && typeof remote === "object") {
    return {
      ...remote,
      centerProfile:
        remote.centerProfile && typeof remote.centerProfile === "object"
          ? remote.centerProfile
          : {
              activity: "",
              extras: "",
              audience: "",
              problem: "",
              differentiation: "",
              promise: "",
              positioning: "",
              supportPhone: "",
              supportEmail: "",
            },
      treatmentBriefs: Array.isArray(remote.treatmentBriefs)
        ? remote.treatmentBriefs
        : [],
      offerMaps: Array.isArray(remote.offerMaps) ? remote.offerMaps : [],
    };
  }
  return local && typeof local === "object" ? local : {};
}

function conversationLimitFromSettings(settings) {
  const quota = asRecord(asRecord(settings).seyaQuota);
  if (quota.conversationLimit == null || quota.conversationLimit === "") {
    return null;
  }
  const limit = Number(quota.conversationLimit);
  if (!Number.isFinite(limit)) {
    return null;
  }
  return Math.max(0, Math.floor(limit));
}

function isNewSeyaConversationBlocked(settings, conversations, existing, centerName, periodCount) {
  if (centerName !== undefined && !String(centerName || "").trim()) {
    return true;
  }
  const limit = conversationLimitFromSettings(settings);
  // 0 bloque aussi un ancien fil : sinon l’accueil le rallume tout seul.
  if (limit === 0) {
    return true;
  }
  if (closedBecauseUnread(asRecord(settings).seya, settings)) {
    return true;
  }
  if (existing) {
    return false;
  }
  if (limit == null) {
    return false;
  }
  const count = Number.isFinite(periodCount)
    ? periodCount
    : periodConversationCount(conversations, asRecord(settings).seyaQuota);
  return count >= limit;
}

async function writeSeyaConversations(supabase, centerId, conversations) {
  const result = await patchCenterSeya(supabase, centerId, (seya, settings) => {
    const formula = usageFormula(seya, settings);
    assignUsageFormula(conversations, formula);
    const pending = snapshotPending(conversations);
    const existing = Array.isArray(seya.conversations) ? seya.conversations : [];
    const next = persistableConversations(
      mergeSeyaConversationLists(
        conversationsForCenter(existing, centerId),
        conversationsForCenter(conversationsForStore(conversations), centerId),
      ),
    );
    if (!pending.length) {
      return {
        ...seya,
        conversations: next,
      };
    }
    return {
      ...seya,
      conversations: next,
      openai: foldCenterUsage(seya.openai, pending, formula),
    };
  });
  clearPending(conversations);
  return asRecord(result.settings.seya);
}

module.exports = {
  asRecord,
  conversationLimitFromSettings,
  isNewSeyaConversationBlocked,
  isSeyaOff,
  isSeyaWelcomeOff,
  isolateSeyaFromRemote,
  readCenterSeya,
  writeSeyaConversations,
};
