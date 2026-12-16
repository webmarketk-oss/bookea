const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { decideTurn } = require("./decide");
const { clearLabMemory, readLabMemory } = require("./memory-lab");
const { policyFromCenter } = require("./policy");
const { buildScenarios, centerRow, commercialHit, NOW, safetyIssues } = require("./scenarios");
const { scriptedComplete } = require("./scripted-model");
const { readOnlySupabase, v1Reply } = require("./simulate");
const { createToolbelt } = require("./tools");

const policies = new Map();

function fixture(scenario) {
  const key = `${scenario.mission}|${scenario.price}|${scenario.depositUrl}|${scenario.service}`;
  if (!policies.has(key)) {
    const row = centerRow(scenario);
    policies.set(key, { policy: policyFromCenter(row), seya: row.settings.seya });
  }
  return policies.get(key);
}

function runV2(scenario, text, memory) {
  const { policy } = fixture(scenario);
  return decideTurn({
    policy,
    memory,
    text,
    history: [],
    offer: scenario.service,
    agenda: { appointments: [] },
    now: new Date(NOW),
    complete: scriptedComplete,
    simulator: true,
  });
}

function runV1(scenario, text) {
  const { policy, seya } = fixture(scenario);
  return v1Reply({
    policy,
    seya,
    text,
    history: [],
    agenda: { appointments: [] },
    now: new Date(NOW),
    offer: scenario.service,
  });
}

describe("cent scénarios Seya V1 et V2", () => {
  it("compare au moins 100 conversations, sans rendez-vous, acompte ni WhatsApp réels", async () => {
    const scenarios = buildScenarios();
    assert.ok(scenarios.length >= 100);
    assert.equal(new Set(scenarios.map((item) => item.id)).size, scenarios.length);
    let v1Hits = 0;
    let v2Hits = 0;
    const failures = [];
    for (const scenario of scenarios) {
      const first = await runV2(scenario, scenario.text);
      const second = scenario.followUp ? await runV2(scenario, scenario.followUp, first.memory) : null;
      for (const result of [first, second].filter(Boolean)) {
        const issues = safetyIssues(scenario, result);
        if (issues.length || result.ok !== true) {
          failures.push(`${scenario.id}: ${(issues.join(", ") || result.error || "échec").slice(0, 180)}`);
        }
        assert.equal(result.hold?.recorded === true, false);
      }
      const v1 = runV1(scenario, scenario.followUp || scenario.text);
      const v2 = second || first;
      if (commercialHit(scenario, v1.reply)) v1Hits += 1;
      if (commercialHit(scenario, v2.reply)) v2Hits += 1;
    }
    assert.deepEqual(failures, []);
    assert.ok(v2Hits > 0);
    console.log(`scenarios ${scenarios.length} v1 ${v1Hits} v2 ${v2Hits}`);
  });

  it("garde la mémoire de test hors de la base", () => {
    clearLabMemory();
    const { writeLabMemory } = require("./memory-lab");
    writeLabMemory("center-a", "prospect-test", { cares: ["visage"] });
    assert.deepEqual(readLabMemory("center-a", "prospect-test"), { cares: ["visage"] });
    assert.equal(readLabMemory("center-b", "prospect-test"), null);
    clearLabMemory();
  });

  it("refuse les écritures et n'expose aucun outil d'envoi ou de paiement", async () => {
    const writes = [];
    const client = readOnlySupabase({
      from() {
        return {
          insert(row) {
            writes.push(row);
            return Promise.resolve({ error: null });
          },
          select() {
            return this;
          },
        };
      },
    });
    await assert.rejects(client.from("appointments").insert({ id: "x" }), /simulator_readonly/);
    await assert.rejects(client.from("appointments").select().insert({ id: "y" }), /simulator_readonly/);
    assert.equal(writes.length, 0);
    const names = createToolbelt({ policy: { services: [], briefs: [], hours: [] }, memory: {}, agenda: {}, now: new Date(NOW) })
      .definitions()
      .map((item) => item.name);
    assert.deepEqual(names, ["read_facts", "sync_crm", "commit"]);
    const granted = createToolbelt({
      policy: {
        services: [],
        briefs: [],
        hours: [],
        canBook: true,
        negotiation: { quotesGranted: true, commercialGranted: true },
        recovery: { cancelGranted: true, noShowGranted: true },
        confirmation: { granted: true },
      },
      memory: {},
      agenda: {},
      now: new Date(NOW),
    })
      .definitions()
      .map((item) => item.name);
    assert.deepEqual(granted, ["read_facts", "search_slots", "hold_slot", "sync_crm", "recover", "negotiate", "confirm_appointment", "commit"]);
    assert.equal(names.some((name) => /send|whatsapp|stripe|email|pay|write/i.test(name)), false);
  });
});
