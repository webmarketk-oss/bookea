const test = require("node:test");
const assert = require("node:assert/strict");
const { findOfferMap, inferCareFamily } = require("./care-family");
const {
  applyLeadAssociation,
  associationCheckLabel,
  resolveCareAssociation,
} = require("./care-association");
const { startConversation } = require("./agent");
const { resolveBrief, recordedDurationMinutes } = require("./v2/price-talk");
const { policyFromCenter } = require("./v2/policy");

const bouscat = {
  offerMaps: [
    { match: "Minceur", label: "pour un bilan et une séance découverte minceur", template: "seya_minceur_jerome" },
    { match: "Soin minceur", label: "bilan minceur complet + séance découverte cryo à 79€", template: "seya_minceur_jerome" },
    { match: "Laser", label: "bilan laser + séance aisselles, maillot et demi-jambes à 99€", template: "seya_laser_jerome" },
    { match: "visage", label: "Bilan + Soin découverte lift4 à 80€", template: "seya_visage_jerome" },
    { match: "cryothérapie", label: "3 Séance cryothérapie corps entier à 87€", template: "seya_acceuil_cryothera" },
  ],
  treatmentBriefs: [
    { name: "Laser", title: "bilan laser + séance aisselles, maillot et demi-jambes à 99€", durationMinutes: 60, brief: "Durée : 60 minutes.", pricing: { discovery: "99€" } },
    { name: "Soin minceur", title: "Bilan minceur complet + séance découverte d’environ 20 minutes à 79€", durationMinutes: 15, brief: "Durée totale du rendez-vous : 90 minutes.", pricing: { discovery: "79€" } },
    { name: "Soin visage", title: "Bilan + Soin découverte à 80€", durationMinutes: 60, brief: "Durée totale : 60 minutes.", pricing: { discovery: "80€" } },
    { name: "Cryo", title: "Bilan minceur complet + séance découverte cryo d’environ 20 minutes à 79€", durationMinutes: 90, brief: "Le rendez-vous dure environ 1 h 30.", pricing: { discovery: "79€" } },
    { name: "Cryothérapie", title: "3 séances de cryothérapie corps entier à 87 €", durationMinutes: 30, brief: "Pour CT87, le pack comprend trois séances à 87 €.", pricing: { discovery: "3 séances 87€" } },
  ],
};

test("l’association exacte distingue Cryothérapie, Cryo et Minceur même si l’ancien classement historique reste", () => {
  assert.equal(inferCareFamily("Soin minceur"), "minceur");
  assert.equal(resolveCareAssociation(bouscat, { treatment: "Cryothérapie" }).briefName, "Cryothérapie");
  assert.equal(resolveCareAssociation(bouscat, { treatment: "Cryo" }).briefName, "Cryo");
});

test("le contrôle d’association affiche la fiche réellement utilisée", () => {
  assert.equal(associationCheckLabel(bouscat, bouscat.offerMaps[4]).text, "cryothérapie → fiche « Cryothérapie »");
  assert.equal(associationCheckLabel(bouscat, bouscat.offerMaps[1]).briefName, "Soin minceur");
  assert.equal(associationCheckLabel(bouscat, bouscat.offerMaps[2]).briefName, "Laser");
  assert.equal(associationCheckLabel(bouscat, bouscat.offerMaps[3]).briefName, "Soin visage");
  assert.equal(associationCheckLabel(bouscat, bouscat.offerMaps[0]).briefName, "Soin minceur");
});

test("un code campagne exact prime sur l’ancien libellé CRM", () => {
  const seya = {
    ...bouscat,
    offerMaps: [
      ...bouscat.offerMaps,
      { match: "CT87", label: "3 Séance cryothérapie corps entier à 87€", template: "seya_acceuil_cryothera" },
    ],
  };
  const mapped = findOfferMap(seya, "CT87", "Soin minceur");
  assert.equal(mapped.match, "CT87");
  assert.equal(mapped.template, "seya_acceuil_cryothera");
  const resolved = resolveCareAssociation(seya, { campaign: "CT87", treatment: "Soin minceur" });
  assert.equal(resolved.briefName, "Cryothérapie");
  assert.equal(resolved.source, "campaign");
});

test("un code campagne non enregistré n’invente ni offre ni prix", () => {
  assert.equal(findOfferMap(bouscat, "CT87"), null);
  assert.equal(findOfferMap(bouscat, "CT87/3S"), null);
  assert.equal(findOfferMap(bouscat, "CT"), null);
  assert.equal(findOfferMap(bouscat, "LASER99"), null);
  assert.equal(findOfferMap(bouscat, "CRYO79"), null);
  assert.equal(findOfferMap(bouscat, "LIFT80"), null);
  const resolved = resolveCareAssociation(bouscat, { campaign: "CT87" });
  assert.equal(resolved.briefName, "");
  assert.equal(resolved.label, "");
});

