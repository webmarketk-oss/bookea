const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { OPTIONS, packSavings } = require("./catalog");
const {
  confirmationDueAt,
  confirmationStatsFromConversations,
  confirmationTemplateVars,
  confirmationVarsAtSend,
  decideConfirmation,
  dropConfirmationReminder,
  normalizeConfirmation,
  rescheduleConfirmationReminder,
  wantsConfirm,
  selectConfirmationDue,
  stampConfirmationDue,
} = require("./confirmation");
const { wallTimeToUtcIso } = require("../../../lib/center-timezone");
const { planCrmChange } = require("./crm-plan");
const { decideTurn } = require("./decide");
const { normalizeModules } = require("./modules");
const { policyFromCenter } = require("./policy");
const { scriptedComplete } = require("./scripted-model");

const NOW = new Date("2026-12-16T09:00:00.000Z");
const SERVICE = "11111111-1111-4111-8111-111111111111";
const CARE = "22222222-2222-4222-8222-222222222222";
const APPOINTMENT = {
  id: "rdv-manuel",
  at: "2026-12-18T09:00:00.000Z",
  date: "2026-12-18",
  time: "10:00",
  origin: "secretariat",
  status: "scheduled",
  serviceId: SERVICE,
};

function rules(extra = {}) {
  return {
    enabled: true,
    granted: true,
    delayPreset: "48h",
    template: "confirmation_rdv",
    allowedStart: "08:00",
    allowedEnd: "20:00",
    ...extra,
  };
}

function plan(extra = {}) {
  return decideConfirmation({
    confirmation: rules(extra.confirmation),
    granted: extra.granted !== false,
    appointment: extra.appointment === undefined ? APPOINTMENT : extra.appointment,
    now: extra.now || NOW,
    text: extra.text || "",
    history: extra.history || [],
    slots: extra.slots,
    slotHeld: extra.slotHeld,
    slotId: extra.slotId,
    notices: extra.notices,
    receipts: extra.receipts,
    sms: extra.sms,
    sentCount: extra.sentCount,
    step: extra.step,
    unanswered: extra.unanswered,
    duplicate: extra.duplicate,
    confirmationState: extra.confirmationState || "",
    automationServices: extra.automationServices === undefined
      ? { confirmation: [SERVICE] }
      : extra.automationServices,
  });
}

function hours() {
  return [1, 2, 3, 4, 5, 6]
    .map((weekday) => ({ weekday, startTime: "09:00", endTime: "19:00", closed: false }))
    .concat([{ weekday: 0, startTime: "09:00", endTime: "13:00", closed: true }]);
}

function center() {
  return {
    id: "center-confirm",
    name: "Centre Confirm",
    slug: "centre-confirm",
    settings: {
      agenda: { hours: hours() },
      public: { services: [{ name: "Soin visage", price: 49, duration: 45, visible: true }] },
      seya: {
        seyaMission: "book",
        relanceEnabled: true,
        relances: [{ afterDays: 1, message: "" }, { afterDays: 5, message: "" }, { afterDays: 14, message: "" }],
        modules: { manual: { confirmation: true } },
        confirmation: {
          enabled: true,
          delayPreset: "48h",
          template: "confirmation_rdv",
          allowReschedule: true,
          secondReminder: true,
          allowedStart: "08:00",
          allowedEnd: "20:00",
        },
        automationServices: { confirmation: [SERVICE] },
      },
    },
  };
}

