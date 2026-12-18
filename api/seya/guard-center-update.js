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

function guardedUpdate(originalFrom, values, options) {
  const filters = [];
  let selectColumns = null;
  let mode = null;

  async function execute() {
    const idFilter = filters.find((filter) => filter[0] === "eq" && filter[1] === "id");
    let nextValues = values;
    if (idFilter) {
      const read = await originalFrom("centers")
        .select("settings")
        .eq("id", idFilter[2])
        .maybeSingle();
      if (read?.error) {
        return { data: null, error: read.error };
      }
      if (read?.data) {
        nextValues = {
          ...values,
          settings: preserveCenterSettings(read.data.settings, values.settings),
        };
      }
    }
    let query = originalFrom("centers").update(nextValues, options);
    for (const [method, column, value] of filters) {
      query = query[method](column, value);
    }
    if (selectColumns != null) {
      query = query.select(selectColumns);
    }
    if (mode) {
      query = query[mode]();
    }
    return query;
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
      return guardedUpdate(originalFrom, values, options);
    };
    return query;
  };
  Object.defineProperty(client, "__seyaSettingsGuard", { value: true });
  return client;
}

module.exports = {
  preserveCenterSettings,
  wrapCenterSettingsClient,
};
