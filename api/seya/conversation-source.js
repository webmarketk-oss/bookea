/**
 * Source des conversations Seya, centre par centre : les réglages (par défaut) ou la table seya_conversations.
 * Un centre passe sur la table quand seya_conversation_backfills.read_source = 'table'.
 * En cas d'erreur de lecture de la table, on revient toujours aux réglages.
 */
const TABLE = "seya_conversations";
const MODES = "seya_conversation_backfills";
const MODE_CACHE_MS = 30 * 1000;
const TABLE_READ_LIMIT = 2000;

const modeCache = new Map();
const CENTER_HEAD_ENABLED = false;
let headUnavailable = false;

function centerHeadEnabled() {
  return CENTER_HEAD_ENABLED || process.env.SEYA_CENTER_HEAD === "1";
}

function missingHeadFunction(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return (
    code === "PGRST202" ||
    code === "42883" ||
    /could not find the function|schema cache|does not exist/i.test(message)
  );
}

/** Réglages du centre sans le bloc des conversations. null = lecture complète. */
async function loadCenterHead(supabase, centerId) {
  if (!centerHeadEnabled() || headUnavailable || !centerId || typeof supabase?.rpc !== "function") {
    return null;
  }
  try {
    const { data, error } = await supabase.rpc("bookea_center_head", {
      p_center_id: String(centerId),
    });
    if (error) {
      if (missingHeadFunction(error)) {
        headUnavailable = true;
      }
      return null;
    }
    const row = data && typeof data === "object" ? data : null;
    if (!row?.id || !row.settings || typeof row.settings !== "object") {
      return null;
    }
    return { ...row, _withoutConversations: true };
  } catch {
    return null;
  }
}

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

async function readsFromTable(supabase, centerId) {
  const id = String(centerId || "");
  if (!id || typeof supabase?.from !== "function") {
    return false;
  }
  const cached = modeCache.get(id);
  if (cached && Date.now() - cached.at < MODE_CACHE_MS) {
    return cached.table;
  }
  let table = false;
  try {
    const query = supabase.from(MODES);
    if (typeof query?.select !== "function") {
      return false;
    }
    const { data, error } = await query
      .select("read_source")
      .eq("center_id", id)
      .maybeSingle();
    table = !error && data?.read_source === "table";
  } catch {
    table = false;
  }
  modeCache.set(id, { at: Date.now(), table });
  return table;
}

async function loadTableConversations(supabase, centerId, { limit = TABLE_READ_LIMIT } = {}) {
  try {
    const { data, error } = await supabase
      .from(TABLE)
      .select("data")
      .eq("center_id", String(centerId))
      .order("last_activity_at", { ascending: false, nullsFirst: false })
      .limit(limit);
    if (error) {
      console.error("[seya/source] table read", error.message);
      return null;
    }
    return (data || [])
      .map((row) => asRecord(row?.data))
      .filter((item) => Object.keys(item).length > 0)
      .map((item) => ({ ...item, centerId: String(centerId) }));
  } catch (error) {
    console.error("[seya/source] table read", error instanceof Error ? error.message : error);
    return null;
  }
}

/**
 * Lignes de la table avec leur clé et leur version (updated_at), pour écrire une conversation
 * sans écraser une modification faite entre-temps. null si la table est illisible.
 */
async function loadTableConversationRows(supabase, centerId, { limit = TABLE_READ_LIMIT } = {}) {
  try {
    const { data, error } = await supabase
      .from(TABLE)
      .select("conversation_key,updated_at,data")
      .eq("center_id", String(centerId))
      .order("last_activity_at", { ascending: false, nullsFirst: false })
      .limit(limit);
    if (error) {
      console.error("[seya/source] table rows read", error.message);
      return null;
    }
    return (data || [])
      .filter((row) => row?.conversation_key && Object.keys(asRecord(row?.data)).length > 0)
      .map((row) => ({
        key: String(row.conversation_key),
        updatedAt: String(row.updated_at || ""),
        data: { ...asRecord(row.data), centerId: String(centerId) },
      }));
  } catch (error) {
    console.error("[seya/source] table rows read", error instanceof Error ? error.message : error);
    return null;
  }
}