test("la confirmation est coupée par défaut et n'ajoute aucun tarif", () => {
  const fresh = normalizeConfirmation({});
  assert.equal(fresh.enabled, false);
  assert.equal(fresh.delayPreset, "48h");
  assert.equal(fresh.delayHours, 48);
  assert.equal(fresh.secondReminder, false);
  assert.equal(fresh.allowReschedule, false);
  assert.equal(fresh.allowCancel, false);
  assert.equal(fresh.cancelIfUnanswered, false);
  assert.equal(fresh.notifyCancelEmail, false);
  assert.equal(fresh.notifyMoveEmail, false);
  assert.equal(normalizeConfirmation({ allowCancel: true }).notifyCancelEmail, true);
  assert.equal(normalizeConfirmation({ allowReschedule: true }).notifyMoveEmail, true);
  assert.equal(normalizeConfirmation({ allowCancel: true, notifyCancelEmail: false }).notifyCancelEmail, false);
  assert.equal(normalizeConfirmation({ allowReschedule: true, notifyMoveEmail: false }).notifyMoveEmail, false);
  assert.equal(normalizeConfirmation({ notifyCancelEmail: true }).notifyCancelEmail, true);
  assert.equal(normalizeConfirmation({ notifyMoveEmail: true }).notifyMoveEmail, true);
  assert.equal(normalizeConfirmation({ delayPreset: "72h" }).delayHours, 72);
  assert.equal(normalizeConfirmation({ delayPreset: "24h" }).delayHours, 24);
  assert.equal(normalizeConfirmation({ delayPreset: "custom", delayHours: 30 }).delayHours, 30);
  assert.equal(normalizeConfirmation({ allowedStart: "20:00", allowedEnd: "08:00" }).allowedStart, "08:00");
  assert.equal(OPTIONS.some((item) => item.id === "confirmation"), false);
  assert.equal(packSavings("performance").pack, 39.9);
  assert.equal(packSavings("performance").saved, 19.9);
  assert.equal(packSavings("business").pack, 89.9);
  assert.equal(packSavings("business").saved, 59.7);
  const paid = normalizeModules({ subscription: { status: "active", formula: "performance" } });
  const essential = normalizeModules({ subscription: { status: "active", formula: "essential" } });
  const label = normalizeModules({ formula: "business" });
  const gift = normalizeModules({ gifted: { confirmation: true } });
  assert.equal(paid.grants.confirmation, true);
  assert.equal(paid.origins.confirmation, "formula");
  assert.equal(essential.grants.confirmation, false);
  assert.equal(label.grants.confirmation, false);
  assert.equal(gift.grants.confirmation, true);
  assert.equal(gift.origins.confirmation, "gift");
});

test("la même prestation cochée est confirmée quelle que soit l'origine du rendez-vous", () => {
  for (const origin of ["ia", "secretariat", "planning", "crm", "reservation"]) {
    const planned = plan({ appointment: { ...APPOINTMENT, origin } });
    assert.equal(planned.reason, "demande", origin);
    assert.equal(planned.planned, true);
  }
});

test("un silence laisse le rendez-vous en place", () => {
  const quiet = plan({ unanswered: true });
  assert.equal(quiet.reason, "silence");
  assert.equal(quiet.cancelled, false);
  assert.equal(quiet.sent, false);
  assert.equal(quiet.wrote, false);
  assert.equal(quiet.appointment.status, "scheduled");
  const allowed = plan({ unanswered: true, confirmation: { cancelIfUnanswered: true } });
  assert.equal(allowed.reason, "annulation_autorisee");
  assert.equal(allowed.cancelled, true);
  assert.equal(allowed.wrote, false);
  assert.equal(allowed.recorded, false);
  assert.equal(allowed.sent, false);
});

