const test = require("node:test");
const assert = require("node:assert/strict");

delete process.env.OPENAI_API_KEY;

let aiReply = "";
const openaiPath = require.resolve("openai");
require.cache[openaiPath] = {
  id: openaiPath,
  filename: openaiPath,
  loaded: true,
  exports: class {
    constructor() {
      this.chat = {
        completions: { create: async () => ({ choices: [{ message: { content: aiReply } }] }) },
      };
    }
  },
};

const { generateSeyaReply } = require("./ai");
const { relanceCopy, startConversation } = require("./agent");
const { centerNotifyCopy } = require("./center-notify");

const NOW = new Date("2026-10-14T10:00:00");
const GAILLARD = "JFG Clinic Gaillard";
const NO_PLANNING =
  /disponibilit|quand seriez|quel jour|quelle heure|créneau|opératrice|distance|habitez|annemasse/i;

const seya = {
  seyaMission: "qualify_callback",
  bookAppointment: false,
  treatmentBriefs: [
    {
      name: "Soin minceur",
      brief: "Réceptionniste.",
      pricing: { bilan: "offert", discovery: "offerte", sessionPolicy: "after_bilan" },
    },
    { name: "Épilation définitive", brief: "Réceptionniste." },
    { name: "Soin visage", brief: "Réceptionniste." },
  ],
};

function hours() {
  return [1, 2, 3, 4, 5, 6, 0].map((weekday) => ({
    weekday,
    startTime: "09:00",
    endTime: "19:00",
    closed: weekday === 0,
  }));
}

function lastSeya(conversation) {
  return (
    [...(conversation.messages || [])]
      .reverse()
      .find((item) => item.author === "seya")?.text || ""
  );
}

function open(treatment, centerName = GAILLARD, settings = seya) {
  return startConversation(
    { leadId: `lead-${treatment}`, centerId: "gaillard", firstName: "Léa", phone: "0611223344", treatment },
    centerName,
    settings,
  );
}

async function say(conversation, text, centerName = GAILLARD, settings = seya) {
  const result = await generateSeyaReply({
    conversation,
    text,
    seya: settings,
    appointments: [],
    hours: hours(),
    centerName,
    centerAddress: "58 rue de la Libération, 74240 Gaillard",
    centerId: "gaillard",
    now: NOW,
  });
  assert.equal(result.shouldBook, null);
  return result.conversation;
}

test("Gaillard minceur : besoin → déjà testé → fiche/bilan → rappel seulement après confirmation", async () => {
  const settings = {
    ...seya,
    treatmentBriefs: [
      {
        name: "Soin minceur",
        brief:
          "Après les régimes, on propose un rééquilibrage alimentaire avec suivi sur application. Des compléments physio-minces peuvent être conseillés, sans être obligatoires. Technologies : cryolipolyse et radiofréquence. Le bilan et la séance découverte sont offerts.",
        pricing: {
          bilan: "offert",
          discovery: "offerte",
          sessionPolicy: "after_bilan",
          package: "à partir de 500 euros",
        },
      },
    ],
  };
  let conversation = open("Soin minceur", GAILLARD, settings);
  conversation = await say(conversation, "Bonjour oui", GAILLARD, settings);
  assert.match(lastSeya(conversation), /objectif.*zones/i);
  conversation = await say(
    conversation,
    "Je voudrais perdre du ventre et des cuisses",
    GAILLARD,
    settings,
  );
  assert.match(lastSeya(conversation), /ventre|cuisses/i);
  assert.match(lastSeya(conversation), /déjà testé/i);
  assert.doesNotMatch(lastSeya(conversation), /quelles zones|quel est votre objectif/i);
  conversation = await say(conversation, "J'ai déjà fait des régimes", GAILLARD, settings);
  assert.match(lastSeya(conversation), /rééquilibrage|application|bilan/i);
  assert.match(lastSeya(conversation), /Souhaitez-vous/i);
  assert.doesNotMatch(lastSeya(conversation), /rappellera/i);
  assert.equal(Boolean(conversation.teamNotes?.handedOffAt), false);

  conversation = await say(conversation, "Oui je veux bien le bilan", GAILLARD, settings);
  assert.match(lastSeya(conversation), /expert ou une experte minceur.*rappellera/i);
  assert.equal(conversation.status, "À recontacter");
  assert.equal(conversation.bookingState.pendingQuestion, "callback");
  for (const item of conversation.messages.filter((entry) => entry.author === "seya").slice(1)) {
    assert.doesNotMatch(item.text, NO_PLANNING);
  }

  conversation = await say(conversation, "Merci", GAILLARD, settings);
  assert.equal(conversation.status, "À recontacter");
  assert.doesNotMatch(lastSeya(conversation), /C’est bien noté, je le transmets à l’équipe/);
  assert.doesNotMatch(lastSeya(conversation), NO_PLANNING);
});

test("Gaillard épilation : zones, déjà testé, rappel d’un expert en épilation", async () => {
  let conversation = open("Épilation définitive");
  assert.match(lastSeya(conversation), /quelles zones/i);
  conversation = await say(conversation, "Les jambes et le maillot");
  assert.match(lastSeya(conversation), /déjà testé/i);
  conversation = await say(conversation, "non jamais");
  assert.match(lastSeya(conversation), /expert ou une experte en épilation du centre vous rappellera/);
});

test("Gaillard et Sallanches visage : le soin découverte est un essai sur la moitié du visage et un diagnostic i-Probe", async () => {
  const expected = /moitié du visage.*i-Probe.*i-Diag/is;
  let gaillard = open("Soin visage");
  gaillard = await say(gaillard, "Le soin découverte cela correspond à quoi?");
  assert.match(lastSeya(gaillard), expected);
  assert.match(lastSeya(gaillard), /tester les technologies et avoir le ressenti/i);
  assert.doesNotMatch(lastSeya(gaillard), /Je n’ai pas cette information/i);
  gaillard = await say(gaillard, "J'ai des rides et la peau terne");
  assert.match(lastSeya(gaillard), /déjà testé/i);
  assert.doesNotMatch(lastSeya(gaillard), /i-Probe/i);

  let sallanches = open("Soin visage", "JFG Clinic Sallanches");
  sallanches = await say(
    sallanches,
    "À quoi correspond le soin découverte ?",
    "JFG Clinic Sallanches",
  );
  assert.match(lastSeya(sallanches), expected);
  assert.doesNotMatch(lastSeya(sallanches), /Je n’ai pas cette information/i);

  let minceur = open("Soin minceur");
  minceur = await say(minceur, "Le soin découverte cela correspond à quoi?");
  assert.doesNotMatch(lastSeya(minceur), /i-Probe|moitié du visage/i);

  let bruz = open("Soin visage", "JFG Clinic Bruz");
  bruz = await say(bruz, "Le soin découverte cela correspond à quoi?", "JFG Clinic Bruz");
  assert.doesNotMatch(lastSeya(bruz), /i-Probe|moitié du visage/i);
});

