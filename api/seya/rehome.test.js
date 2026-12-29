const test = require("node:test");
const assert = require("node:assert/strict");
const { createRehomeHandler } = require("./rehome");

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    end() {
      return this;
    },
  };
}

test("rehome refuse un appel sans centre ni numéro", async () => {
  const handler = createRehomeHandler({
    createSupabase: () => ({}),
    canUseCenter: async () => ({ userId: "u1" }),
    rehomePhone: async () => {
      throw new Error("ne doit pas être appelé");
    },
  });
  const res = mockRes();
  await handler({ method: "POST", body: {}, socket: {} }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "center_and_phone_required");
});

test("rehome refuse un appel non authentifié", async () => {
  let called = false;
  const handler = createRehomeHandler({
    createSupabase: () => ({}),
    canUseCenter: async () => null,
    rehomePhone: async () => {
      called = true;
      return { moved: [] };
    },
  });
  const res = mockRes();
  await handler(
    {
      method: "POST",
      body: { centerId: "center-1", phone: "0611223344" },
      headers: {},
      socket: {},
    },
    res,
  );
  assert.equal(res.statusCode, 401);
  assert.equal(called, false);
});

test("rehome authentifié ne rattache que le prospect du centre demandé", async () => {
  const calls = [];
  const handler = createRehomeHandler({
    createSupabase: () => ({ id: "db" }),
    canUseCenter: async (_supabase, _req, centerId) =>
      centerId === "center-1" ? { userId: "u1" } : null,
    rehomePhone: async (_supabase, phone, centerId) => {
      calls.push({ phone, centerId });
      return { moved: [{ phone: "611223344", from: "center-2", to: "center-1" }] };
    },
  });
  const res = mockRes();
  await handler(
    {
      method: "POST",
      body: { centerId: "center-1", phone: "0611223344" },
      headers: { authorization: "Bearer token" },
      socket: { remoteAddress: "127.0.0.1" },
    },
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.moved, 1);
  assert.deepEqual(calls, [{ phone: "0611223344", centerId: "center-1" }]);
});
