const assert = require("node:assert/strict");
const test = require("node:test");
const { decideTurn } = require("./decide");
const { emptyMemory } = require("./memory");
const { rememberConversation } = require("./remember");
const { policyFromCenter } = require("./policy");
const { instructionsFor, promptCacheKey, turnInput } = require("./prompt");
const { scriptedComplete } = require("./scripted-model");
const { createToolbelt } = require("./tools");
const { spokenSlots } = require("../catalog-booking");

const NOW = new Date("2026-12-16T10:00:00.000Z");
const ROUND_MS = 0;

function estimateTokens(request) {
  return Math.ceil(JSON.stringify({
    instructions: request.instructions,
    input: request.input,
    tools: request.tools,
  }).length / 3.5);
}
const BOOKING = [
  "Bonjour, je voudrais un soin du visage",
  "C'est combien ?",
  "C'est un peu cher pour moi",
  "Plutôt jeudi après 18h",
  "D'accord pour jeudi",
  "Merci, à jeudi",
];

function hours(saturdayOpen) {
  const days = [1, 2, 3, 4, 5].map((weekday) => ({
    weekday,
    startTime: "09:00",
    endTime: "19:00",
    closed: false,
  }));
  days.push({
    weekday: 6,
    startTime: "09:00",
    endTime: "13:00",
    closed: saturdayOpen !== true,
  });
  return days;
}

function policyFor({ price = 89, saturday = false, deposit = 20 } = {}) {
  return policyFromCenter({
    id: "centre-qualite",
    name: "Institut Aurore",
    phone: "04 70 00 00 00",
    email: "accueil@institut-aurore.test",
    address: "12 rue des Lilas, 03200 Vichy",
    settings: {
      agenda: { hours: hours(saturday) },
      public: {
        services: [{
          name: "Soin visage",
          price,
          duration: 45,
          visible: true,
          depositEnabled: true,
          depositAmount: deposit,
        }],
      },
      seya: {
        seyaMission: "book",
        bookAppointment: true,
        relanceEnabled: true,
        priceDisclosure: { mode: "packages_on_request" },
        brief: "Vouvoiement. Ne jamais inventer un tarif.",
        treatmentBriefs: [{
          name: "Soin visage",
          brief: "Diagnostic offert. Aucun résultat n'est promis.",
          pricing: { bilan: "offert", session: `${price} €`, package: "490 €" },
          health: { contraindication: "Grossesse : transmettre à l'équipe." },
        }],
        negotiation: {
          enabled: true,
          commercialEnabled: true,
          maxDiscountPercent: 10,
          freeSessions: 0,
          stackAdvantages: false,
        },
        modules: { gifted: { quotes: true, negotiation: true } },
      },
    },
  });
}

function pickCrm(plan) {
  return {
    status: plan?.status || "",
    previousStatus: plan?.previousStatus || "",
    reason: plan?.reason || "",
    applied: plan?.applied === true,
    recallDate: plan?.recallDate || null,
    recallTime: plan?.recallTime || "",
    appointmentDate: plan?.appointmentDate || "",
    appointmentTime: plan?.appointmentTime || "",
    comment: plan?.comment || "",
  };
}

function snapshot(turn) {
  return {
    reply: turn.reply,
    action: turn.action,
    crm: turn.crm,
    hold: turn.hold,
    slots: turn.slots,
    commercial: turn.commercial,
    memory: turn.memory,
  };
}

