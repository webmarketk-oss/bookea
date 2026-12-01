const test = require("node:test");
const assert = require("node:assert/strict");

test("modèle WA : le nom saisi sur l’offre passe avant le choix automatique, sinon repli", () => {
  const { pickApprovedTemplate } = require("./care-family");
  const templates = [
    { name: "seya_accueil_minceur", status: "APPROVED" },
    { name: "seya_accueil_laser", status: "APPROVED" },
    { name: "seya_laser_gaillard", status: "APPROVED" },
    { name: "seya_laser_attente", status: "PENDING" },
  ];
  assert.equal(pickApprovedTemplate(templates, "epilation", "seya_laser_gaillard").name, "seya_laser_gaillard");
  assert.equal(pickApprovedTemplate(templates, "epilation", "seya_laser_attente"), null);
  assert.equal(pickApprovedTemplate(templates, "epilation").name, "seya_laser_gaillard");
});

test("Gaillard : le modèle de la ligne part, pas l’ancien accueil s’il est encore approuvé", () => {
  const { pickApprovedTemplate, findOfferMap } = require("./care-family");
  const seya = {
    offerMaps: [
      {
        match: "Soin minceur",
        label: "Bilan minceur complet + séance découverte d’environ 20 minutes offerts",
        template: "seya_minceur_jerome",
      },
      {
        match: "minceur",
        label: "Bilan minceur complet + séance découverte d’environ 20 minutes offerts",
        template: "seya_minceur_jerome",
      },
    ],
  };
  const map = findOfferMap(seya, "Minceur", "Soin minceur", "un soin minceur");
  assert.equal(map.template, "seya_minceur_jerome");
  assert.match(map.label, /Bilan minceur complet/);
  const templates = [
    { name: "seya_acceuil_minceur", status: "APPROVED" },
    { name: "seya_minceur_jerome", status: "APPROVED" },
  ];
  assert.equal(
    pickApprovedTemplate(templates, "minceur", map.template).name,
    "seya_minceur_jerome",
  );
  assert.equal(pickApprovedTemplate(templates, "minceur").name, "seya_minceur_jerome");
});

test("ligne d’offre Visage sans le mot visage dans le texte : reste un soin visage", () => {
  const { inferFamily } = require("./agent");
  const seya = {
    offerMaps: [
      { match: "Visage", label: "Bilan ultra-personnalisé + Soin découverte OFFERTS" },
      { match: "minceur", label: "Bilan minceur complet + séance découverte offerts" },
    ],
  };
  assert.equal(inferFamily(seya, "", "Visage"), "visage");
  assert.equal(inferFamily(seya, "Bilanscan360", ""), "minceur");
});

test("choix automatique avec les vrais modèles Meta : jamais un modèle de relance en 1er message", () => {
  const { pickApprovedTemplate } = require("./care-family");
  const meta = [
    "seya_scan",
    "seya_relance_laser_aissellesoffertes",
    "seya_relance_minceur_bilan_offert",
    "seya_relance_visage_bilan_offert",
    "seya_acceuil_laser",
    "seya_acceuil_minceur",
    "seya_visage_acceuil",
    "hello_world",
  ].map((name) => ({ name, status: "APPROVED" }));
  assert.equal(pickApprovedTemplate(meta, "minceur").name, "seya_acceuil_minceur");
  assert.equal(pickApprovedTemplate(meta, "epilation").name, "seya_acceuil_laser");
  assert.equal(pickApprovedTemplate(meta, "visage").name, "seya_visage_acceuil");
  assert.equal(pickApprovedTemplate(meta, "minceur", "seya_scan").name, "seya_scan");
});

test("Gaillard : un soin minceur sans le mot dans le texte prend le modèle de la ligne minceur, pas l’ancien", () => {
  const { findOfferMap } = require("./care-family");
  const seya = {
    offerMaps: [
      {
        match: "Scan",
        label: "Bilan Scan 360° + séance test haute technologie minceur de 20 minutes offerts",
        template: "seya_scan_jerome",
      },
      {
        match: "Soin minceur",
        label: "Bilan minceur complet + séance découverte d’environ 20 minutes offerts",
        template: "seya_minceur_jerome",
      },
      {
        match: "minceur",
        label: "Bilan minceur complet + séance découverte d’environ 20 minutes offerts",
        template: "seya_minceur_jerome",
      },
    ],
  };
  const cryo = findOfferMap(seya, "Cryolipolyse ventre");
  assert.equal(cryo.template, "seya_minceur_jerome");
  assert.match(cryo.label, /Bilan minceur complet/);
  assert.equal(findOfferMap(seya, "Scan 360").template, "seya_scan_jerome");
  assert.equal(findOfferMap(seya, "Laser aisselles"), null);
});

test("premier message collé depuis l’aperçu : [prénom] et [centre] sont remplacés", () => {
  const { startConversation } = require("./agent");
  const seya = {
    treatmentBriefs: [
      {
        name: "Soin minceur",
        opening: "Bonjour [prénom] 😊 Ici Seya AI du centre [centre]. Et si c’était le bon moment pour reprendre votre projet minceur ?",
      },
    ],
  };
  const conversation = startConversation(
    { leadId: "l1", firstName: "Karine", phone: "0612345678", treatment: "Soin minceur", campaign: "Relance minceur" },
    "JFG Clinic Gaillard",
    seya,
  );
  const text = conversation.messages[0].text;
  assert.doesNotMatch(text, /\[pr[ée]nom\]|\[centre\]/);
  assert.match(text, /Karine/);
  assert.match(text, /JFG Clinic Gaillard/);
});