/** Fils de ce numéro, tous centres confondus. Sert uniquement au rattachement d'un prospect. */
async function loadPhoneThreads(supabase, last9) {
  if (String(last9 || "").length < 9 || typeof supabase?.from !== "function") {
    return { failed: true, rows: [] };
  }
  try {
    const query = supabase.from(TABLE);
    if (typeof query?.select !== "function") {
      return { failed: true, rows: [] };
    }
    const selected = query.select(
      "center_id,conversation_key,updated_at,data,lead_id,phone_last9",
    );
    if (typeof selected?.eq !== "function") {
      return { failed: true, rows: [] };
    }
    const { data, error } = await selected.eq("phone_last9", String(last9));
    if (error || !Array.isArray(data)) {
      return { failed: true, rows: [] };
    }
    return {
      failed: false,
      rows: data
        .filter((row) => {
          if (!row?.center_id || !row?.data || typeof row.data !== "object") {
            return false;
          }
          const phoneKey = String(row.data.phone || "")
            .replace(/\D/g, "")
            .slice(-9);
          return !phoneKey || phoneKey === String(last9);
        })
        .map((row) => ({
          centerId: String(row.center_id),
          key: String(row.conversation_key || ""),
          updatedAt: String(row.updated_at || ""),
          leadId: row.lead_id ? String(row.lead_id) : "",
          conversation: { ...asRecord(row.data), centerId: String(row.center_id) },
        })),
    };
  } catch {
    return { failed: true, rows: [] };
  }
}

/** Centres dont la table contient une conversation pour ce numéro (9 derniers chiffres). */
async function centersWithPhoneThread(supabase, last9) {
  if (String(last9 || "").length < 9 || typeof supabase?.from !== "function") {
    return [];
  }
  try {
    const query = supabase.from(TABLE);
    if (typeof query?.select !== "function") {
      return [];
    }
    const { data, error } = await query.select("center_id").eq("phone_last9", String(last9));
    if (error || !Array.isArray(data)) {
      return [];
    }
    return [...new Set(data.map((row) => String(row.center_id || "")).filter(Boolean))];
  } catch {
    return [];
  }
}

/** Remplace seya.conversations par la table si le centre est basculé ; sinon renvoie seya tel quel. */
async function withConversationSource(supabase, centerId, seya) {
  const record = asRecord(seya);
  if (!(await readsFromTable(supabase, centerId))) {
    return record;
  }
  const conversations = await loadTableConversations(supabase, centerId);
  if (!conversations) {
    return record;
  }
  return { ...record, conversations };
}

/** Conversation la plus récente pour ce numéro, tous centres confondus (routage d'un contact inconnu du CRM). */
async function latestThreadForPhone(supabase, last9) {
  if (String(last9 || "").length < 9 || typeof supabase?.from !== "function") {
    return null;
  }
  try {
    const { data, error } = await supabase
      .from(TABLE)
      .select("center_id,data,last_activity_at")
      .eq("phone_last9", String(last9))
      .order("last_activity_at", { ascending: false, nullsFirst: false })
      .limit(1);
    if (error || !data?.length) {
      return null;
    }
    return {
      centerId: String(data[0].center_id),
      conversation: asRecord(data[0].data),
      at: String(data[0].last_activity_at || ""),
    };
  } catch {
    return null;
  }
}

function rehomeConflict() {
  const error = new Error("rehome_write_conflict");
  error.conflict = true;
  return error;
}

/** Conversation déplacée vers un autre centre : sa copie ne doit plus apparaître dans le centre d'origine. */
async function removeMovedThreads(supabase, moved) {
  for (const item of moved || []) {
    const phone = String(item?.phone || "");
    if (phone.length < 9 || !item?.from || item.from === item.to) {
      continue;
    }
    const expected = String(item?.updatedAt || "").trim();
    try {
      if (!expected) {
        const existing = await supabase
          .from(TABLE)
          .select("updated_at")
          .eq("center_id", String(item.from))
          .eq("phone_last9", phone);
        if (existing.error) {
          console.error("[seya/source] moved thread cleanup", existing.error.message);
          return false;
        }
        if (Array.isArray(existing.data) && existing.data.length) {
          throw rehomeConflict();
        }
        continue;
      }
      const deleted = supabase
        .from(TABLE)
        .delete()
        .eq("center_id", String(item.from))
        .eq("phone_last9", phone)
        .eq("updated_at", expected);
      const result =
        typeof deleted?.select === "function" ? await deleted.select("id") : await deleted;
      if (result?.error) {
        console.error("[seya/source] moved thread cleanup", result.error.message);
        return false;
      }
      if (!Array.isArray(result?.data) || result.data.length === 0) {
        throw rehomeConflict();
      }
    } catch (error) {
      if (error?.conflict) {
        throw error;
      }
      console.error("[seya/source] moved thread cleanup", error instanceof Error ? error.message : error);
      return false;
    }
  }
  return true;
}

