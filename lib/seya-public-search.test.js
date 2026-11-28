const assert = require("node:assert/strict");
const test = require("node:test");
const {
  kmBetween,
  rememberUnmatched,
  replyPublicSeya,
  suggestServiceMeta,
} = require("./seya-public-search");

const now = Date.parse("2026-11-28T10:00:00");

const catalog = [
  {
    name: "Institut Aubière",
    city: "Aubière",
    services: [
      { name: "LPG corps", category: "Minceur", keywords: "endermologie", zone: "corps", visible: true },
    ],
    slots: ["Lun 10:00"],
  },
  {
    name: "JFG Clinique",
    city: "Clermont-Ferrand",
    services: [
      { name: "LPG corps", category: "Minceur", keywords: "M6, Cellu M6", zone: "corps", visible: true },
      { name: "Remplissage gel", category: "Beauté des ongles", visible: true, slots: ["Dim 16:00"] },
      { name: "Pose gel complète", category: "Beauté des ongles", visible: true, slots: ["Dim 11:00"] },
      { name: "Hydrafacial", category: "Soin du visage", visible: true, slots: ["Sam 15:00"] },
    ],
    slots: ["Sam 15:30", "Dim 11:00"],
    offers: [
      {
        title: "Bilan minceur + soin découverte",
        serviceName: "LPG corps",
        categoryId: "minceur",
        price: 39,
        oldPrice: 180,
        visible: true,
        timerEnabled: true,
        endsAt: "2026-12-20",
      },
    ],
  },
  {
    name: "Institut Nova",
    city: "Romagnat",
    services: [
      { name: "Cryolipolyse", category: "Silhouette", description: "Séance de froid localisé", visible: true },
    ],
    slots: ["Sam 15:00"],
  },
];

function money(value) {
  return /€|euro/i.test(value);
}

test("M6 samedi après-midi à Aubière élargit dans les 10 km", () => {
  const result = replyPublicSeya({
    text: "M6 samedi aprem à Aubiere",
    catalog,
    now,
  });
  assert.match(result.text, /Aubière/);
  assert.match(result.text, /samedi après-midi/);
  assert.match(result.text, /Clermont-Ferrand/);
  assert.match(result.text, /15 h 30/);
  assert.equal(money(result.text), false);
  assert.equal(result.cards[0].button, "Voir le créneau");
  assert.equal(result.cards[0].service, "LPG corps");
  assert.equal(result.cards[0].distanceKm, kmBetween("Aubière", "Clermont-Ferrand"));
  assert.ok(result.cards[0].distanceKm > 0 && result.cards[0].distanceKm <= 10);
  assert.equal(result.cards.some((card) => card.city === "Aubière"), false);
});

test("uniquement à Aubière ne sort pas de la commune", () => {
  const result = replyPublicSeya({
    text: "M6 samedi aprem uniquement à Aubière",
    catalog,
    now,
  });
  assert.match(result.text, /Aubière/);
  assert.equal(result.text.includes("Clermont"), false);
  assert.match(result.text, /dimanche/);
  assert.equal(result.cards.length, 0);
});

test("remplissage en gel demain autour de moi ne prend pas la pose complète", () => {
  const result = replyPublicSeya({
    text: "remplissage en gel demain autour de moi",
    catalog,
    context: { city: "Clermont-Ferrand" },
    now,
  });
  assert.equal(result.cards[0].service, "Remplissage gel");
  assert.equal(result.cards[0].when, "Dim 16:00");
  assert.equal(result.cards.some((card) => card.service === "Pose gel complète"), false);
  assert.equal(money(JSON.stringify(result.cards)), false);
});

test("cryo seul demande une précision", () => {
  const result = replyPublicSeya({ text: "cryo", catalog, now });
  assert.match(result.text, /cryolipolyse/i);
  assert.equal(result.cards.length, 0);
});

test("une ville ambiguë demande la commune", () => {
  const result = replyPublicSeya({
    text: "un hydrafacial à Saint",
    catalog,
    now,
  });
  assert.match(result.text, /Plusieurs communes/);
  assert.match(result.text, /Saint-Étienne/);
  assert.match(result.text, /Saint-Genès-Champanelle/);
  assert.equal(result.cards.length, 0);
});

