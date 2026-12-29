const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const { scheduleColumns } = require("../due-schedule");
const {
  applyAutomationEvent,
  planCenterAutomation,
  prepareAutomationSend,
  statusKind,
} = require("./automation-event");

const SERVICE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-17T10:00:00.000Z");
const FRESH = "2026-12-17T09:50:00.000Z";
const OLD = "2026-12-01T09:00:00.000Z";

function centerSeya(overrides = {}) {
  return {
    modules: { gifted: { confirmation: true, recovery_cancel: true, recovery_noshow: true } },
    confirmation: { enabled: true, template: "confirmation_rdv", delayPreset: "24h", secondReminder: true },
    recovery: {
      cancelEnabled: true,
      noShowEnabled: true,
      cancelTemplate: "reprise_annulation",
      noShowTemplate: "reprise_absence",
      cancelFollowups: [
        { afterDays: 1, message: "On reprend ?" },
        { afterDays: 3, message: "Toujours partante ?" },
      ],
      noShowFollowups: [
        { afterDays: 1, message: "On vous a manquée." },
        { afterDays: 3, message: "Un autre créneau ?" },
      ],
    },
    automationServices: {
      confirmation: [SERVICE],
      recoveryCancel: [SERVICE],
      recoveryNoShow: [SERVICE],
    },
    ...overrides,
  };
}

function visit(id, status, slot = "2026-12-25T10:00", serviceId = SERVICE) {
  const [date, time] = slot.split("T");
  return {
    id,
    lead_id: "lead-1",
    service_id: serviceId,
    appointment_date: date,
    starts_at: `${time}:00`,
    status,
    updated_at: FRESH,
  };
}

function plan(event, candidates = [], conversation = {}, seya = centerSeya()) {
  return planCenterAutomation({
    now: NOW,
    seya,
    event: {
      updatedAt: FRESH,
      leadId: "lead-1",
      leadStatus: "RDV pris",
      timeZone: "Europe/Paris",
      ...event,
    },
    candidates,
    conversation,
  });
}

test("une fiche ancienne ne déclenche aucune séquence", () => {
  const result = plan(
    { updatedAt: OLD, kind: "cancel", appointmentId: "rdv-1" },
    [visit("rdv-1", "cancelled")],
  );
  assert.equal(result.reason, "ancien");
  assert.equal(result.appointmentPatch, null);
  assert.equal(result.confirmationJobs, null);
  assert.equal(result.recoveryJobs, null);
});

test("plusieurs rendez-vous sans identifiant ne sont pas modifiés", () => {
  const result = plan({ kind: "cancel", leadStatus: "Annulation" }, [
    visit("rdv-1", "scheduled", "2026-12-25T10:00"),
    visit("rdv-2", "scheduled", "2026-12-26T11:00"),
  ]);
  assert.equal(result.reason, "ambigu");
  assert.equal(result.appointmentPatch, null);
  assert.equal(result.recoveryJobs, null);
});

test("un seul rendez-vous est synchronisé, l'autre reste intact", () => {
  const result = plan({ kind: "cancel", leadStatus: "Annulation" }, [
    visit("rdv-1", "cancelled", "2026-12-20T09:00"),
    visit("rdv-2", "scheduled", "2026-12-26T11:00"),
  ]);
  assert.equal(result.reason, "reprise");
  assert.equal(result.appointmentPatch, null);
  assert.equal(result.recoveryJobs.length, 1);
  assert.equal(result.recoveryJobs[0].appointmentId, "rdv-1");
  assert.equal(result.recoveryJobs.some((item) => item.appointmentId === "rdv-2"), false);
});

test("secrétaire, réservation en ligne et création manuelle passent par la même échéance", () => {
  const online = plan({ kind: statusKind("confirmed"), appointmentId: "rdv-online" }, [
    visit("rdv-online", "confirmed"),
  ]);
  const manual = plan({ kind: statusKind("scheduled"), appointmentId: "rdv-manuel" }, [
    visit("rdv-manuel", "scheduled", "2026-12-25T11:00"),
  ]);
  assert.equal(online.reason, "confirmation");
  assert.equal(manual.reason, "confirmation");
  assert.equal(online.confirmationJobs[0].appointmentId, "rdv-online");
  assert.equal(manual.confirmationJobs[0].appointmentId, "rdv-manuel");
  assert.ok(online.confirmationJobs[0].dueAt);
  assert.equal(online.appointmentPatch, null);
});

