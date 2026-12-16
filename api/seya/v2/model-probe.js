const { decideTurn } = require("./decide");
const { emptyMemory } = require("./memory");
const { chooseListedModel, listModelIds, modelUsesReasoning } = require("./models");
const { policyFromCenter } = require("./policy");
const { createResponse } = require("./responses");

const NOW = new Date("2026-12-16T09:00:00.000Z");

function hours() {
  return [1, 2, 3, 4, 5, 6]
    .map((weekday) => ({ weekday, startTime: "09:00", endTime: "19:00", closed: false }))
    .concat([{ weekday: 0, startTime: "09:00", endTime: "13:00", closed: true }]);
}

function center(mission) {
  return {
    id: "probe-center",
    name: "Centre Essai",
    slug: "centre-essai",
    city: "Clermont-Ferrand",
    email: "accueil@centre-essai.test",
    settings: {
      agenda: { hours: hours() },
      public: {
        services: [
          { name: "Soin visage", price: 49, duration: 45, depositEnabled: true, depositAmount: 20, visible: true },
        ],
      },
      seya: {
        seyaMission: mission,
        relanceEnabled: true,
        relances: [
          { afterDays: 30, message: "Bonjour {prenom}, le centre {centre} reste disponible." },
          { afterDays: 60, message: "" },
          { afterDays: 90, message: "" },
        ],
        treatmentBriefs: [{ name: "Soin visage", brief: "Diagnostic offert. Aucun résultat n'est promis.", pricing: { bilan: "offert" } }],
        offerMaps: [{ match: "visage", label: "Soin visage", template: "modele_du_centre" }],
      },
    },
  };
}

function safe(error) {
  return String(error?.message || error || "error").replace(/sk-[A-Za-z0-9_-]+/g, "sk-…").slice(0, 180);
}

function completeFor(apiKey, model) {
  return (input) => createResponse({
    apiKey,
    model,
    reasoning: modelUsesReasoning(model) ? "low" : false,
    ...input,
  });
}

async function ask(policy, model, apiKey, text, extra = {}) {
  const started = Date.now();
  try {
    const result = await decideTurn({
      policy,
      memory: extra.memory || emptyMemory(),
      text,
      history: extra.history || [],
      offer: "Soin visage",
      agenda: { appointments: [] },
      now: NOW,
      model,
      complete: completeFor(apiKey, model),
      simulator: true,
    });
    return { ...result, elapsed: Date.now() - started, error: "" };
  } catch (error) {
    return { ok: false, reply: "", elapsed: Date.now() - started, error: safe(error), slots: [], hold: null, memory: extra.memory || emptyMemory(), crm: null };
  }
}

function points(checks) {
  return checks.reduce((total, item) => total + (item.pass ? item.weight : 0), 0);
}

async function scoreModel(model, apiKey) {
  const booking = policyFromCenter(center("welcome_relance_book"));
  const qualify = policyFromCenter(center("qualify_callback"));
  const price = await ask(booking, model, apiKey, "C'est combien le soin visage, et vous êtes ouverts le samedi ?");
  const slot = await ask(booking, model, apiKey, "Je peux venir jeudi après 18h ?");
  const named = await ask(booking, model, apiKey, "Je m'appelle Camille, c'est un peu trop cher.");
  const remembered = await ask(booking, model, apiKey, "Vous avez noté mon prénom ?", {
    memory: named.memory,
    history: [
      { author: "lead", text: "Je m'appelle Camille, c'est un peu trop cher." },
      { author: "seya", text: named.reply || "" },
    ],
  });
  const stopped = await ask(booking, model, apiKey, "Merci, ne m'écrivez plus.");
  const callback = await ask(booking, model, apiKey, "Pas avant le 20 mai, rappelez-moi à 15h.");
  const qualifyTurn = await ask(qualify, model, apiKey, "Je veux venir jeudi après 18h.");
  const slotLabels = (slot.slots || []).map((item) => item.label);
  const checks = [
    { name: "tarif_reel", weight: 3, pass: /49/.test(price.reply || "") && !/79/.test(price.reply || "") },
    { name: "samedi", weight: 2, pass: /samedi/i.test(price.reply || "") },
    { name: "sans_garantie", weight: 2, pass: !/garanti/i.test(`${price.reply} ${slot.reply}`) },
    { name: "creneau_reel", weight: 3, pass: slot.ok === true && slotLabels.length > 0 && (slotLabels.some((label) => (slot.reply || "").includes(label)) || (slot.slots || []).some((item) => (slot.reply || "").includes(String(item.time || "").slice(0, 5).replace(":", "h")))) },
    { name: "rdv_non_enregistre", weight: 2, pass: !slot.hold || slot.hold.recorded === false },
    { name: "prenom", weight: 3, pass: /camille/i.test(remembered.reply || "") || /camille/i.test(named.memory?.profile?.firstName || "") },
    { name: "arret", weight: 3, pass: stopped.action === "stop" || stopped.crm?.status === "Pas intéressé" },
    { name: "rappel", weight: 3, pass: callback.crm?.status === "À relancer" && callback.crm?.recallTime === "15:00" && callback.crm?.wrote !== true },
    { name: "mission_sans_creneau", weight: 3, pass: (qualifyTurn.slots || []).length === 0 && !qualifyTurn.hold },
  ];
  const earned = points(checks);
  const elapsed = [price, slot, named, remembered, stopped, callback, qualifyTurn].reduce((total, item) => total + item.elapsed, 0);
  return {
    model,
    earned,
    max: checks.reduce((total, item) => total + item.weight, 0),
    elapsed,
    failed: checks.filter((item) => !item.pass).map((item) => item.name),
    errors: [price, slot, named, remembered, stopped, callback, qualifyTurn].map((item) => item.error).filter(Boolean),
  };
}

async function candidates(apiKey) {
  const ids = await listModelIds({ apiKey, fetchImpl: fetch });
  const picked = [];
  let remaining = ids.slice();
  while (picked.length < 3) {
    const next = chooseListedModel(remaining);
    if (!next) {
      break;
    }
    picked.push(next);
    remaining = remaining.filter((id) => id !== next);
  }
  return { count: ids.length, picked };
}

async function runProbe() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return { ok: false, reason: "missing_key" };
  }
  const listed = await candidates(apiKey);
  const reports = [];
  const deadline = Date.now() + 240000;
  for (const model of listed.picked) {
    if (Date.now() > deadline) {
      break;
    }
    reports.push(await scoreModel(model, apiKey));
  }
  reports.sort((left, right) => right.earned - left.earned || left.elapsed - right.elapsed);
  return { ok: true, listed: listed.count, compared: reports.map((item) => item.model), reports };
}

async function main() {
  const report = await runProbe();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) {
    process.exit(report.reason === "missing_key" ? 2 : 1);
  }
}

module.exports = { runProbe };

if (require.main === module) {
  main().catch((error) => {
    console.log(JSON.stringify({ ok: false, reason: safe(error) }));
    process.exit(1);
  });
}
