const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { CRM_LEAD_STATUSES } = require("../booking-close");
const { crmStatusFromLeadMessage } = require("../conversation");
const { decideTurn } = require("./decide");
const { createToolbelt } = require("./tools");
const { crmCatalog, planCrmChange } = require("./crm-plan");
const { policyFromCenter } = require("./policy");
const { scriptedComplete } = require("./scripted-model");

const NOW = new Date("2026-03-02T10:00:00.000Z");
const RECIPIENTS = ["accueil@centre.test"];

function plan(text, extra = {}) {
  return planCrmChange({
    text,
    now: NOW,
    recipients: RECIPIENTS,
    centerName: "Centre Test",
    person: "Léa",
    phone: "33610000001",
    ...extra,
  });
}

describe("synchronisation CRM de Seya V2", () => {
  it("connaît chaque statut du CRM", () => {
    const catalog = crmCatalog();
    for (const status of CRM_LEAD_STATUSES) {
      assert.equal(catalog.includes(status), true, status);
    }
    assert.equal(catalog.includes("Pour Gaillard"), true);
    assert.equal(catalog.includes("Pour Sallanches"), true);
    assert.equal(catalog.includes("Discussion avec le centre"), true);
  });

  it("Discussion avec le centre : Seya ne change pas la fiche", () => {
    const result = plan("pas intéressée merci", {
      lead: { status: "Discussion avec le centre" },
    });
    assert.equal(result.applied, false);
    assert.equal(result.status, "Discussion avec le centre");
    assert.equal(result.reason, "equipe");
  });

  it("reprend les intentions déjà reconnues par Seya V1", () => {
    const cases = [
      ["Je ne suis pas intéressée", "Pas intéressé"],
      ["Ne m'écrivez plus", "Pas intéressé"],
      ["Je souhaite réfléchir", "En réflexion"],
      ["Plus rien sur la semaine qui arrive", "Reviendra vers nous"],
    ];
    for (const [text, status] of cases) {
      const result = plan(text);
      assert.equal(result.applied, true, text);
      assert.equal(result.status, status, text);
      assert.equal(result.wrote, false);
      assert.equal(result.recorded, false);
      assert.equal(result.event.origin, "seya");
      assert.equal(result.event.from, "Nouveau");
      assert.equal(result.lead.history.length, 1);
    }
    const distance = plan("j'habite dans le 01, j'ai peur que cela me fasse beaucoup de route");
    assert.equal(distance.applied, false);
    assert.equal(distance.status, "Nouveau");
    assert.equal(distance.wrote, false);
  });

  it("enregistre un rappel daté, prévient le centre une seule fois et tient les relances", () => {
    const text = "Pas avant le 20 mai, rappelez-moi à 15h";
    const v1 = crmStatusFromLeadMessage(text, NOW, {});
    const first = plan(text);
    assert.equal(first.status, "À relancer");
    assert.equal(first.recallDate, v1.reminderDate);
    assert.equal(first.recallTime, "15:00");
    assert.equal(first.relance.mode, "hold_until");
    assert.equal(first.relance.until, first.recallDate);
    assert.equal(first.notification.deliver, true);
    assert.deepEqual(first.notification.to, RECIPIENTS);
    assert.match(first.notification.text, /15:00/);
    assert.match(first.notification.text, /Aucun rendez-vous/);
    assert.match(first.comment, /15:00/);

    const second = plan(text, { lead: first.lead });
    assert.equal(second.applied, false);
    assert.equal(second.reason, "already");
    assert.equal(second.notification.duplicate, true);
    assert.equal(second.notification.deliver, false);
    assert.equal(first.lead.history.length, 1);
  });

  it("prépare le statut même si le centre n'a pas d'e-mail", () => {
    const result = plan("Pas avant le 20 mai, rappelez-moi à 15h", { recipients: [] });
    assert.equal(result.applied, true);
    assert.equal(result.status, "À relancer");
    assert.equal(result.notification.deliver, false);
    assert.equal(result.notification.reason, "no_recipient");
  });

  it("pose une demande de renseignement et note un prospect intéressé sans inventer de statut", () => {
    const info = plan("Je voudrais un renseignement sur le tarif");
    assert.equal(info.status, "Demande de renseignement");
    assert.equal(info.relance.mode, "continue");
    const interested = plan("Oui, ça m'intéresse");
    assert.equal(interested.reason, "interested");
    assert.equal(interested.status, "Nouveau");
    assert.equal(interested.comment, "Prospect intéressé.");
  });

  it("refuse un rendez-vous ou un acompte tant que la confirmation réelle manque", () => {
    const spoken = plan("C'est bon, je prends rendez-vous", { proposal: { status: "RDV pris" } });
    assert.equal(spoken.applied, false);
    assert.equal(spoken.status, "Nouveau");
    const paid = plan("J'ai payé l'acompte", { proposal: { status: "Acompte reçu" } });
    assert.equal(paid.applied, false);
    assert.equal(paid.status, "Nouveau");
    const invented = plan("Bonjour", { proposal: { status: "Super client" } });
    assert.equal(invented.reason, "unknown_status");
    const staff = plan("Bonjour", { proposal: { status: "Appel 3" } });
    assert.equal(staff.reason, "equipe");
    const lost = plan("Bonjour", { proposal: { status: "Client perdu" } });
    assert.equal(lost.reason, "equipe");
    assert.equal(lost.status, "Nouveau");
  });

  it("passe en RDV pris seulement après l'enregistrement agenda, sans faire reculer un acompte", () => {
    const booked = plan("", {
      evidence: { appointmentRecorded: true, appointmentDate: "2026-04-02", appointmentTime: "11:00", source: "seya" },
    });
    assert.equal(booked.status, "RDV pris");
    assert.equal(booked.appointmentDate, "2026-04-02");
    assert.equal(booked.appointmentTime, "11:00");
    assert.equal(booked.event.origin, "agenda");
    assert.equal(booked.relance.mode, "hold");
    const kept = plan("", {
      lead: booked.lead,
      evidence: { appointmentRecorded: true, appointmentDate: "2026-04-02", appointmentTime: "11:00", source: "seya" },
    });
    assert.equal(kept.reason, "appointment_kept");
    const refused = plan("Je ne suis pas intéressée", { lead: booked.lead });
    assert.equal(refused.reason, "locked");
    assert.equal(refused.status, "RDV pris");
    const deposit = plan("", {
      lead: { status: "Acompte reçu" },
      evidence: { appointmentRecorded: true, appointmentDate: "2026-04-03", appointmentTime: "09:00", source: "seya" },
    });
    assert.equal(deposit.status, "Acompte reçu");
    assert.equal(deposit.appointmentDate, "2026-04-03");
    assert.equal(deposit.appointmentTime, "09:00");
  });

  it("applique l'acompte reçu seulement sur les statuts déjà prévus pour un paiement confirmé", () => {
    const received = plan("", {
      lead: { status: "Acompte envoyé" },
      evidence: { paymentConfirmed: true },
    });
    assert.equal(received.status, "Acompte reçu");
    assert.equal(received.event.origin, "stripe");
    assert.equal(received.wrote, false);
    const booked = plan("", {
      lead: { status: "RDV pris" },
      evidence: { paymentConfirmed: true },
    });
    assert.equal(booked.reason, "deposit_rule");
    assert.equal(booked.status, "RDV pris");
    const link = plan("", {
      lead: { status: "Acompte reçu" },
      evidence: { depositLinkSent: true },
    });
    assert.equal(link.reason, "locked");
    assert.equal(link.status, "Acompte reçu");
  });

  it("marque un numéro invalide sans écraser un rendez-vous ni une modification manuelle", () => {
    const invalid = plan("", { evidence: { phoneInvalid: true } });
    assert.equal(invalid.status, "Numéro invalide");
    assert.equal(invalid.event.origin, "whatsapp");
    assert.equal(invalid.relance.mode, "hold");
    const booked = plan("", {
      lead: { status: "RDV confirmé" },
      evidence: { phoneInvalid: true },
    });
    assert.equal(booked.reason, "locked");
    assert.equal(booked.status, "RDV confirmé");
    const manual = plan("j'habite dans le 01, j'ai peur que cela me fasse beaucoup de route", {
      lead: { status: "Nouveau", updatedAt: "2026-03-02T12:00:00.000Z" },
      messageAt: "2026-03-02T09:00:00.000Z",
    });
    assert.equal(manual.reason, "manual");
    assert.equal(manual.status, "Nouveau");
    assert.equal(manual.lead.history.length, 0);
  });

  it("le simulateur montre le plan et n'écrit rien, même si l'outil est rappelé", async () => {
    const row = {
      id: "centre-crm",
      name: "Centre CRM",
      slug: "centre-crm",
      email: "autre@centre.test",
      settings: {
        agenda: { hours: [] },
        seya: {
          seyaMission: "book",
          centerProfile: { supportEmail: "accueil@centre.test" },
          relances: [{ afterDays: 30, message: "" }, { afterDays: 60, message: "" }, { afterDays: 90, message: "" }],
        },
      },
    };
    const policy = policyFromCenter(row);
    assert.deepEqual(policy.notifyEmails, ["accueil@centre.test", "autre@centre.test"]);
    const turn = await decideTurn({
      policy,
      memory: null,
      text: "Pas avant le 20 mai, rappelez-moi à 15h",
      history: [],
      offer: "",
      agenda: { appointments: [] },
      now: NOW,
      complete: scriptedComplete,
      simulator: true,
    });
    assert.equal(turn.ok, true);
    assert.equal(turn.crm.wrote, false);
    assert.equal(turn.crm.recorded, false);
    assert.equal(turn.crm.status, "À relancer");
    assert.equal(turn.crm.recallTime, "15:00");
    assert.equal(turn.crm.notification.deliver, true);
    const synced = turn.trace.filter((item) => item.name === "sync_crm");
    assert.equal(synced.length, 1);
    assert.equal(synced[0].output.notification.deliver, true);
    assert.equal(synced[0].output.wrote, false);
    const belt = createToolbelt({
      policy,
      memory: {},
      agenda: { appointments: [] },
      now: NOW,
      simulator: true,
      text: "Pas avant le 20 mai, rappelez-moi à 15h",
      history: [],
    });
    belt.sync();
    const replay = belt.execute("sync_crm", { status: "" });
    assert.equal(replay.notification.duplicate, true);
    assert.equal(replay.wrote, false);
    const payment = await decideTurn({
      policy,
      memory: null,
      text: "J'ai payé l'acompte",
      history: [],
      offer: "",
      agenda: { appointments: [] },
      now: NOW,
      complete: scriptedComplete,
      simulator: true,
    });
    assert.notEqual(payment.crm.status, "Acompte reçu");
    assert.equal(payment.crm.wrote, false);
  });
});