test("le même créneau déjà daté ne crée pas une deuxième séquence", () => {
  const first = plan({ kind: "booked", appointmentId: "rdv-1" }, [visit("rdv-1", "scheduled")]);
  const second = plan({ kind: "booked", appointmentId: "rdv-1" }, [visit("rdv-1", "scheduled")], {
    confirmationJobs: first.confirmationJobs,
  });
  assert.equal(second.reason, "deja");
  assert.equal(second.confirmationJobs.length, 1);
});

test("un déplacement recalcule le rappel de ce rendez-vous seulement", () => {
  const kept = {
    key: "confirmation:rdv-2",
    appointmentId: "rdv-2",
    leadId: "lead-1",
    dueAt: "2026-12-20T08:00:00.000Z",
    slot: "2026-12-26|11:00",
    step: 0,
  };
  const result = plan({ kind: "booked", appointmentId: "rdv-1" }, [visit("rdv-1", "scheduled", "2026-12-28T15:00")], {
    confirmationJobs: [{ ...kept, appointmentId: "rdv-1", key: "confirmation:rdv-1", slot: "2026-12-25|10:00" }, kept],
  });
  assert.equal(result.reason, "confirmation");
  assert.equal(result.confirmationJobs.length, 2);
  assert.equal(result.confirmationJobs.find((item) => item.appointmentId === "rdv-1").slot, "2026-12-28|15:00");
  assert.equal(result.confirmationJobs.find((item) => item.appointmentId === "rdv-2").slot, "2026-12-26|11:00");
});

test("la carte Annulation puis le planning annulé ne lancent qu'une séquence", () => {
  const fromCrm = plan({ kind: "cancel", leadStatus: "Annulation", serviceId: SERVICE }, []);
  assert.equal(fromCrm.reason, "reprise");
  assert.equal(fromCrm.appointmentPatch, null);
  assert.equal(fromCrm.recoveryJobs[0].key, "recovery:cancel:lead:lead-1");
  const fromAgenda = plan(
    { kind: "cancel", appointmentId: "rdv-1", leadStatus: "Annulation" },
    [visit("rdv-1", "scheduled")],
    { recoveryJobs: fromCrm.recoveryJobs },
  );
  assert.equal(fromAgenda.reason, "deja");
  assert.equal(fromAgenda.recoveryJobs.length, 1);
  assert.equal(fromAgenda.recoveryJobs[0].appointmentId, "rdv-1");
  assert.deepEqual(fromAgenda.appointmentPatch, { id: "rdv-1", status: "cancelled" });
});

