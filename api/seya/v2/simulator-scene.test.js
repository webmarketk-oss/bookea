const assert = require("node:assert/strict");
const test = require("node:test");
const { policyFromCenter } = require("./policy");
const { handleSimulate, runTurn } = require("./simulate");

const NOW = "2026-12-16T09:00:00.000Z";

function center(extra = {}) {
  return {
    id: "center-a",
    name: "Centre A",
    slug: "centre-a",
    city: "Vichy",
    settings: {
      agenda: {
        hours: [1, 2, 3, 4, 5].map((weekday) => ({
          weekday,
          startTime: "09:30",
          endTime: "18:00",
          closed: false,
        })),
      },
      public: {
        services: [{ name: "Soin visage", price: 49, duration: 45, visible: true }],
      },
      seya: {
        seyaMission: "qualify_callback",
        brief: "Ne jamais proposer le samedi.",
        negotiation: {
          enabled: false,
          commercialEnabled: extra.commercialEnabled === true,
          maxDiscountPercent: extra.maxDiscountPercent || 0,
          paymentOptions: "Règlement en 4 fois.",
        },
        confirmation: { enabled: false, instructions: "Confirmer avec le prénom." },
        recovery: { cancelEnabled: false, noShowEnabled: false, cancelTemplate: "" },
      },
    },
  };
}

function env() {
  let calls = 0;
  return {
    calls: () => calls,
    fetchImpl() {
      calls += 1;
      throw new Error("réseau interdit");
    },
  };
}

test("l'aperçu n'appelle pas le modèle et n'ouvre pas une option fermée", async () => {
  const source = center();
  const policy = policyFromCenter(source);
  const runtime = env();
  const closed = await runTurn({
    policy,
    seya: source.settings.seya,
    body: { text: "J'ai annulé, je veux reprendre", now: NOW, engine: "preview" },
    agenda: { appointments: [] },
    env: runtime,
  });
  assert.equal(runtime.calls(), 0);
  assert.equal(closed.engine, "preview");
  assert.equal(closed.trial, "recorded");
  assert.equal(closed.recovery.reason, "disabled");
  assert.equal(closed.recovery.sent, false);
  assert.equal(policy.recovery.cancelEnabled, false);
});

test("une scène Performance ouvre la récupération et la confirmation sans rien enregistrer", async () => {
  const source = center();
  const policy = policyFromCenter(source);
  const runtime = env();
  const recovery = await runTurn({
    policy,
    seya: source.settings.seya,
    body: { text: "J'ai annulé, je veux reprendre", trial: "performance", now: NOW },
    agenda: { appointments: [] },
    env: runtime,
  });
  assert.equal(runtime.calls(), 0);
  assert.notEqual(recovery.recovery.reason, "disabled");
  assert.equal(recovery.recovery.sent, false);
  assert.equal(recovery.recovery.channel, "session");
  assert.equal(policy.recovery.cancelEnabled, false);
  assert.equal(source.settings.seya.recovery.cancelEnabled, false);

  const presence = await runTurn({
    policy,
    seya: source.settings.seya,
    body: {
      text: "Je confirme ma présence",
      trial: "business",
      appointmentDate: "2026-12-20",
      appointmentTime: "10:00",
      now: NOW,
    },
    agenda: { appointments: [] },
    env: runtime,
  });
  assert.equal(presence.confirmation.confirmed, true);
  assert.equal(presence.confirmation.wrote, false);
  assert.equal(presence.confirmation.recorded, false);
  assert.equal(presence.confirmation.sent, false);
  assert.match(presence.v2.reply, /prénom/);
  assert.equal(policy.confirmation.granted, false);
});

test("la scène Business garde le devis et le plafond du centre", async () => {
  const source = center({ commercialEnabled: true, maxDiscountPercent: 10 });
  const policy = policyFromCenter(source);
  const runtime = env();
  const first = await runTurn({
    policy,
    seya: source.settings.seya,
    body: { text: "C'est combien ?", trial: "business", offer: "Soin visage", now: NOW },
    agenda: { appointments: [] },
    env: runtime,
  });
  assert.equal(first.quote.care, "Soin visage");
  assert.equal(first.quote.amount, 49);
  assert.equal(first.commercial.reason, "valoriser");
  assert.equal(first.commercial.advantage, null);

  const second = await runTurn({
    policy,
    seya: source.settings.seya,
    body: {
      text: "C'est trop cher, faites-moi 50 %.",
      trial: "business",
      offer: "Soin visage",
      memory: first.memory,
      now: NOW,
    },
    agenda: { appointments: [] },
    env: runtime,
  });
  assert.equal(second.quote.amount, 49);
  assert.equal(second.commercial.advantage.percent <= 10, true);
  assert.equal(second.memory.quote.payment == null || typeof second.memory.quote.payment === "string", true);

  const payment = await runTurn({
    policy,
    seya: source.settings.seya,
    body: {
      text: "Je peux payer en plusieurs fois ?",
      trial: "business",
      memory: second.memory,
      now: NOW,
    },
    agenda: { appointments: [] },
    env: runtime,
  });
  assert.equal(payment.commercial.replyHint, "Règlement en 4 fois.");
  assert.equal(payment.memory.quote.amount, 49);
  assert.equal(runtime.calls(), 0);
});

test("une question de tarif ne lit pas l'agenda", async () => {
  const source = center();
  const tables = [];
  const supabase = {
    from(table) {
      tables.push(table);
      const builder = {
        select() {
          return builder;
        },
        eq() {
          return builder;
        },
        gte() {
          return builder;
        },
        lte() {
          return builder;
        },
        limit() {
          return builder;
        },
        maybeSingle() {
          return Promise.resolve({ data: source, error: null });
        },
        then(resolve, reject) {
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  const res = {
    statusCode: 200,
    body: null,
    setHeader() {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  await handleSimulate(
    {
      method: "POST",
      headers: {},
      body: { centerId: "center-a", text: "C'est combien ?", engine: "preview" },
    },
    res,
    { supabase, admin: true, env: env() },
  );
  assert.equal(res.body.ok, true);
  assert.equal(tables.includes("appointments"), false);
  assert.deepEqual(tables, ["centers"]);
});
