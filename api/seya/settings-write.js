const {
  changedConversations,
  mirrorConversationChanges,
  writeConversationRows,
} = require("./conversation-mirror");
const { mergeSeyaConversationLists } = require("./conversation-key");
const { loadTableConversationRows, readsFromTable } = require("./conversation-source");
const { keepFilledSeya } = require("./settings-patch");
const { rememberSeyaChange } = require("./settings-history");
const { applySeyaBlockProtection } = require("./protect-quota");
const { deepDiff, preserveCenterSettings, withSettingsPatch } = require("./guard-center-update");
const { foldCenterUsage } = require("./openai-usage");

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function withoutConversations(settings) {
  const seya = asRecord(settings.seya);
  if (!("conversations" in seya)) {
    return settings;
  }
  const { conversations: _omit, ...rest } = seya;
  void _omit;
  return { ...settings, seya: rest };
}

/**
 * Centre lu dans la table seya_conversations : les conversations ne sont plus dans le bloc
 * des réglages. Chaque conversation modifiée est écrite sur sa ligne ; le bloc des réglages
 * (allégé) n'est réécrit que si un autre réglage change.
 */
async function mutateTableModeSettings(supabase, id, mutate, attempts) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const { data, error } = await supabase
      .from("centers")
      .select("settings")
      .eq("id", id)
      .maybeSingle();
    if (error) {
      throw new Error(error.message);
    }
    if (!data) {
      throw new Error("center_not_found");
    }
    const stored = asRecord(data.settings);
    const rows = await loadTableConversationRows(supabase, id);
    if (!rows) {
      const isolated = {
        ...stored,
        seya: { ...asRecord(stored.seya), conversations: [] },
      };
      const next = asRecord(mutate(cloneJson(isolated), cloneJson(isolated)));
      const nextList = asRecord(next.seya).conversations;
      const conversationsTouched =
        Array.isArray(nextList) && stableStringify(nextList) !== "[]";
      if (conversationsTouched) {
        throw new Error("seya_conversations_unreadable");
      }
      const nextStored = withoutConversations(next);
      nextStored.seya = keepFilledSeya(stored.seya, nextStored.seya);
      const remembered = rememberSeyaChange(stored, nextStored);
      Object.assign(nextStored, remembered);
      if (stableStringify(nextStored) === stableStringify(stored)) {
        return {
          settings: isolated,
          changed: false,
          attempts: attempt + 1,
          cas: true,
        };
      }
      const wrote = await writeSettingsCas(supabase, id, nextStored, stored);
      if (wrote.error) {
        lastError = wrote.error;
        if (!wrote.retryable) {
          throw new Error(wrote.error.message || String(wrote.error));
        }
        continue;
      }
      if (!wrote.ok) {
        continue;
      }
      return {
        settings: next,
        changed: true,
        attempts: attempt + 1,
        cas: wrote.cas,
      };
    }
    const tableList = rows.map((row) => row.data);
    const versions = new Map(rows.map((row) => [row.key, row.updatedAt]));
    // Conversations encore dans l'ancien bloc : reprises une fois, puis écrites dans la table.
    const legacy = asRecord(stored.seya).conversations;
    const baseList = Array.isArray(legacy) && legacy.length
      ? mergeSeyaConversationLists(tableList, legacy)
      : tableList;
    const current = {
      ...stored,
      seya: { ...asRecord(stored.seya), conversations: baseList },
    };
    const next = asRecord(mutate(cloneJson(current), cloneJson(current)));
    const nextList = asRecord(next.seya).conversations;

    let conversationsChanged = false;
    if (Array.isArray(nextList)) {
      const changed = changedConversations(id, tableList, nextList);
      if (changed.length) {
        const wrote = await writeConversationRows(supabase, id, versions, changed);
        if (wrote.conflict) {
          continue;
        }
        if (!wrote.ok) {
          throw new Error(wrote.error?.message || "seya_conversations_write_failed");
        }
        conversationsChanged = true;
      }
    }

    let nextStored = withoutConversations(next);
    const keptSeya = keepFilledSeya(stored.seya, nextStored.seya);
    nextStored.seya = keptSeya;
    const rememberedSettings = rememberSeyaChange(stored, nextStored);
    Object.assign(nextStored, rememberedSettings);
    nextStored = applySeyaBlockProtection(stored, nextStored);
    const liveConversations = asRecord(next.seya).conversations;
    next.seya = Array.isArray(liveConversations)
      ? { ...keptSeya, conversations: liveConversations }
      : { ...keptSeya };
    const settingsChanged = stableStringify(nextStored) !== stableStringify(stored);
    if (settingsChanged) {
      const wrote = await writeSettingsCas(supabase, id, nextStored, stored);
      if (wrote.error) {
        lastError = wrote.error;
        if (!wrote.retryable) {
          throw new Error(wrote.error.message || String(wrote.error));
        }
        continue;
      }
      if (!wrote.ok) {
        continue;
      }
    }

    return {
      settings: next,
      changed: conversationsChanged || settingsChanged,
      attempts: attempt + 1,
      cas: true,
    };
  }
  throw new Error(lastError?.message || "settings_write_conflict");
}