test("J+1 et J+3 envoient chacun le modèle choisi, et une fiche ancienne ne démarre rien", () => {
  const seya = centerSeya({
    confirmation: { enabled: true, template: "confirmation_rdv", delayPreset: "48h", secondReminder: true },
    recovery: {
      cancelEnabled: true,
      noShowEnabled: true,
      cancelFollowups: [
        { afterDays: 1, message: "Reprise annulation", template: "annulation_seya" },
        { afterDays: 3, message: "Reprise annulation suivante", template: "annulation_seya_j3" },
      ],
      noShowFollowups: [
        { afterDays: 1, message: "Reprise absence", template: "noshow_seya" },
        { afterDays: 3, message: "Reprise absence suivante", template: "noshow_seya_j3" },
      ],
    },
  });
  const ancient = planCenterAutomation({
    now: NOW,
    seya,
    event: {
      updatedAt: OLD,
      kind: "cancel",
      appointmentId: "rdv-old",
      leadId: "lead-1",
      leadStatus: "Annulation",
      timeZone: "Europe/Paris",
    },
    candidates: [visit("rdv-old", "cancelled")],
    conversation: {},
  });
  assert.equal(ancient.reason, "ancien");
  assert.equal(ancient.recoveryJobs, null);

  const cancel = plan(
    { kind: "cancel", appointmentId: "rdv-1", leadStatus: "Annulation" },
    [visit("rdv-1", "cancelled")],
    {},
    seya,
  );
  const cancelFirst = prepareAutomationSend({
    now: new Date("2026-12-20T10:00:00.000Z"),
    seya,
    conversation: { recoveryJobs: cancel.recoveryJobs },
    appointment: visit("rdv-1", "cancelled"),
  });
  assert.equal(cancelFirst.send, true);
  assert.equal(cancelFirst.template, "annulation_seya");
  const cancelSecond = prepareAutomationSend({
    now: new Date("2026-12-24T10:00:00.000Z"),
    seya,
    conversation: { recoveryJobs: cancelFirst.recoveryJobs },
    appointment: visit("rdv-1", "cancelled"),
  });
  assert.equal(cancelSecond.send, true);
  assert.equal(cancelSecond.template, "annulation_seya_j3");
  assert.equal(cancelSecond.recoveryJobs.length, 0);

  const absent = plan(
    { kind: "no_show", appointmentId: "rdv-2", leadStatus: "No show" },
    [visit("rdv-2", "no_show")],
    {},
    seya,
  );
  const absentFirst = prepareAutomationSend({
    now: new Date("2026-12-20T10:00:00.000Z"),
    seya,
    conversation: { recoveryJobs: absent.recoveryJobs },
    appointment: visit("rdv-2", "no_show"),
  });
  assert.equal(absentFirst.template, "noshow_seya");
  const absentSecond = prepareAutomationSend({
    now: new Date("2026-12-24T10:00:00.000Z"),
    seya,
    conversation: { recoveryJobs: absentFirst.recoveryJobs },
    appointment: visit("rdv-2", "no_show"),
  });
  assert.equal(absentSecond.template, "noshow_seya_j3");

  const confirmation = prepareAutomationSend({
    now: NOW,
    seya,
    conversation: {
      confirmationJobs: [{
        key: "confirmation:rdv-1",
        appointmentId: "rdv-1",
        dueAt: "2026-12-17T08:00:00.000Z",
        slot: "2026-12-25|10:00",
        step: 0,
      }],
    },
    appointment: visit("rdv-1", "scheduled"),
  });
  assert.equal(confirmation.send, true);
  assert.equal(confirmation.template, "confirmation_rdv");
  assert.equal(confirmation.confirmationJobs[0].step, 1);
  const confirmationAgain = prepareAutomationSend({
    now: new Date("2026-12-24T10:00:00.000Z"),
    seya,
    conversation: { confirmationJobs: confirmation.confirmationJobs },
    appointment: visit("rdv-1", "scheduled"),
  });
  assert.equal(confirmationAgain.template, "confirmation_rdv");
});

test("une carte No show suit la séquence et le modèle du centre", () => {
  const result = plan({ kind: "no_show", leadStatus: "No show", appointmentId: "rdv-1" }, [
    visit("rdv-1", "no_show"),
  ]);
  assert.equal(result.reason, "reprise");
  assert.equal(result.recoveryJobs[0].kind, "no_show");
  assert.equal(result.leadStatus, "");
  const send = prepareAutomationSend({
    now: new Date("2026-12-20T10:00:00.000Z"),
    seya: centerSeya(),
    conversation: { recoveryJobs: result.recoveryJobs },
    appointment: visit("rdv-1", "no_show"),
  });
  assert.equal(send.send, true);
  assert.equal(send.template, "reprise_absence");
  assert.equal(send.purpose, "recovery");
  assert.equal(send.recoveryJobs[0].step, 1);
});

test("un prospect Vendu n'est pas réécrit", () => {
  const result = plan({ kind: "cancel", leadStatus: "Vendu", appointmentId: "rdv-1" }, [
    visit("rdv-1", "scheduled"),
  ]);
  assert.equal(result.leadStatus, "");
  assert.deepEqual(result.appointmentPatch, { id: "rdv-1", status: "cancelled" });
});

