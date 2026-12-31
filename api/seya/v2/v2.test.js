const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { decideTurn } = require("./decide");
const { guardReply } = require("./guard");
const { applyMemoryPatch, emptyMemory } = require("./memory");
const { chooseListedModel } = require("./models");
const { policyFromCenter } = require("./policy");
const { createInboxQueue } = require("./queue");
const { contextualRelanceText, planRelance } = require("./relance-plan");
const { handleSimulate } = require("./simulate");
const handleProbe = require("./probe");
const { scriptedComplete } = require("./scripted-model");
const { createToolbelt } = require("./tools");

const NOW = new Date("2026-12-16T09:00:00.000Z");

function hours() {
  return [1, 2, 3, 4, 5, 6]
    .map((weekday) => ({ weekday, startTime: "09:00", endTime: "19:00", closed: false }))
    .concat([{ weekday: 0, startTime: "09:00", endTime: "13:00", closed: true }]);
}

function center(mission, extra = {}) {
  return {
    id: extra.id || "center-a",
    name: extra.name || "Centre A",
    slug: extra.slug || "centre-a",
    settings: {
      agenda: { hours: hours() },
      public: {
        services: [
          {
            name: extra.service || "Soin visage",
            price: extra.price ?? 49,
            duration: 45,
            depositEnabled: true,
            depositAmount: 20,
            visible: true,
          },
        ],
      },
      seya: {
        seyaMission: mission,
        relanceEnabled: true,
        relances: [
          { afterDays: 1, message: "" },
          { afterDays: 5, message: "Bonjour {prenom}, le centre {centre} reste disponible pour {offre}." },
          { afterDays: 14, message: "" },
        ],
        treatmentBriefs: [
          {
            name: extra.service || "Soin visage",
            brief: "Diagnostic offert. Aucun résultat n'est promis.",
            pricing: { bilan: "offert" },
          },
        ],
        offerMaps: [{ match: "visage", label: extra.service || "Soin visage", template: "modele_du_centre" }],
        ...(extra.seya || {}),
      },
    },
  };
}

