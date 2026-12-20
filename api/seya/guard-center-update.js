const { keepFilledSeya } = require("./settings-patch");
const { applySeyaBlockProtection } = require("./protect-quota");

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function preserveCenterSettings(stored, next) {
  const current = asRecord(stored);
  const draft = { ...asRecord(next) };
  const incoming = asRecord(draft.seya);
  const kept = keepFilledSeya(asRecord(current.seya), incoming);
  if (Object.prototype.hasOwnProperty.call(incoming, "conversations")) {
    kept.conversations = incoming.conversations;
  }
  draft.seya = kept;
  if (!Array.isArray(draft.seyaHistory) && Array.isArray(current.seyaHistory)) {
    draft.seyaHistory = current.seyaHistory;
  }
  return applySeyaBlockProtection(current, draft);
}

function isPlain(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  if (!isPlain(value)) {
    return JSON.stringify(value) ?? "null";
  }
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
    .join(",")}}`;
}

function deepMerge(base, patch) {
  if (!isPlain(patch)) {
    return patch;
  }
  const out = isPlain(base) ? { ...base } : {};
  for (const key of Object.keys(patch)) {
    const value = patch[key];
    if (value === undefined) {
      continue;
    }
    out[key] = isPlain(value) && isPlain(out[key]) ? deepMerge(out[key], value) : value;
  }
  return out;
}

function deepDiff(before, after) {
  if (!isPlain(after)) {
    return after;
  }
  if (!isPlain(before)) {
    return after;
  }
  const patch = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const hasAfter = Object.prototype.hasOwnProperty.call(after, key);
    if (!hasAfter) {
      continue;
    }
    const hasBefore = Object.prototype.hasOwnProperty.call(before, key);
    if (hasBefore && stableStringify(before[key]) === stableStringify(after[key])) {
      continue;
    }
    if (isPlain(after[key]) && hasBefore && isPlain(before[key])) {
      const child = deepDiff(before[key], after[key]);
      if (isPlain(child) && Object.keys(child).length === 0) {
        continue;
      }
      patch[key] = child;
    } else {
      patch[key] = after[key];
    }
  }
  return patch;
}

const DECLARED_ONLY = new Set(["seya", "seyaQuota", "seyaHistory"]);
const baselines = new WeakMap();
const patches = new WeakMap();
let rpcMode = "unknown";

function withSettingsBaseline(settings, baseline) {
  if (isPlain(settings) && isPlain(baseline)) {
    baselines.set(settings, baseline);
  }
  return settings;
}

function withSettingsPatch(settings, patch) {
  if (isPlain(settings) && isPlain(patch)) {
    patches.set(settings, patch);
  }
  return settings;
}

function teamUpdatedAt(team) {
  const value = Number(asRecord(team).updatedAt || 0);
  return Number.isFinite(value) ? value : 0;
}

function dropStaleTeamPatch(patch, stored) {
  const next = isPlain(patch) ? { ...patch } : patch;
  if (!isPlain(next) || !isPlain(next.agenda) || !Object.prototype.hasOwnProperty.call(next.agenda, "team")) {
    return next;
  }
  const incoming = asRecord(next.agenda.team);
  const current = asRecord(asRecord(stored).agenda).team;
  const storedTeam = asRecord(current);
  const storedHasTeam =
    Array.isArray(storedTeam.practitioners) && storedTeam.practitioners.length > 0;
  if (storedHasTeam && teamUpdatedAt(incoming) <= teamUpdatedAt(storedTeam)) {
    const agenda = { ...next.agenda };
    delete agenda.team;
    if (Object.keys(agenda).length === 0) {
      delete next.agenda;
    } else {
      next.agenda = agenda;
    }
  }
  return next;
}

function intendedPatch(values) {
  const settings = isPlain(values) ? values.settings : null;
  const markedPatch = isPlain(settings) ? patches.get(settings) : null;
  if (isPlain(markedPatch)) {
    return markedPatch;
  }
  const markedBaseline = isPlain(settings) ? baselines.get(settings) : null;
  if (isPlain(markedBaseline) && isPlain(settings)) {
    return deepDiff(markedBaseline, settings);
  }
  if (isPlain(values?.settingsPatch)) {
    return values.settingsPatch;
  }
  if (isPlain(values?.settingsBaseline) && isPlain(settings)) {
    return deepDiff(values.settingsBaseline, settings);
  }
  const keys = isPlain(settings) ? Object.keys(settings) : [];
  if (keys.length === 1 && !DECLARED_ONLY.has(keys[0])) {
    return settings;
  }
  return null;
}

function isMissingRpc(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return (
    code === "PGRST202" ||
    code === "42883" ||
    (/bookea_patch_center_settings/i.test(message) &&
      /not find|does not exist|schema cache/i.test(message))
  );
}

function isPatchRequired(error) {
  return /settings_patch_required/i.test(String(error?.message || ""));
}

function resultShape(id, mode, selectColumns) {
  if (mode === "maybeSingle" || mode === "single") {
    return { data: { id }, error: null };
  }
  if (selectColumns != null) {
    return { data: [{ id }], error: null };
  }
  return { data: null, error: null };
}

function columnPayload(values) {
  const payload = { ...asRecord(values) };
  delete payload.settings;
  delete payload.settingsBaseline;
  delete payload.settingsPatch;
  return payload;
}

function guardedUpdate(client, originalFrom, values, options) {
  const filters = [];
  let selectColumns = null;
  let mode = null;

  async function writeColumns(id) {
    const payload = columnPayload(values);
    if (Object.keys(payload).length === 0) {
      return { data: { id }, error: null };
    }
    if (!Object.prototype.hasOwnProperty.call(payload, "updated_at")) {
      payload.updated_at = new Date().toISOString();
    }
    let query = originalFrom("centers").update(payload, options).eq("id", id);
    for (const [method, column, value] of filters) {
      if (column === "id" || column === "settings" || column === "updated_at") {
        continue;
      }
      query = query[method](column, value);
    }
    const result = typeof query.then === "function" ? await query : { error: null };
    return result?.error ? { data: null, error: result.error } : { data: { id }, error: null };
  }

  async function tryRpc(id, patch) {
    if (typeof client?.rpc !== "function") {
      return { ok: false, missing: true };
    }
    const rpc = await client.rpc("bookea_patch_center_settings", {
      p_center_id: id,
      p_patch: patch,
    });
    if (!rpc?.error) {
      rpcMode = "ready";
      const columns = await writeColumns(id);
      if (columns.error) {
        return { ok: false, missing: false, error: columns.error };
      }
      return { ok: true };
    }
    if (isMissingRpc(rpc.error)) {
      rpcMode = "missing";
      return { ok: false, missing: true };
    }
    return { ok: false, missing: false, error: rpc.error };
  }

  async function writeDirect(id, patch) {
    let last = { data: null, error: { message: "settings_write_conflict" } };
    for (let attempt = 0; attempt < 4; attempt += 1) {
      let read = await originalFrom("centers")
        .select("settings, updated_at")
        .eq("id", id)
        .maybeSingle();
      if (read?.error && /updated_at/i.test(String(read.error.message || ""))) {
        read = await originalFrom("centers").select("settings").eq("id", id).maybeSingle();
      }
      if (read?.error) {
        return { data: null, error: read.error };
      }
      if (!read?.data) {
        return { data: null, error: { message: "center_not_found" } };
      }
      const latest = asRecord(read.data.settings);
      const safePatch = dropStaleTeamPatch(patch, latest);
      if (!isPlain(safePatch) || Object.keys(safePatch).length === 0) {
        return resultShape(id, mode, selectColumns);
      }
      const nextSettings = preserveCenterSettings(latest, deepMerge(latest, safePatch));
      const extras = columnPayload(values);
      const settingsChanged = stableStringify(nextSettings) !== stableStringify(latest);
      if (!settingsChanged && Object.keys(extras).length === 0) {
        return resultShape(id, mode, selectColumns);
      }
      const payload = { ...extras };
      if (settingsChanged) {
        payload.settings = nextSettings;
      }
      if (
        !Object.prototype.hasOwnProperty.call(payload, "updated_at") &&
        read.data.updated_at
      ) {
        payload.updated_at = new Date().toISOString();
      }
      let query = originalFrom("centers").update(payload, options).eq("id", id);
      if (read.data.updated_at) {
        query = query.eq("updated_at", read.data.updated_at);
      }
      for (const [method, column, value] of filters) {
        if (column === "id" || column === "updated_at" || column === "settings") {
          continue;
        }
        query = query[method](column, value);
      }
      if (typeof query.select === "function") {
        query = query.select("id");
      }
      const result =
        typeof query.maybeSingle === "function" ? await query.maybeSingle() : await query;
      if (result?.error) {
        return result;
      }
      const wrote = Array.isArray(result?.data) ? result.data.length > 0 : Boolean(result?.data?.id);
      if (wrote || !read.data.updated_at) {
        return resultShape(id, mode, selectColumns);
      }
      last = { data: null, error: null };
    }
    return { data: null, error: null };
  }

  async function currentSettings(id) {
    const read = await originalFrom("centers").select("settings").eq("id", id).maybeSingle();
    if (read?.error) {
      return { error: read.error };
    }
    return { settings: asRecord(read?.data?.settings) };
  }

  async function execute() {
    const idFilter = filters.find((filter) => filter[0] === "eq" && filter[1] === "id");
    let patch = intendedPatch(values);
    if (!idFilter) {
      return { data: null, error: { message: "center_id_required" } };
    }
    if (patch == null) {
      return { data: null, error: { message: "settings_patch_required" } };
    }
    const id = idFilter[2];
    if (isPlain(patch.agenda) && Object.prototype.hasOwnProperty.call(patch.agenda, "team")) {
      const latest = await currentSettings(id);
      if (latest.error) {
        return { data: null, error: latest.error };
      }
      patch = dropStaleTeamPatch(patch, latest.settings);
      if (!isPlain(patch) || Object.keys(patch).length === 0) {
        return resultShape(id, mode, selectColumns);
      }
    }
    if (rpcMode !== "missing") {
      const rpc = await tryRpc(id, patch);
      if (rpc.ok) {
        return resultShape(id, mode, selectColumns);
      }
      if (!rpc.missing) {
        return { data: null, error: rpc.error };
      }
    }
    const direct = await writeDirect(id, patch);
    if (direct?.error && isPatchRequired(direct.error)) {
      rpcMode = "unknown";
      const rpc = await tryRpc(id, patch);
      if (rpc.ok) {
        return resultShape(id, mode, selectColumns);
      }
      if (rpc.error) {
        return { data: null, error: rpc.error };
      }
    }
    return direct;
  }

  const chain = {
    eq(column, value) {
      filters.push(["eq", column, value]);
      return chain;
    },
    neq(column, value) {
      filters.push(["neq", column, value]);
      return chain;
    },
    select(columns) {
      selectColumns = columns == null ? "*" : columns;
      return chain;
    },
    maybeSingle() {
      mode = "maybeSingle";
      return chain;
    },
    single() {
      mode = "single";
      return chain;
    },
    throwOnError() {
      return chain;
    },
    then(resolve, reject) {
      return execute().then(resolve, reject);
    },
    catch(reject) {
      return execute().catch(reject);
    },
    finally(callback) {
      return execute().finally(callback);
    },
  };
  return chain;
}

function wrapCenterSettingsClient(client) {
  if (!client || client.__seyaSettingsGuard || typeof client.from !== "function") {
    return client;
  }
  const originalFrom = client.from.bind(client);
  client.from = (table) => {
    const query = originalFrom(table);
    if (table !== "centers" || typeof query?.update !== "function") {
      return query;
    }
    const originalUpdate = query.update.bind(query);
    query.update = (values, options) => {
      if (
        !values ||
        typeof values !== "object" ||
        !Object.prototype.hasOwnProperty.call(values, "settings")
      ) {
        return originalUpdate(values, options);
      }
      return guardedUpdate(client, originalFrom, values, options);
    };
    return query;
  };
  Object.defineProperty(client, "__seyaSettingsGuard", { value: true });
  return client;
}

module.exports = {
  deepDiff,
  deepMerge,
  preserveCenterSettings,
  dropStaleTeamPatch,
  withSettingsBaseline,
  withSettingsPatch,
  wrapCenterSettingsClient,
};