test("l'annulation et le déplacement suivent l'autorisation du centre", () => {
  const refused = plan({ text: "Je veux annuler mon rendez-vous" });
  assert.equal(refused.reason, "annulation_refusee");
  assert.equal(refused.cancelled, false);
  const accepted = plan({ text: "Je veux annuler mon rendez-vous", confirmation: { allowCancel: true } });
  assert.equal(accepted.cancelled, true);
  assert.equal(accepted.wrote, false);
  assert.equal(accepted.recorded, false);
  const blocked = plan({ text: "Je veux déplacer mon rendez-vous jeudi après 18h", slots: [{ id: "a", date: "2026-12-17", time: "18:30", label: "jeudi 18:30" }] });
  assert.equal(blocked.reason, "deplacement_refuse");
  const empty = plan({ text: "Je veux déplacer mon rendez-vous", confirmation: { allowReschedule: true }, slots: [] });
  assert.equal(empty.reason, "aucun_creneau");
  const loose = plan({
    text: "Je veux déplacer mon rendez-vous",
    confirmation: { allowReschedule: true },
    slots: [{ id: "jeudi", date: "2026-12-17", time: "18:30", label: "jeudi 18:30" }],
    slotHeld: false,
  });
  assert.equal(loose.reason, "creneau_non_securise");
  assert.equal(loose.appointment.time, "10:00");
  assert.equal(loose.moved, false);
  const held = plan({
    text: "Je veux déplacer mon rendez-vous",
    confirmation: { allowReschedule: true },
    slots: [{ id: "jeudi", date: "2026-12-17", time: "18:30", label: "jeudi 18:30" }],
    slotHeld: true,
    slotId: "jeudi",
  });
  assert.equal(held.reason, "deplace");
  assert.equal(held.moved, true);
  assert.equal(held.recorded, false);
  assert.equal(held.wrote, false);
  assert.equal(held.appointment.date, "2026-12-17");
  assert.equal(held.appointment.time, "18:30");
  assert.equal(held.appointment.origin, "secretariat");
});

test("une présence confirmée met à jour le statut sans écrire", () => {
  const manual = plan({ text: "Je confirme ma présence" });
  assert.equal(manual.reason, "confirme");
  assert.equal(manual.confirmed, true);
  assert.equal(manual.crmStatus, "RDV confirmé");
  assert.equal(manual.agendaStatus, "confirmed");
  assert.equal(manual.appointment.origin, "secretariat");
  assert.equal(manual.sent, false);
  assert.equal(manual.wrote, false);
  assert.equal(manual.recorded, false);
  const fromTeam = plan({ text: "Oui je viens", appointment: { ...APPOINTMENT, origin: "equipe" } });
  assert.equal(fromTeam.confirmed, true);
  const crm = planCrmChange({
    lead: { status: "RDV pris" },
    evidence: { presenceConfirmed: true, appointmentDate: "2026-12-18", appointmentTime: "10:00" },
    now: NOW,
  });
  assert.equal(crm.status, "RDV confirmé");
  assert.equal(crm.wrote, false);
  assert.equal(crm.recorded, false);
  const sold = planCrmChange({
    lead: { status: "Vendu" },
    evidence: { presenceConfirmed: true, appointmentDate: "2026-12-18", appointmentTime: "10:00" },
    now: NOW,
  });
  assert.equal(sold.reason, "locked");
  assert.equal(sold.status, "Vendu");
});

test("Meta, l'arrêt et les doublons SMS ou WhatsApp bloquent l'envoi", () => {
  const missing = plan({ confirmation: { template: "" } });
  assert.equal(missing.reason, "template_requis");
  assert.equal(missing.planned, false);
  assert.equal(missing.sent, false);
  const ready = plan({ confirmation: { template: "confirmation_rdv" } });
  assert.equal(ready.reason, "demande");
  assert.equal(ready.planned, true);
  assert.equal(ready.channel, "template");
  assert.equal(ready.sent, false);
  assert.equal(ready.dedupeKey, "confirmation:rdv-manuel:first");
  const session = plan({
    confirmation: { template: "", delayPreset: "custom", delayHours: 2 },
    appointment: { ...APPOINTMENT, at: "2026-12-16T12:00:00.000Z" },
    history: [{ author: "lead", at: "2026-12-16T08:00:00.000Z", text: "bonjour" }],
  });
  assert.equal(session.channel, "session");
  assert.equal(session.template, "");
  const stopped = plan({ text: "Stop", history: [] });
  assert.equal(stopped.reason, "stop");
  assert.equal(stopped.sent, false);
  assert.equal(stopped.confirmed, false);
  const sms = plan({ sms: { reminder48hEnabled: true, confirmationEnabled: true } });
  assert.equal(sms.reason, "demande");
  const care = plan({
    appointment: { ...APPOINTMENT, serviceId: CARE, origin: "reservation" },
  });
  assert.equal(care.reason, "prestation_non_eligible");
  assert.equal(care.planned, false);
  assert.equal(care.sent, false);
  const named = plan({
    appointment: { ...APPOINTMENT, serviceId: "Bilan découverte", origin: "ia" },
    automationServices: { confirmation: [] },
  });
  assert.equal(named.reason, "prestation_non_eligible");
  const bookingSms = plan({
    sms: { confirmationEnabled: true, reminder48hEnabled: false },
    notices: [{ appointmentId: "rdv-manuel", channel: "sms", kind: "confirmation-rdv", step: "booking" }],
  });
  assert.equal(bookingSms.reason, "demande");
  const whatsapp = plan({ receipts: [{ dedupeKey: "confirmation:rdv-manuel:first" }] });
  assert.equal(whatsapp.reason, "doublon");
  const other = plan({ notices: [{ appointmentId: "autre", channel: "whatsapp", step: "first" }] });
  assert.equal(other.reason, "demande");
  const again = plan({ duplicate: true });
  assert.equal(again.reason, "doublon");
});

