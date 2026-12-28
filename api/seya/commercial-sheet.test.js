const test = require("node:test");
const assert = require("node:assert/strict");

delete process.env.OPENAI_API_KEY;

const { generateSeyaReply } = require("./ai");
const { startConversation } = require("./agent");
const { buildPriceReply, resolvePricePolicy } = require("./price");
const gaillard = require("./gaillard");
const { tryLiveV2Reply } = require("./v2/live-reply");
const { scriptedComplete } = require("./v2/scripted-model");
const { policyFromCenter } = require("./v2/policy");
const { selectPriceLines, speakPrices } = require("./v2/price-talk");
const { decideCommercial } = require("./v2/negotiation");
const { commercialGuard } = require("./commercial-guard");

const NOW = new Date("2026-10-15T10:00:00");

function hours() {
  return [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday,
    startTime: "09:00",
    endTime: "19:00",
    closed: weekday === 0,
  }));
}

function lastSeya(conversation) {
  return [...(conversation.messages || [])].reverse().find((item) => item.author === "seya")?.text || "";
}

async function v1(seya, treatment, text, centerName = "Centre fictif") {
  const conversation = startConversation(
    { leadId: "lead-sheet", centerId: "sheet", firstName: "Léa", phone: "0611223344", treatment },
    centerName,
    seya,
  );
  const result = await generateSeyaReply({
    conversation,
    text,
    seya,
    appointments: [],
    hours: hours(),
    centerName,
    centerAddress: "1 rue du Test",
    centerId: "sheet",
    now: NOW,
  });
  return lastSeya(result.conversation);
}

function v2Center(name, briefs, extra = {}) {
  return {
    id: name,
    name,
    settings: {
      agenda: { hours: hours() },
      public: {
        services: extra.services || [{ name: briefs[0].name, price: extra.servicePrice ?? null, duration: 45, visible: true }],
      },
      seya: {
        engine: "v2",
        seyaMission: extra.mission || "qualify_callback",
        whatsappAgentEnabled: true,
        priceDisclosure: { mode: "all_relevant" },
        treatmentBriefs: briefs,
        offerMaps: extra.offerMaps || [],
        negotiation: extra.negotiation,
      },
    },
  };
}

async function v2(center, text, offer) {
  const replied = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation: { messages: [], qualification: { need: offer }, treatment: offer, v2Memory: {} },
    text,
    appointments: [],
    now: NOW,
    complete: scriptedComplete,
    crm: { status: "Nouveau" },
  });
  return replied?.conversation?.messages?.at(-1)?.text || "";
}

test("bilan offert et séance à 49 € : les deux tarifs de la fiche sont respectés", async () => {
  const seya = {
    seyaMission: "qualify_callback",
    bookAppointment: false,
    treatmentBriefs: [
      {
        name: "Soin minceur",
        brief: "Bilan offert. Séance découverte 49 €.",
        pricing: { bilan: "offert", discovery: "49 €" },
      },
    ],
  };
  const said = await v1(seya, "Soin minceur", "Quels sont vos tarifs ?");
  assert.match(said, /bilan.*offert|offert/i);
  assert.match(said, /49/);
  assert.doesNotMatch(said, /séance découverte sont offerts|découverte est offerte/i);
});

test("bilan à 39 € et test offert : les deux tarifs de la fiche sont respectés", async () => {
  const seya = {
    seyaMission: "qualify_callback",
    bookAppointment: false,
    treatmentBriefs: [
      {
        name: "Épilation laser",
        brief: "Bilan pilaire à 39 €. Test laser offert.",
        pricing: { bilan: "39 €", discovery: "offert" },
      },
    ],
  };
  const said = await v1(seya, "Épilation laser", "C’est combien ?");
  assert.match(said, /39/);
  assert.match(said, /offert/i);
  assert.doesNotMatch(said, /bilan pilaire est offert/i);
});

test("minceur offert et visage payant restent indépendants", async () => {
  const center = v2Center("Axes", [
    { name: "Soin minceur", brief: "Bilan minceur offert.", pricing: { bilan: "offert" } },
    { name: "Soin visage", brief: "Diagnostic à 29 €.", pricing: { bilan: "29 €" } },
  ]);
  const minceur = await v2(center, "Quel est le prix du bilan ?", "Soin minceur");
  const visage = await v2(center, "Quel est le prix du diagnostic ?", "Soin visage");
  assert.match(minceur, /offert/i);
  assert.doesNotMatch(minceur, /29/);
  assert.match(visage, /29/);
  assert.doesNotMatch(visage, /offert/i);
});

test("tarif absent : Seya n’invente ni montant ni gratuité", async () => {
  const seya = {
    seyaMission: "qualify_callback",
    bookAppointment: false,
    treatmentBriefs: [{ name: "Soin minceur", brief: "Bilan minceur sur rendez-vous.", pricing: {} }],
  };
  const said = await v1(seya, "Soin minceur", "C’est combien le bilan ?");
  assert.match(said, /pas ce tarif|équipe/i);
  assert.doesNotMatch(said, /offert|gratuit|\d+\s*€/i);

  const empty = v2Center("Empty", [{ name: "Soin minceur", brief: "Bilan minceur sur rendez-vous.", pricing: {} }]);
  const v2Said = await v2(empty, "Quel est le prix du bilan ?", "Soin minceur");
  assert.doesNotMatch(v2Said, /offert|gratuit/i);
});

