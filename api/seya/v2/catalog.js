/** Tarifs définitifs Seya V2. Ils ne passent pas par la facturation actuelle. */
const PERFORMANCE_MONTHLY = 39.9;
const BUSINESS_MONTHLY = 89.9;

const OPTIONS = [
  {
    id: "recovery_cancel",
    label: "Récupération des annulations",
    price: 29.9,
    description: "Seya reprend contact après une annulation, dans les limites du centre.",
  },
  {
    id: "recovery_noshow",
    label: "Récupération des No show",
    price: 29.9,
    description: "Seya reprend contact après une absence, dans les limites du centre.",
  },
  {
    id: "quotes",
    label: "Suivi intelligent des devis",
    price: 49.9,
    description: "Seya suit le devis, comprend l'objection et relance sans commencer par une remise.",
  },
  {
    id: "negotiation",
    label: "Négociation commerciale IA",
    price: 39.9,
    requires: "quotes",
    description: "Remises et séances offertes, seulement dans le cadre autorisé par le centre. Nécessite le suivi des devis.",
  },
];

const ESSENTIAL_POINTS = [
  "Accueil WhatsApp",
  "Qualification",
  "Prise de rendez-vous",
  "Relances classiques",
];

const FORMULAS = [
  {
    id: "essential",
    label: "Seya Essential",
    extra: 0,
    description: "Le tarif de base actuel, selon le volume de leads.",
    modules: ["welcome", "qualify", "booking", "relance"],
    points: ESSENTIAL_POINTS,
  },
  {
    id: "performance",
    label: "Seya Performance",
    extra: PERFORMANCE_MONTHLY,
    description: "Essential, plus la récupération des annulations et des No show, et la confirmation des rendez-vous.",
    modules: ["welcome", "qualify", "booking", "relance", "recovery_cancel", "recovery_noshow", "confirmation"],
    points: ["Tout Seya Essential", "Récupération des annulations", "Récupération des No show", "Confirmation intelligente des rendez-vous"],
  },
  {
    id: "business",
    label: "Seya Business",
    extra: BUSINESS_MONTHLY,
    description: "Performance, plus le suivi des devis et la négociation dans les plafonds du centre.",
    modules: [
      "welcome",
      "qualify",
      "booking",
      "relance",
      "recovery_cancel",
      "recovery_noshow",
      "confirmation",
      "quotes",
      "negotiation",
    ],
    points: [
      "Tout Seya Performance",
      "Confirmation intelligente des rendez-vous",
      "Suivi intelligent des devis",
      "Négociation commerciale IA",
      "Remises et séances offertes selon les autorisations du centre",
    ],
  },
];

const LOYALTY = {
  id: "loyalty",
  label: "Fidélisation intelligente",
  comingSoon: true,
  description: "Prochainement. Aucun tarif et aucune souscription pour le moment.",
};

function cents(value) {
  return Math.round(Number(value) * 100);
}

function fromCents(value) {
  return Math.round(value) / 100;
}

function optionPrice(id, prices) {
  const override = prices && Number(prices[id]);
  if (Number.isFinite(override) && override >= 0) {
    return fromCents(cents(override));
  }
  return OPTIONS.find((item) => item.id === id)?.price ?? 0;
}

function formulaPrice(id, prices) {
  const formula = FORMULAS.find((item) => item.id === id);
  if (!formula) return 0;
  const override = prices && Number(prices[id]);
  if (Number.isFinite(override) && override >= 0) {
    return fromCents(cents(override));
  }
  return formula.extra;
}

function individualTotal(moduleIds, prices) {
  return fromCents(
    moduleIds.reduce((sum, id) => sum + cents(optionPrice(id, prices)), 0),
  );
}

function monthlyTotal(essential, formulaId, prices) {
  const base = Number(essential);
  if (!Number.isFinite(base) || base < 0) return null;
  return fromCents(cents(base) + cents(formulaPrice(formulaId, prices)));
}

function packSavings(formulaId, prices) {
  const formula = FORMULAS.find((item) => item.id === formulaId);
  if (!formula || formula.extra === 0) {
    return { alone: 0, pack: 0, saved: 0 };
  }
  const paid = formula.modules.filter((id) => OPTIONS.some((item) => item.id === id));
  const alone = individualTotal(paid, prices);
  const pack = formulaPrice(formulaId, prices);
  return { alone, pack, saved: fromCents(cents(alone) - cents(pack)) };
}

function grantsForFormula(formulaId) {
  const formula = FORMULAS.find((item) => item.id === formulaId);
  const grants = {};
  for (const item of ["welcome", "qualify", "booking", "relance"]) {
    grants[item] = true;
  }
  for (const option of OPTIONS) {
    grants[option.id] = Boolean(formula && formula.modules.includes(option.id));
  }
  grants.confirmation = Boolean(formula && formula.modules.includes("confirmation"));
  return grants;
}

module.exports = {
  BUSINESS_MONTHLY,
  ESSENTIAL_POINTS,
  FORMULAS,
  LOYALTY,
  OPTIONS,
  PERFORMANCE_MONTHLY,
  formulaPrice,
  grantsForFormula,
  monthlyTotal,
  individualTotal,
  optionPrice,
  packSavings,
};
