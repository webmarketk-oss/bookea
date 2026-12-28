const assert = require("node:assert/strict");
const test = require("node:test");
const { decideTurn } = require("./decide");
const { createResponse } = require("./responses");
const { policyFromCenter } = require("./policy");
const { createToolbelt } = require("./tools");
const { tryLiveV2Reply } = require("./live-reply");
const { shouldSkipRelance } = require("../relance-rules");

function center() {
  return {
    id: "center-reliability",
    name: "Centre Fiabilité",
    settings: {
      agenda: {
        hours: [1, 2, 3, 4, 5].map((weekday) => ({
          weekday,
          startTime: "09:00",
          endTime: "19:00",
          closed: false,
        })),
      },
      public: { services: [{ name: "Soin visage", price: 89, duration: 45, visible: true }] },
      seya: {
        engine: "v2",
        seyaMission: "book",
        treatmentBriefs: [{ name: "Soin visage", pricing: { bilan: "offert", package: "à partir de 149 euros" } }],
      },
    },
  };
}

test("OpenAI en échec : une reprise limitée, puis une réponse qui garde le fil", async () => {
  let calls = 0;
  const policy = policyFromCenter(center());
  const result = await decideTurn({
    policy,
    memory: { zones: ["joues"] },
    text: "Combien le soin visage ?",
    history: [{ author: "lead", text: "Soin visage pour les taches." }],
    offer: "Soin visage",
    agenda: { appointments: [] },
    now: new Date("2026-12-16T10:00:00Z"),
    complete: async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error("openai_down");
      }
      return {
        calls: [{
          name: "commit",
          callId: "c1",
          arguments: {
            reply: "Le soin visage est à partir de 149 euros.",
            action: "reply",
            memoryPatch: { zones: ["joues"] },
          },
        }],
      };
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.ok, true);
  assert.match(result.reply, /149/);
  assert.equal(result.recovered, undefined);
});

test("OpenAI toujours muet : pas de silence, pas de réservation", async () => {
  let calls = 0;
  const replied = await tryLiveV2Reply({
    center: center(),
    seya: center().settings.seya,
    conversation: { messages: [{ author: "lead", text: "Bonjour" }], v2Memory: { cares: ["visage"] } },
    text: "Vous êtes là ?",
    appointments: [],
    now: new Date("2026-12-16T10:00:00Z"),
    complete: async () => {
      calls += 1;
      throw new Error("openai_down");
    },
  });
  assert.ok(calls >= 2);
  assert.equal(replied.via, "v2");
  assert.equal(replied.shouldBook, null);
  assert.ok(String(replied.conversation.messages.at(-1).text || "").trim().length > 10);
  assert.deepEqual(replied.conversation.v2Memory.cares, ["visage"]);
});

test("un plafond de dépense OpenAI n'est pas rejoué comme une panne passagère", async () => {
  let calls = 0;
  await assert.rejects(
    () => createResponse({
      apiKey: "test",
      model: "gpt-test",
      instructions: "test",
      input: [{ role: "user", content: "bonjour" }],
      fetchImpl: async () => {
        calls += 1;
        return {
          ok: false,
          status: 429,
          json: async () => ({ error: { message: "Your API key has reached its configured spend limit." } }),
        };
      },
    }),
    /spend limit/,
  );
  assert.equal(calls, 1);
});

test("createResponse rejoue une erreur 500 puis réussit, sans second envoi métier", async () => {
  let calls = 0;
  const payload = await createResponse({
    apiKey: "test",
    model: "gpt-test",
    instructions: "test",
    input: [{ role: "user", content: "bonjour" }],
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ error: { message: "server" } }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          output: [{ type: "message", content: [{ type: "output_text", text: "Bonjour" }] }],
          usage: { input_tokens: 10, output_tokens: 2 },
        }),
      };
    },
  });
  assert.equal(calls, 2);
  assert.equal(payload.message, "Bonjour");
});

test("un dimanche fermé renvoie d'autres créneaux réels", () => {
  const policy = policyFromCenter(center());
  const found = createToolbelt({
    policy,
    memory: {},
    agenda: { appointments: [] },
    now: new Date("2026-12-16T09:00:00Z"),
    text: "dimanche matin",
  }).execute("search_slots", { offer: "Soin visage", weekdays: [0], dayPart: "morning" });
  assert.equal(found.requestedUnavailable, true);
  assert.ok(found.slots.length > 0);
  assert.ok(found.slots.every((slot) => slot.date !== "2026-12-20"));
});

test("une réflexion laisse la relance, un arrêt la bloque", () => {
  const thinking = shouldSkipRelance({
    messages: [{ author: "lead", text: "Je vais réfléchir." }],
  });
  const stopped = shouldSkipRelance({
    stopped: true,
    messages: [{ author: "lead", text: "Ne me contactez plus." }],
  });
  assert.equal(thinking, false);
  assert.equal(stopped, true);
});