test("le second rappel part seulement sans confirmation", () => {
  const off = plan({ step: "second", sentCount: 1, confirmation: { secondReminder: false } });
  assert.equal(off.reason, "second_refus");
  assert.equal(off.planned, false);
  const pending = plan({ step: "second", sentCount: 1, confirmation: { secondReminder: true } });
  assert.equal(pending.reason, "demande");
  assert.equal(pending.step, "second");
  assert.equal(pending.sent, false);
  const done = plan({
    step: "second",
    sentCount: 1,
    confirmation: { secondReminder: true },
    appointment: { ...APPOINTMENT, status: "confirmed" },
  });
  assert.equal(done.reason, "deja_confirme");
  assert.equal(done.planned, false);
  const stopped = plan({
    step: "second",
    sentCount: 1,
    confirmation: { secondReminder: true },
    confirmationState: "confirmed",
  });
  assert.equal(stopped.reason, "deja_confirme");
  assert.equal(stopped.planned, false);
  assert.equal(wantsConfirm("Je confirme"), true);
  assert.equal(wantsConfirm("oui je viens"), true);
  assert.equal(wantsConfirm("je confirme que je veux un autre jour"), false);
  const smsSecond = plan({
    step: "second",
    sentCount: 1,
    confirmation: { secondReminder: true },
    notices: [{ appointmentId: "rdv-manuel", channel: "sms", kind: "reminder_24h", step: "second" }],
  });
  assert.equal(smsSecond.reason, "demande");
});

test("l'échéance reste dans les horaires et se choisit dans la file déjà chargée", () => {
  const due = confirmationDueAt("2026-12-18T09:00:00.000Z", { delayPreset: "48h", allowedStart: "14:00", allowedEnd: "19:00" }, "Europe/Paris");
  const hour = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", hourCycle: "h23" }).format(new Date(due));
  assert.equal(hour, "14");
  const row = { id: "1", appointmentAt: "2026-12-18T09:00:00.000Z" };
  const stamped = stampConfirmationDue(row, { delayPreset: "48h" }, "Europe/Paris");
  assert.equal(row.confirmationDueAt, undefined);
  assert.ok(stamped.confirmation_due_at);
  const now = new Date("2026-12-16T13:00:00.000Z");
  const picked = selectConfirmationDue([
    { id: "due", confirmation_due_at: "2026-12-16T12:00:00.000Z" },
    { id: "later", confirmationDueAt: "2026-12-17T12:00:00.000Z" },
    { id: "claimed", confirmation_due_at: "2026-12-16T12:00:00.000Z", claimed_until: "2026-12-16T14:00:00.000Z" },
  ], now);
  assert.deepEqual(picked.map((item) => item.id), ["due"]);
  const relance = fs.readFileSync(path.join(__dirname, "../relance.js"), "utf8");
  const queue = fs.readFileSync(path.join(__dirname, "../due-queue.js"), "utf8");
  assert.equal(relance.includes("decideConfirmation"), false);
  assert.equal(queue.includes("selectConfirmationDue"), false);
});

