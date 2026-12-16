const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { deliverOnce, replyDedupeKey } = require("./outbound-receipt");

function filtersMatch(row, filters) {
  return filters.every(([column, value]) =>
    Array.isArray(value) ? value.includes(row[column]) : row[column] === value,
  );
}

function receiptClient(missing = false) {
  const rows = new Map();
  let sends = 0;
  function idOf(row) {
    return `${row.center_id}|${row.dedupe_key}`;
  }
  function from() {
    const state = { filters: [], patch: null, insertRow: null };
    const api = {
      insert(row) {
        state.insertRow = row;
        return api;
      },
      update(patch) {
        state.patch = patch;
        return api;
      },
      select() {
        return api;
      },
      eq(column, value) {
        state.filters.push([column, value]);
        return api;
      },
      in(column, value) {
        state.filters.push([column, value]);
        return api;
      },
      maybeSingle() {
        return Promise.resolve(apply(state));
      },
    };
    return api;
  }
  function apply(state) {
    if (missing) {
      return { data: null, error: { code: "PGRST205", message: "schema cache" } };
    }
    if (state.insertRow) {
      const id = idOf(state.insertRow);
      if (rows.has(id)) {
        return { data: null, error: { code: "23505", message: "duplicate" } };
      }
      rows.set(id, { ...state.insertRow });
      return { data: { ...rows.get(id) }, error: null };
    }
    const center = state.filters.find((item) => item[0] === "center_id")?.[1];
    const dedupe = state.filters.find((item) => item[0] === "dedupe_key")?.[1];
    const row = rows.get(`${center}|${dedupe}`);
    if (state.patch) {
      if (!row || !filtersMatch(row, state.filters)) {
        return { data: null, error: null };
      }
      Object.assign(row, state.patch);
      return { data: { ...row }, error: null };
    }
    return { data: row ? { ...row } : null, error: null };
  }
  return {
    from,
    rows,
    async send() {
      sends += 1;
      return { sent: true, providerId: "meta-1" };
    },
    sentCount() {
      return sends;
    },
  };
}

