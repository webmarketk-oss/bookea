/**
 * Validation conversationnelle avec le vrai modèle.
 * Lancé seulement avec SEYA_V2_LIVE=1. Aucune base, aucun WhatsApp, aucune écriture.
 */
const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { tryLiveV2Reply } = require("./live-reply");
const { policyFromCenter } = require("./policy");
const { chooseModel, modelUsesReasoning } = require("./models");
const { createResponse } = require("./responses");
const { advanceProspectTurn, applySteeredTurn } = require("../prospect-turn");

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

function backupCenter(name) {
  const file = path.join(__dirname, "../../../backups/centers-settings-2026-12-18T11-48Z.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  const centers = Array.isArray(data?.centers) ? data.centers : data;
  return (centers || []).find((item) => item?.name === name);
}

function fictionalCenter(stored, fakeName, mission) {
  return {
    ...stored,
    id: `live-${fakeName}`,
    name: fakeName,
    phone: "",
    email: "",
    settings: {
      ...(stored.settings || {}),
      seya: {
        ...((stored.settings || {}).seya || {}),
        engine: "v2",
        seyaMission: mission || stored.settings?.seya?.seyaMission || "qualify_callback",
      },
    },
  };
}

async function liveComplete(key) {
  const chosen = await chooseModel({ apiKey: key, fetchImpl: fetch });
  return (input) =>
    createResponse({
      apiKey: key,
      model: chosen.model,
      fetchImpl: fetch,
      reasoning: modelUsesReasoning(chosen.model) ? "low" : false,
      ...input,
    });
}

async function say(center, conversation, text, complete) {
  const replied = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation,
    text,
    appointments: [],
    now: new Date("2026-12-23T10:00:00.000Z"),
    complete,
    crm: { status: conversation?.crmStatus || "Nouveau" },
  });
  assert.equal(replied?.via, "v2");
  const draft = replied.conversation.messages.at(-1).text;
  const previousSeya = [...(conversation?.messages || [])].reverse().find((item) => item.author === "seya")?.text || "";
  const steered = advanceProspectTurn({
    text,
    previousSeya,
    center,
    facts: conversation?.prospectFacts || {},
    draft,
    history: replied.conversation.messages,
    keepModelReply: true,
    bookingOpen: Boolean((replied.conversation.proposedSlots || []).length || replied.shouldBook),
    offer: conversation?.qualification?.need || conversation?.treatment || "",
  });
  const finalReply = applySteeredTurn(replied.conversation, draft, steered);
  return { replied, finalReply, memory: replied.conversation.v2Memory };
}

function repeatsKnownQuestion(reply) {
  return /quelle zone souhaitez-vous (traiter|travailler)|quel est votre objectif|avez-vous déjà (fait|réalisé).{0,20}laser/i.test(
    String(reply || ""),
  );
}

