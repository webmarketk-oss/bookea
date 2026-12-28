/**
 * File des accueils et relances arrivés à échéance.
 * Tous les centres dont l'index est complet y entrent. Les autres restent
 * sur l'ancien parcours, le temps qu'un budget de lignes soit daté.
 * Une erreur après une prise en charge ne relance pas l'ancien
 * parcours dans la même minute : cela enverrait deux fois.
 */
const { scheduleColumns, selectDue } = require("./due-schedule");
const { writeConversationRows } = require("./conversation-mirror");

const TABLE = "seya_conversations";
const METRICS = "seya_job_metrics";
const INDEX_BATCH = 80;
const INDEX_BUDGET = 80;
const UNCHECKED_SCAN = 2000;
const DUE_IN_LIMIT = 100;
const DUE_LIMIT = 100;
const DUE_CANDIDATES = 400;
const BURST_LIMIT = 160;
const CLAIM_MS = 2 * 60 * 1000;

let metricsDownUntil = 0;

function dueTake(candidateCount, steady = DUE_LIMIT) {
  const seen = Number(candidateCount) || 0;
  const base = Number(steady) || DUE_LIMIT;
  if (seen >= DUE_CANDIDATES) {
    return Math.max(base, Math.min(BURST_LIMIT, DUE_CANDIDATES));
  }
  return base;
}

function isMissingColumn(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return (
    code === "42703" ||
    code === "PGRST204" ||
    code === "42P01" ||
    code === "PGRST205" ||
    /column .* does not exist|could not find the|does not exist|schema cache/i.test(message)
  );
}

function utf8Bytes(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value ?? null), "utf8");
  } catch {
    return 0;
  }
}

function passVolume(rows, dueRows) {
  return {
    legacyRows: Array.isArray(rows) ? rows.length : 0,
    pilotRows: Array.isArray(dueRows) ? dueRows.length : 0,
  };
}

async function columnsReady(supabase) {
  try {
    const { error } = await supabase.from(TABLE).select("welcome_due_at").limit(1);
    if (!error) {
      return true;
    }
    return !isMissingColumn(error);
  } catch {
    return false;
  }
}

async function centerIndexReady(supabase, centerId) {
  try {
    const { count, error } = await supabase
      .from(TABLE)
      .select("id", { count: "exact", head: true })
      .eq("center_id", String(centerId))
      .is("schedule_checked_at", null);
    if (error) {
      return false;
    }
    return count === 0;
  } catch {
    return false;
  }
}

async function indexCenterBatch(supabase, center, now) {
  const { data, error } = await supabase
    .from(TABLE)
    .select("id,center_id,data")
    .eq("center_id", String(center.id))
    .is("schedule_checked_at", null)
    .limit(INDEX_BATCH);
  if (error) {
    if (!isMissingColumn(error)) {
      console.error("[seya/due] index", error.message);
    }
    return false;
  }
  const { loadScheduleExtras } = require("./center-schedule");
  const extras = await loadScheduleExtras(supabase, center);
  for (const row of data || []) {
    if (String(row.center_id) !== String(center.id)) {
      continue;
    }
    const patch = scheduleColumns(row.data || {}, now, extras);
    const { error: writeError } = await supabase
      .from(TABLE)
      .update(patch)
      .eq("id", row.id)
      .eq("center_id", String(center.id));
    if (writeError) {
      if (!isMissingColumn(writeError)) {
        console.error("[seya/due] index write", writeError.message);
      }
      return false;
    }
  }
  return true;
}

async function listUncheckedCenters(supabase) {
  try {
    const { data, error } = await supabase
      .from(TABLE)
      .select("center_id")
      .is("schedule_checked_at", null)
      .limit(UNCHECKED_SCAN);
    if (error) {
      if (isMissingColumn(error)) {
        return { missing: true, saturated: false, ids: [] };
      }
      console.error("[seya/due] unchecked", error.message);
      return { missing: false, saturated: true, ids: [] };
    }
    const rows = data || [];
    return {
      missing: false,
      saturated: rows.length >= UNCHECKED_SCAN,
      ids: [...new Set(rows.map((row) => String(row.center_id || "")).filter(Boolean))],
    };
  } catch (error) {
    console.error("[seya/due] unchecked", error instanceof Error ? error.message : error);
    return { missing: false, saturated: true, ids: [] };
  }
}

