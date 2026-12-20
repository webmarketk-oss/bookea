const test = require("node:test");
const assert = require("node:assert/strict");
const {
  centerNotifyCopy,
  centerNotifyEmails,
  centerNotifySender,
  knownMotive,
  notifyKey,
  scheduleNotifyEnabled,
  scheduleNotifyReady,
} = require("./center-notify");

test("l’email Seya du centre est prioritaire, puis l’email Bookea", () => {
  assert.deepEqual(
    centerNotifyEmails(
      { email: "accueil@centre.fr" },
      { centerProfile: { supportEmail: "seya@centre.fr" } },
    ),
    ["seya@centre.fr", "accueil@centre.fr"],
  );
  assert.deepEqual(
    centerNotifyEmails({ email: "accueil@centre.fr" }, { centerProfile: {} }),
    ["accueil@centre.fr"],
  );
  assert.deepEqual(centerNotifyEmails({ email: "" }, {}), []);
  assert.deepEqual(
    centerNotifyEmails(
      {
        email: "accueil@centre.fr",
        settings: {
          mailing: { mailbox: { email: "boite@centre.fr", verified: true } },
        },
      },
      { centerProfile: {} },
    ),
    ["boite@centre.fr", "accueil@centre.fr"],
  );
});

test("le mail RDV reprend le prospect, le soin et le créneau", () => {
  const copy = centerNotifyCopy({
    kind: "booked",
    centerName: "JFG Clermont",
    conversation: {
      firstName: "Léa",
      lastName: "Martin",
      phone: "0612345678",
      qualification: { need: "Soin minceur" },
    },
    slot: { date: "2026-10-10", time: "09:00", label: "ven. 10/10 à 09h00" },
  });
  assert.match(copy.subject, /RDV posé/);
  assert.match(copy.subject, /Léa/);
  assert.match(copy.text, /0612345678/);
  assert.match(copy.text, /Soin minceur/);
  assert.match(copy.text, /ven\. 10\/10 à 09h00/);
  assert.match(copy.text, /agenda Bookea/);
});

test("le mail rappel opératrice ne parle pas d’un RDV posé", () => {
  const copy = centerNotifyCopy({
    kind: "callback",
    centerName: "Dépil Tech Vichy",
    conversation: {
      firstName: "Sam",
      phone: "0699999999",
      treatment: "Épilation laser",
    },
    slot: { date: "2026-10-12", time: "15:00", label: "lun. 12/10 à 15h00" },
  });
  assert.equal(copy.subject, "Nouveau prospect qualifié — Rappel demandé");
  assert.match(copy.text, /rappel/);
  assert.match(copy.text, /Épilation laser/);
  assert.match(copy.text, /Aucun rendez-vous/);
});

test("le mail d’absence reprend le message et ne dit pas que le RDV est annulé", () => {
  const copy = centerNotifyCopy({
    kind: "absence",
    centerName: "JFG Clinic Gaillard",
    conversation: {
      firstName: "Camille",
      phone: "0611111111",
      treatment: "Soin minceur",
      bookedSlot: { date: "2026-11-07", time: "10:00", label: "sam. 07/11 à 10h00" },
      teamNotes: { absence: { text: "je suis vraiment désolé je suis malade", at: "2026-11-06T06:00:00.000Z" } },
    },
  });
  assert.match(copy.subject, /ne vient pas/);
  assert.match(copy.subject, /Camille/);
  assert.match(copy.text, /JFG Clinic Gaillard/);
  assert.match(copy.text, /0611111111/);
  assert.match(copy.text, /je suis vraiment désolé je suis malade/);
  assert.match(copy.text, /sam\. 07\/11 à 10h00/);
  assert.match(copy.text, /n’a pas annulé/);
  assert.doesNotMatch(copy.text, /à rappeler/);
});

