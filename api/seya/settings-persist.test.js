const test = require("node:test");
const assert = require("node:assert/strict");
const {
  applySettingsPatch,
  keepFilledSeya,
  mergeTreatmentBriefLists,
} = require("./settings-patch");
const { writeSeyaConversations } = require("./store");

function mockCenterClient(seya) {
  let stored = { seya };
  return {
    stored: () => stored,
    from(table) {
      if (table !== "centers") {
        return { insert: async () => ({ error: null }) };
      }
      return {
        select() {
          return {
            eq() {
              return {
                maybeSingle: async () => ({
                  data: { settings: structuredClone(stored) },
                  error: null,
                }),
              };
            },
          };
        },
        update(payload) {
          return {
            eq: async () => {
              stored = payload.settings;
              return { error: null };
            },
          };
        },
      };
    },
  };
}

test("modifier un seul champ ne vide pas les autres axes", () => {
  const base = {
    brief: "Consignes A",
    offerMaps: [{ match: "visage", label: "offre A" }],
    treatmentBriefs: [
      { name: "Soin minceur", brief: "Minceur A", opening: "O minceur" },
      { name: "Soin visage", brief: "Visage A", opening: "O visage" },
      { name: "Épilation laser", brief: "Laser A", opening: "O laser" },
    ],
  };
  const next = {
    ...base,
    treatmentBriefs: base.treatmentBriefs.map((item) =>
      item.name === "Soin visage"
        ? { ...item, brief: "Visage A modifié" }
        : item,
    ),
  };
  const merged = applySettingsPatch(base, next, ["treatmentBriefs"]);
  assert.equal(
    merged.treatmentBriefs.find((item) => item.name === "Soin minceur")?.brief,
    "Minceur A",
  );
  assert.equal(
    merged.treatmentBriefs.find((item) => item.name === "Épilation laser")?.brief,
    "Laser A",
  );
  assert.equal(
    merged.treatmentBriefs.find((item) => item.name === "Soin visage")?.brief,
    "Visage A modifié",
  );
  assert.equal(merged.brief, "Consignes A");
});

test("un patch brief ne remplace pas les fiches soin", () => {
  const base = {
    brief: "Consignes A",
    treatmentBriefs: [
      { name: "Soin visage", brief: "Visage A", opening: "O visage" },
    ],
  };
  const merged = applySettingsPatch(
    base,
    { ...base, brief: "Nouvelles consignes" },
    ["brief"],
  );
  assert.equal(merged.brief, "Nouvelles consignes");
  assert.equal(merged.treatmentBriefs[0].brief, "Visage A");
  assert.equal(merged.treatmentBriefs[0].opening, "O visage");
});

test("un patch partiel de pricing conserve bilan et brief", () => {
  const merged = mergeTreatmentBriefLists(
    [
      {
        name: "Épilation définitive",
        brief: "Consignes laser",
        pricing: {
          bilan: "offert et sans engagement",
          discovery: "test laser offert",
          session: "",
          package: "grille A",
        },
      },
    ],
    [
      {
        name: "Épilation définitive",
        pricing: { package: "grille B" },
      },
    ],
  );
  assert.equal(merged[0].brief, "Consignes laser");
  assert.equal(merged[0].pricing.bilan, "offert et sans engagement");
  assert.equal(merged[0].pricing.discovery, "test laser offert");
  assert.equal(merged[0].pricing.package, "grille B");
});

test("retirer un soin n’enlève que celui-là", () => {
  const merged = mergeTreatmentBriefLists(
    [
      { name: "Hydrafacial", brief: "Visage", pricing: { session: "à partir de 90€" } },
      { name: "Soin minceur", brief: "Minceur" },
    ],
    [{ name: "Soin minceur", brief: "Minceur" }],
    ["Hydrafacial"],
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, "Soin minceur");
  assert.equal(merged[0].brief, "Minceur");
});

test("une prestation absente de la requête reste en base", () => {
  const merged = mergeTreatmentBriefLists(
    [
      { name: "Soin minceur", brief: "M" },
      { name: "Soin visage", brief: "V" },
    ],
    [{ name: "Soin minceur", brief: "M2" }],
  );
  assert.equal(merged.find((item) => item.name === "Soin visage")?.brief, "V");
  assert.equal(merged.find((item) => item.name === "Soin minceur")?.brief, "M2");
});