test("une prestation non cochée, ou sans identifiant, n'écrit rien", () => {
  const named = plan({ kind: "cancel", appointmentId: "rdv-1", serviceId: "bilan découverte" }, [
    visit("rdv-1", "cancelled", "2026-12-25T10:00", ""),
  ]);
  const other = plan({ kind: "no_show", appointmentId: "rdv-1" }, [
    visit("rdv-1", "no_show", "2026-12-25T10:00", OTHER),
  ]);
  const closed = plan({ kind: "booked", appointmentId: "rdv-1" }, [visit("rdv-1", "scheduled")], {}, centerSeya({
    modules: { gifted: {} },
  }));
  assert.equal(named.reason, "prestation_non_eligible");
  assert.equal(other.reason, "prestation_non_eligible");
  assert.equal(closed.reason, "ferme");
  assert.equal(named.appointmentPatch, null);
  assert.equal(other.appointmentPatch, null);
  assert.equal(named.recoveryJobs, null);
});

test("un nouveau rendez-vous arrête la reprise de cette cliente et garde l'autre confirmation", () => {
  const result = plan({ kind: "booked", appointmentId: "rdv-new", leadId: "lead-1" }, [
    visit("rdv-new", "scheduled", "2026-12-29T10:00"),
  ], {
    recoveryJobs: [
      { key: "recovery:cancel:rdv-old", kind: "cancel", appointmentId: "rdv-old", leadId: "lead-1", dueAt: FRESH, step: 0 },
      { key: "recovery:cancel:other", kind: "cancel", appointmentId: "rdv-9", leadId: "lead-9", dueAt: FRESH, step: 0 },
    ],
    confirmationJobs: [{
      key: "confirmation:rdv-2",
      appointmentId: "rdv-2",
      leadId: "lead-1",
      dueAt: "2026-12-20T08:00:00.000Z",
      slot: "2026-12-26|11:00",
      step: 0,
    }],
  });
  assert.equal(result.reason, "confirmation");
  assert.equal(result.appointmentPatch, null);
  assert.equal(result.recoveryJobs.length, 1);
  assert.equal(result.recoveryJobs[0].leadId, "lead-9");
  assert.equal(result.confirmationJobs.some((item) => item.appointmentId === "rdv-2"), true);
  assert.equal(result.confirmationJobs.some((item) => item.appointmentId === "rdv-new"), true);
});

test("confirmer la présence retire seulement le rappel de ce rendez-vous", () => {
  const result = plan({ kind: "presence", appointmentId: "rdv-1" }, [visit("rdv-1", "confirmed")], {
    confirmationJobs: [
      { key: "confirmation:rdv-1", appointmentId: "rdv-1", dueAt: FRESH, slot: "2026-12-25|10:00", step: 0 },
      { key: "confirmation:rdv-2", appointmentId: "rdv-2", dueAt: FRESH, slot: "2026-12-26|11:00", step: 0 },
    ],
    recoveryJobs: [{ key: "recovery:cancel:rdv-3", kind: "cancel", appointmentId: "rdv-3", leadId: "lead-1", dueAt: FRESH, step: 0 }],
  });
  assert.equal(result.reason, "presence");
  assert.equal(result.confirmationJobs.some((item) => item.appointmentId === "rdv-1"), false);
  assert.equal(result.confirmationJobs.some((item) => item.appointmentId === "rdv-2"), true);
  assert.equal(result.recoveryJobs.length, 1);
  assert.equal(result.appointmentPatch, null);
});

test("une carte RDV confirmé arrête le rappel lorsqu'un seul rendez-vous correspond", () => {
  assert.equal(statusKind("RDV confirmé"), "presence");
  assert.equal(statusKind("confirmed"), "booked");
  const result = plan({ kind: statusKind("RDV confirmé"), leadStatus: "RDV confirmé" }, [
    visit("rdv-1", "scheduled"),
  ], {
    confirmationJobs: [{ key: "confirmation:rdv-1", appointmentId: "rdv-1", dueAt: FRESH, slot: "2026-12-25|10:00", step: 0 }],
  });
  assert.equal(result.reason, "presence");
  assert.equal(result.confirmationJobs.length, 0);
  assert.equal(result.appointmentPatch, null);
});

