const assert = require("node:assert/strict");
const test = require("node:test");
const { advanceProspectTurn } = require("../prospect-turn");
const { applySeyaMissionFlags } = require("../mission");
const { callbackAccepted } = require("../callback-handoff");
const { acceptsBookingOffer } = require("../conversation");
const { instructionsFor, stableInstructionPrefix } = require("./prompt");
const { policyFromCenter } = require("./policy");
const { asksPrice, draftKeepsSelectedPrices, offerForConversation, offerForTurn, selectPriceLines, speakPrices } = require("./price-talk");

function demoPolicy() {
  return policyFromCenter({
    id: "center-demo",
    name: "Centre Démo",
    city: "Lyon",
    address_line1: "12 rue des Tilleuls",
    postal_code: "69001",
    settings: {
      public: { services: [{ name: "Bilan minceur", price: 0, visible: true }] },
      seya: {
        engine: "v2",
        seyaMission: "qualify_callback",
        treatmentBriefs: [
          {
            name: "Bilan minceur",
            brief: "Les soins minceur esthétiques ne sont pas pris en charge par la Sécurité sociale.",
            pricing: { bilan: "offert", package: "890 €" },
          },
        ],
      },
    },
  });
}

test("le prompt commercial interdit le questionnaire, la distance et la phrase vide", () => {
  const prefix = stableInstructionPrefix();
  assert.match(prefix, /assistante commerciale/);
  assert.match(prefix, /Tu ne demandes jamais où habite/);
  assert.match(prefix, /Je note votre message/);
  assert.match(prefix, /Tu ne renvoies pas vers une experte dès qu'un besoin est exprimé/);
  assert.doesNotMatch(prefix, /deux phrases/);
  const callback = instructionsFor({ centerName: "Centre", mission: "qualify_callback", canBook: false });
  const book = instructionsFor({ centerName: "Centre", mission: "book", canBook: true });
  assert.match(callback, /Mission préqualification/);
  assert.match(callback, /Tu ne proposes aucun créneau/);
  assert.match(book, /Mission réservation/);
  assert.match(book, /rendez-vous réel/);
});

test("une réponse V2 de prix ou de remboursement n'est plus écrasée", () => {
  const policy = demoPolicy();
  const price = advanceProspectTurn({
    text: "Et combien ?",
    previousSeya: "Le bilan permet de faire le point sur votre silhouette.",
    policy,
    offer: "Bilan minceur",
    draft: "Le bilan minceur est offert. Souhaitez-vous que je vous explique comment il se déroule ?",
    keepModelReply: true,
  });
  assert.equal(price.reply, null);
  const coverage = advanceProspectTurn({
    text: "C'est pris en charge par la sécurité sociale ?",
    previousSeya: "Le bilan minceur est offert.",
    policy,
    offer: "Bilan minceur",
    draft: "Les soins minceur esthétiques ne sont pas pris en charge par la Sécurité sociale. Le bilan, lui, est offert. Qu'aimeriez-vous améliorer en priorité ?",
    keepModelReply: true,
  });
  assert.equal(coverage.reply, null);
});

test("Seya ne pose plus de question proactive de distance", () => {
  const policy = demoPolicy();
  const turn = advanceProspectTurn({
    text: "Perdre du poids",
    previousSeya: "Qu'aimeriez-vous améliorer ?",
    policy,
    facts: { zone: "ventre", promptedGoal: true },
    offer: "Bilan minceur",
    draft: "",
  });
  assert.equal(turn.reply, null);
  assert.doesNotMatch(String(turn.reply || ""), /distance|habitez|déplacer/i);
});

test("un créneau bloqué ne produit plus « Je note votre message »", () => {
  const policy = demoPolicy();
  const turn = advanceProspectTurn({
    text: "Je suis de Valbonne à 80 km du centre",
    previousSeya: "Je peux vous proposer un créneau.",
    policy,
    facts: { zone: "ventre", goal: "perte de poids", travel: "asked", km: 80 },
    offer: "Bilan minceur",
    draft: "Je peux vous proposer mardi à 10h00.",
    keepModelReply: true,
  });
  assert.doesNotMatch(String(turn.reply || ""), /Je note votre message/);
  assert.doesNotMatch(String(turn.reply || ""), /déplacer|habitez/i);
  assert.equal(turn.blockBooking, false);
});

test("la mission préqualification n'active plus la demande de rendez-vous", () => {
  assert.equal(applySeyaMissionFlags({ seyaMission: "qualify_callback" }).askForAppointment, false);
  assert.equal(applySeyaMissionFlags({ seyaMission: "book" }).askForAppointment, true);
});

test("une question de durée n'est pas une demande de tarif", () => {
  assert.equal(asksPrice("Ça dure combien de temps le bilan ?"), false);
  assert.equal(asksPrice("Et le bilan dure combien de temps ?"), false);
  assert.equal(asksPrice("C'est combien les aisselles ?"), true);
});

test("une formule de politesse n'est ni un accord de rappel ni une réservation", () => {
  assert.equal(callbackAccepted("Ok merci.", "Souhaitez-vous qu'une experte du centre vous rappelle ?"), false);
  assert.equal(callbackAccepted("Merci", "Souhaitez-vous qu'une experte du centre vous rappelle ?"), false);
  assert.equal(callbackAccepted("Oui merci.", "Souhaitez-vous qu'une experte du centre vous rappelle ?"), true);
  assert.equal(
    acceptsBookingOffer("Ok merci", {
      proposedSlots: [{ date: "2026-12-21", time: "09:30", label: "lun. 21/12 à 09h30" }],
      bookingState: { pendingQuestion: "offer_slots" },
      status: "RDV proposé",
    }),
    false,
  );
});

test("un tarif à partir de est communiqué avec sa condition, sans devenir le tarif d'une zone", () => {
  const policy = policyFromCenter({
    id: "center-laser-fictif",
    name: "Centre Laser Fictif",
    settings: {
      seya: {
        engine: "v2",
        seyaMission: "qualify_callback",
        priceDisclosure: { mode: "packages_on_request" },
        treatmentBriefs: [
          {
            name: "Épilation définitive",
            pricing: {
              bilan: "offert",
              discovery: "offert",
              session: "Selon le protocole défini après le bilan",
              package: "À partir de 30 € selon la zone à traiter. Paiement possible jusqu'en 10 fois.",
              sessionPolicy: "after_bilan",
            },
          },
          {
            name: "Soin visage",
            pricing: { bilan: "offert", package: "à partir de 149 euros", session: "à partir de 149 uros" },
          },
        ],
      },
    },
  });
  const laser = selectPriceLines({
    policy,
    offer: "Épilation définitive",
    text: "C'est combien les aisselles ?",
  });
  assert.equal(laser.lines.some((line) => /30/.test(line) && /à partir|a partir/i.test(line)), true);
  assert.equal(laser.lines.some((line) => /aisselles : 30/i.test(line)), false);
  const visage = selectPriceLines({
    policy,
    offer: "Soin visage",
    text: "Combien le soin visage ?",
  });
  assert.equal(visage.lines.some((line) => /149/.test(line)), true);
  const minceurCure = selectPriceLines({
    policy: policyFromCenter({
      id: "center-minceur-fictif",
      name: "Centre Minceur Fictif",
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
                discovery: "offert",
                package: "à partir d 500 euros. Paiement jusqu'à 10x possible.",
              },
            },
          ],
        },
      },
    }),
    offer: "Soin minceur",
    text: "C'est combien la cure ventre ?",
  });
  assert.equal(minceurCure.lines.some((line) => /500/.test(line)), true);
  assert.equal(speakPrices(["Cure : à partir de 149 uros"]), "La cure est à partir de 149 euros.");
  assert.equal(speakPrices(["Soin visage : à partir de 149 euros"]), "Le soin visage est à partir de 149 euros.");
  assert.equal(
    draftKeepsSelectedPrices("Le bilan est offert. Le tarif dépend du protocole.", {
      lines: ["Bilan : offert", "Cure : À partir de 30 € selon la zone à traiter."],
    }),
    false,
  );
});

