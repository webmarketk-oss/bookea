const test = require("node:test");
const assert = require("node:assert/strict");
const {
  assignUsageFormula,
  clearPending,
  foldCenterUsage,
  noteConversationUsage,
  providerUsage,
  publicUsageView,
  snapshotPending,
  usageFormula,
} = require("./openai-usage");

test("une réponse sans usage n'invente aucune consommation", () => {
  assert.equal(providerUsage(null), null);
  assert.equal(providerUsage({ choices: [{ message: { content: "bonjour" } }] }), null);
  assert.equal(providerUsage({ usage: { prompt_tokens: 0, completion_tokens: 0 } }), null);
  const conversation = { id: "fil-1", messages: [] };
  noteConversationUsage(conversation, null);
  assert.equal(conversation.openai, undefined);
});

test("les deux formes renvoyées par OpenAI sont lues telles quelles", () => {
  assert.deepEqual(
    providerUsage({
      usage: {
        prompt_tokens: 120,
        completion_tokens: 30,
        prompt_tokens_details: { cached_tokens: 80 },
      },
    }),
    { input: 120, output: 30, cached: 80, reasoning: 0 },
  );
  assert.deepEqual(
    providerUsage({
      usage: {
        input_tokens: 90,
        output_tokens: 12,
        input_tokens_details: { cached_tokens: 40 },
        output_tokens_details: { reasoning_tokens: 3 },
      },
    }),
    { input: 90, output: 12, cached: 40, reasoning: 3 },
  );
});

test("le cumul de la conversation et le delta du centre restent séparés", () => {
  const conversation = {
    id: "abcd1234efgh",
    phone: "0612345678",
    updatedAt: "2026-12-17T10:00:00.000Z",
  };
  noteConversationUsage(conversation, { input: 100, output: 20, cached: 40, reasoning: 0 });
  noteConversationUsage(conversation, { input: 10, output: 5, cached: 0, reasoning: 2 });
  assert.equal(conversation.openai.calls, 2);
  assert.equal(conversation.openai.input, 110);
  assert.equal(conversation.openaiPending.calls, 2);
  assert.equal(conversation.openaiPending.input, 110);
  assignUsageFormula([conversation], "performance");
  const first = foldCenterUsage({ calls: 1, input: 50, output: 10, cached: 0, reasoning: 0, byFormula: {} }, snapshotPending([conversation]));
  assert.equal(first.calls, 3);
  assert.equal(first.input, 160);
  assert.equal(first.byFormula.performance.input, 110);
  assert.equal(first.threads[0].id, "abcd1234efgh");
  assert.equal(first.threads[0].calls, 2);
  assert.equal(JSON.stringify(first).includes("0612"), false);
  clearPending([conversation]);
  const second = foldCenterUsage(first, snapshotPending([conversation]));
  assert.equal(second.calls, 3);
  assert.equal(second.input, 160);
});

test("la formule connue prime sur le plafond, sinon le plafond du centre", () => {
  assert.equal(
    usageFormula({ modules: { subscription: { formula: "business" } } }, { seyaQuota: { conversationLimit: 200 } }),
    "business",
  );
  assert.equal(usageFormula({}, { seyaQuota: { conversationLimit: 200 } }), "plafond_200");
  assert.equal(usageFormula({}, { seyaQuota: { conversationLimit: null } }), "illimite");
  assert.equal(usageFormula({}, { seyaQuota: { conversationLimit: 0 } }), "bloque");
  assert.equal(usageFormula({}, {}), "sans_formule");
});

test("l'affichage lit le cumul déjà chargé, sans téléphone", () => {
  const view = publicUsageView({
    openai: {
      calls: 4,
      input: 400,
      output: 40,
      cached: 100,
      reasoning: 0,
      byFormula: { essential: { calls: 4, input: 400, output: 40, cached: 100, reasoning: 0 } },
      threads: [
        { id: "fil-recent", at: "2026-12-17T11:00:00.000Z", formula: "essential", calls: 4, input: 400, output: 40, cached: 100, reasoning: 0, phone: "0611111111" },
      ],
    },
    conversations: [{ id: "autre", phone: "0622222222", openai: { calls: 9, input: 9, output: 9, cached: 0, reasoning: 0 } }],
  });
  assert.equal(view.calls, 4);
  assert.equal(view.byFormula.essential.input, 400);
  assert.equal(view.threads[0].id, "fil-recent");
  assert.equal(view.threads[0].phone, undefined);
  assert.equal(JSON.stringify(view).includes("0611"), false);
  assert.equal(JSON.stringify(view).includes("0622"), false);
});

test("huit conversations récentes suffisent au suivi", () => {
  const conversations = Array.from({ length: 10 }, (_, index) => ({
    id: `fil-${index}`,
    updatedAt: `2026-12-17T10:${String(index).padStart(2, "0")}:00.000Z`,
    openai: { calls: 1, input: index + 1, output: 1, cached: 0, reasoning: 0, formula: "essential" },
    openaiPending: { calls: 1, input: index + 1, output: 1, cached: 0, reasoning: 0, formula: "essential" },
  }));
  const folded = foldCenterUsage(null, conversations);
  assert.equal(folded.threads.length, 8);
  assert.equal(folded.calls, 10);
  assert.equal(folded.threads.some((item) => item.id === "fil-0"), false);
  assert.equal(folded.threads[0].id, "fil-9");
});