test("Analyse Seya compte les confirmations déjà notées", () => {
  const stats = confirmationStatsFromConversations([
    { confirmation: { sent: 2, state: "unconfirmed" } },
    { confirmation: { sent: 1, state: "confirmed" } },
    { confirmation: { sent: 1, confirmed: true, rescheduled: true } },
    { confirmation: { sent: 1, state: "stopped" } },
    {},
  ]);
  assert.deepEqual(stats, { requestsSent: 5, confirmed: 2, unconfirmed: 1, rescheduled: 1 });
});

test("le simulateur confirme un rendez-vous posé par l'équipe et sécurise un déplacement", async () => {
  const policy = policyFromCenter(center());
  assert.equal(policy.confirmation.enabled, true);
  assert.equal(policy.confirmation.granted, true);
  const presence = await decideTurn({
    policy,
    memory: { appointment: APPOINTMENT },
    text: "Je confirme ma présence",
    history: [],
    offer: "Soin visage",
    agenda: { appointments: [] },
    now: NOW,
    complete: scriptedComplete,
    simulator: true,
  });
  assert.equal(presence.ok, true);
  assert.equal(presence.confirmation.confirmed, true);
  assert.equal(presence.confirmation.sent, false);
  assert.equal(presence.confirmation.wrote, false);
  assert.equal(presence.confirmation.recorded, false);
  assert.equal(presence.confirmation.appointment.origin, "secretariat");
  assert.equal(presence.crm.status, "RDV confirmé");
  assert.equal(presence.crm.wrote, false);
  assert.equal(presence.crm.recorded, false);
  assert.equal(presence.hold?.recorded === true, false);
  const moved = await decideTurn({
    policy,
    memory: { appointment: APPOINTMENT },
    text: "Je veux déplacer mon rendez-vous jeudi après 18h",
    history: [],
    offer: "Soin visage",
    agenda: { appointments: [] },
    now: NOW,
    complete: scriptedComplete,
    simulator: true,
  });
  assert.equal(moved.ok, true);
  assert.equal(moved.confirmation.moved, true);
  assert.equal(moved.confirmation.recorded, false);
  assert.equal(moved.confirmation.sent, false);
  assert.equal(moved.confirmation.wrote, false);
  assert.equal(moved.hold.recorded, false);
  assert.notEqual(moved.confirmation.appointment.time, "10:00");
  assert.equal(moved.crm.wrote, false);
  assert.equal(/rendez-vous est (confirm|enregistr)|je confirme votre rendez-vous/i.test(moved.reply), false);
});

test("confirmation_rdv lit la date et l'heure dans l'agenda au moment de l'envoi", async () => {
  assert.equal(
    confirmationTemplateVars({ date: "2026-12-10", time: "15:00", label: "ancien créneau" }),
    null,
  );
  assert.equal(
    confirmationTemplateVars({
      id: "rdv-9",
      appointment_date: "2026-12-20",
      starts_at: "10:30:00",
      status: "cancelled",
    }),
    null,
  );
  const filters = [];
  const supabase = {
    from(table) {
      assert.equal(table, "appointments");
      const chain = {
        select() {
          return chain;
        },
        eq(column, value) {
          filters.push([column, value]);
          return chain;
        },
        maybeSingle: async () => ({
          data: {
            id: "rdv-9",
            appointment_date: "2026-12-20",
            starts_at: "10:30:00",
            status: "scheduled",
          },
          error: null,
        }),
      };
      return chain;
    },
  };
  const sent = await confirmationVarsAtSend({
    supabase,
    centerId: "center-1",
    appointmentId: "rdv-9",
    date: "10 décembre",
    time: "15h",
    bookedSlot: { date: "2026-12-10", time: "15:00" },
    messages: [{ author: "seya", text: "Je vous propose le 10 décembre à 15h." }],
  });
  assert.deepEqual(filters, [
    ["id", "rdv-9"],
    ["center_id", "center-1"],
  ]);
  assert.deepEqual(sent.vars, {
    date: "20 décembre 2026",
    time: "10h30",
    appointmentId: "rdv-9",
  });
  const source = fs.readFileSync(path.join(__dirname, "confirmation.js"), "utf8");
  const body = source.slice(
    source.indexOf("function confirmationTemplateVars"),
    source.indexOf("function usesConfirmationAgenda"),
  );
  assert.equal(body.includes("bookedSlot"), false);
  assert.equal(body.includes("messages"), false);
  const whatsapp = fs.readFileSync(path.join(__dirname, "../whatsapp.js"), "utf8");
  assert.match(whatsapp, /confirmationVarsAtSend\(extras\)/);
  const relance = fs.readFileSync(path.join(__dirname, "../relance.js"), "utf8");
  const queue = fs.readFileSync(path.join(__dirname, "../due-queue.js"), "utf8");
  assert.equal(relance.includes("confirmationVarsAtSend"), false);
  assert.equal(queue.includes("confirmationVarsAtSend"), false);
});