test("l'envoi lit le modèle du centre et s'arrête si le rendez-vous, le refus ou le modèle manque", () => {
  const seya = centerSeya();
  const job = {
    key: "confirmation:rdv-1",
    appointmentId: "rdv-1",
    dueAt: "2026-12-17T08:00:00.000Z",
    slot: "2026-12-25|10:00",
    step: 0,
  };
  const missingTemplate = prepareAutomationSend({
    now: NOW,
    seya: centerSeya({ confirmation: { enabled: true, template: "", secondReminder: false } }),
    conversation: { confirmationJobs: [job] },
    appointment: visit("rdv-1", "scheduled"),
  });
  assert.equal(missingTemplate.send, false);
  assert.equal(missingTemplate.reason, "template_requis");
  assert.equal(missingTemplate.confirmationJobs.length, 0);
  const cancelled = prepareAutomationSend({
    now: NOW,
    seya,
    conversation: { confirmationJobs: [job] },
    appointment: visit("rdv-1", "cancelled"),
  });
  assert.equal(cancelled.reason, "caduc");
  const refused = prepareAutomationSend({
    now: new Date("2026-12-20T10:00:00.000Z"),
    seya,
    conversation: {
      recoveryRefused: true,
      recoveryJobs: [{ key: "recovery:cancel:rdv-1", kind: "cancel", appointmentId: "rdv-1", leadId: "lead-1", dueAt: FRESH, step: 0 }],
    },
    appointment: visit("rdv-1", "cancelled"),
  });
  assert.equal(refused.send, false);
  assert.equal(refused.reason, "arret");
  assert.equal(refused.confirmationJobs.length, 0);
  const rebooked = prepareAutomationSend({
    now: new Date("2026-12-20T10:00:00.000Z"),
    seya,
    conversation: {
      recoveryJobs: [{ key: "recovery:cancel:rdv-1", kind: "cancel", appointmentId: "rdv-1", leadId: "lead-1", dueAt: FRESH, step: 0 }],
    },
    appointment: visit("rdv-1", "scheduled"),
  });
  assert.equal(rebooked.reason, "rdv_pris");
  assert.equal(rebooked.recoveryJobs.length, 0);
  const soldStop = prepareAutomationSend({
    now: NOW,
    seya,
    conversation: { confirmationJobs: [job] },
    appointment: visit("rdv-1", "scheduled"),
    lead: { id: "lead-1", status: "Pas intéressé" },
  });
  assert.equal(soldStop.send, false);
  assert.equal(soldStop.reason, "arret");
  assert.equal(soldStop.confirmationJobs.length, 0);
  const discussionStop = prepareAutomationSend({
    now: NOW,
    seya,
    conversation: { confirmationJobs: [job] },
    appointment: visit("rdv-1", "scheduled"),
    lead: { id: "lead-1", status: "Discussion avec le centre" },
  });
  assert.equal(discussionStop.send, false);
  assert.equal(discussionStop.reason, "discussion");
  assert.equal(discussionStop.confirmationJobs.length, 1);
  const paused = prepareAutomationSend({
    now: NOW,
    seya,
    conversation: { leadPause: { at: FRESH }, confirmationJobs: [job] },
    appointment: visit("rdv-1", "scheduled"),
    lead: { id: "lead-1", status: "Devis" },
  });
  assert.equal(paused.send, false);
  assert.equal(paused.reason, "arret");
  const moved = prepareAutomationSend({
    now: NOW,
    seya,
    conversation: { confirmationJobs: [job] },
    appointment: visit("rdv-1", "scheduled", "2026-12-28T15:00"),
    lead: { id: "lead-1", status: "RDV pris" },
  });
  assert.equal(moved.send, false);
  assert.equal(moved.reason, "deplace");
  assert.equal(moved.confirmationJobs.length, 1);
  assert.equal(moved.confirmationJobs[0].slot, "2026-12-28|15:00");
  assert.notEqual(moved.confirmationJobs[0].dueAt, job.dueAt);
});