async function decideLegacy({
  policy,
  memory,
  text,
  history,
  offer,
  quote,
  agenda,
  now,
  complete,
  model,
  holds,
  simulator,
  previousSlots,
}) {
  const remembered = rememberConversation({ memory, history, text });
  const belt = createToolbelt({
    policy,
    memory: remembered,
    agenda,
    now,
    holds,
    simulator: simulator === true,
    text,
    history,
    previousSlots,
  });
  belt.sync();
  belt.setOffer(offer || "");
  const tools = belt.definitions();
  const input = [{
    role: "user",
    content: turnInput({ policy, memory: remembered, text, history, offer, quote, previousSlots }),
  }];
  for (let round = 0; round < 6; round += 1) {
    const result = await complete({
      model,
      instructions: instructionsFor(policy),
      promptCacheKey: promptCacheKey(),
      input,
      tools,
    });
    const pending = result?.calls || [];
    if (!pending.length) {
      input.push({
        role: "user",
        content: "Appelle commit avec la réponse, l'action et la mémoire. N'écris pas de texte libre.",
      });
      continue;
    }
    for (const call of pending) {
      const output = belt.execute(call.name, call.arguments || {});
      const callId = call.callId || call.name;
      input.push({
        type: "function_call",
        id: callId,
        name: call.name,
        arguments: JSON.stringify(call.arguments || {}),
        call_id: callId,
      });
      input.push({
        type: "function_call_output",
        name: call.name,
        call_id: callId,
        output: JSON.stringify(output),
      });
      if (call.name === "commit" && output.accepted) {
        return {
          ok: true,
          reply: output.reply,
          action: output.action,
          memory: output.memory,
          slots: spokenSlots(output.reply, belt.slotsOffered()),
          hold: belt.hold(),
          crm: belt.crm(),
          commercial: belt.commercial(),
        };
      }
    }
  }
  return { ok: false, reply: "", memory: belt.memory(), slots: [], crm: belt.crm() };
}

function withoutAutomaticReread(tools) {
  const next = tools.slice();
  if (next[0] === "read_facts") next.shift();
  if (next[0] === "sync_crm") next.shift();
  return next;
}

async function play(decide, steps) {
  let memory = emptyMemory();
  const history = [];
  const turns = [];
  const bucket = { rounds: 0, wait: 0, work: 0, tokens: 0 };
  for (const step of steps) {
    if (step.crm) memory = { ...memory, crm: step.crm };
    const tools = [];
    const seen = [];
    const result = await decide({
      policy: step.policy,
      memory,
      text: step.text,
      history: history.slice(),
      offer: step.offer || "Soin visage",
      agenda: step.agenda || { appointments: [] },
      now: step.now || NOW,
      model: "quality-compare",
      complete: async (request) => {
        bucket.rounds += 1;
        bucket.tokens += estimateTokens(request);
        if (ROUND_MS > 0) {
          const waitStarted = Date.now();
          await new Promise((resolve) => setTimeout(resolve, ROUND_MS));
          bucket.wait += Date.now() - waitStarted;
        }
        const workStarted = Date.now();
        const produced = scriptedComplete(request);
        bucket.work += Date.now() - workStarted;
        tools.push(produced?.calls?.[0]?.name || "none");
        seen.push(request);
        return produced;
      },
    });
    assert.equal(result.ok, true, step.text);
    turns.push({
      reply: result.reply,
      action: result.action,
      crm: pickCrm(result.crm),
      hold: result.hold?.date ? { date: result.hold.date, time: result.hold.time } : null,
      slots: (result.slots || []).map((slot) => ({ date: slot.date, time: slot.time, label: slot.label })),
      commercial: result.commercial
        ? { reason: result.commercial.reason || "", percent: result.commercial.advantage?.percent || 0 }
        : null,
      memory: {
        cares: result.memory?.cares || [],
        objections: result.memory?.objections || [],
        hesitations: result.memory?.hesitations || [],
        stopped: result.memory?.stopped === true,
      },
      tools,
      seen,
    });
    memory = result.memory;
    history.push({ author: "lead", text: step.text });
    history.push({ author: "seya", text: result.reply });
  }
  return { turns, bucket };
}

function lectureOf(turn) {
  const content = turn.seen[0]?.input?.[0]?.content || "";
  const line = content.split("\n").find((item) => item.startsWith("Lecture déjà faite : "));
  assert.ok(line, "la lecture du message doit être transmise au modèle");
  return JSON.parse(line.slice("Lecture déjà faite : ".length));
}

