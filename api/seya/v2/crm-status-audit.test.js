const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { leadStatuses } = require("../../../lib/lead-statuses.ts");
const { CRM_LEAD_STATUSES } = require("../booking-close");
const { canSeyaSetCrmStatus } = require("../crm-sync");
const { crmCatalog, planCrmChange } = require("./crm-plan");
const { decideCommercial } = require("./negotiation");

const NOW = new Date("2026-12-28T10:00:00.000Z");

function plan(text, extra = {}) {
  return planCrmChange({
    text,
    now: NOW,
    person: "Camille",
    phone: "33600001111",
    centerName: "Centre fictif CRM",
    ...extra,
  });
}

describe("audit des statuts CRM Seya", () => {
  it("n'ajoute aucun statut hors du catalogue déjà utilisé par Bookéa", () => {
    const catalog = crmCatalog();
    for (const status of leadStatuses) {
      assert.equal(catalog.includes(status), true, status);
      assert.equal(CRM_LEAD_STATUSES.includes(status), true, status);
    }
    assert.equal(catalog.includes("Demande de rappel"), false);
    assert.equal(catalog.includes("Devis vendu"), false);
  });

  it("pose Demande de renseignement sur une question, sans traiter une objection comme un refus", () => {
    const info = plan("Je voudrais un renseignement sur les horaires.");
    assert.equal(info.applied, true);
    assert.equal(info.status, "Demande de renseignement");
    const objection = plan("C'est trop cher pour moi.");
    assert.notEqual(objection.status, "Pas intéressé");
    assert.equal(objection.status, "Nouveau");
  });

  it("passe en Pas intéressé seulement sur un refus explicite", () => {
    const refused = plan("Je ne suis pas intéressée, merci.");
    assert.equal(refused.status, "Pas intéressé");
    const stop = plan("Ne me contactez plus.");
    assert.equal(stop.status, "Pas intéressé");
  });

  it("pose En réflexion seulement si la personne dit qu'elle réfléchit", () => {
    const thinking = plan("Laissez-moi réfléchir.");
    assert.equal(thinking.status, "En réflexion");
    const later = plan("Je vais voir.");
    assert.notEqual(later.status, "En réflexion");
  });

  it("ne déduit jamais Hors zone d'un lieu de résidence", () => {
    const home = plan("J'habite à 80 km, dans le 01.");
    assert.equal(home.applied, false);
    assert.equal(home.status, "Nouveau");
    assert.notEqual(home.status, "Hors zone");
  });

  it("pose Hors zone seulement si la personne le dit explicitement", () => {
    const far = plan("C'est trop loin pour moi finalement.");
    assert.equal(far.status, "Hors zone");
    const kept = plan("Non merci.", { lead: far.lead });
    assert.equal(kept.status, "Hors zone");
  });

  it("pose Reviendra vers nous seulement si la personne dit qu'elle reviendra", () => {
    const back = plan("Je reviendrai vers vous.");
    assert.equal(back.status, "Reviendra vers nous");
  });

  it("n'invente pas Prospect perdu, Intraitable, Doublon ni Contre-indications", () => {
    for (const status of ["Prospect perdu", "Intraitable", "Doublon", "Contre-indications", "No show"]) {
      const invented = plan("Bonjour", { proposal: { status } });
      assert.equal(invented.applied, false, status);
      assert.equal(invented.status, "Nouveau", status);
      assert.equal(invented.reason, "equipe", status);
    }
    const silent = plan("");
    assert.equal(silent.status, "Nouveau");
    assert.notEqual(silent.status, "Prospect perdu");
  });

  it("marque Numéro invalide seulement sur un échec WhatsApp vérifié, sans écraser un rendez-vous", () => {
    const invalid = plan("", { evidence: { phoneInvalid: true } });
    assert.equal(invalid.status, "Numéro invalide");
    const booked = plan("", {
      lead: { status: "RDV confirmé" },
      evidence: { phoneInvalid: true },
    });
    assert.equal(booked.status, "RDV confirmé");
    assert.equal(booked.reason, "locked");
  });

  it("respecte Discussion avec le centre et une modification manuelle plus récente", () => {
    const team = plan("Je ne suis pas intéressée.", {
      lead: { status: "Discussion avec le centre" },
    });
    assert.equal(team.status, "Discussion avec le centre");
    assert.equal(team.reason, "equipe");
    const manual = plan("Laissez-moi réfléchir.", {
      lead: { status: "À relancer", updatedAt: "2026-12-28T12:00:00.000Z" },
      messageAt: "2026-12-28T09:00:00.000Z",
    });
    assert.equal(manual.reason, "manual");
    assert.equal(manual.status, "À relancer");
  });

  it("range une demande de rappel dans À relancer, sans créer de statut", () => {
    const callback = plan("Vous pouvez me rappeler.");
    assert.equal(callback.status, "À relancer");
    assert.equal(callback.comment, "Demande de rappel.");
    const conjugated = plan("D'accord, faites-moi rappeler demain après-midi.");
    assert.equal(conjugated.status, "À relancer");
    assert.equal(conjugated.lead.recall_date, "2026-12-29");
    assert.match(conjugated.comment, /après-midi|apres-midi/);
    const priced = plan("Le soin visage à 80 €, on peut payer en plusieurs fois ?");
    assert.equal(priced.status, "Demande de renseignement");
    const booked = plan("Vous pouvez me rappeler.", { lead: { status: "RDV confirmé" } });
    assert.equal(booked.status, "RDV confirmé");
    assert.equal(booked.reason, "locked");
  });

  it("passe en RDV pris puis RDV confirmé seulement après un événement vérifié", () => {
    const spoken = plan("Je prends rendez-vous.", { proposal: { status: "RDV pris" } });
    assert.equal(spoken.status, "Nouveau");
    const booked = plan("", {
      evidence: { appointmentRecorded: true, appointmentDate: "2026-12-29", appointmentTime: "10:00", source: "seya" },
    });
    assert.equal(booked.status, "RDV pris");
    const confirmed = plan("Oui je confirme ma venue.", {
      lead: booked.lead,
      evidence: { presenceConfirmed: true, appointmentDate: "2026-12-29", appointmentTime: "10:00" },
    });
    assert.equal(confirmed.status, "RDV confirmé");
    const question = plan("Au fait, vous êtes ouverts le samedi ?", { lead: confirmed.lead });
    assert.equal(question.status, "RDV confirmé");
    assert.notEqual(question.status, "Demande de renseignement");
  });

  it("n'applique un acompte que sur un paiement ou un lien réellement constaté", () => {
    const spoken = plan("J'ai payé l'acompte.", { proposal: { status: "Acompte reçu" } });
    assert.equal(spoken.status, "Nouveau");
    const sent = plan("", {
      lead: { status: "RDV pris" },
      evidence: { depositLinkSent: true },
    });
    assert.equal(sent.status, "Acompte envoyé");
    const received = plan("", {
      lead: { status: "Acompte envoyé" },
      evidence: { paymentConfirmed: true },
    });
    assert.equal(received.status, "Acompte reçu");
  });

  it("une demande de devis ne devient ni Devis ni Vendu", () => {
    const asked = plan("Faites-moi un devis minceur pour le ventre.");
    assert.equal(asked.status, "Demande de renseignement");
    assert.notEqual(asked.status, "Devis");
    assert.notEqual(asked.status, "Vendu");
    const sold = plan("Bonjour", { proposal: { status: "Vendu" } });
    assert.equal(sold.reason, "equipe");
    assert.equal(sold.status, "Nouveau");
    const kept = plan("Je voudrais un renseignement.", { lead: { status: "Devis" } });
    assert.equal(kept.status, "Devis");
  });

  it("Seya ne fait pas régresser un statut avancé et n'écrit pas un statut déjà en place", () => {
    for (const status of ["RDV pris", "RDV confirmé", "Acompte envoyé", "Acompte reçu", "Devis", "Vendu"]) {
      assert.equal(canSeyaSetCrmStatus({ status }, { status: "Demande de renseignement" }), false, status);
      const next = plan("Je voudrais un renseignement sur le tarif.", { lead: { status } });
      assert.equal(next.status, status, status);
    }
    const same = plan("Laissez-moi réfléchir.", { lead: { status: "En réflexion" } });
    assert.equal(same.applied, false);
    assert.equal(same.reason, "already");
  });

  it("n'accorde une remise que pendant une relance de devis autorisée", () => {
    const classic = decideCommercial({
      negotiation: {
        enabled: true,
        commercialEnabled: true,
        commercialGranted: true,
        quotesGranted: true,
        maxDiscountPercent: 10,
      },
      text: "Vous n'avez pas moins cher ?",
      proposal: { kind: "discount", percent: 10 },
      now: NOW,
      origin: "seya",
      service: { name: "Soin minceur", price: 500 },
    });
    assert.equal(classic.advantage, null);
    assert.equal(classic.reason, "hors_relance_devis");
    const follow = decideCommercial({
      negotiation: {
        enabled: true,
        commercialEnabled: true,
        commercialGranted: true,
        quotesGranted: true,
        maxDiscountPercent: 10,
      },
      text: "Vous n'avez pas moins cher ?",
      proposal: { kind: "discount", percent: 10 },
      now: NOW,
      origin: "seya",
      service: { name: "Soin minceur", price: 500 },
      quoteFollowUp: true,
    });
    assert.equal(follow.reason, "remise");
    assert.equal(follow.advantage.percent, 5);
    const closed = decideCommercial({
      negotiation: {
        enabled: true,
        commercialEnabled: true,
        commercialGranted: false,
        quotesGranted: true,
        maxDiscountPercent: 10,
      },
      text: "Vous n'avez pas moins cher ?",
      proposal: { kind: "discount", percent: 10 },
      now: NOW,
      origin: "seya",
      quoteFollowUp: true,
    });
    assert.equal(closed.advantage, null);
  });
});