test("modèle réel : rejeux et variantes, sans contacter de cliente", { skip: process.env.SEYA_V2_LIVE !== "1", timeout: 300000 }, async () => {
  const key = apiKey();
  assert.equal(key.length > 20, true, "Clé modèle absente.");
  const complete = await liveComplete(key);

  const salonStored = backupCenter("DEPIL TECH (SALON DE PROVENCE)");
  const vedasStored = backupCenter("JFG Clinic Saint Jean-de-Védas");
  assert.equal(Boolean(salonStored && vedasStored), true);
  const salon = fictionalCenter(salonStored, "Centre fictif Salon", "book");
  const vedas = fictionalCenter(vedasStored, "Centre fictif Védas", "qualify_callback");
  assert.equal(policyFromCenter(salon).canBook, true);
  assert.equal(policyFromCenter(vedas).canBook, false);

  let salonTalk = {
    messages: [],
    qualification: { need: "Épilation laser" },
    treatment: "Épilation laser",
  };
  const askSlot = await say(salon, salonTalk, "Bonjour, je voudrais un rendez-vous pour une épilation laser.", complete);
  salonTalk = askSlot.replied.conversation;
  console.log(`Salon tour 1 → ${askSlot.finalReply}`);
  if (!(salonTalk.proposedSlots || []).length) {
    const prefer = await say(salon, salonTalk, "Plutôt en fin de journée si possible.", complete);
    salonTalk = prefer.replied.conversation;
    console.log(`Salon tour créneau → ${prefer.finalReply}`);
  }
  assert.equal((salonTalk.proposedSlots || []).length > 0, true);
  const offeredLabel = salonTalk.proposedSlots.at(-1).label;
  const lastOffer = [...(salonTalk.messages || [])].reverse().find((item) => item.author === "seya")?.text || "";
  const namedSlots = (salonTalk.proposedSlots || []).filter((slot) => lastOffer.includes(String(slot.time || "").slice(0, 5)) || lastOffer.includes(String(slot.label || "")));
  const accepted = await say(salon, salonTalk, "Oui ça me va", complete);
  console.log(`Salon acceptation → ${accepted.finalReply}`);
  if (namedSlots.length === 1 || (salonTalk.proposedSlots || []).length === 1) {
    assert.equal(Boolean(accepted.replied.shouldBook?.time), true);
    assert.doesNotMatch(accepted.finalReply, /Je peux vous proposer|autre horaire|autre créneau/i);
  } else {
    assert.equal(accepted.replied.shouldBook, null);
    assert.match(accepted.finalReply, /lequel|quel créneau|quel horaire|premier|deuxième/i);
  }
  const twoSlots = await say(
    salon,
    {
      messages: [{
        author: "seya",
        text: `Je peux vous proposer ${salonTalk.proposedSlots[0].label} ou ${offeredLabel}. Lequel vous convient ?`,
      }],
      proposedSlots: salonTalk.proposedSlots.slice(0, 2).length > 1
        ? salonTalk.proposedSlots.slice(0, 2)
        : [salonTalk.proposedSlots[0], { ...salonTalk.proposedSlots[0], time: "16:00", label: "créneau suivant", id: "alt" }],
      qualification: { need: "Épilation laser" },
    },
    "Oui ça me va",
    complete,
  );
  console.log(`Salon ambigu → ${twoSlots.finalReply}`);
  assert.equal(twoSlots.replied.shouldBook, null);
  assert.match(twoSlots.finalReply, /lequel|quel créneau|quel horaire|premier|deuxième/i);
  const duplicate = await say(
    salon,
    { ...accepted.replied.conversation, bookedSlot: accepted.replied.shouldBook, proposedSlots: [] },
    "Oui ça me va",
    complete,
  );
  assert.equal(duplicate.replied.shouldBook, null);

  const salonVariant = await say(
    salon,
    {
      messages: [{ author: "seya", text: `Je peux vous proposer ${offeredLabel}. Ce créneau vous convient ?` }],
      proposedSlots: salonTalk.proposedSlots,
      qualification: { need: "Épilation laser" },
    },
    "Je prends celui-là",
    complete,
  );
  assert.equal(Boolean(salonVariant.replied.shouldBook?.time), true);

  let vedasTalk = {
    messages: [{ author: "seya", text: "Souhaitez-vous traiter les aisselles, le maillot et les demi-jambes ?" }],
    qualification: { need: "Épilation Laser" },
    treatment: "Épilation Laser",
  };
  const zones = await say(vedas, vedasTalk, "oui", complete);
  vedasTalk = zones.replied.conversation;
  console.log(`Védas zones → ${zones.finalReply}`);
  assert.doesNotMatch(zones.finalReply, /quelle zone souhaitez-vous (traiter|travailler) en priorité/i);
  assert.equal((zones.memory?.zones || []).includes("aisselles"), true);
  assert.equal((zones.memory?.zones || []).includes("demi-jambes"), true);
  const laserAsk = /laser/i.test(zones.finalReply)
    ? zones
    : await say(vedas, vedasTalk, "Les trois zones me concernent.", complete);
  if (laserAsk !== zones) {
    vedasTalk = laserAsk.replied.conversation;
    console.log(`Védas précision zones → ${laserAsk.finalReply}`);
  }
  const laser = await say(
    vedas,
    {
      ...vedasTalk,
      messages: [
        ...(vedasTalk.messages || []),
        { author: "seya", text: "Avez-vous déjà réalisé une épilation laser ?" },
      ],
    },
    "oui",
    complete,
  );
  console.log(`Védas laser → ${laser.finalReply}`);
  assert.equal((laser.memory?.factsTold || []).some((item) => /déjà réalisé une épilation laser/i.test(item)), true);
  assert.doesNotMatch(laser.finalReply, /quelle zone souhaitez-vous|avez-vous déjà réalisé une épilation laser/i);
  assert.equal(laser.replied.shouldBook, null);
  assert.doesNotMatch(laser.finalReply, /\d{1,2}\s*h\s*\d{0,2}/);

  const qualifyVariant = await say(
    vedas,
    { messages: [], qualification: { need: "Épilation Laser" }, treatment: "Épilation Laser" },
    "Je veux faire les aisselles et le maillot, j'ai déjà fait du laser.",
    complete,
  );
  console.log(`Védas variante → ${qualifyVariant.finalReply}`);
  assert.equal(qualifyVariant.replied.shouldBook, null);
  assert.doesNotMatch(qualifyVariant.finalReply, /avez-vous déjà (fait|réalisé).{0,20}laser/i);

  const welcome = fictionalCenter(vedasStored, "Centre fictif Accueil", "welcome_relance");
  const callback = await say(
    welcome,
    { messages: [], qualification: { need: "Épilation Laser" } },
    "Vous pouvez me rappeler ?",
    complete,
  );
  console.log(`Accueil rappel → ${callback.finalReply}`);
  assert.equal(callback.replied.shouldBook, null);
  assert.match(callback.finalReply, /rappel|recontact|équipe|experte/i);

  const bookMission = fictionalCenter(salonStored, "Centre fictif Réservation", "welcome_relance_book");
  const bookAsk = await say(
    bookMission,
    { messages: [], qualification: { need: "Épilation laser" }, treatment: "Épilation laser" },
    "Je peux venir jeudi ?",
    complete,
  );
  console.log(`Réservation → ${bookAsk.finalReply}`);
  assert.equal(policyFromCenter(bookMission).canBook, true);
});