/**
 * Un centre dont l'index est complet passe sur les échéances.
 * Trop de lignes encore à dater : tout le monde reste sur l'ancien parcours,
 * et le cron n'en date qu'un budget, pour finir dans la minute.
 */
async function splitCentersByIndex(supabase, centers) {
  const unchecked = await listUncheckedCenters(supabase);
  const list = (centers || []).filter((center) => center?.id);
  if (unchecked.missing) {
    return { ready: [], pending: list, columns: false, saturated: false };
  }
  if (unchecked.saturated) {
    return { ready: [], pending: list, columns: true, saturated: true };
  }
  const pendingIds = new Set(unchecked.ids);
  const ready = [];
  const pending = [];
  for (const center of list) {
    if (pendingIds.has(String(center.id))) {
      pending.push(center);
    } else {
      ready.push(center);
    }
  }
  return { ready, pending, columns: true, saturated: false };
}

async function indexPendingRows(supabase, now = new Date(), budget = INDEX_BUDGET) {
  const { data, error } = await supabase
    .from(TABLE)
    .select("id,center_id,data")
    .is("schedule_checked_at", null)
    .limit(budget);
  if (error) {
    if (!isMissingColumn(error)) {
      console.error("[seya/due] index", error.message);
    }
    return 0;
  }
  const { loadScheduleExtras } = require("./center-schedule");
  const extrasByCenter = new Map();
  let written = 0;
  for (const row of data || []) {
    const centerId = String(row.center_id || "");
    if (!centerId) {
      continue;
    }
    if (!extrasByCenter.has(centerId)) {
      extrasByCenter.set(centerId, await loadScheduleExtras(supabase, { id: centerId }));
    }
    const patch = scheduleColumns(row.data || {}, now, extrasByCenter.get(centerId));
    const { error: writeError } = await supabase
      .from(TABLE)
      .update(patch)
      .eq("id", row.id)
      .eq("center_id", centerId)
      .is("schedule_checked_at", null);
    if (writeError) {
      if (!isMissingColumn(writeError)) {
        console.error("[seya/due] index write", writeError.message);
      }
      return written;
    }
    written += 1;
  }
  return written;
}

/** Tant que l'index n'est pas fini, le centre reste sur l'ancien cron. */
async function preparePilotCenters(supabase, centers, now = new Date()) {
  const ready = [];
  if (!(await columnsReady(supabase))) {
    return { ready, columns: false };
  }
  for (const center of centers || []) {
    if (!center?.id) {
      continue;
    }
    if (await centerIndexReady(supabase, center.id)) {
      ready.push(String(center.id));
      continue;
    }
    await indexCenterBatch(supabase, center, now);
  }
  return { ready, columns: true };
}

async function claimRow(supabase, row, now = new Date()) {
  const lease = new Date(now.getTime() + CLAIM_MS).toISOString();
  const nowIso = now.toISOString();
  const { data, error } = await supabase
    .from(TABLE)
    .update({ claimed_until: lease })
    .eq("id", row.id)
    .eq("center_id", String(row.center_id))
    .or(`claimed_until.is.null,claimed_until.lt.${nowIso}`)
    .select("id");
  if (error || !Array.isArray(data) || data.length === 0) {
    return false;
  }
  return true;
}

async function releaseClaims(supabase, rows) {
  for (const row of rows || []) {
    if (!row?.id || !row?.center_id) {
      continue;
    }
    await supabase
      .from(TABLE)
      .update({ claimed_until: null })
      .eq("id", row.id)
      .eq("center_id", String(row.center_id));
  }
}