test("l'annulation et le déplacement préviennent seulement le centre concerné", () => {
  const conversation = {
    firstName: "Léa",
    lastName: "Martin",
    phone: "0612345678",
    qualification: { need: "Soin visage" },
  };
  const cancelled = centerNotifyCopy({
    kind: "cancelled",
    centerName: "Centre A",
    conversation,
    slot: { date: "2026-12-18", time: "10:00", label: "ven. 18/12 à 10h00" },
    motive: "Je veux annuler mon rendez-vous",
  });
  assert.match(cancelled.subject, /RDV annulé/);
  assert.match(cancelled.subject, /Léa Martin/);
  assert.match(cancelled.text, /0612345678/);
  assert.match(cancelled.text, /Soin visage/);
  assert.match(cancelled.text, /ven\. 18\/12 à 10h00/);
  assert.equal(knownMotive("Je veux annuler mon rendez-vous"), "");
  assert.doesNotMatch(cancelled.text, /Motif/);
  assert.doesNotMatch(cancelled.text, /Nouveau créneau/);
  const moved = centerNotifyCopy({
    kind: "moved",
    centerName: "Centre A",
    conversation,
    previousSlot: { date: "2026-12-18", time: "10:00", label: "ven. 18/12 à 10h00" },
    slot: { date: "2026-12-19", time: "11:30", label: "sam. 19/12 à 11h30" },
    motive: "Je ne peux pas venir, je suis malade",
  });
  assert.match(moved.subject, /RDV déplacé/);
  assert.match(moved.text, /Motif : Je ne peux pas venir, je suis malade/);
  assert.match(moved.text, /Ancien créneau : ven\. 18\/12 à 10h00/);
  assert.match(moved.text, /Nouveau créneau : sam\. 19\/12 à 11h30/);
  assert.doesNotMatch(moved.text, /Centre B/);
  assert.deepEqual(
    centerNotifyEmails({ id: "centre-a", email: "accueil@centre-a.fr" }, {}),
    ["accueil@centre-a.fr"],
  );
  assert.deepEqual(
    centerNotifyEmails({ id: "centre-b", email: "accueil@centre-b.fr" }, {}),
    ["accueil@centre-b.fr"],
  );
  assert.equal(scheduleNotifyEnabled({ allowCancel: true }, "cancel"), true);
  assert.equal(scheduleNotifyEnabled({ allowReschedule: true }, "move"), true);
  assert.equal(scheduleNotifyEnabled({ allowCancel: true, notifyCancelEmail: false }, "cancel"), false);
  assert.equal(scheduleNotifyEnabled({ allowReschedule: true, notifyMoveEmail: false }, "move"), false);
  assert.equal(scheduleNotifyEnabled({ notifyMoveEmail: true }, "move"), true);
  assert.deepEqual(
    scheduleNotifyReady({ enabled: true, agendaUpdated: true, crmUpdated: false, already: false }),
    { send: false, reason: "not_saved" },
  );
  assert.deepEqual(
    scheduleNotifyReady({ enabled: true, agendaUpdated: false, crmUpdated: true, already: false }),
    { send: false, reason: "not_saved" },
  );
  assert.deepEqual(
    scheduleNotifyReady({ enabled: false, agendaUpdated: true, crmUpdated: true, already: false }),
    { send: false, reason: "disabled" },
  );
  assert.deepEqual(
    scheduleNotifyReady({ enabled: true, agendaUpdated: true, crmUpdated: true, already: true }),
    { send: false, reason: "already" },
  );
  assert.deepEqual(
    scheduleNotifyReady({ enabled: true, agendaUpdated: true, crmUpdated: true, already: false }),
    { send: true, reason: "ready" },
  );
});

test("une même action n’est notifiée qu’une fois", () => {
  assert.equal(
    notifyKey("booked", { date: "2026-10-10", time: "09:00" }),
    "booked:2026-10-10|09:00",
  );
});

test("l’expéditeur Brevo passe avant l’email du centre", () => {
  const previousSender = process.env.BREVO_EMAIL_SENDER;
  const previousFrom = process.env.BREVO_FROM_EMAIL;
  process.env.BREVO_EMAIL_SENDER = "noreply@bookeai.fr";
  delete process.env.BREVO_FROM_EMAIL;
  assert.equal(
    centerNotifySender(
      { email: "accueil@centre.fr" },
      { centerProfile: { supportEmail: "seya@centre.fr" } },
    ),
    "noreply@bookeai.fr",
  );
  delete process.env.BREVO_EMAIL_SENDER;
  assert.equal(
    centerNotifySender(
      { email: "accueil@centre.fr" },
      { centerProfile: { supportEmail: "seya@centre.fr" } },
    ),
    "seya@centre.fr",
  );
  if (previousSender) {
    process.env.BREVO_EMAIL_SENDER = previousSender;
  }
  if (previousFrom) {
    process.env.BREVO_FROM_EMAIL = previousFrom;
  }
});

test("info@bookeai.fr connecté en admin envoie à la place du centre", () => {
  assert.equal(
    centerNotifySender(
      {
        settings: {
          mailing: {
            mailbox: { email: "boite@centre.fr", verified: true },
          },
        },
      },
      {},
      { email: "info@bookeai.fr", verified: true, name: "Bookea" },
    ),
    "info@bookeai.fr",
  );
});

test("la boîte Mailing connectée sert d’expéditeur", () => {
  const previousSender = process.env.BREVO_EMAIL_SENDER;
  const previousFrom = process.env.BREVO_FROM_EMAIL;
  delete process.env.BREVO_EMAIL_SENDER;
  delete process.env.BREVO_FROM_EMAIL;
  assert.equal(
    centerNotifySender({
      settings: {
        mailing: {
          mailbox: {
            email: "boite@centre.fr",
            name: "Le centre",
            verified: true,
          },
        },
      },
    }),
    "boite@centre.fr",
  );
  if (previousSender) {
    process.env.BREVO_EMAIL_SENDER = previousSender;
  }
  if (previousFrom) {
    process.env.BREVO_FROM_EMAIL = previousFrom;
  }
});