async function mirrorAfterWrite(supabase, centerId, previousSettings, nextSettings) {
  const before = asRecord(previousSettings).seya?.conversations;
  const after = asRecord(nextSettings).seya?.conversations;
  if (!Array.isArray(after) || before === after) {
    return;
  }
  await mirrorConversationChanges(supabase, centerId, before, after);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value ?? {}));
}

function stableStringify(value) {
  return JSON.stringify(value ?? null);
}

function isJsonFilterUnsupported(error) {
  const message = String(error?.message || error || "").toLowerCase();
  return (
    message.includes("operator") ||
    message.includes("filter") ||
    message.includes("invalid input") ||
    message.includes("json")
  );
}

/**
 * Fiche Seya (soins, briefs, mission) : n'ouvre jamais la table des conversations.
 * Sinon un centre avec beaucoup de fils WhatsApp reste bloqué sur « Enregistrement… ».
 */
async function mutateSettingsOnly(supabase, id, mutate, attempts) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const { data, error } = await supabase
      .from("centers")
      .select("settings, updated_at")
      .eq("id", id)
      .maybeSingle();
    if (error) {
      throw new Error(error.message);
    }
    if (!data) {
      throw new Error("center_not_found");
    }

    const stored = asRecord(data.settings);
    const updatedAt = data.updated_at ? String(data.updated_at) : "";
    const conversations = asRecord(stored.seya).conversations;
    const isolated = withoutConversations(stored);
    const mutated = withoutConversations(
      asRecord(mutate(cloneJson(isolated), cloneJson(isolated))),
    );
    const nextSeya = keepFilledSeya(isolated.seya, mutated.seya);
    const next = rememberSeyaChange(stored, {
      ...mutated,
      seya: Array.isArray(conversations)
        ? { ...nextSeya, conversations }
        : nextSeya,
    });
    const comparable = withoutConversations(next);

    if (stableStringify(comparable) === stableStringify(isolated)) {
      return {
        settings: Array.isArray(conversations)
          ? { ...isolated, seya: { ...asRecord(isolated.seya), conversations } }
          : isolated,
        changed: false,
        attempts: attempt + 1,
        cas: true,
      };
    }

    // Pas de filtre JSON sur tout le blob : trop gros, l’écriture échoue ou tourne à vide.
    // La version de la ligne suffit : si un autre utilisateur a écrit entre-temps,
    // on relit et on réapplique uniquement cette modification.
    const wrote = await writeSettingsById(supabase, id, next, stored, { updatedAt });
    if (wrote.error) {
      lastError = wrote.error;
      if (!wrote.retryable) {
        throw new Error(wrote.error.message || String(wrote.error));
      }
      continue;
    }
    if (wrote.ok) {
      return {
        settings: next,
        changed: true,
        attempts: attempt + 1,
        cas: wrote.cas,
      };
    }
  }
  throw new Error(lastError?.message || "settings_write_conflict");
}

/**
 * Met à jour centers.settings avec reprise si un autre écrit entre-temps.
 * mutate reçoit un clone des settings courants et doit renvoyer les settings suivants.
 */