async function touchSchedule(supabase, center, conversations, now, extras) {
  const resolved =
    extras || (await require("./center-schedule").loadScheduleExtras(supabase, center));
  for (const conversation of conversations || []) {
    const patch = {
      ...scheduleColumns(conversation, now, resolved),
      claimed_until: null,
    };
    const phone = String(conversation?.phone || "").replace(/\D/g, "").slice(-9);
    let query = supabase.from(TABLE).update(patch).eq("center_id", String(center.id));
    if (phone.length >= 9) {
      query = query.eq("phone_last9", phone);
    } else if (conversation?.leadId) {
      query = query.eq("lead_id", String(conversation.leadId));
    } else {
      continue;
    }
    const { error } = await query;
    if (error && !isMissingColumn(error)) {
      console.error("[seya/due] schedule", error.message);
    }
  }
}

async function writePilotConversations(supabase, center, conversations, now = new Date()) {
  const { mirrorConversationKey } = require("./conversation-mirror");
  const versions = new Map();
  for (const item of conversations || []) {
    const key = mirrorConversationKey(item);
    if (!key) {
      continue;
    }
    const { data } = await supabase
      .from(TABLE)
      .select("updated_at")
      .eq("center_id", String(center.id))
      .eq("conversation_key", key)
      .maybeSingle();
    if (data?.updated_at) {
      versions.set(key, String(data.updated_at));
    }
  }
  const extras = await require("./center-schedule").loadScheduleExtras(supabase, center);
  const wrote = await writeConversationRows(supabase, center.id, versions, conversations, {
    decorate: (item) => ({
      ...scheduleColumns(item, now, extras),
      claimed_until: null,
    }),
  });
  if (wrote?.ok) {
    await touchSchedule(supabase, center, conversations, now, extras);
  }
  return wrote;
}

function shareDueRows(rows, limit) {
  const cap = Math.max(0, Number(limit) || 0);
  const groups = new Map();
  for (const row of rows || []) {
    const id = String(row?.center_id || "");
    const list = groups.get(id) || [];
    list.push(row);
    groups.set(id, list);
  }
  const picked = [];
  let moved = true;
  while (moved && picked.length < cap) {
    moved = false;
    for (const list of groups.values()) {
      if (picked.length >= cap || !list.length) {
        continue;
      }
      picked.push(list.shift());
      moved = true;
    }
  }
  return picked;
}

async function readDueColumn(supabase, centerIds, now, column, limit) {
  const iso = now.toISOString();
  const ids = centerIds.map((id) => String(id));
  let query = supabase
    .from(TABLE)
    .select("id,center_id,welcome_due_at,relance_due_at,claimed_until")
    .lte(column, iso)
    .or(`claimed_until.is.null,claimed_until.lt.${iso}`)
    .order(column, { ascending: true, nullsFirst: false });
  if (ids.length && ids.length <= DUE_IN_LIMIT) {
    query = query.in("center_id", ids);
  }
  const { data, error } = await query.limit(limit);
  if (error) {
    if (isMissingColumn(error)) {
      return { rows: [], missing: true };
    }
    throw new Error(error.message);
  }
  return { rows: data || [], missing: false };
}

async function hydrateDueRows(supabase, rows) {
  const ids = [...new Set((rows || []).map((row) => String(row?.id || "")).filter(Boolean))];
  if (!ids.length) {
    return [];
  }
  const { data, error } = await supabase
    .from(TABLE)
    .select("id,center_id,conversation_key,data,welcome_due_at,relance_due_at,claimed_until")
    .in("id", ids);
  if (error) {
    if (isMissingColumn(error)) {
      return null;
    }
    throw new Error(error.message);
  }
  const byId = new Map((data || []).map((row) => [String(row.id), row]));
  return rows.map((row) => byId.get(String(row.id))).filter(Boolean);
}

