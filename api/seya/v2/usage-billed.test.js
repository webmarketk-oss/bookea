const assert = require("node:assert/strict");
const test = require("node:test");
const { decideTurn } = require("./decide");
const { emptyMemory } = require("./memory");
const { policyFromCenter } = require("./policy");
const { createResponse } = require("./responses");
const { scriptedComplete } = require("./scripted-model");

const INPUT_USD = 2 / 1_000_000;
const CACHED_USD = 0.1 / 1_000_000;
const OUTPUT_USD = 10 / 1_000_000;
const PROSPECTS = [100, 200, 300, 500];
const LENGTHS = [6, 15, 30];
const BASE = [
  "Bonjour, je voudrais un soin du visage",
  "C'est combien ?",
  "C'est un peu cher pour moi",
  "Plutôt jeudi après 18h",
  "D'accord pour jeudi",
  "Merci, à jeudi",
];
const FILLERS = [
  "Et le vendredi après 18h ?",
  "Plutôt le matin finalement",
  "Je m'appelle Camille",
  "Vous êtes où ?",
  "D'accord",
];

function round(value) {
  return Math.round(value * 10000) / 10000;
}

function tokensOf(value) {
  return Math.ceil(JSON.stringify(value).length / 3.5);
}

function texts(count) {
  const list = BASE.slice(0, Math.min(count, BASE.length));
  while (list.length < count) {
    list.push(FILLERS[(list.length - BASE.length) % FILLERS.length]);
  }
  return list;
}

function center(formula) {
  const seya = {
    seyaMission: "prise de rendez-vous",
    relanceEnabled: true,
    centerInstructions: "Vouvoiement. Une seule question. Ne jamais inventer un tarif.",
    treatmentBriefs: [
      {
        name: "Soin visage",
        brief: "Diagnostic offert. Aucun résultat n'est promis.",
        pricing: { bilan: "offert", session: "89 €" },
      },
    ],
  };
  if (formula) {
    seya.modules = {
      subscription: { formula, status: "active", paidAt: "2026-12-01" },
    };
  }
  return {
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
      seya,
    },
  };
}

async function measure(formula, messages) {
  const policy = policyFromCenter(center(formula));
  let memory = emptyMemory();
  const history = [];
  const calls = [];
  for (const text of messages) {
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
        const output = scriptedComplete(request);
        calls.push({ request, output, usage: output.usage || null });
        return output;
      },
    });
    assert.equal(result.ok, true, text);
    memory = result.memory;
    history.push({ author: "lead", text });
    history.push({ author: "seya", text: result.reply });
  }
  let uncached = 0;
  let cachedEligible = 0;
  let outputTokens = 0;
  let reasoning = 0;
  let billedCalls = 0;
  const prefixes = calls.map((item) => tokensOf({
    instructions: item.request.instructions,
    tools: item.request.tools,
  }));
  const prefix = prefixes[0] || 0;
  const stablePrefix = prefixes.every((value) => value === prefix);
  for (const [index, item] of calls.entries()) {
    const full = tokensOf({
      instructions: item.request.instructions,
      tools: item.request.tools,
      input: item.request.input,
    });
    if (!stablePrefix || index === 0) {
      uncached += full;
    } else {
      cachedEligible += prefix;
      uncached += Math.max(0, full - prefix);
    }
    outputTokens += tokensOf(item.output.calls || []);
    if (item.usage) {
      billedCalls += 1;
      reasoning += Number(item.usage.reasoning) || 0;
    }
  }
  const fullInput = uncached + cachedEligible;
  const withoutCache = fullInput * INPUT_USD + outputTokens * OUTPUT_USD;
  const withEligibleCache = uncached * INPUT_USD + cachedEligible * CACHED_USD + outputTokens * OUTPUT_USD;
  return {
    messages: messages.length,
    modelCalls: calls.length,
    tokens: {
      input: fullInput,
      uncached,
      cachedEligible,
      output: outputTokens,
      reasoning: billedCalls ? reasoning : null,
    },
    usd: {
      withoutCache: round(withoutCache),
      withEligibleCache: round(withEligibleCache),
    },
    providerBilled: billedCalls > 0,
  };
}