test("Gaillard visage : message détaillé + technologies, elle ne dit pas « on ne fait pas les soins » et ne redemande pas le besoin", async () => {
  const settings = {
    ...seya,
    treatmentBriefs: [
      {
        name: "Visage",
        brief:
          "Diagnostic i-Diag et i-Probe. Technologies : peeling aux ultrasons, radiofréquence, ultrasons séquentiels, masque LED. Soin découverte offert.",
      },
      { name: "Laser", brief: "Épilation laser." },
      { name: "Soin minceur", brief: "Cryo et radiofréquence." },
    ],
  };
  const message =
    "Je souhaiterais améliorer la fermeté de mon visage, notamment l’ovale, les bajoues et la jawline. Je souhaite également raffermir la peau, atténuer les plis du sourire et retrouver un visage plus tonique et mieux redessiné, tout en gardant un résultat naturel.\nJ’aimerais connaître les soins et technologies que vous proposez pour répondre à ces besoins. Merci beaucoup !";
  let conversation = open("Soin visage", GAILLARD, settings);
  conversation = await say(conversation, message, GAILLARD, settings);
  const reply = lastSeya(conversation);
  assert.doesNotMatch(reply, /ne faisons pas/i);
  assert.doesNotMatch(reply, /qu['’]est-ce qui vous pr[ée]occupe/i);
  assert.doesNotMatch(reply, /je n['’]ai pas cette information/i);
  assert.match(reply, /radiofr/i);
  assert.doesNotMatch(reply, /\bLED\b/i);
  const relance = relanceCopy(conversation, 1, GAILLARD, settings);
  assert.doesNotMatch(relance, /ce que vous recherchez/i);
  assert.match(relance, /rappeler|rappellera/i);
});

test("Gaillard visage live : offre Bouchra, fiche sans appareils, relance CRM ignorée", async () => {
  const settings = {
    ...seya,
    relances: [
      {
        message:
          "Bonjour {prenom} 😊 C'est Seya AI de {centre}. Je reviens vers vous au sujet de notre offre : {offre} ✨ Quel jour et à quelle heure êtes-vous disponible ? Une opératrice vous rappellera à ce moment-là 📞",
        afterDays: 1,
      },
    ],
    offerMaps: [
      {
        label: "Bilan ultra-personnalisé + Soin découverte OFFERTS",
        match: "Visage",
        template: "seya_visage_jerome",
      },
    ],
    treatmentBriefs: [
      {
        name: "Visage",
        title: "Bilan ultra-personnalisé + Soin découverte OFFERTS",
        opening:
          "Bonjour 😊 Moi c’est Seya AI, l’assistante virtuelle du centre [centre] ! J’ai bien reçu votre demande concernant notre offre Bilan ultra-personnalisé + Soin découverte OFFERTS. Pour mieux vous orienter, qu’aimeriez-vous améliorer au niveau de votre peau et sur quelle zone en particulier ?",
        brief:
          "Ta mission est uniquement de qualifier le prospect pour l’offre visage Lift4 de JFG Clinic Gaillard, puis de transmettre les informations à l’équipe pour un rappel.",
        pricing: { bilan: "offert", discovery: "offert" },
      },
      { name: "Laser", brief: "Laser Triwave." },
      { name: "Soin minceur", brief: "Cryo, Mag, pressothérapie." },
    ],
  };
  const opening = open(
    "Bilan ultra-personnalisé + Soin découverte OFFERTS",
    GAILLARD,
    settings,
  );
  assert.doesNotMatch(lastSeya(opening), /minceur|créneau|opératrice/i);
  assert.match(lastSeya(opening), /peau|visage|offre/i);

  let conversation = opening;
  conversation = await say(
    conversation,
    "Je souhaiterais améliorer la fermeté de mon visage, notamment l’ovale, les bajoues et la jawline. J’aimerais connaître les soins et technologies que vous proposez pour répondre à ces besoins.",
    GAILLARD,
    settings,
  );
  assert.doesNotMatch(lastSeya(conversation), /ne faisons pas|je n['’]ai pas cette information|minceur/i);
  assert.match(lastSeya(conversation), /ovale|bajoues|jawline/i);
  assert.match(lastSeya(conversation), /diagnostic/i);
  assert.match(lastSeya(conversation), /déjà testé/i);

  conversation = await say(conversation, "Plus d'éclat et fermeté", GAILLARD, settings);
  assert.doesNotMatch(lastSeya(conversation), /rappellera/i);
  assert.doesNotMatch(lastSeya(conversation), /je n['’]ai pas cette information/i);
  assert.match(lastSeya(conversation), /déjà testé|note/i);

  const relance = relanceCopy(conversation, 1, GAILLARD, settings);
  assert.doesNotMatch(relance, NO_PLANNING);
  assert.doesNotMatch(relance, /ce que vous recherchez/i);
  assert.match(relance, /rappeler|rappellera/i);
});

test("Gaillard : cuisses après une offre visage, elle reprend le besoin et ne redemande pas l’objectif", async () => {
  const settings = {
    ...seya,
    offerMaps: [
      {
        label: "Bilan ultra-personnalisé + Soin découverte OFFERTS",
        match: "Visage",
      },
    ],
    treatmentBriefs: [
      {
        name: "Visage",
        title: "Bilan ultra-personnalisé + Soin découverte OFFERTS",
        brief:
          "Ta mission est uniquement de qualifier le prospect pour l’offre visage Lift4, puis de transmettre à l’équipe.",
      },
      { name: "Soin minceur", brief: "Cryo, Mag, pressothérapie." },
    ],
  };
  let conversation = open(
    "Bilan ultra-personnalisé + Soin découverte OFFERTS",
    GAILLARD,
    settings,
  );
  conversation = {
    ...conversation,
    campaign: "Soin minceur",
    messages: [
      ...conversation.messages,
      {
        author: "seya",
        text: "Bonjour Elena 😊 C’est Seya AI de JFG Clinic Gaillard. Je reviens vers vous au sujet de notre offre : bilan ultra-personnalisé + Soin découverte OFFERTS ✨ Quel jour et à quelle heure êtes-vous disponible ? Une opératrice vous rappellera à ce moment-là 📞",
      },
    ],
  };
  conversation = await say(
    conversation,
    "J'ai 24 ans et je me sens bien dans mon corps. Je souhaiterais simplement commencer à corriger ce problème au niveau des cuisses avant qu'il ne s'aggrave et qu'il ne devienne plus difficile à traiter.",
    GAILLARD,
    settings,
  );
  const reply = lastSeya(conversation);
  assert.match(reply, /cuisses/i);
  assert.match(reply, /déjà testé/i);
  assert.doesNotMatch(reply, /préoccupe|peau|quel est votre objectif/i);
  assert.doesNotMatch(reply, NO_PLANNING);
  assert.equal(conversation.qualification?.need, "Soin minceur");
});

test("Gaillard visage : un besoin seul est repris, sans redemander la préoccupation", async () => {
  let conversation = open("Soin visage");
  conversation = await say(conversation, "Bonjour, j’aimerais raffermir l’ovale de mon visage");
  assert.match(lastSeya(conversation), /ovale|raffermir/i);
  assert.match(lastSeya(conversation), /déjà testé/i);
  assert.doesNotMatch(lastSeya(conversation), /qu['’]est-ce qui vous pr[ée]occupe/i);
});

test("Gaillard visage : « vous proposez quoi comme soins » ne part pas à l’équipe", async () => {
  let conversation = open("Visage");
  conversation = await say(conversation, "Vous proposez quoi comme soins pour le visage ?");
  assert.doesNotMatch(lastSeya(conversation), /je n['’]ai pas cette information/i);
  assert.match(lastSeya(conversation), /soins visage|diagnostic/i);
});

test("Gaillard visage : préoccupations et attentes, un simple bonjour ne compte pas comme réponse", async () => {
  let conversation = open("Soin visage");
  conversation = await say(conversation, "Bonjour");
  assert.match(lastSeya(conversation), /préoccupe.*attendez/i);
  conversation = await say(conversation, "J'ai des rides et la peau terne");
  assert.match(lastSeya(conversation), /déjà testé/i);
  conversation = await say(conversation, "oui des soins en institut");
  assert.match(lastSeya(conversation), /expert ou une experte en soins visage du centre vous rappellera/);
});

test("Gaillard : informations déjà données, pas de question répétée, proposition de bilan", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(
    conversation,
    "Je veux perdre du ventre, j'ai déjà fait des régimes sans résultat",
  );
  assert.match(lastSeya(conversation), /bilan|Souhaitez-vous/i);
  assert.doesNotMatch(lastSeya(conversation), /rappellera/i);
  assert.equal(
    conversation.messages.filter((item) =>
      /quel est votre objectif|déjà testé une solution/i.test(item.text),
    ).length,
    0,
  );
});

test("Gaillard minceur : zones seules → objectif, puis déjà testé (pas de clôture anticipée)", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(conversation, "Le ventre et les hanches.");
  assert.match(lastSeya(conversation), /objectif/i);
  assert.doesNotMatch(lastSeya(conversation), /rappellera/i);
  assert.equal(Boolean(conversation.teamNotes?.handedOffAt), false);
  conversation = await say(conversation, "Affiner ma silhouette");
  assert.match(lastSeya(conversation), /déjà testé/i);
  conversation = await say(
    conversation,
    "Quel appareil utilisez-vous pour la minceur ?",
  );
  assert.match(lastSeya(conversation), /experte|fiche|machines|équipe|cryo|radio|technologie/i);
  assert.match(lastSeya(conversation), /\?/);
  assert.doesNotMatch(lastSeya(conversation), /fiche du centre|réglages|pas cette information|pas disponible|cryolipolyse|radiofréquence/i);
  assert.doesNotMatch(
    lastSeya(conversation),
    /C’est bien noté, je le transmets à l’équipe/,
  );
});

test("Gaillard minceur : perte de poids, zones puis kilos", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(conversation, "Je voudrais perdre du poids");
  assert.match(lastSeya(conversation), /zones/i);
  conversation = await say(conversation, "Le ventre");
  assert.match(lastSeya(conversation), /Combien de kilos aimeriez-vous perdre \?/);
  conversation = await say(conversation, "Une dizaine");
  assert.match(lastSeya(conversation), /déjà testé/i);
  conversation = await say(conversation, "non jamais");
  assert.match(lastSeya(conversation), /bilan|Souhaitez-vous/i);
  conversation = await say(conversation, "Oui");
  assert.equal(conversation.status, "À recontacter");
  assert.match(conversation.teamNotes.need, /kilos : Une dizaine/);
  assert.equal(conversation.messages.filter((item) => /combien de kilos/i.test(item.text)).length, 1);
});

test("Gaillard minceur : ventre et kilos déjà dits, elle reprend le besoin", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(
    conversation,
    "Je voudrais perdre du ventre, j’ai environ 8 kilos à perdre",
  );
  assert.match(lastSeya(conversation), /ventre/i);
  assert.match(lastSeya(conversation), /8 kilos/i);
  assert.match(lastSeya(conversation), /déjà testé/i);
  assert.doesNotMatch(lastSeya(conversation), /quelles zones|combien de kilos/i);
});

test("Gaillard minceur : technologies du ventre, sans redemander l’objectif", async () => {
  const settings = {
    ...seya,
    treatmentBriefs: [
      {
        name: "Soin minceur",
        brief:
          "Le centre dispose des équipements suivants : cryo, électrostimulation avec la Mag, pressothérapie, tunnel minceur et Scan 360. Le bilan complet et la séance découverte sont offerts.",
        pricing: { bilan: "offert", discovery: "offert" },
      },
    ],
  };
  let conversation = open("Soin minceur", GAILLARD, settings);
  conversation = await say(
    conversation,
    "Je voudrais perdre du ventre. J’aimerais connaître les soins et technologies que vous proposez.",
    GAILLARD,
    settings,
  );
  assert.doesNotMatch(lastSeya(conversation), /je n['’]ai pas cette information|ne faisons pas/i);
  assert.match(lastSeya(conversation), /cryo|électrostimulation/i);
  assert.doesNotMatch(lastSeya(conversation), /quelles zones|quel est votre objectif/i);
});

test("Gaillard minceur : « vous proposez quoi comme soins » ne part pas à l’équipe", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(conversation, "Vous proposez quoi comme soins minceur ?");
  assert.doesNotMatch(lastSeya(conversation), /je n['’]ai pas cette information/i);
  assert.match(lastSeya(conversation), /soins minceur|bilan|analyse corporelle/i);
});

test("Gaillard minceur : kilos déjà précisés, zones encore demandées", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(conversation, "J'aimerais perdre 8 kilos");
  assert.match(lastSeya(conversation), /zones/i);
  assert.equal(conversation.messages.filter((item) => /combien de kilos/i.test(item.text)).length, 0);
  conversation = await say(conversation, "Ventre et hanches");
  assert.match(lastSeya(conversation), /déjà testé/i);
});

test("Gaillard minceur : plutôt mince, pas de perte de poids, pas de question kilos", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(
    conversation,
    "Mon objectif est de réduire, voire éliminer, un petit amas de graisse localisé uniquement au niveau du bas du ventre, sous le nombril. Je suis plutôt mince et je ne cherche pas à perdre du poids, mais simplement à avoir un ventre plus plat.",
  );
  assert.match(lastSeya(conversation), /plutôt mince/i);
  assert.match(lastSeya(conversation), /amas sous le nombril/i);
  assert.match(lastSeya(conversation), /pas une perte de poids/i);
  assert.match(lastSeya(conversation), /déjà essayé/i);
  assert.doesNotMatch(lastSeya(conversation), /Combien de kilos/i);
  assert.equal(conversation.qualification.kilos, "pas de perte de poids");
  conversation = await say(conversation, "Non");
  assert.doesNotMatch(lastSeya(conversation), /Combien de kilos/i);
  assert.match(lastSeya(conversation), /bilan|Souhaitez-vous/i);
});

test("Gaillard Paula : tarifs, e-mail, rendez-vous déjà pris, et la graisse est bien éliminée", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(
    conversation,
    "Bonjour Seya. J’aimerais réduire la graisse au niveau du ventre, du dos et un peu des jambes. Je souhaiterais faire un bilan minceur complet. Pourriez-vous également me renseigner sur les tarifs et me dire combien de séances seraient nécessaires pour perdre environ 2 à 3 kg de graisse ?",
  );
  assert.doesNotMatch(lastSeya(conversation), /Quel est votre objectif, et quelles zones/i);
  assert.match(lastSeya(conversation), /séances se précise au bilan|offert/i);
  assert.doesNotMatch(lastSeya(conversation), /Je n’ai pas cette information/i);

  conversation = await say(conversation, "Je n’ai jamais essayé de soins minceur ni de traitements avec des appareils.");
  assert.match(lastSeya(conversation), /Souhaitez-vous que je fasse remonter/i);

  conversation = await say(
    conversation,
    "Bonjour, vous pouvez m'envoyer le rendez vous, sur mon mail. urquizavacapaula@gmail.com",
  );
  assert.match(lastSeya(conversation), /urquizavacapaula@gmail.com/);
  assert.doesNotMatch(lastSeya(conversation), /Libération|souhaitez-vous que je fasse remonter/i);

  conversation = await say(
    conversation,
    "Oui, j’ai parlé ce matin avec l’une de vos collègues, qui m’a fixé un rendez-vous pour ce samedi à 7h30 du matin. J’aimerais recevoir la confirmation à l’adresse e-mail urquizavacapaula@gmail.com, car celle que vous avez enregistrée n’est pas correcte.",
  );
  assert.match(lastSeya(conversation), /samedi 7h30/);
  assert.match(lastSeya(conversation), /urquizavacapaula@gmail.com/);
  assert.doesNotMatch(lastSeya(conversation), /Libération|souhaitez-vous que je fasse remonter|rappellera pour convenir/i);

  conversation = await say(
    conversation,
    "Bonjour, j’ai vu votre publicité sur Instagram. J’aimerais savoir quelle technique vous utilisez pour réduire la graisse du ventre, du dos et des cuisses. Est-ce que ce traitement élimine réellement la graisse ou fait simplement perdre des centimètres temporairement ?",
  );
  assert.match(lastSeya(conversation), /plusieurs techniques/);
  assert.match(lastSeya(conversation), /irréversible/);
  assert.doesNotMatch(lastSeya(conversation), /Je n’ai pas cette information/i);
});

test("Gaillard Vanessa : un oui, même avec une question, transmet sans redemander", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(conversation, "Perte de poids en général et rétention d'eau au niveau des jambes");
  conversation = await say(conversation, "Ventre + jambes");
  conversation = await say(conversation, "Diététicienne");
  assert.match(lastSeya(conversation), /Souhaitez-vous que je fasse remonter/i);
  conversation = await say(conversation, "Oui mais quelle serait vos disponibilités ? Un samedi ?");
  assert.match(lastSeya(conversation), /transmets votre préférence|rappellera/i);
  assert.doesNotMatch(lastSeya(conversation), /Souhaitez-vous que je fasse remonter/i);
  assert.equal(conversation.status, "À recontacter");
  assert.ok(conversation.teamNotes?.handedOffAt);
  for (const reply of ["Oki", "Je suis plutôt disponible entre 12h et 14h ou après 18h en semaine pour un appel", "Ouo", "Oui"]) {
    conversation = await say(conversation, reply);
    assert.doesNotMatch(lastSeya(conversation), /Souhaitez-vous que je fasse remonter/i, reply);
  }
});

test("Gaillard : consigne « Ne lui applique pas l’offre » détectée comme fuite", () => {
  const gaillard = require("./gaillard");
  assert.equal(
    gaillard.leaksInternalBrief(
      "Ne lui applique pas l’offre minceur et conserve son besoin minceur initial.",
    ),
    true,
  );
  assert.equal(gaillard.leaksInternalBrief("Le bilan et la séance découverte sont offerts."), false);
});

test("Gaillard : polish IA qui recopie la fiche ou colle les mots est rejetée", async () => {
  process.env.OPENAI_API_KEY = "test";
  try {
    aiReply =
      "Leparcours comprendun accompagnementau rééquilibragealimentaireavec unsuivi suruneapplication. Pour un objectif de perte de poids, explique que l’approche est globale. Ne prescris pas de régime. Souhaitez-vous que je fasse remonter votre demande pour un bilan minceur offert avec un expert du centre ?";
    let conversation = open("Soin minceur");
    conversation = await say(conversation, "Une diminution de la graisse du ventre");
    assert.match(lastSeya(conversation), /zones|objectif|déjà (testé|essayé)/i);
    assert.doesNotMatch(lastSeya(conversation), /prescris|explique que|Leparcours|comprendun/i);
    assert.doesNotMatch(lastSeya(conversation), /Souhaitez-vous que je fasse remonter/i);
  } finally {
    delete process.env.OPENAI_API_KEY;
    aiReply = "";
  }
});

test("Gaillard : polish IA ne remplace pas une question ouverte par un rappel expert", async () => {
  process.env.OPENAI_API_KEY = "test";
  try {
    aiReply =
      "Merci pour ces précisions 😊 Un expert ou une experte minceur du centre vous rappellera pour échanger sur votre besoin et convenir de votre rendez-vous.";
    let conversation = open("Soin minceur");
    conversation = await say(conversation, "Le ventre et les hanches.");
    assert.match(lastSeya(conversation), /objectif/i);
    assert.doesNotMatch(lastSeya(conversation), /rappellera/i);
    assert.equal(Boolean(conversation.teamNotes?.handedOffAt), false);
  } finally {
    delete process.env.OPENAI_API_KEY;
    aiReply = "";
  }
});

test("Gaillard : reformulation IA rejetée, la réponse de remplacement ne repose pas une question déjà répondue", async () => {
  process.env.OPENAI_API_KEY = "test";
  try {
    let conversation = open("Soin visage");
    aiReply = "Quel est votre objectif ? Quand seriez-vous disponible ?";
    conversation = await say(conversation, "J'ai des taches et la peau terne");
    assert.match(lastSeya(conversation), /déjà testé/i);
    assert.doesNotMatch(lastSeya(conversation), /objectif|disponible/i);

    aiReply = "D’accord. Quelles zones souhaitez-vous traiter ?";
    conversation = await say(conversation, "Le soleil, c'est grave ?");
    assert.doesNotMatch(lastSeya(conversation), /quelles zones|préoccupe/i);
  } finally {
    delete process.env.OPENAI_API_KEY;
    aiReply = "";
  }
});

test("Gaillard : disponibilité spontanée gardée pour l’équipe, sans promesse de rappel à cette heure", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(conversation, "Je suis dispo mardi après-midi pour venir");
  assert.match(lastSeya(conversation), /je note votre préférence pour l’équipe/i);
  assert.match(lastSeya(conversation), /objectif/i);
  assert.doesNotMatch(lastSeya(conversation), /mardi|rappellera (mardi|à)/i);
  conversation = await say(conversation, "Affiner les cuisses");
  conversation = await say(conversation, "rappelez moi demain à 18h");
  assert.match(lastSeya(conversation), /déjà testé/i);
  conversation = await say(conversation, "non");
  assert.match(lastSeya(conversation), /bilan|Souhaitez-vous/i);
  conversation = await say(conversation, "Oui");
  assert.equal(conversation.status, "À recontacter");

  const prefs = conversation.teamNotes.preferences;
  assert.equal(prefs[0].context, "pour venir au centre");
  assert.equal(prefs[1].context, "pour être rappelé(e)");
  const mail = centerNotifyCopy({ kind: "callback", centerName: GAILLARD, conversation }).text;
  assert.match(mail, /demande à être rappelé/);
  assert.match(mail, /« Je suis dispo mardi après-midi pour venir » \(pour venir au centre\)/);
  assert.match(mail, /Aucun rappel ni rendez-vous n’a été promis/);
  assert.doesNotMatch(mail, /opératrice/i);

  conversation = await say(conversation, "Samedi matin c'est mieux");
  assert.equal(lastSeya(conversation), "Merci, je note votre préférence pour l’équipe 😊");
  assert.doesNotMatch(lastSeya(conversation), /Souhaitez-vous que je fasse remonter|samedi/i);
});

test("Gaillard : pantalon et modalités non renseignées, réponse prudente", async () => {
  let conversation = open("Épilation définitive");
  conversation = await say(conversation, "Est-ce que je peux garder mon pantalon ?");
  assert.equal(
    lastSeya(conversation),
    "Notre experte pourra vous renseigner plus précisément sur ce point et vous conseiller en fonction de vos besoins.",
  );
  assert.equal(conversation.teamNotes?.handedOffAt, undefined);
  assert.equal(conversation.teamNotes?.question?.status, "pending");
  assert.match(conversation.teamNotes?.question?.text, /pantalon/);
});

test("Gaillard : modalité validée dans la fiche du soin, elle est reprise telle quelle", async () => {
  const withTenue = {
    ...seya,
    treatmentBriefs: seya.treatmentBriefs.map((item) =>
      /minceur/i.test(item.name)
        ? { ...item, brief: "Réceptionniste. Un short jetable est fourni pour la séance." }
        : item,
    ),
  };
  let conversation = open("Soin minceur", GAILLARD, withTenue);
  conversation = await say(conversation, "Je dois venir en jupe ou en pantalon ?", GAILLARD, withTenue);
  assert.equal(
    lastSeya(conversation),
    "Un short jetable est fourni pour la séance. Quel est votre objectif, et quelles zones aimeriez-vous travailler ?",
  );
});

test("Gaillard : bilan et découverte minceur, environ 1 h 30 au total, découverte ~20 min", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(conversation, "Ça dure combien de temps le bilan ?");
  assert.match(lastSeya(conversation), /environ 1 h 30/);
  assert.match(lastSeya(conversation), /20 minutes/);
  conversation = await say(conversation, "La séance découverte dure combien de temps ?");
  assert.match(lastSeya(conversation), /20 minutes/);
  assert.doesNotMatch(lastSeya(conversation), /1 h 30/);
});

test("Gaillard épilation : prix demandé sans tarif en fiche, rien d’inventé, promotions à voir au centre", async () => {
  let conversation = open("Épilation définitive");
  conversation = await say(conversation, "C'est combien pour les jambes ?");
  assert.doesNotMatch(lastSeya(conversation), /\d+\s*€/);
  assert.match(lastSeya(conversation), /promotions sont régulièrement proposées.*à voir au centre/);
});

test("Gaillard épilation : tarif de la fiche + mention des promotions", async () => {
  const priced = {
    ...seya,
    treatmentBriefs: seya.treatmentBriefs.map((item) =>
      /pilation/i.test(item.name)
        ? { ...item, pricing: { session: "63 €", sessionPolicy: "from" } }
        : item,
    ),
  };
  let conversation = open("Épilation définitive", GAILLARD, priced);
  conversation = await say(conversation, "Quel est le prix d'une séance ?", GAILLARD, priced);
  assert.match(lastSeya(conversation), /63 €/);
  assert.match(lastSeya(conversation), /promotions sont régulièrement proposées/);
});

test("Gaillard : question IA, réponse transparente", async () => {
  let conversation = open("Soin visage");
  conversation = await say(conversation, "Vous êtes une IA ?");
  assert.match(
    lastSeya(conversation),
    /^Je suis Seya, l’assistante virtuelle du centre JFG Clinic Gaillard 😊 .* Qu’est-ce qui vous préoccupe au niveau de votre peau/,
  );
});

test("Gaillard : adresse du centre uniquement, pas de distance ni d’autre centre", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(conversation, "Où se trouve le centre ?");
  assert.match(lastSeya(conversation), /^Nous sommes au 58 rue de la Libération, 74240 Gaillard\. /);
  conversation = await say(conversation, "J'habite à Annemasse");
  assert.doesNotMatch(lastSeya(conversation), NO_PLANNING);
  assert.doesNotMatch(lastSeya(conversation), /centre à|autre centre/i);
});

test("Gaillard : oui au bilan et demande de prix transmet le rappel", async () => {
  let conversation = open("Soin minceur");
  conversation = await say(
    conversation,
    "Pour ma part, j'aimerais perdre de la graisse au niveau du ventre. Pour le reste, je peux y parvenir en faisant plus d'exercice.",
  );
  conversation = await say(
    conversation,
    "J'ai essayé la cryothérapie une fois, il y a de nombreuses années",
  );
  conversation = await say(
    conversation,
    "Oui, avec plaisir. Ce serait super d'avoir aussi une liste des prix.",
  );
  const reply = lastSeya(conversation);
  assert.match(reply, /offerts, c’est gratuit|devis personnalisé/i);
  assert.match(reply, /expert ou une experte minceur.*rappellera/i);
  assert.doesNotMatch(reply, /ce que vous recherchez|déjà testé|quel est votre objectif/i);
  assert.equal(conversation.status, "À recontacter");
  assert.ok(conversation.teamNotes?.handedOffAt);
  assert.equal(conversation.bookingState.pendingQuestion, "callback");
  const relance = relanceCopy(conversation, 1, GAILLARD, seya);
  assert.match(relance, /vous rappellera/);
  assert.doesNotMatch(relance, /ce que vous recherchez/i);
});

test("Gaillard : sans texte saisi, la relance ne demande ni dispo ni opératrice", () => {
  const conversation = open("Soin minceur");
  for (const round of [1, 2, 3]) {
    const text = relanceCopy(conversation, round, GAILLARD, seya);
    assert.match(text, /expert ou une experte du centre/);
    assert.doesNotMatch(text, NO_PLANNING);
  }
});

test("Gaillard : le texte saisi part à son J+, tel quel", () => {
  const conversation = open("Soin minceur");
  const custom = {
    ...seya,
    relances: [
      {
        afterDays: 1,
        message:
          "Bonjour {prenom} 😊 C'est Seya de {centre}. Quel jour et à quelle heure êtes-vous disponible ? Une opératrice vous rappellera à ce moment-là",
      },
      {
        afterDays: 15,
        message:
          "Bonjour {prenom} 😊 Votre demande est toujours enregistrée chez {centre} (offre : {offre}).",
      },
      {
        afterDays: 30,
        message:
          "Bonjour {prenom} 🌸 N'oubliez pas : notre offre ({offre}) est toujours valable chez {centre}.",
      },
    ],
  };
  const first = relanceCopy(conversation, 1, GAILLARD, custom);
  assert.match(first, /Bonjour Léa/);
  assert.doesNotMatch(first, NO_PLANNING);
  assert.match(first, /expert ou une experte du centre/);
  const second = relanceCopy(conversation, 2, GAILLARD, custom);
  assert.match(second, /toujours enregistrée chez JFG Clinic Gaillard/);
  assert.match(second, /offre :/);
  const third = relanceCopy(conversation, 3, GAILLARD, custom);
  assert.match(third, /toujours valable chez JFG Clinic Gaillard/);
  assert.doesNotMatch(third, /opératrice/);
});

test("Clermont n’est pas concerné : la mission rappel garde son fonctionnement", async () => {
  const clermont = "JFG Clinique Clermont";
  let conversation = open("Soin minceur", clermont);
  conversation = await say(conversation, "Je veux un rendez-vous", clermont);
  conversation = await say(conversation, "Jeudi à 15h", clermont);
  assert.match(lastSeya(conversation), /demande a été transmise à l’équipe, avec votre préférence \(jeudi 15\/10 vers 15h\)/);
  const relance = relanceCopy(conversation, 1, clermont, seya);
  assert.match(relance, /Bonjour Léa, je reprends notre échange sur Soin minceur/);
  assert.match(relance, /question|utile/i);
  assert.doesNotMatch(relance, /créneau|disponibilit|jeudi/i);
});

test("Gaillard : après rappel, les questions pratiques restent traitées sans réponse générique", async () => {
  const priced = {
    ...seya,
    treatmentBriefs: [
      {
        name: "Soin minceur",
        brief:
          "Analyse corporelle puis séance découverte. Technologies minceur : cryolipolyse et radiofréquence.",
        pricing: {
          bilan: "offert",
          discovery: "offerte",
          sessionPolicy: "after_bilan",
          package: "à partir de 500 euros. Paiement jusqu'à 10x possible",
        },
      },
      {
        name: "Épilation définitive",
        brief: "Épilation laser. Consignes au bilan pilaire.",
        pricing: { session: "63 €", sessionPolicy: "from" },
      },
      { name: "Soin visage", brief: "Diagnostic peau." },
    ],
    centerProfile: {
      activity: "Technologies minceur et épilation laser",
      extras: "Un enfant peut attendre en salle d’attente accompagné d’un adulte.",
    },
  };
  let conversation = open("Soin minceur", GAILLARD, priced);
  conversation = await say(conversation, "Bonsoir le ventre et les poignées d amour", GAILLARD, priced);
  assert.match(lastSeya(conversation), /objectif/i);
  conversation = await say(conversation, "Affiner ma silhouette", GAILLARD, priced);
  assert.match(lastSeya(conversation), /déjà (testé|essayé)/i);
  conversation = await say(conversation, "Oui mais pas de résultats", GAILLARD, priced);
  assert.match(lastSeya(conversation), /bilan|Souhaitez-vous|\bcryo\b|radiofréquence/i);
  assert.doesNotMatch(lastSeya(conversation), /rappellera/i);
  conversation = await say(conversation, "Oui pour le bilan", GAILLARD, priced);
  assert.match(lastSeya(conversation), /expert ou une experte minceur.*rappellera/i);
  assert.equal(conversation.status, "À recontacter");
  assert.ok(conversation.teamNotes?.handedOffAt);

  const turns = [
    ["Je peux pas prendre rdv tout de suite ?", /réservation se fait avec l’équipe|convenir de votre rendez-vous/i],
    ["J ai vu que vous faisiez l épilation c est de la lumière pulsée ?", /laser|lumière pulsée|fiche/i],
    ["J ai eu un cancer il y a 2 ans je peux faire vos machines ?", /validation médicale/i],
    ["Et les soins visage vous faites ?", /proposons/i],
    ["Tu es pas un humain ?", /assistante virtuelle/i],
    ["Le prix c est quoi ?", /tarif|fiche|offert|gratuit|diagnostic|équipe/i],
    ["Combien de temps dure le bilan minceur ?", /1 h 30|20 minutes/i],
    ["Comment se déroule un bilan ?", /analyse corporelle|séance découverte/i],
    ["Vous êtes situés où ?", /58 rue de la Libération/i],
    ["En France ou en suisse ?", /France.*Gaillard|frontière suisse/i],
    ["Je peux venir avec mon enfant lors du rdv ?", /enfant|salle d’attente/i],
    ["Est ce que ça fait mal ?", /indolore/i],
    ["Ça coûte cher?", /offert|gratuit/i],
    ["Et après c est quoi vos prix ?", /500 euros|10x/i],
    ["Vous utilisez quoi comme technologie ?", /\bcryo\b|radiofréquence/i],
    ["Quel appareil utilisez-vous pour la minceur ?", /\bcryo\b|radiofréquence/i],
    ["Je veux faire épiler les jambes entières ça coute combien ?", /63 €|épilation|bilan pilaire/i],
    ["Oui mais pour l épilation laser ?", /63 €/i],
  ];

  for (const [message, expected] of turns) {
    conversation = await say(conversation, message, GAILLARD, priced);
    assert.match(
      lastSeya(conversation),
      expected,
      `« ${message} » → ${lastSeya(conversation)}`,
    );
    assert.doesNotMatch(
      lastSeya(conversation),
      /^Un expert ou une experte du centre pourra vous répondre en détail|C’est bien noté, je le transmets à l’équipe/,
      `réponse générique bloquée pour « ${message} »`,
    );
  }
});

test("Centre en mode prise de rendez-vous : une demande de créneau reste active", async () => {
  const booker = {
    seyaMission: "book",
    bookAppointment: true,
    askForAppointment: true,
    handoffToHuman: true,
    treatmentBriefs: [
      {
        name: "Soin minceur",
        brief: "Réceptionniste.",
        pricing: { bilan: "offert", discovery: "offerte", sessionPolicy: "after_bilan" },
      },
    ],
  };
  const center = "JFG Clinic Test Book";
  let conversation = startConversation(
    {
      leadId: "lead-book-mode",
      centerId: "test-book",
      firstName: "Léa",
      phone: "0611223344",
      treatment: "Soin minceur",
    },
    center,
    booker,
  );
  const result = await generateSeyaReply({
    conversation,
    text: "Je veux un rendez-vous jeudi après-midi",
    seya: booker,
    appointments: [],
    hours: hours(),
    centerName: center,
    centerAddress: "1 rue Test, 75001 Paris",
    centerId: "test-book",
    now: NOW,
  });
  assert.match(lastSeya(result.conversation), /jeudi|créneau|disponible|propose/i);
  assert.notEqual(result.conversation.status, "À recontacter");
});

const STRUCTURED_MINCEUR = `ACCUEIL ET BESOINS
Demande l'objectif et les zones à travailler.
RÉGIMES
Pose la question des régimes déjà essayés. « J'ai fait plusieurs régimes sans résultat » répond déjà à la question.
ACCOMPAGNEMENT
Le centre propose un rééquilibrage alimentaire avec un coaching personnalisé.
Le suivi se fait sur une application, entre les séances.
Des compléments alimentaires Physiomins peuvent être proposés selon les besoins, sans obligation.
BILAN ET TECHNOLOGIES
Les technologies proposées au centre.
- Cryolipolyse
- Radiofréquence
Le bilan minceur complet et la séance découverte sont offerts.`;

const structured = {
  ...seya,
  treatmentBriefs: seya.treatmentBriefs.map((item) =>
    /minceur/i.test(item.name) ? { ...item, brief: STRUCTURED_MINCEUR } : item,
  ),
};
const LEAK = /BILAN ET TECHNOLOGIES|répond déjà|[«»]|C’est noté pour l’équipe/;

async function sayAll(turns, settings = structured) {
  let conversation = open("Soin minceur", GAILLARD, settings);
  for (const text of turns) {
    conversation = await say(conversation, text, GAILLARD, settings);
    assert.doesNotMatch(lastSeya(conversation), LEAK, `« ${text} » → ${lastSeya(conversation)}`);
  }
  return conversation;
}

test("Gaillard : conversation de la capture, sans consigne recopiée ni rappel sur une question", async () => {
  let conversation = await sayAll([
    "Je veux perdre du poids sur mon ventre",
    "10 kilos ça sera déjà bien",
    "Non enfin juste régime",
  ]);
  assert.match(lastSeya(conversation), /rééquilibrage alimentaire|séance découverte sont offerts|bilan minceur offert/i);
  assert.match(lastSeya(conversation), /bilan minceur offert.*\?$/);
  conversation = await say(conversation, "Et vous faites l'épilation laser", GAILLARD, structured);
  assert.match(lastSeya(conversation), /^Oui, nous proposons l’épilation laser\./);
  assert.match(lastSeya(conversation), /bilan minceur offert.*\?$/);
  assert.equal(conversation.status, "Qualifié");
  assert.equal(conversation.teamNotes?.handedOffAt, undefined);
});

test("Gaillard : question appareil pendant la qualification, réponse de la fiche puis question en attente", async () => {
  const conversation = await sayAll([
    "Je veux perdre du poids sur mon ventre",
    "Quel appareil utilisez-vous pour la minceur ?",
  ]);
  assert.equal(
    lastSeya(conversation),
    "Pour le ventre, le centre utilise la cryo, qui réalise une bio-destruction des graisses locales par le froid, et la radiofréquence, qui agit par la chaleur pour raffermir la peau. Le bilan permet de choisir ce qui convient à votre cas. Combien de kilos aimeriez-vous perdre ?",
  );
  assert.equal(conversation.teamNotes?.handedOffAt, undefined);
});

test("Gaillard : changement de sujet, réponse puis reprise du parcours sans perdre l’acquis", async () => {
  const conversation = await sayAll([
    "Je veux perdre du poids sur mon ventre",
    "10 kilos ça sera déjà bien",
    "Au fait c'est où exactement le centre ?",
  ]);
  assert.match(lastSeya(conversation), /^Nous sommes au 58 rue de la Libération.*déjà testé une solution/);
  assert.doesNotMatch(lastSeya(conversation), /kilos|zones/);
});

test("Gaillard : refus de poursuivre, pas de transmission ni de relance de questions", async () => {
  let conversation = await sayAll([
    "Je veux perdre du poids sur mon ventre",
    "Je ne veux pas répondre à toutes ces questions",
  ]);
  assert.match(lastSeya(conversation), /je n’insiste pas/);
  assert.equal(conversation.teamNotes?.handedOffAt, undefined);
  conversation = await say(conversation, "Vous utilisez quels appareils ?", GAILLARD, structured);
  assert.match(lastSeya(conversation), /^Pour le ventre, le centre utilise la cryo,.*la radiofréquence/);
  assert.doesNotMatch(lastSeya(conversation), /\?/);
  assert.notEqual(conversation.status, "À recontacter");
});

test("Gaillard : bonne après-midi n'est pas une préférence d'horaire", async () => {
  const gaillard = require("./gaillard");
  assert.equal(gaillard.availabilityMention("Merci bonne après midi"), false);
  assert.equal(gaillard.availabilityMention("Je suis dispo mardi après-midi"), true);
  let conversation = open("Soin visage");
  conversation = {
    ...conversation,
    status: "À recontacter",
    teamNotes: { handedOffAt: NOW.toISOString(), family: "visage" },
    messages: [
      ...(conversation.messages || []),
      {
        author: "seya",
        text: "Merci pour ces précisions 😊 Un expert ou une experte en soins visage du centre vous rappellera pour échanger sur votre besoin et convenir de votre rendez-vous.",
      },
    ],
  };
  conversation = await say(conversation, "Merci bonne après midi");
  assert.equal(lastSeya(conversation), "Merci, je vous souhaite également un très bel après-midi.");
  assert.doesNotMatch(lastSeya(conversation), /préférence|rappellera|transmets/i);
});

test("Gaillard : bonne soirée après le rappel, sans répéter la transmission", async () => {
  const gaillard = require("./gaillard");
  let conversation = open("Soin minceur");
  conversation = {
    ...conversation,
    status: "À recontacter",
    teamNotes: { handedOffAt: NOW.toISOString(), family: "minceur" },
    bookingState: { ...(conversation.bookingState || {}), pendingQuestion: "callback" },
    messages: [
      ...(conversation.messages || []),
      {
        author: "seya",
        text: "Merci pour ces précisions 😊 Un expert ou une experte minceur du centre vous rappellera pour échanger sur votre besoin et convenir de votre rendez-vous.",
      },
    ],
  };
  conversation = await say(conversation, "Je vous en remercie et vous souhaite une bonne soirée .");
  assert.equal(lastSeya(conversation), "Merci, je vous souhaite également une très belle soirée.");
  assert.doesNotMatch(lastSeya(conversation), /transmets|rappellera|préférence/i);
  assert.equal(gaillard.availabilityMention("Je suis dispo mardi soir"), true);
});

test("Gaillard : une rédaction IA qui annonce un rappel non déclenché est rejetée", async () => {
  process.env.OPENAI_API_KEY = "test-key";
  aiReply = "Je comprends ! Une experte vous rappellera très vite pour en parler.";
  try {
    const conversation = await sayAll([
      "Je veux perdre du poids sur mon ventre",
      "10 kilos",
      "Juste des régimes",
    ]);
    assert.doesNotMatch(lastSeya(conversation), /rappellera/);
    assert.match(lastSeya(conversation), /bilan minceur offert.*\?$/);
    assert.equal(conversation.teamNotes?.handedOffAt, undefined);
  } finally {
    delete process.env.OPENAI_API_KEY;
    aiReply = "";
  }
});