async function loadDueRows(supabase, centerIds, now, fullPass) {
  const allowed = new Set(centerIds.map((id) => String(id)));
  let chosen = [];
  if (!fullPass) {
    const loaded = await readDueColumn(supabase, centerIds, now, "welcome_due_at", DUE_CANDIDATES);
    if (loaded.missing) {
      return { rows: [], missing: true };
    }
    chosen = shareDueRows(selectDue(loaded.rows, now, allowed), dueTake(loaded.rows.length));
  } else {
    const [welcomes, relances] = await Promise.all([
      readDueColumn(supabase, centerIds, now, "welcome_due_at", DUE_CANDIDATES),
      readDueColumn(supabase, centerIds, now, "relance_due_at", DUE_CANDIDATES),
    ]);
    if (welcomes.missing || relances.missing) {
      return { rows: [], missing: true };
    }
    const piled =
      welcomes.rows.length >= DUE_CANDIDATES || relances.rows.length >= DUE_CANDIDATES;
    const cap = piled ? BURST_LIMIT : DUE_LIMIT;
    const half = Math.floor(cap / 2);
    const seen = new Set();
    for (const row of [
      ...shareDueRows(selectDue(welcomes.rows, now, allowed), half),
      ...shareDueRows(selectDue(relances.rows, now, allowed), half),
    ]) {
      const id = String(row?.id || "");
      if (!id || seen.has(id)) {
        continue;
      }
      seen.add(id);
      chosen.push(row);
    }
  }
  const rows = await hydrateDueRows(supabase, chosen);
  if (!rows) {
    return { rows: [], missing: true };
  }
  return { rows, missing: false };
}

async function readHead(supabase, centerId) {
  const { loadCenterHead } = require("./conversation-source");
  const head = await loadCenterHead(supabase, centerId);
  if (head?.settings && typeof head.settings === "object") {
    const seya = head.settings.seya && typeof head.settings.seya === "object" ? head.settings.seya : {};
    return { settings: head.settings, seya };
  }
  const { data, error } = await supabase
    .from("centers")
    .select("settings")
    .eq("id", centerId)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  const settings = data?.settings && typeof data.settings === "object" ? data.settings : {};
  const seya = settings.seya && typeof settings.seya === "object" ? settings.seya : {};
  return { settings, seya };
}

async function runPilotDuePass(supabase, centers, now = new Date(), req) {
  const ids = (centers || []).map((center) => String(center.id)).filter(Boolean);
  if (!ids.length) {
    return { handled: false, sent: [], failed: 0, rowsRead: 0 };
  }
  const { isFullRelancePass, relanceCenter } = require("./relance");
  const { sendDueWelcomes } = require("./welcome");
  const fullPass = isFullRelancePass(now, req);
  const loaded = await loadDueRows(supabase, ids, now, fullPass);
  if (loaded.missing) {
    return { handled: false, sent: [], failed: 0, rowsRead: 0 };
  }
  const byCenter = new Map();
  for (const row of loaded.rows) {
    if (!ids.includes(String(row.center_id))) {
      continue;
    }
    const list = byCenter.get(String(row.center_id)) || [];
    list.push(row);
    byCenter.set(String(row.center_id), list);
  }
  const sent = [];
  let failed = 0;
  let graph = "";
  let bytesRead = utf8Bytes(loaded.rows);
  let uncertain = 0;
  let pending = 0;
  for (const center of centers || []) {
    const rows = byCenter.get(String(center.id)) || [];
    if (!rows.length) {
      continue;
    }
    const claimed = [];
    for (const row of rows) {
      if (await claimRow(supabase, row, now)) {
        claimed.push(row);
      }
    }
    if (!claimed.length) {
      continue;
    }
    try {
      const head = await readHead(supabase, center.id);
      bytesRead += utf8Bytes(head.settings);
      const conversations = claimed.map((row) => ({
        ...(row.data && typeof row.data === "object" ? row.data : {}),
        centerId: String(center.id),
        conversationKey: row.conversation_key,
      }));
      try {
        const { resumeStoredFailures } = require("./whatsapp");
        await resumeStoredFailures(supabase, conversations, now);
      } catch (resumeError) {
        console.error(
          "[seya/inbound] reprise",
          resumeError instanceof Error ? resumeError.message : "reprise",
        );
      }
      const { deliverDueAutomations } = require("./automation-send");
      await deliverDueAutomations(supabase, { ...center, settings: head.settings }, conversations, now);
      for (const conversation of conversations) {
        delete conversation.conversationKey;
      }
      const preloaded = {
        pilot: true,
        settings: head.settings,
        seya: { ...head.seya, conversations },
      };
      const welcomed = await sendDueWelcomes(
        supabase,
        { ...center, settings: head.settings },
        undefined,
        now,
        preloaded,
      );
      uncertain += welcomed?.uncertain || 0;
      pending += welcomed?.pending || 0;
      failed += Number(welcomed?.failed) || 0;
      if (!graph && welcomed?.graph) graph = welcomed.graph;
      sent.push(...(welcomed || []).map((item) => ({ ...item, kind: "welcome" })));
      if (fullPass) {
        const relanced = await relanceCenter(
          supabase,
          { ...center, settings: head.settings },
          now,
          preloaded,
        );
        uncertain += relanced?.uncertain || 0;
        pending += relanced?.pending || 0;
        failed += Number(relanced?.failed) || 0;
        if (!graph && relanced?.graph) graph = relanced.graph;
        sent.push(...(relanced || []));
      } else {
        await touchSchedule(supabase, center, preloaded.seya.conversations, now);
      }
    } catch (error) {
      failed += 1;
      console.error("[seya/due] center", center.id, error instanceof Error ? error.message : error);
      await releaseClaims(supabase, claimed);
    }
  }
  return {
    handled: true,
    sent,
    failed,
    rowsRead: loaded.rows.length,
    bytesRead,
    fullPass,
    uncertain,
    pending,
    graph,
  };
}

