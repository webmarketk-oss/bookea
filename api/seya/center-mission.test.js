const test = require("node:test");
const assert = require("node:assert/strict");

const { firstNeedReply } = require("./conversation");
const { findOfferMap, pickApprovedTemplate } = require("./care-family");
const { seyaFicheGaps } = require("./fiche-gaps");
const { missionStepInstruction, resolveSeyaMission } = require("./mission");
const { polishedBreaksMission } = require("./path");
const { readCenterSeyaHead } = require("./center-schedule");

const SHARED_TEMPLATES = [
  { name: "seya_acceuil_minceur", status: "APPROVED" },
  { name: "seya_minceur_jerome", status: "APPROVED" },
  { name: "seya_accueil_laser", status: "APPROVED" },
  { name: "seya_laser_gaillard", status: "APPROVED" },
  { name: "seya_visage_jerome", status: "APPROVED" },
  { name: "seya_visage_acceuil", status: "APPROVED" },
];

function asked(seya) {
  return firstNeedReply(
    "le ventre",
    {
      treatment: "Soin minceur",
      campaign: "Soin minceur",
      messages: [{ author: "seya", text: "Bonjour, votre demande est bien arrivée." }],
    },
    { need: "Soin minceur", zone: "ventre" },
    { seya },
  );
}

test("mission enregistrée : prise de rendez-vous directe, sans demande de rappel", () => {
  for (const seya of [
    { seyaMission: "book" },
    { seyaMission: "welcome_relance_book" },
    { bookAppointment: true },
    { bookAppointment: "true" },
  ]) {
    const reply = asked(seya);
    assert.match(reply, /disponible/i);
    assert.doesNotMatch(reply, /rappelle/i);
    assert.match(missionStepInstruction(seya), /cr[ée]neau autoris[ée]/i);
    assert.match(missionStepInstruction(seya), /interdit de proposer qu’un expert/i);
    assert.doesNotMatch(missionStepInstruction(seya), /tu proposes qu’un expert/i);
  }
});

test("mission enregistrée : qualification puis rappel, sans créneau", () => {
  const seya = { seyaMission: "qualify_callback", bookAppointment: false };
  const reply = asked(seya);
  assert.match(reply, /rappelle/i);
  assert.doesNotMatch(reply, /disponible/i);
  assert.match(missionStepInstruction(seya), /rappelle/i);
  assert.match(missionStepInstruction(seya), /interdit de demander un cr[ée]neau/i);
  assert.doesNotMatch(missionStepInstruction(seya), /cr[ée]neau autoris[ée]/i);
});

test("mission enregistrée : accueil et relances, sans rendez-vous ni rappel", () => {
  const seya = { seyaMission: "welcome_relance" };
  const reply = asked(seya);
  assert.doesNotMatch(reply, /rappelle/i);
  assert.doesNotMatch(reply, /disponible/i);
  assert.match(missionStepInstruction(seya), /transmets à l’équipe/i);
  assert.match(missionStepInstruction(seya), /interdit de proposer un cr[ée]neau ou un rappel/i);
});

test("fiche vide : le défaut reste le rappel, un autre centre ne change rien", () => {
  assert.equal(resolveSeyaMission({}), "qualify_callback");
  assert.match(asked({}), /rappelle/i);
  assert.match(asked({ seyaMission: "book" }), /disponible/i);
});

