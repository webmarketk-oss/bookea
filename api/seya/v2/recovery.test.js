const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const { decideRecovery, normalizeRecovery, selectRecoveryDue } = require("./recovery");

const SERVICE = "11111111-1111-4111-8111-111111111111";
const ALLOWED = {
  recoveryCancel: [SERVICE],
  recoveryNoShow: [SERVICE],
};

function decide(input) {
  return decideRecovery({
    serviceId: SERVICE,
    automationServices: ALLOWED,
    ...input,
  });
}

const rules = normalizeRecovery({
  cancelEnabled: true,
  noShowEnabled: true,
  maxCount: 2,
  followups: [{ afterDays: 1, message: "On reprend quand vous voulez." }],
  cancelTemplate: "seya_reprise_annulation",
  noShowTemplate: "seya_reprise_absence",
  advantagesAllowed: true,
  maxDiscountPercent: 10,
  depositRequired: true,
  depositCondition: "Acompte de 30 € pour reposer le rendez-vous.",
});

test("une annulation pour un imprévu propose un créneau réel et une échéance, sans remise", () => {
  const plan = decide({
    recovery: rules,
    text: "J'ai eu un imprévu, je dois annuler.",
    history: [{ author: "lead", text: "Bonjour", at: "2026-12-16T09:00:00.000Z" }],
    kind: "cancel",
    sentCount: 0,
    slots: [{ label: "jeu. 17/12 à 18h30", date: "2026-12-17", time: "18:30" }],
    now: new Date("2026-12-16T10:00:00.000Z"),
  });
  assert.equal(plan.reason, "emploi_du_temps");
  assert.equal(plan.sent, false);
  assert.equal(plan.slots.length, 1);
  assert.equal(plan.advantage, null);
  assert.equal(plan.depositRequired, true);
  assert.match(plan.replyHint, /18h30/);
  assert.match(plan.replyHint, /30 €/);
  assert.equal(plan.channel, "session");
  assert.ok(plan.dueAt);
  assert.equal(plan.dedupeKey, "recovery:cancel:1");
});

test("un No show hors fenêtre exige le modèle du centre, et un rendez-vous repris arrête la relance", () => {
  const closed = decide({
    recovery: rules,
    text: "Je n'ai pas pu venir.",
    history: [{ author: "lead", text: "Oui", at: "2026-12-10T09:00:00.000Z" }],
    kind: "no_show",
    now: new Date("2026-12-16T10:00:00.000Z"),
    slots: [],
  });
  assert.equal(closed.channel, "template");
  assert.equal(closed.template, "seya_reprise_absence");
  const booked = decide({
    recovery: rules,
    text: "Je reprends jeudi.",
    kind: "no_show",
    newAppointmentRecorded: true,
    now: new Date("2026-12-16T10:00:00.000Z"),
  });
  assert.equal(booked.reason, "rdv_pris");
  assert.equal(booked.dueAt, null);
});

test("un refus, un plafond, un doublon ou un centre éteint n'envoient rien", () => {
  assert.equal(decide({ recovery: rules, text: "Non merci, laissez tomber.", kind: "cancel" }).reason, "stop");
  assert.equal(decide({ recovery: rules, text: "On verra.", kind: "cancel", sentCount: 2 }).reason, "plafond");
  assert.equal(decide({ recovery: rules, text: "On verra.", kind: "cancel", duplicate: true }).reason, "doublon");
  assert.equal(decide({ recovery: { cancelEnabled: false }, text: "J'annule.", kind: "cancel" }).reason, "disabled");
  const withoutTemplate = decide({
    recovery: { ...rules, noShowTemplate: "" },
    text: "Absente.",
    kind: "no_show",
    history: [],
    now: new Date("2026-12-16T10:00:00.000Z"),
  });
  assert.equal(withoutTemplate.reason, "template_requis");
  assert.equal(withoutTemplate.dueAt, null);
});

test("une objection de prix reste sous le plafond, et la file ignore une ligne déjà prise", () => {
  const plan = decide({
    recovery: rules,
    text: "J'annule, c'est trop cher.",
    kind: "cancel",
    history: [{ author: "lead", at: "2026-12-16T09:00:00.000Z", text: "J'annule" }],
    now: new Date("2026-12-16T10:00:00.000Z"),
    slots: [],
  });
  assert.equal(plan.reason, "prix");
  assert.equal(plan.advantage.percent, 5);
  const now = new Date("2026-12-16T10:00:00.000Z");
  const due = selectRecoveryDue([
    { center_id: "a", recovery_due_at: "2026-12-16T09:00:00.000Z" },
    { center_id: "a", recovery_due_at: "2026-12-16T09:00:00.000Z", claimed_until: "2026-12-16T10:05:00.000Z" },
    { center_id: "b", recovery_due_at: "2026-12-16T09:00:00.000Z" },
  ], now, ["a"]);
  assert.equal(due.length, 1);
  const relance = fs.readFileSync(require.resolve("../relance.js"), "utf8");
  const queue = fs.readFileSync(require.resolve("../due-queue.js"), "utf8");
  assert.equal(relance.includes("recovery_due_at"), false);
  assert.equal(queue.includes("recovery_due_at"), false);
  const recoverySource = fs.readFileSync(require.resolve("./recovery.js"), "utf8");
  assert.equal(recoverySource.includes("due-schedule"), false);
});

test("une séance non cochée, ou seulement reconnue par son nom, ne déclenche aucune relance", () => {
  const care = decide({
    recovery: rules,
    text: "J'annule.",
    kind: "cancel",
    serviceId: "22222222-2222-4222-8222-222222222222",
  });
  assert.equal(care.reason, "prestation_non_eligible");
  assert.equal(care.dueAt, null);
  const named = decide({
    recovery: rules,
    text: "Je n'ai pas pu venir.",
    kind: "no_show",
    serviceId: "bilan découverte",
    automationServices: { recoveryNoShow: ["bilan découverte"] },
  });
  assert.equal(named.reason, "prestation_non_eligible");
  assert.equal(named.sent, false);
});