function crmLineOf(turn) {
  const content = turn.seen[0]?.input?.[0]?.content || "";
  const line = content.split("\n").find((item) => item.startsWith("Statut CRM déjà décidé : "));
  assert.ok(line);
  return JSON.parse(line.slice("Statut CRM déjà décidé : ".length));
}

function measuredPolicy() {
  return policyFromCenter({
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
        brief: "Vouvoiement. Une seule question. Ne jamais inventer un tarif.",
        treatmentBriefs: [{
          name: "Soin visage",
          brief: "Diagnostic offert. Aucun résultat n'est promis.",
          pricing: { bilan: "offert", session: "89 €" },
        }],
      },
    },
  });
}

function stepsOf(texts, policy, extra = {}) {
  return texts.map((text) => ({ text, policy, ...extra }));
}

async function compare(name, steps) {
  const legacy = await play(decideLegacy, steps);
  const optimized = await play(decideTurn, steps);
  legacy.turns.forEach((turn, index) => {
    assert.deepEqual(snapshot(optimized.turns[index]), snapshot(turn), `${name} tour ${index + 1}`);
    assert.deepEqual(
      optimized.turns[index].tools,
      withoutAutomaticReread(turn.tools),
      `${name} tour ${index + 1} outils`,
    );
  });
  return {
    name,
    messages: steps.length,
    legacyRounds: legacy.bucket.rounds,
    optimizedRounds: optimized.bucket.rounds,
    legacyMs: legacy.bucket.wait + legacy.bucket.work,
    optimizedMs: optimized.bucket.wait + optimized.bucket.work,
    legacyTokens: legacy.bucket.tokens,
    optimizedTokens: optimized.bucket.tokens,
    legacyWork: legacy.bucket.work,
    optimizedWork: optimized.bucket.work,
    optimized: optimized.turns,
  };
}