describe("accusé d'envoi WhatsApp", () => {
  it("envoie comme aujourd'hui si la table n'existe pas", async () => {
    const client = receiptClient(true);
    const result = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "welcome:phone:1",
      purpose: "welcome",
      send: () => client.send(),
    });
    assert.equal(result.sent, true);
    assert.equal(client.sentCount(), 1);
    assert.equal(result.recovered, undefined);
  });

  it("n'appelle pas Meta une seconde fois si l'enregistrement de la conversation a été coupé", async () => {
    const client = receiptClient();
    const first = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "relance:phone:1:1",
      purpose: "relance",
      send: () => client.send(),
    });
    assert.equal(first.sent, true);
    assert.equal(client.rows.get("nord|relance:phone:1:1").status, "sent");
    const second = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "relance:phone:1:1",
      purpose: "relance",
      send: () => client.send(),
    });
    assert.equal(second.sent, true);
    assert.equal(second.recovered, true);
    assert.equal(client.sentCount(), 1);
  });

  it("laisse chaque centre envoyer le sien", async () => {
    const client = receiptClient();
    await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "welcome:phone:9",
      purpose: "welcome",
      send: () => client.send(),
    });
    const other = await deliverOnce({
      supabase: client,
      centerId: "sud",
      dedupeKey: "welcome:phone:9",
      purpose: "welcome",
      send: () => client.send(),
    });
    assert.equal(other.recovered, undefined);
    assert.equal(client.sentCount(), 2);
    assert.equal(client.rows.size, 2);
  });

  it("ne renvoie pas un appel encore en cours, ni un appel resté sans réponse", async () => {
    const client = receiptClient();
    const now = new Date("2026-06-10T08:00:00.000Z");
    client.rows.set("nord|reply:m1:abc", {
      center_id: "nord",
      dedupe_key: "reply:m1:abc",
      status: "calling",
      started_at: now.toISOString(),
    });
    const pending = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "reply:m1:abc",
      purpose: "reply",
      now,
      send: () => client.send(),
    });
    assert.equal(pending.pending, true);
    assert.equal(client.sentCount(), 0);

    client.rows.set("nord|reply:m2:abc", {
      center_id: "nord",
      dedupe_key: "reply:m2:abc",
      status: "calling",
      started_at: new Date(now.getTime() - 3 * 60 * 1000).toISOString(),
    });
    const uncertain = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "reply:m2:abc",
      purpose: "reply",
      now,
      send: () => client.send(),
    });
    assert.equal(uncertain.uncertain, true);
    assert.equal(client.sentCount(), 0);
    assert.equal(replyDedupeKey("m1", "Bonjour Léa").startsWith("reply:m1:"), true);
  });

  it("vérifie le fil avant un second essai, et n'en fait qu'un", async () => {
    const client = receiptClient();
    const now = new Date("2026-06-10T08:00:00.000Z");
    const stale = new Date(now.getTime() - 3 * 60 * 1000).toISOString();
    client.rows.set("nord|relance:phone:1:1", {
      center_id: "nord",
      dedupe_key: "relance:phone:1:1",
      status: "calling",
      attempts: 1,
      started_at: stale,
    });
    const found = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "relance:phone:1:1",
      purpose: "relance",
      now,
      confirm: async () => "found",
      send: () => client.send(),
    });
    assert.equal(found.alreadyStored, true);
    assert.equal(client.sentCount(), 0);
    assert.equal(client.rows.get("nord|relance:phone:1:1").status, "sent");

    client.rows.set("nord|relance:phone:2:1", {
      center_id: "nord",
      dedupe_key: "relance:phone:2:1",
      status: "calling",
      attempts: 1,
      started_at: stale,
    });
    const missing = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "relance:phone:2:1",
      purpose: "relance",
      now,
      confirm: async () => "missing",
      send: () => client.send(),
    });
    assert.equal(missing.sent, true);
    assert.equal(client.sentCount(), 1);
    assert.equal(client.rows.get("nord|relance:phone:2:1").status, "sent");

    client.rows.set("nord|relance:phone:2:1", {
      center_id: "nord",
      dedupe_key: "relance:phone:2:1",
      status: "calling",
      attempts: 2,
      started_at: stale,
    });
    const second = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "relance:phone:2:1",
      purpose: "relance",
      now,
      confirm: async () => "missing",
      send: () => client.send(),
    });
    assert.equal(second.uncertain, true);
    assert.equal(client.sentCount(), 1);

    client.rows.set("sud|relance:phone:3:1", {
      center_id: "sud",
      dedupe_key: "relance:phone:3:1",
      status: "calling",
      attempts: 1,
      started_at: stale,
    });
    const unknown = await deliverOnce({
      supabase: client,
      centerId: "sud",
      dedupeKey: "relance:phone:3:1",
      purpose: "relance",
      now,
      confirm: async () => "unknown",
      send: () => client.send(),
    });
    assert.equal(unknown.uncertain, true);
    assert.equal(client.sentCount(), 1);
    assert.equal(client.rows.get("sud|relance:phone:3:1").status, "calling");
  });

  it("retombe sur l'envoi actuel si le client ne sait pas réserver", async () => {
    let sends = 0;
    const result = await deliverOnce({
      supabase: {
        from() {
          return { insert: async () => ({ error: null }) };
        },
      },
      centerId: "nord",
      dedupeKey: "welcome:phone:1",
      purpose: "welcome",
      send: async () => {
        sends += 1;
        return { sent: true };
      },
    });
    assert.equal(result.sent, true);
    assert.equal(sends, 1);
  });

  it("suspend douze heures un rejet définitif et garde la relance pour un essai plus tard", async () => {
    const client = receiptClient();
    const now = new Date("2026-12-16T10:00:00Z");
    let sends = 0;
    const send = () => {
      sends += 1;
      return { sent: false, permanent: true, code: 131009, cause: "param_invalid" };
    };
    const first = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "welcome:lead-1",
      purpose: "welcome",
      now,
      send,
    });
    assert.equal(first.permanent, true);
    assert.equal(client.rows.get("nord|welcome:lead-1").status, "parked");
    const second = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "welcome:lead-1",
      purpose: "welcome",
      now: new Date(now.getTime() + 60 * 1000),
      send,
    });
    assert.equal(second.pending, true);
    assert.equal(sends, 1);
    const later = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "welcome:lead-1",
      purpose: "welcome",
      now: new Date(now.getTime() + 13 * 60 * 60 * 1000),
      send: () => {
        sends += 1;
        return { sent: true, providerId: "meta-2" };
      },
    });
    assert.equal(later.sent, true);
    assert.equal(sends, 2);
  });

  it("après l'essai des douze heures, un rejet définitif n'est plus renvoyé", async () => {
    const client = receiptClient();
    const now = new Date("2026-12-16T10:00:00Z");
    let sends = 0;
    const send = () => {
      sends += 1;
      return { sent: false, permanent: true, code: 131009, cause: "param_invalid" };
    };
    await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "relance:lead-9:2",
      purpose: "relance",
      now,
      send,
    });
    const retry = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "relance:lead-9:2",
      purpose: "relance",
      now: new Date(now.getTime() + 13 * 60 * 60 * 1000),
      send,
    });
    assert.equal(sends, 2);
    assert.equal(retry.needsCorrection, true);
    assert.equal(client.rows.get("nord|relance:lead-9:2").status, "needs_correction");
    const again = await deliverOnce({
      supabase: client,
      centerId: "nord",
      dedupeKey: "relance:lead-9:2",
      purpose: "relance",
      now: new Date(now.getTime() + 48 * 60 * 60 * 1000),
      send,
    });
    assert.equal(again.needsCorrection, true);
    assert.equal(again.sent, false);
    assert.equal(sends, 2);
  });
});