test("le prompt commercial refuse la politesse comme accord et les questions génériques répétées", () => {
  const prefix = stableInstructionPrefix();
  assert.match(prefix, /formule de politesse/);
  assert.match(prefix, /à partir de/);
  assert.match(prefix, /question générique répétée/);
  assert.match(prefix, /Tu ne redemandes jamais une zone/);
  assert.match(prefix, /assistante commerciale expérimentée/);
  assert.match(prefix, /réflexion n'est pas un arrêt définitif/);
});

test("un changement de soin sélectionne la bonne fiche, une zone laser ne bascule pas", () => {
  const policy = policyFromCenter({
    id: "center-topic",
    name: "Centre Topic",
    settings: {
      seya: {
        engine: "v2",
        seyaMission: "qualify_callback",
        treatmentBriefs: [
          { name: "Soin minceur", pricing: { package: "à partir d 500 euros" } },
          { name: "Soin visage", pricing: { package: "à partir de 149 euros" } },
          { name: "Épilation définitive", pricing: { package: "À partir de 30 € selon la zone" } },
        ],
      },
    },
  });
  assert.equal(offerForTurn(policy, "Soin minceur", "Et un soin visage taches ?"), "Soin visage");
  assert.equal(offerForTurn(policy, "Soin minceur", "Au fait, vous faites aussi le visage ?"), "Soin visage");
  assert.equal(offerForTurn(policy, "Soin visage", "Revenons à la minceur"), "Soin minceur");
  assert.equal(offerForTurn(policy, "Épilation définitive", "C'est combien les aisselles ?"), "Épilation définitive");
  assert.equal(
    offerForConversation(policy, "Soin minceur", "J'ai des taches.", [
      { author: "lead", text: "Et un soin visage taches ?" },
    ]),
    "Soin visage",
  );
  const visage = selectPriceLines({ policy, offer: "Soin minceur", text: "Combien le soin visage ?" });
  assert.equal(visage.lines.some((line) => /149/.test(line)), true);
  assert.equal(visage.lines.some((line) => /500/.test(line)), false);
  const { commercialGuard } = require("../commercial-guard");
  const natural = commercialGuard({
    reply: "Le soin visage est à partir de 149 euros.",
    policy,
    offer: "Soin visage",
    text: "Combien le soin visage ?",
    selectedLines: visage.lines,
  });
  assert.equal(natural.ok, true);
});