function anomalyOf(row) {
  const failed = Number(row?.failed);
  const note = String(row?.note || "");
  if (Number.isFinite(failed) && failed > 0) {
    return "failed";
  }
  if (/pilot_error|refused_too_many_pilots/.test(note)) {
    return "pilot";
  }
  return "";
}

function metricPayload(row, path) {
  return {
    job: String(row?.job || "seya"),
    path: String(path || row?.path || "legacy"),
    finished_at: new Date().toISOString(),
    centers: Number.isFinite(row?.centers) ? row.centers : null,
    rows_read: Number.isFinite(row?.rowsRead) ? row.rowsRead : null,
    bytes_read: Number.isFinite(row?.bytesRead) ? row.bytesRead : null,
    sent: Number.isFinite(row?.sent) ? row.sent : null,
    failed: Number.isFinite(row?.failed) ? row.failed : null,
    note: String(row?.note || "").slice(0, 300) || null,
  };
}

async function recordJobMetric(supabase, row) {
  if (!supabase?.from || Date.now() < metricsDownUntil) {
    return;
  }
  try {
    const { error } = await supabase.from(METRICS).insert(metricPayload(row));
    if (error) {
      if (isMissingColumn(error)) {
        metricsDownUntil = Date.now() + 10 * 60 * 1000;
      }
      return;
    }
    const anomaly = anomalyOf(row);
    if (!anomaly) {
      return;
    }
    const alert = await supabase.from(METRICS).insert(
      metricPayload(
        { ...row, note: `${anomaly} ${String(row?.note || "")}`.trim() },
        "alert",
      ),
    );
    if (alert?.error && isMissingColumn(alert.error)) {
      metricsDownUntil = Date.now() + 10 * 60 * 1000;
    }
  } catch {
    metricsDownUntil = Date.now() + 10 * 60 * 1000;
  }
}

function resetMetricsBackoff() {
  metricsDownUntil = 0;
}

module.exports = {
  BURST_LIMIT,
  DUE_CANDIDATES,
  DUE_LIMIT,
  dueTake,
  INDEX_BUDGET,
  centerIndexReady,
  claimRow,
  loadDueRows,
  shareDueRows,
  columnsReady,
  indexCenterBatch,
  indexPendingRows,
  passVolume,
  splitCentersByIndex,
  preparePilotCenters,
  anomalyOf,
  recordJobMetric,
  utf8Bytes,
  releaseClaims,
  resetMetricsBackoff,
  runPilotDuePass,
  touchSchedule,
  writePilotConversations,
};
