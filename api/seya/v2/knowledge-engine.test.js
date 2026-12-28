const assert = require("node:assert/strict");
const test = require("node:test");
const { bookingIntent } = require("./booking");
const { shouldSkipRelance } = require("../relance-rules");
const { policyFromCenter } = require("./policy");
const {
  asksPrice,
  asksPriceTurn,
  completePriceReply,
  draftKeepsSelectedPrices,
  recordedAmounts,
  selectPriceLines,
} = require("./price-talk");

function rng(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 2 ** 32;
  };
}

function amount(next, min, max) {
  return min + Math.floor(next() * (max - min + 1));
}

function catalog(seed) {
  const next = rng(seed);
  const minceur = amount(next, 180, 980);
  const visage = amount(next, 49, 420);
  const laser = amount(next, 19, 89);
  const missing = next() > 0.5;
  return {
    minceur,
    visage,
    laser,
    missing,
    policy: policyFromCenter({
      id: `knowledge-${seed}`,
      name: `Centre ${seed}`,
      settings: {
        seya: {
          engine: "v2",
          seyaMission: "qualify_callback",
          priceDisclosure: { mode: "packages_on_request" },
          treatmentBriefs: [
            {
              name: "Soin minceur",
              pricing: {
                bilan: "offert",
                package: `à partir de ${minceur} euros. Paiement jusqu'à 10 fois.`,
              },
            },
            {
              name: "Soin visage",
              pricing: {
                bilan: "offert",
                package: `à partir de ${visage} euros`,
              },
            },
            {
              name: "Épilation laser",
              pricing: {
                bilan: "offert",
                session: "Selon le protocole défini après le bilan",
                package: `À partir de ${laser} € selon la zone à traiter.`,
                sessionPolicy: "after_bilan",
              },
            },
            ...(missing
              ? [{ name: "Soin mains", pricing: { bilan: "offert", session: "Selon le protocole défini après le bilan" } }]
              : []),
          ],
        },
      },
    }),
  };
}

test("le moteur de tarifs suit des catalogues et des montants tirés au hasard", () => {
  for (const seed of [3, 11, 29, 47, 101, 256, 512, 1024]) {
    const shop = catalog(seed);
    const minceur = selectPriceLines({
      policy: shop.policy,
      offer: "Soin minceur",
      text: "C'est combien ?",
    });
    assert.equal(minceur.amounts.includes(String(shop.minceur)), true, `minceur ${seed}`);
    assert.equal(minceur.amounts.includes(String(shop.visage)), false, `mélange visage ${seed}`);

    const switched = selectPriceLines({
      policy: shop.policy,
      offer: "Soin minceur",
      text: "Combien le soin visage ?",
      history: [{ author: "lead", text: "Je voudrais un soin minceur." }],
    });
    assert.equal(switched.amounts.includes(String(shop.visage)), true, `visage ${seed}`);
    assert.equal(switched.amounts.includes(String(shop.minceur)), false, `mélange minceur ${seed}`);

    const both = selectPriceLines({
      policy: shop.policy,
      offer: "Soin minceur",
      text: "Donnez-moi les deux tarifs",
      context: "J'ai le ventre et des taches.",
      history: [
        { author: "lead", text: "Soin minceur pour le ventre." },
        { author: "lead", text: "Et le soin visage aussi." },
      ],
    });
    assert.equal(both.amounts.includes(String(shop.minceur)), true, `deux tarifs minceur ${seed}`);
    assert.equal(both.amounts.includes(String(shop.visage)), true, `deux tarifs visage ${seed}`);

    const zone = selectPriceLines({
      policy: shop.policy,
      offer: "Épilation laser",
      text: "Aisselles.",
      context: "Tarif.",
      history: [{ author: "lead", text: "Tarif." }],
    });
    assert.equal(asksPrice("Tarif."), true);
    assert.equal(asksPriceTurn(shop.policy, "Aisselles.", "Tarif."), true);
    assert.equal(zone.amounts.includes(String(shop.laser)), true, `laser ${seed}`);

    const omitted = completePriceReply("Je peux vous expliquer le parcours.", minceur);
    assert.equal(draftKeepsSelectedPrices(omitted, minceur), true, `omission ${seed}`);
    assert.match(omitted, new RegExp(String(shop.minceur)));

    if (shop.missing) {
      const absent = selectPriceLines({
        policy: shop.policy,
        offer: "Soin mains",
        text: "C'est combien le soin mains ?",
      });
      assert.equal(recordedAmounts(absent.lines).length, 0, `absence ${seed}`);
      assert.equal(absent.missing.includes("Soin mains") || absent.lines.every((line) => !/\d+\s*(?:€|euros?)/i.test(line)), true);
    }
  }
});

test("un rendez-vous déjà enregistré n'est pas réservé une seconde fois", () => {
  const intent = bookingIntent({
    policy: { canBook: true },
    text: "Oui celui-là.",
    conversation: {
      bookedSlot: { date: "2026-12-26", time: "10:00", label: "sam. 26/12 à 10h00" },
      proposedSlots: [{ date: "2026-12-26", time: "10:00", label: "sam. 26/12 à 10h00" }],
    },
    slots: [],
    appointments: [],
    seya: {},
  });
  assert.equal(intent.book, false);
  assert.equal(intent.reason, "already");
});

test("En réflexion n'arrête pas une relance, un arrêt ou une reprise humaine si", () => {
  assert.equal(
    shouldSkipRelance({
      crmStatus: "En réflexion",
      messages: [
        { author: "lead", text: "Je vais réfléchir." },
        { author: "seya", text: "Prenez le temps qu'il vous faut." },
      ],
    }),
    false,
  );
  assert.equal(shouldSkipRelance({ v2Memory: { stopped: true }, messages: [] }), true);
  assert.equal(
    shouldSkipRelance({
      crmStatus: "Nouveau",
      messages: [
        { author: "seya", text: "Bonjour" },
        { author: "centre", text: "Je reprends le dossier." },
      ],
    }),
    true,
  );
});