test("l'ancienne V2 et la V2 optimisée prennent les mêmes décisions", async () => {
  const policy = policyFor();
  const reports = [];
  reports.push(await compare("scénario mesuré", stepsOf(BOOKING, measuredPolicy())));
  reports.push(await compare("parcours", stepsOf([
    ...BOOKING.slice(0, 4),
    "D'accord pour jeudi à 18h",
    BOOKING[5],
  ], policy)));
  reports.push(await compare("demande complexe", stepsOf([
    "Je voudrais la cure complète du soin du visage, c'est combien, j'ai peur que ça fasse mal, plutôt jeudi après 18h et pas le mercredi",
  ], policy)));
  reports.push(await compare("objection", stepsOf([
    "C'est combien ?",
    "C'est trop cher, faites-moi 50 %",
  ], policy)));
  reports.push(await compare("mémoire", stepsOf([
    "Bonjour, je voudrais un soin du visage",
    "Et pour le laser, vous avez un créneau jeudi après 18h ?",
  ], policy)));
  reports.push(await compare("rappel", stepsOf([
    "Rappelez-moi demain à 18h",
  ], policy)));

  const freshPolicy = policyFor({ price: 79, saturday: false, deposit: 30 });
  const busy = {
    appointments: [{ date: "2026-12-17", start: "18:00", duration: 45, status: "confirmed" }],
  };
  const changed = [
    { text: "C'est combien ?", policy },
    {
      text: "C'est combien et vous êtes ouverts samedi ? Plutôt jeudi après 18h",
      policy: freshPolicy,
      agenda: busy,
      crm: {
        status: "RDV pris",
        appointmentDate: "2026-12-20",
        appointmentTime: "11:00",
        comment: "Rendez-vous posé par le centre.",
        updatedAt: "2026-12-16T09:30:00.000Z",
      },
    },
  ];
  const fresh = await compare("changement en cours", changed);
  reports.push(fresh);
  const second = fresh.optimized[1];
  const lecture = lectureOf(second);
  const crm = crmLineOf(second);
  const told = JSON.stringify(lecture.prices || []);
  assert.equal(told.includes("79"), true);
  assert.equal(told.includes("89"), false);
  assert.equal(lecture.saturdayOpen, false);
  assert.equal(lecture.priceMode, "packages_on_request");
  assert.equal(JSON.stringify(lecture.withheldPrices || []).includes("490"), true);
  assert.equal(JSON.stringify(lecture.deposits || []).includes("30"), true);
  assert.equal(lecture.negotiation?.maxDiscountPercent, 10);
  assert.equal(lecture.healthNotes?.contraindication?.includes("Grossesse"), true);
  assert.equal(crm.status, "RDV pris");
  assert.equal(crm.appointmentDate, "2026-12-20");
  assert.equal(crm.appointmentTime, "11:00");
  assert.equal(second.crm.status, "RDV pris");
  assert.equal(second.crm.reason, "locked");
  assert.equal(second.reply.includes("79"), true);
  assert.equal(second.reply.includes("89"), false);
  assert.equal(second.reply.includes("fermé"), true);
  assert.equal(second.reply.includes("490"), false);
  assert.equal(second.slots.some((slot) => slot.date === "2026-12-17" && slot.time === "18:00"), false);
  assert.equal(second.tools.includes("read_facts"), false);
  assert.equal(second.tools.includes("sync_crm"), false);
  assert.equal(second.tools.includes("search_slots"), true);

  const totals = reports.reduce((sum, item) => ({
    messages: sum.messages + item.messages,
    legacyRounds: sum.legacyRounds + item.legacyRounds,
    optimizedRounds: sum.optimizedRounds + item.optimizedRounds,
    legacyTokens: sum.legacyTokens + item.legacyTokens,
    optimizedTokens: sum.optimizedTokens + item.optimizedTokens,
    legacyMs: sum.legacyMs + item.legacyMs,
    optimizedMs: sum.optimizedMs + item.optimizedMs,
  }), { messages: 0, legacyRounds: 0, optimizedRounds: 0, legacyTokens: 0, optimizedTokens: 0, legacyMs: 0, optimizedMs: 0 });
  const report = {
    roundMs: ROUND_MS,
    scenarios: reports.map((item) => ({
      name: item.name,
      messages: item.messages,
      legacyRounds: item.legacyRounds,
      optimizedRounds: item.optimizedRounds,
      legacyTokens: item.legacyTokens,
      optimizedTokens: item.optimizedTokens,
      legacyMs: item.legacyMs,
      optimizedMs: item.optimizedMs,
      legacyPerMessage: Math.round(item.legacyMs / item.messages),
      optimizedPerMessage: Math.round(item.optimizedMs / item.messages),
    })),
    totals: {
      ...totals,
      legacyPerMessage: Math.round(totals.legacyMs / totals.messages),
      optimizedPerMessage: Math.round(totals.optimizedMs / totals.messages),
    },
  };
  console.log(`QUALITY_COMPARE ${JSON.stringify(report)}`);
  const measured = reports[0];
  const booking = reports[1];
  const complex = reports[2];
  const objection = reports[3];
  const memory = reports[4];
  const recall = reports[5];
  assert.equal(measured.legacyRounds, 18);
  assert.equal(measured.optimizedRounds, 6);
  assert.equal(booking.legacyRounds, 23);
  assert.equal(booking.optimizedRounds, 11);
  assert.equal(booking.optimized.some((turn) => turn.action === "book" && turn.hold), true);
  assert.equal(complex.optimized[0].reply.includes("ressentirez"), true);
  assert.equal(complex.optimized[0].reply.includes("490"), true);
  assert.equal(complex.optimized[0].slots.length > 0, true);
  assert.equal(objection.optimized[1].commercial.percent, 0);
  assert.equal(objection.optimized[1].commercial.reason, "hors_relance_devis");
  assert.equal(memory.optimized[0].memory.cares.includes("visage"), true);
  assert.equal(memory.optimized[1].memory.cares.includes("laser"), true);
  assert.equal(recall.optimized[0].crm.status, "À relancer");
  assert.equal(recall.optimized[0].crm.recallTime, "18:00");
  assert.ok(totals.optimizedRounds < totals.legacyRounds);
  assert.equal(totals.legacyRounds - totals.optimizedRounds, totals.messages * 2);
});