test("modèle du centre : le nom saisi part, le modèle d’un autre centre ne sert pas de repli", () => {
  const clermont = {
    offerMaps: [
      { match: "Soin minceur", label: "Bilan Clermont", template: "seya_minceur_clermont" },
    ],
  };
  const vichy = {
    offerMaps: [{ match: "LASER", label: "Laser Vichy", template: "seya_laser_vichy" }],
  };
  const unnamed = { offerMaps: [{ match: "Soin minceur", label: "Bilan", template: "" }] };

  assert.equal(
    findOfferMap(clermont, "Soin minceur", "Soin minceur", "un soin minceur").template,
    "seya_minceur_clermont",
  );
  assert.equal(
    pickApprovedTemplate(SHARED_TEMPLATES, "minceur", "seya_minceur_clermont"),
    null,
  );
  assert.equal(
    findOfferMap(vichy, "Épilation laser", "LASER").template,
    "seya_laser_vichy",
  );
  assert.equal(pickApprovedTemplate(SHARED_TEMPLATES, "epilation", "seya_laser_vichy"), null);
  assert.equal(pickApprovedTemplate(
    [...SHARED_TEMPLATES, { name: "seya_laser_vichy", status: "APPROVED" }],
    "epilation",
    "seya_laser_vichy",
  ).name, "seya_laser_vichy");

  assert.equal(findOfferMap(unnamed, "Soin minceur", "Soin minceur").template, "");
  assert.equal(pickApprovedTemplate(SHARED_TEMPLATES, "minceur").name, "seya_acceuil_minceur");
  assert.equal(pickApprovedTemplate(SHARED_TEMPLATES, "epilation").name, "seya_accueil_laser");
  assert.equal(pickApprovedTemplate(SHARED_TEMPLATES, "visage").name, "seya_visage_acceuil");
  assert.notEqual(pickApprovedTemplate(SHARED_TEMPLATES, "minceur").name, "seya_minceur_jerome");
  assert.notEqual(pickApprovedTemplate(SHARED_TEMPLATES, "epilation").name, "seya_laser_gaillard");
  assert.notEqual(pickApprovedTemplate(SHARED_TEMPLATES, "visage").name, "seya_visage_jerome");
});

test("lecture des réglages : une fiche RPC indisponible garde la mission et le modèle", async () => {
  const supabase = {
    rpc: async () => ({
      data: null,
      error: { message: "could not find the function center_seya_fiche" },
    }),
    from() {
      const api = {
        select() {
          return api;
        },
        eq() {
          return api;
        },
        maybeSingle: async () => ({
          data: {
            name: "Centre Nord",
            slug: "centre-nord",
            bookAppointment: true,
            offerMaps: [{ match: "LASER", label: "Laser", template: "seya_laser_nord" }],
            treatmentBriefs: [{ name: "Épilation définitive", opening: "Bonjour {prenom}" }],
            quota: { conversationLimit: 10 },
          },
          error: null,
        }),
      };
      return api;
    },
  };
  const head = await readCenterSeyaHead(supabase, "centre-nord");
  assert.equal(head.seya.bookAppointment, true);
  assert.equal(resolveSeyaMission(head.seya), "book");
  assert.equal(head.seya.offerMaps[0].template, "seya_laser_nord");
  assert.equal(head.seya.treatmentBriefs[0].opening, "Bonjour {prenom}");
  assert.equal(head.seya.conversations, undefined);
});

test("alerte : mission ou modèle absent, fiche complète silencieuse", () => {
  const empty = seyaFicheGaps({});
  assert.deepEqual(empty.map((item) => item.code), ["mission", "template"]);
  const inactive = seyaFicheGaps({ whatsappAgentEnabled: false });
  assert.deepEqual(inactive.map((item) => item.code), ["mission"]);
  assert.match(inactive[0].message, /n’envoie rien/);
  const clermont = seyaFicheGaps({
    seyaMission: "welcome_relance_book",
    bookAppointment: true,
    offerMaps: [
      { match: "Soin minceur", template: "seya_acceuil_minceur" },
      { match: "visage", template: "seya_visage_acceuil" },
    ],
  });
  assert.equal(clermont.length, 0);
  const missingTemplate = seyaFicheGaps({
    seyaMission: "book",
    offerMaps: [{ match: "LASER", template: "" }],
  });
  assert.deepEqual(missingTemplate.map((item) => item.code), ["template"]);
  assert.match(missingTemplate[0].message, /autre centre/i);
});

test("l’IA ne remplace pas la mission enregistrée", () => {
  const book = { seyaMission: "welcome_relance_book", bookAppointment: true };
  const qualify = { seyaMission: "qualify_callback", bookAppointment: false };
  assert.equal(
    polishedBreaksMission(
      book,
      "Quand seriez-vous disponible ?",
      "Souhaitez-vous qu’un expert du centre vous rappelle ?",
    ),
    true,
  );
  assert.equal(
    polishedBreaksMission(book, "Quand seriez-vous disponible ?", "Je regarde jeudi 15h."),
    false,
  );
  assert.equal(
    polishedBreaksMission(
      qualify,
      "Souhaitez-vous qu’un expert vous rappelle ?",
      "Quand seriez-vous disponible ?",
    ),
    true,
  );
  assert.equal(
    polishedBreaksMission(qualify, "Souhaitez-vous qu’un expert vous rappelle ?", "Je transmets votre demande."),
    false,
  );
});