async function mutateCenterSettings(supabase, centerId, mutate, options = {}) {
  const attempts = Number(options.attempts) > 0 ? Number(options.attempts) : 8;
  const id = String(centerId || "").trim();
  if (!id) {
    throw new Error("center_id_required");
  }
  if (typeof mutate !== "function") {
    throw new Error("mutate_required");
  }

  if (options.settingsOnly) {
    return mutateSettingsOnly(supabase, id, mutate, attempts);
  }

  if (await readsFromTable(supabase, id)) {
    return mutateTableModeSettings(supabase, id, mutate, attempts);
  }

  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const { data, error } = await supabase
      .from("centers")
      .select("settings")
      .eq("id", id)
      .maybeSingle();
    if (error) {
      throw new Error(error.message);
    }
    if (!data) {
      throw new Error("center_not_found");
    }

    const currentSettings = asRecord(data.settings);
    const draft = cloneJson(currentSettings);
    const nextSettings = asRecord(mutate(draft, cloneJson(currentSettings)));
    const incomingSeya = asRecord(nextSettings.seya);
    const keptSeya = keepFilledSeya(currentSettings.seya, incomingSeya);
    if (Object.prototype.hasOwnProperty.call(incomingSeya, "conversations")) {
      keptSeya.conversations = incomingSeya.conversations;
    } else if (Object.prototype.hasOwnProperty.call(asRecord(currentSettings.seya), "conversations")) {
      keptSeya.conversations = asRecord(currentSettings.seya).conversations;
    }
    nextSettings.seya = keptSeya;
    const remembered = rememberSeyaChange(currentSettings, nextSettings);

    if (stableStringify(remembered) === stableStringify(currentSettings)) {
      return {
        settings: currentSettings,
        changed: false,
        attempts: attempt + 1,
        cas: true,
      };
    }

    const wrote = await writeSettingsCas(
      supabase,
      id,
      remembered,
      currentSettings,
    );
    if (wrote.error) {
      lastError = wrote.error;
      if (!wrote.retryable) {
        throw new Error(wrote.error.message || String(wrote.error));
      }
      continue;
    }
    if (wrote.ok) {
      await mirrorAfterWrite(supabase, id, currentSettings, remembered);
      return {
        settings: remembered,
        changed: true,
        attempts: attempt + 1,
        cas: wrote.cas,
      };
    }
  }

  throw new Error(lastError?.message || "settings_write_conflict");
}

function quotaUntouched(snapshot, next) {
  return stableStringify(snapshot?.seyaQuota) === stableStringify(next?.seyaQuota);
}

function declareSettingsPatch(snapshot, mutated, persisted) {
  if (!snapshot || typeof snapshot !== "object" || !persisted || typeof persisted !== "object") {
    return persisted;
  }
  const patch = deepDiff(asRecord(snapshot), asRecord(mutated));
  if (quotaUntouched(snapshot, mutated)) {
    delete patch.seyaQuota;
  }
  return withSettingsPatch(persisted, patch);
}

function withQuota(settings, quota, present) {
  const next = { ...asRecord(settings) };
  if (present) {
    next.seyaQuota = quota;
  } else {
    delete next.seyaQuota;
  }
  return next;
}

/**
 * Un message, un accueil ou une relance réécrit tout le bloc settings.
 * Le plafond (0 = bloqué, null = illimité) est posé à part : on relit celui
 * qui est en base au moment d’écrire, sauf si CETTE écriture le change.
 */
function preserveStoredSeya(stored, next) {
  return preserveCenterSettings(stored, next);
}

async function keepUnchangedQuota(supabase, id, snapshot, nextSettings) {
  const next = asRecord(nextSettings);
  const latest = await readSettings(supabase, id);
  const resolved =
    quotaUntouched(snapshot, next) && !quotaUntouched(snapshot, latest)
      ? withQuota(
          next,
          latest.seyaQuota,
          Object.prototype.hasOwnProperty.call(latest, "seyaQuota"),
        )
      : next;
  return preserveStoredSeya(latest, resolved);
}

async function writeSettingsById(supabase, id, nextSettings, snapshot, options = {}) {
  const mutated = nextSettings;
  nextSettings = await keepUnchangedQuota(
    supabase,
    id,
    snapshot == null ? nextSettings : snapshot,
    nextSettings,
  );
  declareSettingsPatch(snapshot, mutated, nextSettings);
  const updatedAt = options.updatedAt ? String(options.updatedAt) : "";
  const patch = updatedAt
    ? { settings: nextSettings, updated_at: new Date().toISOString() }
    : { settings: nextSettings };
  let afterId = supabase.from("centers").update(patch).eq("id", id);
  if (updatedAt && afterId && typeof afterId.eq === "function") {
    afterId = afterId.eq("updated_at", updatedAt);
  }

  if (
    afterId &&
    typeof afterId.then === "function" &&
    typeof afterId.eq !== "function" &&
    typeof afterId.select !== "function"
  ) {
    const { error } = await afterId;
    if (error) {
      return { ok: false, error, retryable: false, cas: false };
    }
    return { ok: true, cas: false };
  }

  if (typeof afterId?.select === "function") {
    let query = afterId.select("id");
    const result =
      typeof query.maybeSingle === "function"
        ? await query.maybeSingle()
        : await query;
    if (result?.error) {
      return { ok: false, error: result.error, retryable: false, cas: false };
    }
    if (result?.data?.id) {
      return { ok: true, cas: false };
    }
    if (result && result.data === null && !result.error) {
      if (updatedAt) {
        return { ok: false, error: null, retryable: true, cas: true };
      }
      return {
        ok: false,
        error: new Error("settings_write_forbidden"),
        retryable: false,
        cas: false,
      };
    }
    if (result && !result.error) {
      return { ok: true, cas: false };
    }
  }

  if (typeof afterId?.then === "function") {
    const { error } = await afterId;
    if (error) {
      return { ok: false, error, retryable: false, cas: false };
    }
    return { ok: true, cas: false };
  }

  return {
    ok: false,
    error: new Error("settings_write_unsupported_client"),
    retryable: false,
    cas: false,
  };
}

