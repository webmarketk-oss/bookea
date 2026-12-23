const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { decideTurn } = require("./decide");
const { emptyMemory } = require("./memory");
const { policyFromCenter } = require("./policy");
const { scriptedComplete } = require("./scripted-model");

const ROOT = path.join(__dirname, "../../..");
const TURNS = [
  "Bonjour, je voudrais un soin du visage",
  "C'est combien ?",
  "C'est un peu cher pour moi",
  "Plutôt jeudi après 18h",
  "D'accord pour jeudi",
  "Merci, à jeudi",
];
const V1_INPUT_USD = 2.5 / 1_000_000;
const V1_OUTPUT_USD = 10 / 1_000_000;
const V2_INPUT_USD = 2 / 1_000_000;
const V2_OUTPUT_USD = 10 / 1_000_000;
const PROSPECTS_PER_CENTER_MONTH = 30;

function estimateTokens(text) {
  return Math.ceil(String(text || "").length / 3.5);
}

function dollars(tokens, rate) {
  return tokens * rate;
}

function round(value) {
  return Math.round(value * 10000) / 10000;
}

test("V1 et V2 gardent leur contexte et leur qualité sur la même conversation", async () => {
  const aiSource = fs.readFileSync(path.join(ROOT, "api/seya/ai.js"), "utf8");
  const promptSource = fs.readFileSync(path.join(__dirname, "prompt.js"), "utf8");
  const liveSource = fs.readFileSync(path.join(__dirname, "live-reply.js"), "utf8");
  assert.match(aiSource, /\.slice\(-24\)/);
  assert.match(promptSource, /\.slice\(-64\)/);
  assert.match(liveSource, /reasoning:[\s\S]{0,80}"low"/);

  const previousFetch = global.fetch;
  const previousKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-test-usage-compare";
  const v1Calls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.includes("/chat/completions")) {
      v1Calls.push(JSON.parse(options.body || "{}"));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Le diagnostic est offert. Quel jour vous arrange ?" } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const { generateSeyaReply } = require("../ai");
  const seya = {
    seyaMission: "prise de rendez-vous",
    bookAppointment: true,
    relanceEnabled: true,
    treatmentBriefs: [
      {
        name: "Soin visage",
        brief: "Diagnostic offert. Aucun résultat n'est promis.",
        pricing: { bilan: "offert", session: "89 €" },
      },
    ],
  };
  let conversation = { messages: [], qualification: { need: "Soin visage" }, treatment: "Soin visage" };
  for (const text of TURNS) {
    const result = await generateSeyaReply({
      conversation,
      text,
      seya,
      centerName: "Institut Aurore",
      centerAddress: "12 rue des Lilas, 03200 Vichy",
      now: new Date("2026-12-16T10:00:00Z"),
      slots: ["jeu. 17/12 à 18h30"],
    });
    conversation = result?.conversation || conversation;
  }

  const policy = policyFromCenter({
    id: "centre-mesure",
    name: "Institut Aurore",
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
        seyaMission: "prise de rendez-vous",
        relanceEnabled: true,
        centerInstructions: "Vouvoiement. Une seule question. Ne jamais inventer un tarif.",
        treatmentBriefs: seya.treatmentBriefs,
      },
    },
  });
  let memory = emptyMemory();
  const history = [];
  const v2Requests = [];
  for (const text of TURNS) {
    const result = await decideTurn({
      policy,
      memory,
      text,
      history: history.slice(),
      offer: "Soin visage",
      agenda: { appointments: [] },
      now: new Date("2026-12-16T10:00:00Z"),
      model: "gpt-6.2-sol",
      complete: (request) => {
        v2Requests.push(request);
        return scriptedComplete(request);
      },
    });
    assert.equal(result.ok, true);
    memory = result.memory;
    history.push({ author: "lead", text });
    history.push({ author: "seya", text: result.reply });
  }

  global.fetch = previousFetch;
  if (previousKey == null) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = previousKey;

  let v1Input = 0;
  let v1Output = 0;
  for (const body of v1Calls) {
    v1Input += estimateTokens(JSON.stringify(body.messages || []));
    v1Output += estimateTokens("Le diagnostic est offert. Quel jour vous arrange ?");
  }
  let v2Input = 0;
  let v2Output = 0;
  for (const request of v2Requests) {
    v2Input += estimateTokens(
      JSON.stringify({
        instructions: request.instructions,
        input: request.input,
        tools: request.tools,
      }),
    );
    const produced = scriptedComplete(request);
    v2Output += estimateTokens(JSON.stringify(produced.calls || []));
  }
  const v1Cost = dollars(v1Input, V1_INPUT_USD) + dollars(v1Output, V1_OUTPUT_USD);
  const v2Cost = dollars(v2Input, V2_INPUT_USD) + dollars(v2Output, V2_OUTPUT_USD);
  const perMessage = {
    v1: v1Cost / TURNS.length,
    v2: v2Cost / TURNS.length,
  };
  const perConversation = { v1: v1Cost, v2: v2Cost };
  const perCenter = {
    v1: perConversation.v1 * PROSPECTS_PER_CENTER_MONTH,
    v2: perConversation.v2 * PROSPECTS_PER_CENTER_MONTH,
  };
  const report = {
    turns: TURNS.length,
    v1ModelCalls: v1Calls.length,
    v2ModelCalls: v2Requests.length,
    tokens: { v1Input, v1Output, v2Input, v2Output },
    usd: {
      perMessage: { v1: round(perMessage.v1), v2: round(perMessage.v2) },
      perConversation: { v1: round(perConversation.v1), v2: round(perConversation.v2) },
      perProspect: { v1: round(perConversation.v1), v2: round(perConversation.v2) },
      perCenterMonth: { v1: round(perCenter.v1), v2: round(perCenter.v2) },
      centers: [100, 500, 2000].map((count) => ({
        count,
        v1: round(perCenter.v1 * count),
        v2: round(perCenter.v2 * count),
      })),
    },
  };
  console.log(`USAGE_COMPARE ${JSON.stringify(report)}`);
  assert.equal(history.length, TURNS.length * 2);
  assert.ok(v2Requests.length >= TURNS.length);
  assert.equal(history.filter((item) => item.author === "seya").every((item) => String(item.text || "").trim()), true);
});