test("Clermont et Gaillard restent isolés dans le merge", () => {
  const clermont = {
    treatmentBriefs: [
      { name: "Soin visage", brief: "Visage Clermont", opening: "O Clermont" },
    ],
  };
  const gaillard = {
    treatmentBriefs: [
      { name: "Soin visage", brief: "Visage Gaillard", opening: "O Gaillard" },
    ],
    offerMaps: [{ match: "visage", label: "offre Gaillard" }],
  };
  const savedGaillard = applySettingsPatch(
    gaillard,
    {
      ...gaillard,
      treatmentBriefs: [
        {
          name: "Soin visage",
          brief: "Visage Gaillard modifié",
          opening: "O Gaillard",
        },
      ],
    },
    ["treatmentBriefs"],
  );
  assert.equal(clermont.treatmentBriefs[0].brief, "Visage Clermont");
  assert.equal(savedGaillard.treatmentBriefs[0].brief, "Visage Gaillard modifié");
  assert.doesNotMatch(JSON.stringify(savedGaillard), /Clermont/);
});

test("mergeTreatmentBriefLists conserve les champs absents du patch", () => {
  const merged = mergeTreatmentBriefLists(
    [
      {
        name: "Soin visage",
        brief: "long brief",
        opening: "ouverture",
        title: "titre",
        health: {
          validated: true,
          contraindications: "grossesse",
          precautions: "",
          professionalQuestions: "",
          transferTo: "équipe",
        },
      },
    ],
    [{ name: "Soin visage", brief: "long brief modifié" }],
  );
  assert.equal(merged[0].brief, "long brief modifié");
  assert.equal(merged[0].opening, "ouverture");
  assert.equal(merged[0].title, "titre");
  assert.equal(merged[0].health.contraindications, "grossesse");
});

test("writeSeyaConversations préserve les fiches soin du centre", async () => {
  const supabase = mockCenterClient({
    whatsappAgentEnabled: true,
    treatmentBriefs: [
      { name: "Soin visage", brief: "Visage Clermont", opening: "O" },
      { name: "Soin minceur", brief: "Minceur Clermont" },
    ],
    conversations: [{ id: "c1", centerId: "center-1", phone: "0611111111" }],
  });
  await writeSeyaConversations(supabase, "center-1", [
    { id: "c2", centerId: "center-1", phone: "0622222222" },
  ]);
  const seya = supabase.stored().seya;
  assert.equal(seya.treatmentBriefs[0].brief, "Visage Clermont");
  assert.equal(seya.treatmentBriefs[1].brief, "Minceur Clermont");
  assert.equal(seya.conversations.length, 2);
});

test("les textes par défaut du logiciel ne remplacent pas une fiche déjà remplie", () => {
  const current = {
    seyaMission: "qualify_callback",
    brief: "Consignes propres à Gaillard, beaucoup plus longues que le texte standard.",
    relanceDays: [1, 15, 30],
    relances: [
      { afterDays: 1, message: "Relance propre au centre, jour 1." },
      { afterDays: 15, message: "Relance propre au centre, jour 15." },
      { afterDays: 30, message: "Relance propre au centre, jour 30." },
    ],
    treatmentBriefs: [
      { name: "Laser", brief: "Grille tarifaire propre au centre, avec les zones et les remises." },
    ],
    offerMaps: [{ match: "Laser", template: "seya_laser_jerome", label: "bilan laser + test offerts" }],
  };
  const stock = {
    seyaMission: "qualify_callback",
    brief: "",
    relanceDays: [1, 5, 14],
    relances: [
      { afterDays: 1, message: "" },
      { afterDays: 5, message: "" },
      { afterDays: 14, message: "" },
    ],
    treatmentBriefs: [
      {
        name: "Épilation définitive",
        brief: "Tu accueilles pour l’épilation, comme au standard. Prix seulement si on te le demande. Pacemaker, grossesse ou doute santé : tu transmets à l’équipe, tu ne poses pas de rendez-vous.",
      },
      {
        name: "Soin minceur",
        brief: "Tu commences par la zone, comme tu le ferais au téléphone. Prix seulement si on te le demande. Si on te demande le tarif, tu le dis en une ou deux phrases, tu n’enchaînes pas avec des créneaux.",
      },
    ],
    offerMaps: [],
  };
  const kept = keepFilledSeya(current, stock);
  assert.equal(kept.treatmentBriefs[0].name, "Laser");
  assert.match(kept.brief, /Gaillard/);
  assert.equal(kept.relances[1].afterDays, 15);
  assert.equal(kept.offerMaps[0].template, "seya_laser_jerome");
});

test("une modification réelle d’un soin reste enregistrée", () => {
  const current = {
    treatmentBriefs: [{ name: "Laser", brief: "Ancien tarif du centre." }],
  };
  const edited = {
    treatmentBriefs: [{ name: "Laser", brief: "Nouveau tarif du centre, toujours propre à ce centre." }],
  };
  const kept = keepFilledSeya(current, edited);
  assert.match(kept.treatmentBriefs[0].brief, /Nouveau tarif/);
});
