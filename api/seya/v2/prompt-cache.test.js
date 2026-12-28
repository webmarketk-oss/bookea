const assert = require("node:assert/strict");
const test = require("node:test");
const { instructionsFor, promptCacheKey, stableInstructionPrefix } = require("./prompt");
const { createToolbelt } = require("./tools");
const { chooseModel, clearModelCache } = require("./models");

test("le préfixe commun reste identique d'un centre à l'autre", () => {
  const left = instructionsFor({ centerName: "Vichy", mission: "book", canBook: true });
  const right = instructionsFor({ centerName: "Clermont-Ferrand", mission: "qualify_callback" });
  const prefix = stableInstructionPrefix();
  assert.equal(left.startsWith(prefix), true);
  assert.equal(right.startsWith(prefix), true);
  assert.equal(promptCacheKey(), promptCacheKey());
  assert.equal(prefix.includes("Vichy"), false);
  assert.match(left, /Centre : Vichy/);
  assert.match(left, /search_slots/);
  const withText = instructionsFor({
    centerName: "Centre",
    mission: "welcome_relance_book",
    canBook: true,
    relances: [{ afterDays: 1, message: "Une opératrice vous rappellera demain." }],
  });
  assert.equal(withText.includes("Une opératrice vous rappellera demain."), false);
  assert.match(withText, /créneau réel/);
  assert.equal(right.includes("search_slots"), false);
  assert.equal(prefix.includes("slice"), false);
  assert.match(prefix, /assistante commerciale/);
  assert.match(prefix, /connaissances générales en esthétique/);
  assert.doesNotMatch(prefix, /deux phrases/);
});

test("un outil déjà appelé avec les mêmes arguments n'est pas rejoué, commit l'est", () => {
  const belt = createToolbelt({
    policy: { services: [], briefs: [], hours: [], canBook: true },
    memory: {},
    agenda: { appointments: [] },
    now: new Date("2026-12-16T10:00:00Z"),
  });
  const first = belt.execute("read_facts", { offer: "soin" });
  const second = belt.execute("read_facts", { offer: "soin" });
  assert.equal(first, second);
  const commitA = belt.execute("commit", { reply: "Bonjour.", action: "reply" });
  const commitB = belt.execute("commit", { reply: "Bonjour.", action: "reply" });
  assert.notEqual(commitA, commitB);
});

test("un modèle de la liste de qualité évite l'inventaire OpenAI", async () => {
  clearModelCache();
  let called = 0;
  const chosen = await chooseModel({
    apiKey: "sk-test",
    preferred: "gpt-6.2-sol",
    fetchImpl: async () => {
      called += 1;
      throw new Error("liste inutile");
    },
  });
  assert.equal(chosen.model, "gpt-6.2-sol");
  assert.equal(called, 0);
});