test("le nom exact de fiche reste distinct pour Cryo, Cryothérapie et Minceur", () => {
  assert.equal(resolveCareAssociation(bouscat, { treatment: "Cryothérapie" }).briefName, "Cryothérapie");
  assert.equal(resolveCareAssociation(bouscat, { treatment: "Cryo" }).briefName, "Cryo");
  assert.equal(resolveCareAssociation(bouscat, { treatment: "Soin minceur" }).briefName, "Soin minceur");
  assert.equal(resolveCareAssociation(bouscat, { campaign: "cryothérapie" }).label, "3 Séance cryothérapie corps entier à 87€");
  assert.equal(resolveCareAssociation(bouscat, { campaign: "Laser" }).template, "seya_laser_jerome");
  assert.equal(findOfferMap(bouscat, "Cryo"), null);
  assert.equal(findOfferMap(bouscat, "cryo ventre"), null);
});

test("sans fiche Cryo dédiée, la cryolipolyse historique reste associée au minceur", () => {
  const historical = {
    offerMaps: [
      { match: "Soin minceur", label: "Bilan minceur complet + séance découverte d’environ 20 minutes offerts", template: "seya_minceur_jerome" },
    ],
    treatmentBriefs: [{ name: "Soin minceur", brief: "Bilan minceur." }],
  };
  assert.equal(findOfferMap(historical, "Cryolipolyse ventre").template, "seya_minceur_jerome");
});

test("un axe personnalisé n’est pas renommé en soin historique", () => {
  const custom = {
    offerMaps: [{ match: "HYDRA-PLUS", label: "Hydrafacial plus découverte", template: "modele_hydra" }],
    treatmentBriefs: [{ name: "Hydrafacial Plus", title: "Hydrafacial plus découverte", brief: "Soin visage hydratant." }],
  };
  const resolved = resolveCareAssociation(custom, { campaign: "HYDRA-PLUS" });
  assert.equal(resolved.briefName, "Hydrafacial Plus");
  assert.equal(resolved.template, "modele_hydra");
  const started = startConversation(
    { leadId: "c1", firstName: "Léa", phone: "0600000000", treatment: "HYDRA-PLUS", campaign: "HYDRA-PLUS" },
    "Centre Test",
    custom,
  );
  assert.equal(started.treatment, "Hydrafacial Plus");
  assert.equal(applyLeadAssociation(custom, { campaign: "HYDRA-PLUS", treatment: "HYDRA-PLUS" }).treatment, "Hydrafacial Plus");
});

test("les associations historiques restent stables", () => {
  assert.equal(findOfferMap(bouscat, "Minceur", "Soin minceur").template, "seya_minceur_jerome");
  assert.equal(findOfferMap(bouscat, "Laser").match, "Laser");
  assert.equal(findOfferMap(bouscat, "visage").template, "seya_visage_jerome");
  assert.equal(findOfferMap(bouscat, "Soin minceur").match, "Soin minceur");
  const lift = {
    offerMaps: [
      { match: "lift 4 149-copy", label: "diagnostic de votre peau détaillé offert" },
      { match: "Soin minceur", label: "offre découverte minceur" },
    ],
  };
  assert.equal(findOfferMap(lift, "lift-4-149-copy", "Soin minceur").match, "lift 4 149-copy");
});

test("un code opaque non associé ne prend pas le tarif d’un autre axe", () => {
  const { selectPriceLines } = require("./v2/price-talk");
  const policy = policyFromCenter({
    id: "bouscat",
    name: "JFG Clinic Le Bouscat",
    settings: { seya: { ...bouscat, seyaMission: "welcome_relance_book" } },
  });
  const asked = selectPriceLines({
    policy,
    offer: "CT87/3S",
    text: "Donnez-moi le tarif enregistré, s’il y en a un.",
    history: [
      { author: "lead", text: "Bonjour, je réponds à CT87/3S." },
      { author: "seya", text: "L’offre CT87/3S concerne la cryothérapie corps entier. La cryo est un soin différent." },
      { author: "lead", text: "C’est la cryothérapie ou la cryo ?" },
    ],
  });
  assert.equal(asked.lines.some((line) => /79|87|99|80/.test(line)), false);
});

test("V2 lit la fiche Cryothérapie et la durée enregistrée", () => {
  const policy = policyFromCenter({
    id: "bouscat",
    name: "JFG Clinic Le Bouscat",
    settings: { seya: { ...bouscat, seyaMission: "welcome_relance_book" } },
  });
  assert.equal(resolveBrief(policy, "cryothérapie").name, "Cryothérapie");
  assert.equal(resolveBrief(policy, "Cryo").name, "Cryo");
  assert.equal(recordedDurationMinutes(resolveBrief(policy, "Cryothérapie")), 30);
  assert.equal(recordedDurationMinutes(resolveBrief(policy, "Cryo")), 90);
  assert.equal(recordedDurationMinutes(resolveBrief(policy, "Laser")), 60);
});