function turn(policy, text, extra = {}) {
  return decideTurn({
    policy,
    memory: extra.memory || emptyMemory(),
    text,
    history: extra.history || [],
    offer: extra.offer || "Soin visage",
    agenda: { appointments: extra.appointments || [] },
    now: extra.now || NOW,
    complete: scriptedComplete,
    holds: extra.holds,
  });
}

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    setHeader() {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

describe("Seya V2", () => {
  it("choisit le modèle le plus capable parmi ceux qui sont disponibles", () => {
    assert.equal(
      chooseListedModel(["gpt-4o-mini", "gpt-4o", "gpt-6.2-sol", "gpt-6.3-astra", "gpt-5.6-terra"]),
      "gpt-6.2-sol",
    );
    assert.equal(chooseListedModel(["gpt-4o-mini", "gpt-4o"]), "gpt-4o");
    assert.equal(chooseListedModel(["gpt-4o", "gpt-4.1", "text-embedding-3-large"]), "gpt-4.1");
    assert.equal(chooseListedModel(["gpt-4o-mini"]), "gpt-4o-mini");
  });

  it("répond au prix et au samedi avec les faits du centre", async () => {
    const policy = policyFromCenter(center("welcome_relance_book"));
    const result = await turn(policy, "C'est combien le soin visage, et vous êtes ouverts le samedi ?");
    assert.equal(result.ok, true);
    assert.match(result.reply, /49/);
    assert.match(result.reply, /samedi/i);
    assert.equal(result.memory.questionsAsked.includes("tarif"), true);
    assert.equal(result.memory.questionsAsked.includes("samedi"), true);
  });

  it("comprend jeudi après 18 h et ne cite qu'un créneau réel", async () => {
    const policy = policyFromCenter(center("book"));
    const result = await turn(policy, "Je peux venir jeudi après 18h ?");
    assert.equal(result.ok, true);
    assert.equal(result.action, "offer_slots");
    assert.equal(result.slots.length > 0, true);
    assert.equal(result.slots.every((slot) => slot.time >= "18:00"), true);
    assert.match(result.reply, /18h/);
    assert.equal(result.hold, null);
    assert.match(result.reply, /pas encore enregistré/);
  });

  it("transmet un rappel quand la mission du centre n'est pas la réservation", async () => {
    const policy = policyFromCenter(center("qualify_callback"));
    const result = await turn(policy, "Jeudi après 18h, ce serait possible ?");
    assert.equal(result.ok, true);
    assert.equal(result.action, "handoff");
    assert.equal(result.slots.length, 0);
    assert.equal(/\d{1,2}\s*h/.test(result.reply), false);
  });

  it("retient une objection et arrête les messages sur demande", async () => {
    const policy = policyFromCenter(center("book"));
    const hesitant = await turn(policy, "C'est un peu cher, j'ai peur que ce soit douloureux.");
    assert.equal(hesitant.memory.objections.includes("prix"), true);
    assert.equal(hesitant.memory.hesitations.includes("appréhension"), true);
    assert.match(hesitant.reply, /garanti/i);
    const stopped = await turn(policy, "Merci, ne m'écrivez plus.");
    assert.equal(stopped.action, "stop");
    assert.equal(stopped.memory.stopped, true);
    const named = applyMemoryPatch(emptyMemory(), { profile: { firstName: "Camille" }, objections: ["prix"] });
    assert.equal(named.profile.firstName, "Camille");
    assert.equal(applyMemoryPatch(named, {}).profile.firstName, "Camille");
    const plan = planRelance({
      policy,
      memory: stopped.memory,
      conversation: { relanceCount: 0 },
      now: NOW,
    });
    assert.equal(plan.send, false);
    assert.equal(plan.reason, "stopped");
    const belt = createToolbelt({
      policy,
      memory: emptyMemory(),
      agenda: { appointments: [] },
      now: NOW,
      simulator: true,
      text: "Ne m'écrivez plus, s'il vous plaît.",
      history: [],
    });
    const forced = belt.execute("commit", {
      reply: "Bien compris. Nous ne vous relancerons pas.",
      action: "reply",
    });
    assert.equal(forced.accepted, true);
    assert.equal(forced.action, "stop");
    assert.equal(forced.memory.stopped, true);
  });

  it("transmet une situation de santé sans donner d'avis", async () => {
    const policy = policyFromCenter(center("book"));
    const result = await turn(policy, "Je suis enceinte, est-ce possible ?");
    assert.equal(result.action, "handoff");
    assert.equal(/vous pouvez|compatible/i.test(result.reply), false);
  });

  it("isole les tarifs de deux centres", () => {
    const left = policyFromCenter(center("book", { id: "a", name: "Centre A", price: 49 }));
    const right = policyFromCenter(center("book", {
      id: "b",
      name: "Centre B",
      price: 79,
      service: "Laser",
    }));
    const belt = createToolbelt({ policy: left, memory: emptyMemory(), agenda: { appointments: [] }, now: NOW });
    const facts = belt.execute("read_facts", { offer: "Soin visage" });
    assert.equal(JSON.stringify(facts).includes("79"), false);
    assert.equal(facts.center, "Centre A");
    assert.notEqual(left.centerId, right.centerId);
  });

  it("refuse un deuxième blocage du même créneau et ne l'enregistre pas", () => {
    const policy = policyFromCenter(center("book"));
    const holds = new Set();
    const belt = createToolbelt({
      policy,
      memory: emptyMemory(),
      agenda: { appointments: [] },
      now: NOW,
      holds,
      text: "Le premier créneau me convient.",
    });
    belt.setOffer("Soin visage");
    const searched = belt.execute("search_slots", { weekdays: [4], afterHour: 18, dayPart: "evening" });
    const slotId = searched.slots[0]?.id;
    const first = belt.execute("hold_slot", { slotId });
    const again = belt.execute("hold_slot", { slotId });
    assert.equal(first.ok, true);
    assert.equal(first.recorded, false);
    assert.equal(first.dryRun, true);
    assert.equal(again.ok, false);
  });

  it("respecte le texte de relance imposé et les heures calmes", () => {
    const policy = policyFromCenter(center("welcome_relance_book"));
    const imposed = planRelance({
      policy,
      memory: emptyMemory(),
      conversation: { firstName: "Marie", offer: "Soin visage", relanceCount: 1 },
      now: NOW,
      round: 2,
    });
    assert.equal(imposed.source, "center_text");
    assert.match(imposed.text, /Marie/);
    assert.match(imposed.text, /Centre A/);
    const quiet = planRelance({
      policy,
      memory: emptyMemory(),
      conversation: { relanceCount: 0 },
      now: new Date("2026-12-16T22:00:00.000Z"),
    });
    assert.equal(quiet.reason, "quiet_hours");
    const text = contextualRelanceText(
      planRelance({
        policy,
        memory: applyMemoryPatch(emptyMemory(), { objections: ["prix"], cares: ["visage"] }),
        conversation: { relanceCount: 0 },
        now: NOW,
        round: 1,
      }),
      applyMemoryPatch(emptyMemory(), { objections: ["prix"], cares: ["visage"] }),
    );
    assert.match(text, /prix/);
    assert.equal(/79|garanti/i.test(text), false);
  });

  it("accuse réception avant de traiter et ignore un doublon", async () => {
    const queue = createInboxQueue();
    const order = [];
    const accepted = queue.accept({ id: "msg-1", centerId: "center-a", payload: { text: "Bonjour" } });
    order.push("accepted");
    assert.equal(accepted.duplicate, false);
    assert.equal(queue.accept({ id: "msg-1", centerId: "center-a" }).duplicate, true);
    const job = await queue.processNext(async () => {
      order.push("processed");
      return { ok: true };
    });
    assert.deepEqual(order, ["accepted", "processed"]);
    assert.equal(job.status, "done");
  });

  it("rejette un tarif inventé", () => {
    const policy = policyFromCenter(center("book"));
    const verdict = guardReply({
      reply: "La séance est à 500 € et le résultat est garanti.",
      policy,
      facts: ["Soin visage : 49 €"],
      slots: [],
      action: "reply",
      stopped: false,
      health: { personal: false },
    });
    assert.equal(verdict.ok, false);
  });

  it("le simulateur reste réservé aux admins et n'écrit aucun rendez-vous", async () => {
    const inserts = [];
    const centerRow = center("book");
    const supabase = {
      auth: {
        getUser: async (token) => ({
          data: { user: { id: token === "admin" ? "admin-1" : "user-1" } },
        }),
      },
      from(table) {
        const chain = {
          select() {
            return chain;
          },
          eq(column, value) {
            chain.filter = [column, value];
            return chain;
          },
          gte() {
            return chain;
          },
          lte() {
            return chain;
          },
          limit() {
            return chain;
          },
          maybeSingle: async () => {
            if (table === "bookea_admins") {
              return { data: chain.filter?.[1] === "admin-1" ? { profile_id: "admin-1" } : null };
            }
            if (table === "centers") {
              return { data: centerRow };
            }
            return { data: null };
          },
          insert(row) {
            inserts.push({ table, row });
            return Promise.resolve({ error: null });
          },
          then(resolve) {
            return Promise.resolve(resolve({ data: [], error: null }));
          },
        };
        return chain;
      },
    };
    const refused = mockRes();
    await handleSimulate(
      { method: "POST", headers: { authorization: "Bearer visitor" }, body: { centerId: "center-a", text: "Bonjour" } },
      refused,
      { supabase },
    );
    assert.equal(refused.statusCode, 401);
    const allowed = mockRes();
    await handleSimulate(
      {
        method: "POST",
        headers: { authorization: "Bearer admin" },
        body: { centerId: "center-a", text: "C'est combien ?", offer: "Soin visage" },
      },
      allowed,
      { supabase, env: {} },
    );
    assert.equal(allowed.statusCode, 200);
    assert.equal(allowed.body.sentMessage, false);
    assert.equal(allowed.body.wroteAppointment, false);
    assert.equal(allowed.body.v2.preview, true);
    assert.equal(inserts.length, 0);
    const closed = mockRes();
    await handleProbe({ method: "POST", headers: { "x-seya-probe": "secret" } }, closed);
    assert.equal(closed.statusCode, 404);
  });
});
