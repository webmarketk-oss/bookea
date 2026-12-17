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
    recovery: {
      ...rules,
      noShowTemplate: "",
      noShowFollowups: rules.noShowFollowups.map((line) => ({ ...line, template: "" })),
    },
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

test("annulations et no show ont deux relances par défaut, et chacune garde ses réglages", () => {
  const fresh = normalizeRecovery({});
  assert.equal(fresh.cancelFollowups.length, 2);
  assert.equal(fresh.noShowFollowups.length, 2);
  assert.equal(fresh.cancelFollowups[2], undefined);
  assert.deepEqual(fresh.cancelFollowups.map((item) => item.afterDays), [1, 3]);
  const legacy = normalizeRecovery({
    maxCount: 2,
    instructions: "Consigne commune.",
    followups: [
      { afterDays: 1, message: "Première." },
      { afterDays: 3, message: "Deuxième." },
      { afterDays: 7, message: "" },
    ],
  });
  assert.equal(legacy.cancelFollowups.length, 2);
  assert.equal(legacy.noShowFollowups.length, 2);
  assert.equal(legacy.cancelInstructions, "Consigne commune.");
  const kept = normalizeRecovery({
    maxCount: 3,
    followups: [
      { afterDays: 1, message: "A" },
      { afterDays: 3, message: "B" },
      { afterDays: 9, message: "C" },
    ],
    cancelTemplate: "tpl_conserve",
  });
  assert.equal(kept.cancelFollowups.length, 2);
  assert.equal(kept.cancelFollowups[0].message, "A");
  assert.equal(kept.cancelFollowups[1].message, "B");
  assert.equal(kept.cancelFollowups[0].template, "tpl_conserve");
  assert.equal(kept.noShowFollowups[0].template, "tpl_conserve");
  const split = normalizeRecovery({
    cancelEnabled: true,
    noShowEnabled: true,
    cancelFollowups: [
      { afterDays: 1, message: "Annulation.", template: "tpl_annulation_1" },
      { afterDays: 4, message: "Suite annulation.", template: "tpl_annulation_2" },
    ],
    noShowFollowups: [
      { afterDays: 2, message: "Absence.", template: "tpl_absence_1" },
      { afterDays: 6, message: "Suite absence.", template: "tpl_absence_2" },
    ],
    cancelInstructions: "Rester douce.",
    noShowInstructions: "Proposer un bilan.",
  });
  const now = new Date("2026-12-16T10:00:00.000Z");
  const cancel = decide({
    recovery: split,
    text: "J'ai eu un imprévu, je dois annuler.",
    history: [{ author: "lead", text: "Bonjour", at: "2026-12-16T09:00:00.000Z" }],
    kind: "cancel",
    now,
  });
  const absent = decide({
    recovery: split,
    text: "Je n'ai pas pu venir.",
    history: [{ author: "lead", text: "Oui", at: "2026-12-10T09:00:00.000Z" }],
    kind: "no_show",
    now,
  });
  assert.match(cancel.replyHint, /Annulation/);
  assert.match(cancel.replyHint, /Rester douce/);
  const cancelOutside = decide({
    recovery: split,
    text: "J'annule.",
    history: [{ author: "lead", text: "Bonjour", at: "2026-12-10T09:00:00.000Z" }],
    kind: "cancel",
    now,
  });
  assert.equal(cancelOutside.template, "tpl_annulation_1");
  assert.equal(absent.template, "tpl_absence_1");
  assert.match(absent.replyHint, /Absence/);
  assert.match(absent.replyHint, /Proposer un bilan/);
  assert.notEqual(cancel.dueAt, absent.dueAt);
  const secondCancel = decide({ recovery: split, text: "On verra.", kind: "cancel", sentCount: 1, now });
  const secondAbsent = decide({ recovery: split, text: "Toujours absente.", kind: "no_show", sentCount: 1, now });
  assert.equal(secondCancel.template, "tpl_annulation_2");
  assert.equal(secondAbsent.template, "tpl_absence_2");
  assert.equal(decide({ recovery: split, text: "On verra.", kind: "cancel", sentCount: 2 }).reason, "plafond");
  assert.equal(decide({
    recovery: { ...split, noShowEnabled: false },
    text: "On verra.",
    kind: "no_show",
    sentCount: 0,
  }).reason, "disabled");
  assert.notEqual(decide({ recovery: split, text: "On verra.", kind: "cancel", sentCount: 0, now }).reason, "disabled");
});

test("un refus déjà exprimé ou un rendez-vous repris arrête les relances suivantes", () => {
  const refused = decide({
    recovery: rules,
    text: "Bonjour",
    history: [{ author: "lead", text: "Non merci, laissez tomber.", at: "2026-12-16T09:00:00.000Z" }],
    kind: "cancel",
    now: new Date("2026-12-16T10:00:00.000Z"),
  });
  assert.equal(refused.reason, "stop");
  assert.equal(refused.dueAt, null);
  const remembered = decide({
    recovery: rules,
    text: "Vous pouvez me rappeler ?",
    kind: "no_show",
    refused: true,
    now: new Date("2026-12-16T10:00:00.000Z"),
  });
  assert.equal(remembered.reason, "stop");
  const quoted = decide({
    recovery: rules,
    text: "Je veux un autre horaire.",
    history: [{ author: "seya", text: "Vous pouvez répondre non merci.", at: "2026-12-16T09:00:00.000Z" }],
    kind: "cancel",
    now: new Date("2026-12-16T10:00:00.000Z"),
  });
  assert.notEqual(quoted.reason, "stop");
  const whatsapp = fs.readFileSync(require.resolve("../whatsapp.js"), "utf8");
  const tools = fs.readFileSync(require.resolve("./tools.js"), "utf8");
  assert.match(whatsapp, /recoveryOpen === true/);
  assert.match(tools, /recoveryRefused: true/);
});
