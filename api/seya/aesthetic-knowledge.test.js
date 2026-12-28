const test = require("node:test");
const assert = require("node:assert/strict");

delete process.env.OPENAI_API_KEY;

const { generateSeyaReply } = require("./ai");
const { startConversation } = require("./agent");
const { inferCareFamily } = require("./care-family");
const { commercialGuard } = require("./commercial-guard");
const {
  technologyReply,
  technologyStatus,
} = require("./center-knowledge");
const { policyFromCenter } = require("./v2/policy");
const { stableInstructionPrefix } = require("./v2/prompt");
const { createToolbelt } = require("./v2/tools");

const NOW = new Date("2026-10-15T10:00:00");
const hours = [1, 2, 3, 4, 5, 6, 0].map((weekday) => ({
  weekday,
  startTime: "09:00",
  endTime: "19:00",
  closed: weekday === 0,
}));

const GENERIC_ANTIAGE = {
  name: "Institut Anti-âge",
  seya: {
    seyaMission: "qualify_callback",
    bookAppointment: false,
    handoffToHuman: true,
    treatmentBriefs: [
      { name: "Soin anti-âge", brief: "Soin anti-âge. Diagnostic offert.", pricing: { bilan: "offert" } },
    ],
  },
};

const RADIO_IN_BRIEF = {
  name: "Institut Radio",
  seya: {
    seyaMission: "qualify_callback",
    bookAppointment: false,
    treatmentBriefs: [
      {
        name: "Soin anti-âge",
        brief: "Soin anti-âge. Radiofréquence visage pour la fermeté. Diagnostic offert.",
        pricing: { bilan: "offert" },
      },
    ],
  },
};

const NO_HIFU = {
  name: "Institut Sans HIFU",
  seya: {
    seyaMission: "qualify_callback",
    bookAppointment: false,
    treatmentBriefs: [
      {
        name: "Soin anti-âge",
        brief: "Soin anti-âge. Pas de HIFU. Radiofréquence visage. Diagnostic offert.",
        pricing: { bilan: "offert" },
      },
    ],
  },
};

function lastSeya(conversation) {
  return [...(conversation.messages || [])].reverse().find((item) => item.author === "seya")?.text || "";
}

function open(place, treatment) {
  return startConversation(
    { leadId: `lead-${place.name}`, centerId: place.name, firstName: "Léa", phone: "0611223344", treatment },
    place.name,
    place.seya,
  );
}

async function say(place, conversation, text) {
  const result = await generateSeyaReply({
    conversation,
    text,
    seya: place.seya,
    appointments: [],
    hours,
    centerName: place.name,
    centerAddress: "1 rue de la Paix, 74000 Annecy",
    centerId: place.name,
    now: NOW,
  });
  return { conversation: result.conversation, said: lastSeya(result.conversation) };
}

function antiAgePolicy(place) {
  return policyFromCenter({
    id: place.name,
    name: place.name,
    settings: { seya: place.seya, public: { services: [{ name: "Soin anti-âge", price: 90, duration: 45, visible: true }] } },
  });
}