test("une confirmation déjà reçue n'ouvre pas une nouvelle demande WhatsApp", () => {
  const kept = {
    key: "confirmation:rdv-2",
    appointmentId: "rdv-2",
    leadId: "lead-1",
    dueAt: "2026-12-20T08:00:00.000Z",
    slot: "2026-12-26|11:00",
    step: 0,
  };
  const confirmed = visit("rdv-1", "confirmed");
  confirmed.client_response = "confirmed par le client";
  const result = plan({ kind: "booked", appointmentId: "rdv-1" }, [confirmed], {
    confirmationJobs: [
      { key: "confirmation:rdv-1", appointmentId: "rdv-1", dueAt: FRESH, slot: "2026-12-25|10:00", step: 0 },
      kept,
    ],
    recoveryJobs: [{ key: "recovery:cancel:rdv-3", kind: "cancel", appointmentId: "rdv-3", leadId: "lead-1", dueAt: FRESH, step: 0 }],
  });
  assert.equal(result.reason, "presence");
  assert.equal(result.confirmationJobs.some((item) => item.appointmentId === "rdv-1"), false);
  assert.equal(result.confirmationJobs.some((item) => item.appointmentId === "rdv-2"), true);
  assert.equal(result.recoveryJobs.length, 1);
  const send = prepareAutomationSend({
    now: NOW,
    seya: centerSeya(),
    conversation: { confirmationJobs: [{ key: "confirmation:rdv-1", appointmentId: "rdv-1", dueAt: FRESH, slot: "2026-12-25|10:00", step: 0 }] },
    appointment: confirmed,
  });
  assert.equal(send.send, false);
  assert.equal(send.confirmationJobs.length, 0);
});

test("la file existante se réveille à l'échéance, sans relire le planning", () => {
  const columns = scheduleColumns({
    confirmationJobs: [{ key: "confirmation:rdv-1", appointmentId: "rdv-1", dueAt: "2026-12-18T08:00:00.000Z" }],
  }, NOW, { relanceEnabled: false });
  assert.equal(columns.relance_due_at, "2026-12-18T08:00:00.000Z");
  const queue = fs.readFileSync(require.resolve("../due-queue.js"), "utf8");
  const send = fs.readFileSync(require.resolve("../automation-send.js"), "utf8");
  const handler = fs.readFileSync(require.resolve("../automation-event.js"), "utf8");
  const booking = fs.readFileSync(require.resolve("../../public/booking.js"), "utf8");
  assert.equal(queue.includes("selectConfirmationDue"), false);
  assert.equal(queue.includes("recovery_due_at"), false);
  assert.equal(queue.includes("confirmationVarsAtSend"), false);
  assert.equal(queue.includes('from("appointments")'), false);
  assert.equal(queue.includes("deliverDueAutomations"), true);
  assert.equal(send.includes('.eq("id", appointmentId)'), true);
  assert.equal(send.includes('.eq("center_id", centerId)'), true);
  assert.equal(handler.includes("payload.kind"), false);
  assert.equal(booking.includes("applyAutomationEvent"), true);
  const schedule = fs.readFileSync(require.resolve("../../sms/schedule.js"), "utf8");
  const smsSend = fs.readFileSync(require.resolve("../../sms/send.js"), "utf8");
  const dispatch = fs.readFileSync(require.resolve("../../sms/dispatch.js"), "utf8");
  assert.equal(schedule.includes("seyaOwnsConfirmation"), false);
  assert.equal(schedule.includes("seya_confirmation"), false);
  assert.equal(smsSend.includes("seyaOwnsConfirmation"), false);
  assert.equal(dispatch.includes("seyaOwnsConfirmation"), false);
  assert.equal(dispatch.includes("seya_confirmation"), false);
  const confirm = fs.readFileSync(require.resolve("../../appointments/confirm.js"), "utf8");
  assert.equal(confirm.includes('kind: "presence"'), true);
});

