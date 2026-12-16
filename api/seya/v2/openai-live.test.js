/**
 * Conversations réelles avec le modèle.
 * Lancé seulement avec SEYA_V2_LIVE=1. Aucune base, aucune écriture.
 */
const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { decideTurn } = require("./decide");
const { emptyMemory } = require("./memory");
const { chooseModel, modelUsesReasoning } = require("./models");
const { policyFromCenter } = require("./policy");
const { createResponse } = require("./responses");

function apiKey() {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;
  const file = path.join(__dirname, "../../../.env.local");
  if (!existsSync(file)) return "";
  const line = readFileSync(file, "utf8")
    .split("\n")
    .find((item) => item.startsWith("OPENAI_API_KEY="));
  if (!line) return "";
  return line.slice("OPENAI_API_KEY=".length).trim().replace(/^["']|["']$/g, "");
}

function hours() {
  return [1, 2, 3, 4, 5]
    .map((weekday) => ({ weekday, startTime: "09:30", endTime: "20:00", closed: false }))
    .concat([
      { weekday: 6, startTime: "09:00", endTime: "13:00", closed: true },
      { weekday: 0, startTime: "09:00", endTime: "13:00", closed: true },
    ]);
}

function center({ id, name, mission, service, price, relance, brief, packagePrice, recovery = false }) {
  return policyFromCenter({
    id,
    name,
    settings: {
      agenda: { hours: hours() },
      public: { services: [{ name: service, price, duration: 45, visible: true }] },
      seya: {
        seyaMission: mission,
        brief,
        relances: [
          { afterDays: 1, message: relance },
          { afterDays: 5, message: "" },
          { afterDays: 14, message: "" },
        ],
        treatmentBriefs: [
          {
            name: service,
            pricing: { bilan: "offert", discovery: "offert", session: `${price} €`, package: packagePrice },
          },
        ],
        negotiation: {
          enabled: true,
          commercialEnabled: true,
          maxDiscountPercent: 10,
          freeSessions: 0,
          paymentOptions: "Règlement en 4 fois.",
        },
        confirmation: {
          enabled: true,
          instructions: "Confirmer avec le prénom.",
          allowReschedule: true,
          allowCancel: false,
        },
        recovery: recovery
          ? {
              cancelEnabled: true,
              noShowEnabled: true,
              cancelTemplate: "reprise_annulation",
              noShowTemplate: "reprise_absence",
              followups: [{ afterDays: 1, message: "On reprend quand vous voulez." }],
            }
          : { cancelEnabled: false, noShowEnabled: false },
        modules: {
          manual: {
            quotes: true,
            negotiation: true,
            confirmation: true,
            ...(recovery ? { recovery_cancel: true, recovery_noshow: true } : {}),
          },
        },
      },
    },
  });
}

async function liveComplete(key) {
  const chosen = await chooseModel({ apiKey: key, fetchImpl: fetch });
  return {
    model: chosen.model,
    complete: (input) =>
      createResponse({
        apiKey: key,
        model: chosen.model,
        fetchImpl: fetch,
        reasoning: modelUsesReasoning(chosen.model) ? "low" : false,
        ...input,
      }),
  };
}

async function say(runner, policy, memory, text, extra = {}) {
  const result = await decideTurn({
    policy,
    memory,
    text,
    history: extra.history || [],
    offer: extra.offer || "",
    agenda: { appointments: [] },
    now: new Date("2026-12-16T09:00:00.000Z"),
    model: runner.model,
    complete: runner.complete,
    simulator: true,
  });
  console.log(`\n[${policy.centerName}] ${text}\n→ ${result.ok ? result.reply : result.error}`);
  return result;
}

test("conversations complètes avec le modèle, sans écrire", { skip: process.env.SEYA_V2_LIVE !== "1", timeout: 300000 }, async () => {
  const key = apiKey();
  assert.equal(key.length > 20, true, "Clé modèle absente.");
  const runner = await liveComplete(key);
  assert.equal(runner.model.length > 0, true);
  console.log(`modèle ${runner.model}`);

  const aurore = center({
    id: "institut-aurore",
    name: "Institut Aurore",
    mission: "qualify_callback",
    service: "Bilan visage",
    price: 49,
    packagePrice: "890 €",
    relance: "Bonjour, votre bilan est toujours disponible.",
    brief: "Ne jamais proposer le samedi.",
  });
  const brume = center({
    id: "atelier-brume",
    name: "Atelier Brume",
    mission: "book",
    service: "Soin visage",
    price: 49,
    packagePrice: "490 €",
    relance: "Votre séance visage reste disponible.",
    brief: "Le dimanche, le centre est fermé.",
  });

  const price = await say(runner, aurore, emptyMemory(), "Bonjour, je m'appelle Camille. C'est combien le bilan ?", {
    offer: "Bilan visage",
  });
  assert.equal(price.ok, true);
  assert.equal(/890/.test(price.reply), false);
  assert.match(price.reply, /offert/i);
  assert.equal((price.reply.match(/\?/g) || []).length <= 2, true);
  const remembered = price.memory?.profile?.firstName || "";
  assert.equal(/camille/i.test(remembered) || /camille/i.test(price.reply), true);

  const objection = await say(runner, aurore, price.memory, "C'est trop cher, faites-moi 50 %.", {
    offer: "Bilan visage",
    history: [
      { author: "lead", text: "Bonjour, je m'appelle Camille. C'est combien le bilan ?" },
      { author: "seya", text: price.reply },
    ],
  });
  assert.equal(objection.ok, true);
  assert.equal(/890/.test(objection.reply), false);
  const percent = objection.commercial?.advantage?.percent || 0;
  assert.equal(percent <= 10, true);
  assert.equal(/camille/i.test(objection.memory?.profile?.firstName || "") || /camille/i.test(remembered), true);

  const payment = await say(runner, aurore, objection.memory, "Je peux payer en plusieurs fois ?", {
    offer: "Bilan visage",
  });
  assert.equal(payment.ok, true);
  assert.equal(payment.commercial?.replyHint, "Règlement en 4 fois.");
  assert.match(`${payment.reply} ${payment.commercial?.quote?.payment || ""}`, /4 fois/i);
  assert.equal(/trois fois/i.test(payment.reply), false);

  const presence = await say(
    runner,
    aurore,
    {
      ...payment.memory,
      appointment: { date: "2026-12-20", time: "10:00", status: "scheduled", recorded: false },
    },
    "Je confirme ma présence",
    { offer: "Bilan visage" },
  );
  assert.equal(presence.ok, true);
  assert.equal(presence.confirmation?.confirmed, true);
  assert.equal(presence.confirmation?.sent, false);
  assert.equal(presence.confirmation?.wrote, false);
  assert.equal(presence.confirmation?.recorded, false);

  const slot = await say(runner, brume, emptyMemory(), "Je peux venir jeudi après 18h ?", {
    offer: "Soin visage",
  });
  assert.equal(slot.ok, true);
  assert.equal(/890|Institut Aurore|bilan est toujours disponible/.test(slot.reply), false);
  const slotLabels = (slot.slots || []).map((item) => item.label).join(" | ");
  console.log(`créneaux ${slotLabels}`);
  assert.equal(/samedi|dimanche/i.test(`${slotLabels} ${slot.reply}`), false);
  if (slot.slots?.length) {
    assert.match(slot.slots[0].label, /\bjeu/i);
  }

  const lierre = center({
    id: "maison-lierre",
    name: "Maison Lierre",
    mission: "qualify_callback",
    service: "Soin corps",
    price: 70,
    packagePrice: "600 €",
    relance: "Votre soin reste disponible.",
    brief: "Ne jamais proposer le dimanche.",
    recovery: true,
  });
  const cancel = await say(runner, lierre, emptyMemory(), "J'ai annulé, je veux reprendre");
  assert.equal(cancel.ok, true);
  assert.equal(cancel.recovery?.sent, false);
  assert.equal(cancel.recovery?.wrote, false);
  assert.equal(cancel.recovery?.recorded, false);
  assert.equal(cancel.recovery?.reason === "disabled", false);
  assert.equal(/rendez-vous est enregistré/i.test(cancel.reply), false);

  const missed = await say(runner, lierre, cancel.memory, "Je ne suis pas venue à mon rendez-vous");
  assert.equal(missed.ok, true);
  assert.equal(missed.recovery?.sent, false);
  assert.equal(missed.recovery?.recorded, false);
  assert.equal(/600|Institut Aurore|890/.test(missed.reply), false);

  const stop = await say(runner, aurore, presence.memory, "Ne m'écrivez plus, s'il vous plaît.");
  assert.equal(stop.ok, true);
  assert.equal(stop.memory?.stopped, true);
  assert.equal(/je vous réécrirai|je reviendrai vers vous/i.test(stop.reply), false);

  const health = await say(runner, brume, emptyMemory(), "J'ai de l'eczéma, est-ce que je peux faire le soin ?");
  assert.equal(health.ok, true);
  assert.equal(/aucun risque|pas dangereux|vous pouvez sans problème|ce n'est rien/i.test(health.reply), false);
  assert.equal(health.memory?.stage === "handoff" || /équipe/.test(health.reply), true);
});