test("c’est combien ne donne aucun tarif", () => {
  const result = replyPublicSeya({
    text: "C'est combien ?",
    catalog,
    state: { careQuery: "Hydrafacial" },
    context: { city: "Clermont-Ferrand", centerName: "JFG Clinique" },
    now,
  });
  assert.match(result.text, /fiche du soin/);
  assert.match(result.text, /créneau/);
  assert.equal(money(result.text), false);
  assert.equal(result.text.includes("89"), false);
  assert.equal(result.cards[0].button, "Voir la fiche");
  assert.equal(JSON.stringify(result.cards).includes("€"), false);
});

test("une promo minceur renvoie l’offre sans prix", () => {
  const result = replyPublicSeya({
    text: "Je cherche une promo minceur",
    catalog,
    context: { city: "Clermont-Ferrand" },
    now,
  });
  assert.match(result.text, /offres actives/);
  assert.equal(result.cards[0].button, "Voir l’offre");
  assert.equal(result.cards.at(-1).button, "Voir toutes les offres");
  assert.match(result.cards.at(-1).href, /\/categorie\/minceur\/offres\?ville=Clermont-Ferrand/);
  assert.equal(money(result.text + JSON.stringify(result.cards)), false);
});

test("LPG visage et corps : une seule question", () => {
  const both = [
    ...catalog,
    {
      name: "JFG Clinique",
      city: "Clermont-Ferrand",
      services: [{ name: "LPG visage", category: "Soin du visage", zone: "visage", keywords: "endermologie", visible: true }],
      slots: ["Sam 15:30"],
    },
  ];
  const result = replyPublicSeya({ text: "M6 samedi aprem à Aubiere", catalog: both, now });
  assert.match(result.text, /visage ou un LPG corps/);
  assert.equal(result.cards.length, 0);
});

test("une faute légère et un code postal retrouvent Aubière", () => {
  const typo = replyPublicSeya({ text: "hydrafacial à Aubierre", catalog, now });
  assert.match(typo.text, /Aubière|Clermont-Ferrand/);
  const postal = replyPublicSeya({ text: "hydrafacial 63170", catalog, now });
  assert.match(postal.text, /Aubière/);
});

test("sur la fiche d’un centre, l’élargissement attend un oui", () => {
  const first = replyPublicSeya({
    text: "M6 samedi aprem",
    catalog,
    context: { onlyCenter: true, centerName: "Institut Aubière", city: "Aubière" },
    now,
  });
  assert.match(first.text, /voisins/);
  assert.equal(first.text.includes("Clermont"), false);
  const second = replyPublicSeya({
    text: "oui regarde les voisins",
    catalog,
    context: { onlyCenter: true, centerName: "Institut Aubière", city: "Aubière" },
    state: first.state,
    now,
  });
  assert.match(second.text, /Clermont-Ferrand/);
  assert.equal(second.cards[0].button, "Voir le créneau");
});

test("un soin absent est signalé avant une alternative, et les recherches vides s’accumulent", () => {
  const result = replyPublicSeya({ text: "madéro samedi", catalog, now });
  assert.match(result.text, /pas trouvé/);
  assert.match(result.text, /alternative/);
  assert.equal(result.cards.length, 0);
  const misses = rememberUnmatched(result.misses, "madéro samedi");
  assert.equal(misses[0].count, 2);
});

test("un créneau sans soin demande lequel", () => {
  const result = replyPublicSeya({
    text: "Trouver un créneau ce week-end",
    catalog,
    context: { city: "Clermont-Ferrand" },
    now,
  });
  assert.match(result.text, /Quel soin/);
  assert.equal(result.cards.length, 0);
});

test("le dictionnaire propose des mots-clés au centre", () => {
  const suggestion = suggestServiceMeta({ name: "Cellu M6 corps" });
  assert.match(suggestion.keywords, /LPG|M6|endermologie/i);
  assert.equal(suggestion.category, "Minceur");
});