function project(perProspect) {
  return PROSPECTS.map((prospects) => ({
    prospects,
    usd: round(perProspect * prospects),
  }));
}

test("le fournisseur renvoie le cache et le raisonnement quand il les facture", async () => {
  const result = await createResponse({
    apiKey: "sk-test",
    model: "gpt-6.2-sol",
    instructions: "Tu es Seya.",
    input: [{ role: "user", content: "Bonjour" }],
    tools: [],
    reasoning: "low",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        output: [{ type: "message", content: [{ type: "output_text", text: "Bonjour." }] }],
        usage: {
          input_tokens: 1200,
          output_tokens: 80,
          input_tokens_details: { cached_tokens: 900 },
          output_tokens_details: { reasoning_tokens: 40 },
        },
      }),
    }),
  });
  assert.equal(result.message, "Bonjour.");
  assert.deepEqual(result.usage, { input: 1200, output: 80, cached: 900, reasoning: 40 });
});

test("les conversations de 6, 15 et 30 messages mesurent la charge réelle, sans facture fournisseur", async () => {
  const rows = [];
  for (const formula of [null, "performance", "business"]) {
    for (const length of LENGTHS) {
      rows.push({ formula: formula || "essential", ...(await measure(formula, texts(length))) });
    }
  }
  const essential = Object.fromEntries(rows.filter((row) => row.formula === "essential").map((row) => [row.messages, row]));
  const performance = Object.fromEntries(rows.filter((row) => row.formula === "performance").map((row) => [row.messages, row]));
  const business = Object.fromEntries(rows.filter((row) => row.formula === "business").map((row) => [row.messages, row]));
  const performanceEvents = await measure(null, [
    ...texts(6),
    "Je confirme ma présence",
    "Je dois annuler le rendez-vous",
  ]);
  const performanceGranted = await measure("performance", [
    ...texts(6),
    "Je confirme ma présence",
    "Je dois annuler le rendez-vous",
  ]);
  const businessEvents = await measure("business", [
    ...texts(6),
    "Vous pouvez faire un geste sur le prix ?",
  ]);
  const report = {
    billedByProvider: false,
    reasoningTokens: null,
    note: "Taille mesurée des requêtes. Le fournisseur n'a pas renvoyé d'usage, donc ni le cache réel ni le raisonnement ne sont facturés ici.",
    perProspect: LENGTHS.map((length) => ({
      messages: length,
      essential: essential[length].usd,
      performance: performance[length].usd,
      business: business[length].usd,
      tokens: {
        essential: essential[length].tokens,
        performance: performance[length].tokens,
        business: business[length].tokens,
      },
    })),
    perCenterMonthWithoutCache: LENGTHS.map((length) => ({
      messages: length,
      essential: project(essential[length].usd.withoutCache),
      performance: project(performance[length].usd.withoutCache),
      business: project(business[length].usd.withoutCache),
    })),
    perCenterMonthIfPrefixCached: LENGTHS.map((length) => ({
      messages: length,
      essential: project(essential[length].usd.withEligibleCache),
      performance: project(performance[length].usd.withEligibleCache),
      business: project(business[length].usd.withEligibleCache),
    })),
    moduleEvents: {
      confirmationAndCancel: {
        usd: round(performanceGranted.usd.withoutCache - performance[6].usd.withoutCache),
        tokens: performanceGranted.tokens.input + performanceGranted.tokens.output - (performance[6].tokens.input + performance[6].tokens.output),
      },
      negotiation: {
        usd: round(businessEvents.usd.withoutCache - business[6].usd.withoutCache),
        tokens: businessEvents.tokens.input + businessEvents.tokens.output - (business[6].tokens.input + business[6].tokens.output),
      },
      sameEventsWithoutGrant: round(performanceEvents.usd.withoutCache - essential[6].usd.withoutCache),
    },
  };
  console.log(`BILLING_JSON ${JSON.stringify(report)}`);
  assert.equal(report.billedByProvider, false);
  assert.equal(report.reasoningTokens, null);
  assert.ok(essential[30].tokens.input > essential[6].tokens.input);
  assert.ok(essential[30].modelCalls >= 30);
  assert.ok(essential[30].modelCalls < 60);
  assert.equal(rows.every((row) => row.providerBilled === false), true);
});