test("une fiche générique n’empêche pas de comprendre relâchement, HIFU, rides et ovale", () => {
  assert.equal(inferCareFamily("J’ai un relâchement de l’ovale"), "visage");
  assert.equal(inferCareFamily("Vous faites du HIFU ?"), "visage");
  assert.equal(inferCareFamily("J’ai des rides"), "visage");
  assert.equal(inferCareFamily("Soin anti-âge"), "visage");
  assert.equal(inferCareFamily("radiofréquence pour le ventre"), "minceur");
  const prefix = stableInstructionPrefix();
  assert.match(prefix, /connaissances générales en esthétique/);
  assert.match(prefix, /information absente n'est pas une prestation indisponible/);
  assert.match(prefix, /ne promets aucun résultat/);
});

test("HIFU non renseigné : comprendre l’objectif, rester honnête, continuer", () => {
  const sources = ["Soin anti-âge. Diagnostic offert."];
  assert.equal(technologyStatus("Vous faites du HIFU pour l’ovale ?", sources, "visage").status, "unknown");
  const reply = technologyReply({
    text: "Vous faites du HIFU pour l’ovale et le relâchement ?",
    family: "visage",
    sources,
  });
  assert.match(reply, /HIFU/);
  assert.match(reply, /relâchement|ovale/);
  assert.match(reply, /pas la confirmation/);
  assert.match(reply, /experte pourra confirmer/);
  assert.match(reply, /\?/);
  assert.doesNotMatch(reply, /n’utilise pas|n’est pas proposé|fiche|garanti|résultat/i);
});

test("HIFU explicitement indisponible n’est pas traité comme une information manquante", () => {
  const sources = ["Soin anti-âge. Pas de HIFU. Radiofréquence visage."];
  assert.equal(technologyStatus("Vous faites du HIFU ?", sources, "visage").status, "unavailable");
  const reply = technologyReply({ text: "Vous faites du HIFU ?", family: "visage", sources });
  assert.match(reply, /n’est pas proposé ici/);
  assert.match(reply, /radiofréquence/);
  assert.match(reply, /\?/);
  assert.doesNotMatch(reply, /pas la confirmation/);
});

test("radiofréquence écrite dans le brief générique reste une capacité du centre", () => {
  const sources = ["Soin anti-âge. Radiofréquence visage pour la fermeté."];
  assert.equal(technologyStatus("Vous faites de la radiofréquence ?", sources, "visage").status, "recorded");
  const reply = technologyReply({
    text: "Vous faites de la radiofréquence pour l’ovale ?",
    family: "visage",
    sources,
  });
  assert.match(reply, /radiofréquence/i);
  assert.doesNotMatch(reply, /pas la confirmation|n’est pas proposé/);
});

test("le garde-fou autorise de nommer une techno demandée sans l’attribuer au centre", () => {
  const policy = antiAgePolicy(GENERIC_ANTIAGE);
  assert.equal(commercialGuard({
    reply: "Le HIFU correspond à des ultrasons focalisés. Je n’ai pas la confirmation que le centre l’utilise. Qu’est-ce qui vous gêne le plus aujourd’hui ?",
    policy,
    offer: "Soin anti-âge",
    text: "Vous faites du HIFU pour le relâchement ?",
    selectedLines: [],
  }).ok, true);
  assert.equal(commercialGuard({
    reply: "Le centre utilise le HIFU pour raffermir l’ovale.",
    policy,
    offer: "Soin anti-âge",
    text: "Vous faites du HIFU pour le relâchement ?",
    selectedLines: [],
  }).ok, false);
});

test("le garde-fou accepte une radiofréquence présente dans le brief, même si le nom du soin est générique", () => {
  const policy = antiAgePolicy(RADIO_IN_BRIEF);
  assert.equal(commercialGuard({
    reply: "La radiofréquence agit par la chaleur pour raffermir la peau.",
    policy,
    offer: "Soin anti-âge",
    text: "Vous faites de la radiofréquence ?",
    selectedLines: [],
  }).ok, true);
});

test("read_facts distingue techno enregistrée, inconnue et indisponible", () => {
  const unknown = createToolbelt({
    policy: antiAgePolicy(GENERIC_ANTIAGE),
    memory: {},
    text: "Vous faites du HIFU pour l’ovale ?",
    history: [],
  }).execute("read_facts", { offer: "Soin anti-âge" });
  assert.equal(unknown.technology.status, "unknown");
  assert.deepEqual(unknown.technology.asked, ["hifu"]);
  assert.match(unknown.technology.concern, /ovale/);

  const recorded = createToolbelt({
    policy: antiAgePolicy(RADIO_IN_BRIEF),
    memory: {},
    text: "Vous faites de la radiofréquence ?",
    history: [],
  }).execute("read_facts", { offer: "Soin anti-âge" });
  assert.equal(recorded.technology.status, "recorded");
  assert.equal(recorded.technology.recorded.includes("radiofrequence"), true);

  const unavailable = createToolbelt({
    policy: antiAgePolicy(NO_HIFU),
    memory: {},
    text: "Vous faites du HIFU ?",
    history: [],
  }).execute("read_facts", { offer: "Soin anti-âge" });
  assert.equal(unavailable.technology.status, "unavailable");
});

test("V1 : HIFU sur soin anti-âge générique continue la découverte sans inventer la machine", async () => {
  let turn = await say(GENERIC_ANTIAGE, open(GENERIC_ANTIAGE, "Soin anti-âge"), "J’ai un relâchement de l’ovale");
  assert.doesNotMatch(turn.said, /HIFU|radiofréquence|garanti/i);
  turn = await say(GENERIC_ANTIAGE, turn.conversation, "Vous faites du HIFU ?");
  assert.match(turn.said, /HIFU/);
  assert.match(turn.said, /pas la confirmation/);
  assert.match(turn.said, /\?/);
  assert.doesNotMatch(turn.said, /Notre experte pourra vous renseigner plus précisément|n’utilise pas le HIFU|le centre utilise le HIFU/i);
});

test("axe minceur : cryolipolyse non renseignée reste inconnue, sans inventer l’appareil", () => {
  const reply = technologyReply({
    text: "Vous faites la cryolipolyse pour le ventre ?",
    family: "minceur",
    sources: ["Bilan minceur offert. Pressothérapie et cavitation."],
  });
  assert.match(reply, /cryo/i);
  assert.match(reply, /pas la confirmation/);
  assert.match(reply, /pressothérapie|cavitation/);
  assert.doesNotMatch(reply, /n’utilise pas la cryo/);
});

test("axe épilation : lumière pulsée non renseignée n’est pas déclarée absente", () => {
  const reply = technologyReply({
    text: "C’est de la lumière pulsée ?",
    family: "epilation",
    sources: ["Épilation au laser diode. Bilan pilaire offert."],
  });
  assert.match(reply, /lumière pulsée/);
  assert.match(reply, /pas la confirmation/);
  assert.match(reply, /laser diode/);
  assert.doesNotMatch(reply, /n’utilise pas la lumière pulsée/);
});