test("un déplacement remplace le rappel et une annulation le retire", () => {
  const previous = {
    confirmationDueAt: "2026-12-16T08:00:00.000Z",
    confirmationReminder: { appointmentId: "rdv-1", dueAt: "2026-12-16T08:00:00.000Z" },
    bookedSlot: { date: "2026-12-18", time: "10:00" },
    messages: [{ author: "lead", text: "On avait dit le 18 décembre à 10h." }],
    confirmationNotices: [{ appointmentId: "rdv-1", step: "first" }, { appointmentId: "rdv-2", step: "first" }],
    v2Memory: {
      confirmation: { sent: 1, state: "confirmed", confirmed: true },
      confirmationNotices: [{ appointmentId: "rdv-1", step: "first" }],
    },
  };
  const rules = { delayPreset: "48h", allowedStart: "09:00", allowedEnd: "19:00", secondReminder: true };
  const start = wallTimeToUtcIso("2026-12-22T11:00:00", "Europe/Paris");
  const expected = confirmationDueAt(start, rules, "Europe/Paris");
  const shifted = rescheduleConfirmationReminder(
    previous,
    { id: "rdv-1", appointment_date: "2026-12-22", starts_at: "11:00:00", status: "scheduled" },
    rules,
    "Europe/Paris",
  );
  assert.equal(previous.confirmationDueAt, "2026-12-16T08:00:00.000Z");
  assert.equal(shifted.confirmationDueAt, expected);
  assert.notEqual(shifted.confirmationDueAt, previous.confirmationDueAt);
  assert.deepEqual(shifted.confirmationReminder, { appointmentId: "rdv-1", dueAt: expected });
  assert.deepEqual(shifted.confirmationNotices, [{ appointmentId: "rdv-2", step: "first" }]);
  assert.equal(shifted.v2Memory.confirmation.state, "");
  assert.equal(shifted.v2Memory.confirmation.confirmed, false);
  assert.equal(shifted.v2Memory.confirmation.sent, 0);
  assert.equal(shifted.v2Memory.confirmationNotices, undefined);
  const cleared = dropConfirmationReminder(shifted, "rdv-1");
  assert.equal(cleared.confirmationDueAt, undefined);
  assert.equal(cleared.confirmationReminder, undefined);
  const other = dropConfirmationReminder(
    {
      confirmationDueAt: "2026-12-16T08:00:00.000Z",
      confirmationReminder: { appointmentId: "rdv-2", dueAt: "2026-12-16T08:00:00.000Z" },
    },
    "rdv-1",
  );
  assert.equal(other.confirmationDueAt, "2026-12-16T08:00:00.000Z");
  const whatsapp = fs.readFileSync(path.join(__dirname, "../whatsapp.js"), "utf8");
  assert.match(whatsapp, /rescheduleConfirmationReminder\(/);
  assert.match(whatsapp, /dropConfirmationReminder\(/);
});