function fakeDb(tables) {
  const writes = [];
  function matching(table, filters) {
    return (tables[table] || []).filter((row) =>
      filters.every(([column, value]) => String(row[column] ?? "") === String(value)),
    );
  }
  function chain(table, filters) {
    const api = {
      select() {
        return api;
      },
      eq(column, value) {
        filters.push([column, value]);
        return api;
      },
      order() {
        return api;
      },
      limit() {
        return api;
      },
      maybeSingle: async () => ({ data: matching(table, filters)[0] || null, error: null }),
      update(payload) {
        const updateFilters = filters.slice();
        const updated = {
          eq(column, value) {
            updateFilters.push([column, value]);
            return updated;
          },
          then(resolve) {
            writes.push({ table, payload, filters: updateFilters.slice() });
            resolve({ error: null });
          },
          select() {
            writes.push({ table, payload, filters: updateFilters.slice() });
            return Promise.resolve({ data: [{ id: "row" }], error: null });
          },
        };
        return updated;
      },
      upsert(payload) {
        writes.push({ table, op: "upsert", payload });
        return Promise.resolve({ error: null });
      },
      then(resolve) {
        resolve({ data: matching(table, filters), error: null });
      },
    };
    return api;
  }
  return {
    writes,
    from(table) {
      return chain(table, []);
    },
  };
}

test("le serveur se fie au statut enregistré et ne touche pas un autre centre", async () => {
  const foreign = fakeDb({
    centers: [{ id: "center-1", name: "Nord", slug: "nord", settings: { seya: centerSeya() } }],
    appointments: [{
      id: "foreign",
      center_id: "center-2",
      lead_id: "lead-x",
      service_id: SERVICE,
      status: "cancelled",
      appointment_date: "2026-12-25",
      starts_at: "10:00:00",
      updated_at: FRESH,
    }],
    leads: [{ id: "lead-1", center_id: "center-1", status: "RDV pris", phone: "0612345678", first_name: "Camille", updated_at: FRESH }],
    seya_conversations: [],
  });
  const ignored = await applyAutomationEvent(foreign, {
    centerId: "center-1",
    leadId: "lead-1",
    appointmentId: "foreign",
    kind: "cancel",
    now: NOW,
  });
  assert.notEqual(ignored.reason, "reprise");
  assert.equal(foreign.writes.some((item) => item.table === "appointments"), false);

  const database = fakeDb({
    centers: [{ id: "center-1", name: "Nord", slug: "nord", settings: { seya: centerSeya() } }],
    appointments: [{ ...visit("rdv-1", "cancelled"), center_id: "center-1" }],
    leads: [{ id: "lead-1", center_id: "center-1", status: "RDV pris", phone: "0612345678", first_name: "Camille", updated_at: FRESH, service_id: SERVICE }],
    seya_conversations: [],
  });
  const followed = await applyAutomationEvent(database, {
    centerId: "center-1",
    leadId: "lead-1",
    appointmentId: "rdv-1",
    kind: "booked",
    now: NOW,
  });
  assert.equal(followed.reason, "reprise");
  assert.equal(database.writes.some((item) => item.table === "appointments" && item.filters.some((filter) => filter[0] === "id" && filter[1] === "rdv-2")), false);
  const leadWrite = database.writes.find((item) => item.table === "leads");
  assert.equal(leadWrite.payload.status, "Annulation");
  assert.equal(leadWrite.filters.some((filter) => filter[0] === "center_id" && filter[1] === "center-1"), true);
});

test("une fiche CRM illisible ne programme aucune relance", async () => {
  const database = fakeDb({
    centers: [{ id: "center-1", name: "Nord", slug: "nord", settings: { seya: centerSeya() } }],
    appointments: [{ ...visit("rdv-1", "cancelled"), center_id: "center-1" }],
    leads: [],
    seya_conversations: [],
  });
  database.from = (table) => {
    if (table === "leads") {
      return {
        select() {
          return {
            eq() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({ data: null, error: { message: "timeout" } }),
                  };
                },
              };
            },
          };
        },
      };
    }
    return fakeDb({
      centers: [{ id: "center-1", name: "Nord", slug: "nord", settings: { seya: centerSeya() } }],
      appointments: [{ ...visit("rdv-1", "cancelled"), center_id: "center-1" }],
    }).from(table);
  };
  const result = await applyAutomationEvent(database, {
    centerId: "center-1",
    leadId: "lead-1",
    appointmentId: "rdv-1",
    now: NOW,
  });
  assert.equal(result.reason, "crm_illisible");
  assert.equal(result.recoveryJobs, null);
  assert.equal(database.writes.length, 0);
});