test("une campagne ne complète que les champs vides qu’elle nomme", () => {
  const seya = {
    treatmentBriefs: [{ name: "Soin minceur", pricing: {}, brief: "Parcours minceur." }],
    offerMaps: [{ match: "minceur", label: "bilan minceur offert" }],
  };
  const policy = resolvePricePolicy(seya, {
    campaign: "minceur",
    treatment: "Soin minceur",
    qualification: { need: "Soin minceur" },
    offerLabel: "bilan minceur offert",
  });
  assert.equal(policy.bilan, "offert");
  assert.equal(policy.discovery, "");
});

test("un tarif déjà enregistré gagne sur un libellé de campagne", () => {
  const text = buildPriceReply(
    "C’est combien le bilan ?",
    {
      treatmentBriefs: [{ name: "Soin minceur", pricing: { bilan: "39 €" } }],
      offerMaps: [{ match: "minceur", label: "bilan minceur offert" }],
    },
    {
      campaign: "minceur",
      offerLabel: "bilan minceur offert",
      treatment: "Soin minceur",
      qualification: { need: "Soin minceur" },
    },
  );
  assert.match(text, /39/);
  assert.doesNotMatch(text, /offert|gratuit/i);
});

test("Gaillard payant : aucune gratuité n’est ajoutée par défaut", async () => {
  const seya = {
    seyaMission: "qualify_callback",
    bookAppointment: false,
    treatmentBriefs: [
      {
        name: "Soin minceur",
        brief: "Bilan minceur à 39 €. Séance découverte 49 €.",
        pricing: { bilan: "39 €", discovery: "49 €" },
      },
    ],
  };
  const price = await v1(seya, "Soin minceur", "C’est combien le bilan ?", "JFG Clinic Gaillard");
  const asked = await v1(seya, "Soin minceur", "Le bilan est gratuit ?", "JFG Clinic Gaillard");
  assert.match(price, /39/);
  assert.doesNotMatch(price, /offert|gratuit/i);
  assert.doesNotMatch(asked, /sont offerts|bilan minceur offert/i);
  assert.equal(gaillard.pathQuestion({ bilan: "39 €" }).includes("offert"), false);
  assert.match(gaillard.pathQuestion({ bilan: "offert" }), /offert/);
  assert.doesNotMatch(gaillard.minceurPathFacts([], { bilan: "39 €", discovery: "49 €" }), /offert/i);
});

test("si le tarif du bilan est vide, V2 peut lire le diagnostic écrit dans la fiche", () => {
  const policy = policyFromCenter(
    v2Center("Brief", [{ name: "Soin visage", brief: "Diagnostic offert. Aucun résultat n'est promis.", pricing: {} }], {
      servicePrice: 120,
    }),
  );
  const diagnostic = selectPriceLines({ policy, offer: "Soin visage", text: "Quel est le prix du diagnostic ?" });
  assert.deepEqual(diagnostic.lines, ["Bilan : offert"]);
  const visage = selectPriceLines({ policy, offer: "Soin visage", text: "C'est combien le visage ?" });
  assert.match(visage.lines.join(" "), /120/);
});

test("V2 lit le tarif enregistré, y compris un prix à partir de", () => {
  const policy = policyFromCenter(
    v2Center("From", [
      {
        name: "Soin minceur",
        pricing: { bilan: "39 €", discovery: "49 €", session: "à partir de 90 €", package: "à partir de 500 €" },
      },
    ]),
  );
  const bilan = selectPriceLines({ policy, offer: "Soin minceur", text: "Quel est le prix du bilan ?" });
  assert.deepEqual(bilan.lines, ["Bilan : 39 €"]);
  assert.equal(speakPrices(bilan.lines), "Le bilan est à 39 €.");
  const session = selectPriceLines({ policy, offer: "Soin minceur", text: "Combien coûtent les séances suivantes ?" });
  assert.match(session.lines.join(" "), /à partir de 90/);
});

test("remise de 5 % uniquement en relance de devis autorisée", () => {
  const rules = {
    enabled: true,
    commercialEnabled: true,
    commercialGranted: true,
    quotesGranted: true,
    maxDiscountPercent: 5,
  };
  const classic = decideCommercial({
    negotiation: rules,
    quote: { care: "Soin minceur", amount: 500, advantages: [] },
    text: "C’est trop cher, vous faites une remise ?",
    proposal: { kind: "discount", percent: 5 },
    quoteFollowUp: false,
  });
  assert.notEqual(classic.reason, "remise");
  const follow = decideCommercial({
    negotiation: rules,
    quote: { care: "Soin minceur", amount: 500, advantages: [] },
    text: "C’est trop cher, vous faites une remise ?",
    proposal: { kind: "discount", percent: 5 },
    quoteFollowUp: true,
  });
  assert.equal(follow.reason, "remise");
  assert.equal(follow.advantage?.percent <= 5, true);
  assert.equal(follow.advantage?.percent > 0, true);
});

test("le contrôle V2 refuse une gratuité absente de la fiche", () => {
  const policy = policyFromCenter(
    v2Center("Paid", [{ name: "Soin minceur", pricing: { bilan: "39 €" } }]),
  );
  const verdict = commercialGuard({
    reply: "Le bilan est offert.",
    policy,
    offer: "Soin minceur",
    text: "Quel est le prix du bilan ?",
    selectedLines: ["Bilan : 39 €"],
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.errors.join(" "), /gratuité absente/);
});