async function writeSettingsCas(supabase, id, nextSettings, currentSettings) {
  const mutated = nextSettings;
  nextSettings = await keepUnchangedQuota(
    supabase,
    id,
    currentSettings,
    nextSettings,
  );
  declareSettingsPatch(currentSettings, mutated, nextSettings);
  const afterId = supabase
    .from("centers")
    .update({ settings: nextSettings })
    .eq("id", id);

  // Anciens mocks de tests : .eq("id") renvoie déjà une Promise, sans .eq suivant.
  // Le client Supabase est thenable ET a encore .eq : il ne faut pas écrire avant
  // le filtre sur settings, sinon une conversation peut réécrire d’anciens réglages.
  if (
    afterId &&
    typeof afterId.then === "function" &&
    typeof afterId.eq !== "function"
  ) {
    const { error } = await afterId;
    if (error) {
      return { ok: false, error, retryable: false, cas: false };
    }
    return { ok: true, cas: false };
  }

  if (typeof afterId?.eq !== "function") {
    return {
      ok: false,
      error: new Error("settings_write_unsupported_client"),
      retryable: false,
      cas: false,
    };
  }

  let query = afterId.eq("settings", currentSettings);
  if (typeof query.select === "function") {
    query = query.select("id");
  }

  let result;
  try {
    result =
      typeof query.maybeSingle === "function"
        ? await query.maybeSingle()
        : await query;
  } catch (error) {
    if (isJsonFilterUnsupported(error)) {
      return writeSettingsBlind(supabase, id, nextSettings, currentSettings);
    }
    return { ok: false, error, retryable: false, cas: false };
  }

  if (result?.error) {
    if (isJsonFilterUnsupported(result.error)) {
      return writeSettingsBlind(supabase, id, nextSettings, currentSettings);
    }
    return { ok: false, error: result.error, retryable: false, cas: false };
  }

  // Ligne mise à jour (CAS ok) ou client sans select : considérer comme succès
  // seulement si une ligne est revenue, sinon conflit → retry.
  if (result?.data?.id) {
    return { ok: true, cas: true };
  }
  if (result && result.data === null && !result.error) {
    return { ok: false, error: null, retryable: true, cas: true };
  }
  if (result && !result.error && result.data === undefined) {
    return { ok: true, cas: true };
  }
  return { ok: false, error: null, retryable: true, cas: true };
}

async function writeSettingsBlind(supabase, id, nextSettings, baseline) {
  if (baseline && typeof baseline === "object") {
    declareSettingsPatch(baseline, nextSettings, nextSettings);
  }
  const blind = supabase
    .from("centers")
    .update({ settings: nextSettings })
    .eq("id", id);
  const { error } = await blind;
  if (error) {
    return { ok: false, error, retryable: false, cas: false };
  }
  const verified = await readSettings(supabase, id);
  if (stableStringify(verified) === stableStringify(nextSettings)) {
    return { ok: true, cas: false };
  }
  return { ok: false, error: null, retryable: true, cas: false };
}

async function recordOpenAiRollup(supabase, centerId, deltas) {
  if (!Array.isArray(deltas) || !deltas.length) return false;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const settings = asRecord(await readSettings(supabase, centerId));
    const seya = asRecord(settings.seya);
    const nextSettings = {
      ...settings,
      seya: {
        ...seya,
        openai: foldCenterUsage(seya.openai, deltas),
      },
    };
    const wrote = await writeSettingsCas(supabase, centerId, nextSettings, settings);
    if (wrote.ok) return true;
    lastError = wrote.error;
    if (!wrote.retryable) break;
  }
  if (lastError) {
    console.error("[seya/openai] cumul", lastError.message || "ecriture_refusee");
  }
  return false;
}

async function readSettings(supabase, centerId) {
  const { data, error } = await supabase
    .from("centers")
    .select("settings")
    .eq("id", centerId)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  return asRecord(data?.settings);
}

async function patchCenterSeya(supabase, centerId, patchSeya, options) {
  return mutateCenterSettings(
    supabase,
    centerId,
    (settings) => {
      const seya = asRecord(settings.seya);
      const nextSeya = asRecord(patchSeya(cloneJson(seya), cloneJson(settings)));
      return {
        ...settings,
        seya: nextSeya,
      };
    },
    options,
  );
}

module.exports = {
  asRecord,
  cloneJson,
  mutateCenterSettings,
  patchCenterSeya,
  preserveStoredSeya,
  recordOpenAiRollup,
  stableStringify,
};