function clearConversationSourceCache() {
  modeCache.clear();
  headUnavailable = false;
}

/** Une conversation du centre. failed = revenir à la lecture complète. */
async function loadCenterThread(supabase, centerId, { leadId, phone } = {}) {
  const phoneKey = String(phone || "").replace(/\D/g, "").slice(-9);
  if (!centerId || typeof supabase?.from !== "function") {
    return { failed: true, conversation: null };
  }
  try {
    let row = null;
    if (phoneKey.length >= 9) {
      const { data, error } = await supabase
        .from(TABLE)
        .select("conversation_key,updated_at,data")
        .eq("center_id", String(centerId))
        .eq("phone_last9", phoneKey)
        .order("last_activity_at", { ascending: false, nullsFirst: false })
        .limit(1);
      if (error) {
        return { failed: true, conversation: null };
      }
      row = data?.[0] || null;
    }
    if (!row && leadId) {
      const { data, error } = await supabase
        .from(TABLE)
        .select("conversation_key,updated_at,data")
        .eq("center_id", String(centerId))
        .eq("lead_id", String(leadId))
        .order("last_activity_at", { ascending: false, nullsFirst: false })
        .limit(1);
      if (error) {
        return { failed: true, conversation: null };
      }
      row = data?.[0] || null;
    }
    if (!row) {
      return { failed: false, conversation: null };
    }
    return {
      failed: false,
      key: String(row.conversation_key || ""),
      updatedAt: String(row.updated_at || ""),
      conversation: { ...asRecord(row.data), centerId: String(centerId) },
    };
  } catch {
    return { failed: true, conversation: null };
  }
}

/** Aperçu de la boîte. null = la colonne n'est pas prête, garder la lecture complète. */
async function loadConversationList(supabase, centerId, { limit = TABLE_READ_LIMIT } = {}) {
  try {
    const { data, error } = await supabase
      .from(TABLE)
      .select("list_view,message_count")
      .eq("center_id", String(centerId))
      .order("last_activity_at", { ascending: false, nullsFirst: false })
      .limit(limit);
    if (error || !Array.isArray(data)) {
      return null;
    }
    if (data.some((row) => !row?.list_view || typeof row.list_view !== "object")) {
      return null;
    }
    return data.map((row) => {
      const view = asRecord(row.list_view);
      return {
        ...view,
        centerId: String(centerId),
        messageCount: Number.isFinite(Number(view.messageCount))
          ? Number(view.messageCount)
          : Number(row.message_count) || 0,
      };
    });
  } catch {
    return null;
  }
}

async function countPeriodConversations(supabase, centerId, settings, now = new Date()) {
  try {
    const { currentPeriodStart } = require("../billing/_renewal");
    const quota = asRecord(asRecord(settings).seyaQuota);
    const start = currentPeriodStart(quota, now);
    let query = supabase
      .from(TABLE)
      .select("id", { count: "exact", head: true })
      .eq("center_id", String(centerId));
    if (start != null) {
      query = query.or(`started_at.is.null,started_at.gte.${new Date(start).toISOString()}`);
    }
    const { count, error } = await query;
    if (error || typeof count !== "number") {
      return null;
    }
    return count;
  } catch {
    return null;
  }
}

module.exports = {
  centersWithPhoneThread,
  clearConversationSourceCache,
  countPeriodConversations,
  loadCenterHead,
  latestThreadForPhone,
  loadCenterThread,
  loadPhoneThreads,
  loadConversationList,
  loadTableConversationRows,
  loadTableConversations,
  readsFromTable,
  removeMovedThreads,
  withConversationSource,
};
