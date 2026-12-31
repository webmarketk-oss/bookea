const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { bookingIntent } = require("./booking");
const { applyPresenceResult, cancelOwnedAppointment, notePresence, recordSeyaCancellation } = require("./agenda-effect");
const { keepV2Memory, selectLiveReply, tryLiveV2Reply } = require("./live-reply");
const { scriptedComplete } = require("./scripted-model");
const { buildQuoteSheet, serializeQuoteSheet } = require("./quote-sheet");
const { sendDueQuoteFollowUps } = require("./quote-due");

const NOW = new Date("2026-12-16T09:00:00.000Z");
const SLOT = { date: "2026-12-17", time: "18:00", label: "jeu. 17/12 à 18h00" };

function hours() {
  return [1, 2, 3, 4, 5].map((weekday) => ({
    weekday,
    startTime: "09:00",
    endTime: "19:00",
    closed: false,
  }));
}

function bookCenter() {
  return {
    id: "institut-aurore",
    name: "Institut Aurore",
    settings: {
      agenda: { hours: hours() },
      public: {
        services: [{
          name: "Soin visage",
          price: 49,
          duration: 45,
          depositEnabled: true,
          depositAmount: 20,
          visible: true,
        }],
      },
      seya: { engine: "v2", seyaMission: "book" },
    },
  };
}

function offeredConversation(slots = [SLOT, { date: "2026-12-17", time: "18:30", label: "jeu. 17/12 à 18h30" }]) {
  return {
    messages: [{ author: "seya", text: "Je peux vous proposer jeu. 17/12 à 18h00." }],
    proposedSlots: slots,
    qualification: { need: "Soin visage" },
    treatment: "Soin visage",
  };
}

test("une acceptation réserve le créneau réel, une question non", () => {
  const center = bookCenter();
  const { policyFromCenter } = require("./policy");
  const policy = policyFromCenter(center);
  const conversation = offeredConversation();
  const accepted = bookingIntent({
    policy,
    text: "18h",
    conversation,
    appointments: [],
    seya: center.settings.seya,
  });
  const again = bookingIntent({
    policy,
    text: "18h",
    conversation,
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(accepted.book, true);
  assert.equal(accepted.shouldBook.time, "18:00");
  assert.equal(accepted.shouldBook.duration, 45);
  assert.match(accepted.depositNotice, /20/);
  assert.deepEqual(again.shouldBook, accepted.shouldBook);
  const question = bookingIntent({
    policy,
    text: "Plutôt jeudi après 18h",
    conversation: { messages: [], qualification: { need: "Soin visage" } },
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(question.book, false);
  const taken = bookingIntent({
    policy,
    text: "18h30",
    conversation: {
      ...conversation,
      messages: [{ author: "seya", text: "Je peux vous proposer jeu. 17/12 à 18h00 ou jeu. 17/12 à 18h30." }],
    },
    appointments: [{ date: "2026-12-17", start: "18:30", status: "confirmed", duration: 45 }],
    seya: center.settings.seya,
  });
  assert.equal(taken.book, false);
  assert.equal(taken.reason, "taken");
  const unspoken = bookingIntent({
    policy,
    text: "18h30",
    conversation,
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(unspoken.book, false);
  const presence = bookingIntent({
    policy,
    text: "Je confirme",
    conversation: { ...conversation, bookedSlot: { date: "2026-12-17", time: "18:00" } },
    appointments: [],
    seya: center.settings.seya,
  });
  assert.equal(presence.book, false);
  assert.equal(presence.reason, "presence");
});

test("WhatsApp enregistre le créneau accepté et ne confirme qu'ensuite", async () => {
  const center = bookCenter();
  const replied = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation: { messages: [], qualification: { need: "Soin visage" }, treatment: "Soin visage" },
    text: "D'accord pour jeudi à 18h",
    appointments: [],
    now: NOW,
    complete: scriptedComplete,
  });
  assert.equal(replied.via, "v2");
  assert.equal(replied.shouldBook.time, "18:00");
  assert.equal(replied.shouldBook.duration, 45);
  assert.match(replied.depositNotice, /20/);
  assert.doesNotMatch(replied.conversation.messages.at(-1).text, /confirmé/i);
  let v1Calls = 0;
  const chosen = await selectLiveReply(replied, async () => {
    v1Calls += 1;
    return { via: "v1" };
  });
  assert.equal(v1Calls, 0);
  assert.equal(chosen.via, "v2");
});

test("une annulation autorisée prépare une seule écriture, sans nouveau rendez-vous", async () => {
  const center = bookCenter();
  center.settings.seya.confirmation = { enabled: true, allowCancel: true, allowReschedule: true };
  center.settings.seya.modules = { manual: { confirmation: true } };
  center.settings.seya.automationServices = { confirmation: ["11111111-1111-4111-8111-111111111111"] };
  const replied = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation: {
      messages: [],
      bookedSlot: { date: "2026-12-17", time: "18:00" },
      v2Memory: {
        appointment: {
          date: "2026-12-17",
          time: "18:00",
          status: "confirmed",
          serviceId: "11111111-1111-4111-8111-111111111111",
        },
      },
    },
    text: "Je veux annuler mon rendez-vous",
    appointments: [],
    now: NOW,
    complete: scriptedComplete,
  });
  assert.equal(replied.cancelAppointment, true);
  assert.equal(replied.shouldBook, null);
  assert.match(replied.conversation.messages.at(-1).text, /annulation/i);
});

test("un repli V1 ne renvoie pas et ne perd pas la mémoire", async () => {
  const existing = {
    stopped: true,
    v2Memory: { stopped: true, profile: { firstName: "Camille" } },
    messages: [],
  };
  let calls = 0;
  const v1 = await selectLiveReply(null, async () => {
    calls += 1;
    return { via: "v1", conversation: { messages: [{ author: "seya", text: "Bonjour" }] }, shouldBook: { date: "2026-12-17", time: "18:00" } };
  });
  assert.equal(calls, 1);
  keepV2Memory(v1, existing);
  assert.equal(v1.conversation.v2Memory.profile.firstName, "Camille");
  assert.equal(v1.shouldBook, null);
  assert.equal(v1.conversation.stopped, true);
});

test("l'annulation et la présence n'écrivent qu'une fois", async () => {
  const appointments = [{
    id: "rdv-1",
    lead_id: "lead-1",
    appointment_date: "2026-12-17",
    starts_at: "18:00",
    status: "confirmed",
    room_id: "",
  }];
  const db = memoryDb(appointments);
  const context = { leadId: "lead-1", clientId: "", status: "RDV pris" };
  const conversation = { leadId: "lead-1", bookedSlot: { date: "2026-12-17", time: "18:00" } };
  const first = await cancelOwnedAppointment(db, { centerId: "center-1", context, conversation });
  const second = await cancelOwnedAppointment(db, { centerId: "center-1", context, conversation });
  assert.equal(first.cancelled, true);
  assert.equal(second.cancelled, false);
  assert.equal(second.reason, "missing");
  const noted = await notePresence(db, "center-1", context, { status: "RDV confirmé", date: "2026-12-17", time: "18:00" });
  const repeat = await notePresence(db, "center-1", { ...context, status: "RDV confirmé" }, { status: "RDV confirmé" });
  assert.equal(noted.applied, true);
  assert.equal(repeat.reason, "already");
  assert.equal(db.events.length, 1);
});

test("l'annulation Seya met le prospect du centre en Annulation, pas celui d'un autre centre", async () => {
  const leads = [
    { id: "lead-1", center_id: "center-1", status: "RDV pris" },
    { id: "lead-2", center_id: "center-2", status: "RDV pris" },
  ];
  const events = [];
  function db() {
    return {
      from(table) {
        const filters = [];
        let patch = null;
        const api = {
          update(next) {
            patch = next;
            return api;
          },
          insert(row) {
            events.push(row);
            return Promise.resolve({ error: null });
          },
          eq(key, value) {
            filters.push([key, value]);
            return api;
          },
          select() {
            return api;
          },
          then(resolve, reject) {
            const id = filters.find((item) => item[0] === "id")?.[1];
            const centerId = filters.find((item) => item[0] === "center_id")?.[1];
            const row = leads.find((item) => item.id === id && item.center_id === centerId);
            if (!row || table !== "leads") {
              return Promise.resolve({ data: [], error: null }).then(resolve, reject);
            }
            Object.assign(row, patch);
            return Promise.resolve({ data: [{ id: row.id }], error: null }).then(resolve, reject);
          },
        };
        return api;
      },
    };
  }
  const noted = await recordSeyaCancellation(db(), "center-1", { leadId: "lead-1", status: "RDV pris" }, {
    date: "2026-12-18",
    time: "10:00",
  });
  const other = await recordSeyaCancellation(db(), "center-1", { leadId: "lead-2", status: "RDV pris" }, {
    date: "2026-12-18",
    time: "10:00",
  });
  assert.equal(noted.ok, true);
  assert.equal(leads[0].status, "Annulation");
  assert.equal(leads[1].status, "RDV pris");
  assert.equal(other.ok, false);
  assert.equal(events.length, 1);
  assert.equal(events[0].center_id, "center-1");
  assert.equal(events[0].lead_id, "lead-1");
  assert.ok(events[0].created_at);
  const locked = await recordSeyaCancellation(db(), "center-1", { leadId: "lead-1", status: "Vendu" }, {
    date: "2026-12-18",
    time: "10:00",
  });
  assert.equal(locked.reason, "locked");
  assert.equal(events.length, 1);
});

test("une confirmation WhatsApp confirme le rendez-vous existant sans en créer un autre", async () => {
  const appointments = [{
    id: "rdv-1",
    lead_id: "lead-1",
    appointment_date: "2026-12-18",
    starts_at: "10:00",
    status: "scheduled",
    room_id: "cabine-2",
    practitioner_id: "praticienne-1",
    deposit_cents: 3000,
  }];
  const db = memoryDb(appointments);
  const noted = await notePresence(
    db,
    "center-1",
    { leadId: "lead-1", status: "RDV pris" },
    { status: "RDV confirmé", date: "2026-12-18", time: "10:00" },
    { bookedSlot: { date: "2026-12-18", time: "10:00" } },
  );
  assert.equal(noted.applied, true);
  assert.equal(noted.reason, "saved");
  assert.equal(appointments.length, 1);
  assert.equal(appointments[0].id, "rdv-1");
  assert.equal(appointments[0].status, "confirmed");
  assert.equal(appointments[0].starts_at, "10:00");
  assert.equal(appointments[0].appointment_date, "2026-12-18");
  assert.equal(appointments[0].room_id, "cabine-2");
  assert.equal(appointments[0].practitioner_id, "praticienne-1");
  assert.equal(appointments[0].deposit_cents, 3000);
  assert.equal(db.events.length, 1);
  assert.equal(db.events[0].table, "lead_events");
  assert.equal(db.events[0].row.to_value, "RDV confirmé");
  assert.ok(db.events[0].row.created_at);
  const synced = applyPresenceResult({
    status: "RDV pris",
    confirmationDueAt: "2026-12-17T10:00:00.000Z",
    v2Memory: { confirmation: { sent: 1 } },
    bookingState: { appointmentStatus: "scheduled" },
  }, noted, { status: "RDV confirmé" });
  assert.equal(synced.status, "RDV confirmé");
  assert.equal(synced.v2Memory.confirmation.state, "confirmed");
  assert.equal(synced.v2Memory.confirmation.confirmed, true);
  assert.equal(synced.bookingState.appointmentStatus, "confirmed");
  assert.equal(synced.confirmationDueAt, undefined);
  assert.equal(synced.presencePending, undefined);
  const source = fs.readFileSync(path.join(__dirname, "../whatsapp.js"), "utf8");
  assert.match(source, /wantsConfirm\(incoming\.text\)/);
  assert.match(source, /notePresence\(supabase, center\.id, context, presence, existing\)/);
  const others = [
    {
      id: "rdv-1",
      lead_id: "lead-1",
      appointment_date: "2026-12-18",
      starts_at: "10:00",
      status: "scheduled",
      room_id: "cabine-2",
      practitioner_id: "praticienne-1",
      deposit_cents: 3000,
    },
    {
      id: "rdv-2",
      lead_id: "lead-1",
      appointment_date: "2026-12-19",
      starts_at: "11:00",
      status: "scheduled",
      room_id: "cabine-3",
      practitioner_id: "praticienne-2",
      deposit_cents: 0,
    },
  ];
  const picked = await notePresence(
    memoryDb(others),
    "center-1",
    { leadId: "lead-1", status: "RDV pris" },
    { status: "RDV confirmé", date: "2026-12-18", time: "10:00" },
    { bookedSlot: { date: "2026-12-18", time: "10:00" } },
  );
  assert.equal(picked.applied, true);
  assert.equal(others.length, 2);
  assert.equal(others[0].status, "confirmed");
  assert.equal(others[0].starts_at, "10:00");
  assert.equal(others[1].status, "scheduled");
  assert.equal(others[1].starts_at, "11:00");
  assert.equal(others[1].room_id, "cabine-3");
  assert.equal(others[1].practitioner_id, "praticienne-2");
  const empty = [];
  const missing = await notePresence(
    memoryDb(empty),
    "center-1",
    { leadId: "lead-1", status: "RDV pris" },
    { status: "RDV confirmé", date: "2026-12-18", time: "10:00" },
    { bookedSlot: { date: "2026-12-18", time: "10:00" } },
  );
  assert.equal(missing.crm, true);
  assert.equal(missing.agenda, false);
  assert.equal(empty.length, 0);
});

test("un échec temporaire d'un côté est repris sans second rendez-vous", async () => {
  const appointments = [{
    id: "rdv-1",
    lead_id: "lead-1",
    appointment_date: "2026-12-18",
    starts_at: "10:00",
    status: "scheduled",
    room_id: "cabine-2",
    practitioner_id: "praticienne-1",
    deposit_cents: 3000,
  }];
  const recovered = memoryDb([{ ...appointments[0] }], { updateFailures: 1 });
  const once = await notePresence(
    recovered,
    "center-1",
    { leadId: "lead-1", status: "RDV pris" },
    { status: "RDV confirmé", date: "2026-12-18", time: "10:00" },
    { bookedSlot: { date: "2026-12-18", time: "10:00" } },
  );
  assert.equal(once.applied, true);
  assert.equal(recovered.events.length, 1);
  assert.equal(once.agenda, true);

  const delayed = memoryDb(appointments, { updateFailures: 2 });
  const partial = await notePresence(
    delayed,
    "center-1",
    { leadId: "lead-1", status: "RDV pris" },
    { status: "RDV confirmé", date: "2026-12-18", time: "10:00" },
    { bookedSlot: { date: "2026-12-18", time: "10:00" } },
  );
  assert.equal(partial.reason, "partial");
  assert.equal(partial.crm, true);
  assert.equal(partial.agenda, false);
  assert.equal(appointments[0].status, "scheduled");
  assert.equal(appointments.length, 1);
  assert.equal(delayed.events.length, 1);
  const pending = applyPresenceResult(
    { status: "RDV pris", confirmationDueAt: "2026-12-17T10:00:00.000Z" },
    partial,
    { status: "RDV confirmé", date: "2026-12-18", time: "10:00" },
  );
  assert.equal(pending.status, "RDV confirmé");
  assert.equal(pending.v2Memory.confirmation.state, "confirmed");
  assert.equal(pending.confirmationDueAt, undefined);
  assert.equal(pending.presencePending.status, "RDV confirmé");
  const finished = await notePresence(
    delayed,
    "center-1",
    { leadId: "lead-1", status: pending.status },
    pending.presencePending,
    { bookedSlot: { date: "2026-12-18", time: "10:00" } },
  );
  assert.equal(finished.agenda, true);
  assert.equal(finished.reason, "saved");
  assert.equal(appointments.length, 1);
  assert.equal(appointments[0].id, "rdv-1");
  assert.equal(appointments[0].status, "confirmed");
  assert.equal(appointments[0].starts_at, "10:00");
  assert.equal(appointments[0].room_id, "cabine-2");
  assert.equal(appointments[0].practitioner_id, "praticienne-1");
  assert.equal(appointments[0].deposit_cents, 3000);
  assert.equal(delayed.events.length, 1);
});

test("le suivi de devis part une fois pour le palier dû", async () => {
  const rights = {
    followEnabled: true,
    followups: [
      { afterDays: 2, message: "Premier rappel du devis.", template: "devis_relance" },
      { afterDays: 7, message: "" },
      { afterDays: 21, message: "" },
    ],
    maxDiscountPercent: 0,
    freeSessions: 0,
    commercial: false,
  };
  const sheet = buildQuoteSheet({
    draft: { care: "Soin visage", amount: "490", seyaFollow: true },
    rights,
    now: new Date("2026-12-01T10:00:00.000Z"),
  });
  const db = quoteDb(sheet);
  const deliver = async (item) => {
    db.sends.push(item.message);
    return { sent: true, providerId: "meta-devis-1" };
  };
  const first = await sendDueQuoteFollowUps({ supabase: db, now: NOW, isQuiet: () => false, deliver });
  const second = await sendDueQuoteFollowUps({ supabase: db, now: NOW, isQuiet: () => false, deliver });
  assert.equal(first.length, 1);
  assert.deepEqual(db.sends, ["Premier rappel du devis."]);
  assert.equal(second.length, 0);
});

function memoryDb(appointments, options = {}) {
  const events = [];
  let updateFailures = Number(options.updateFailures) || 0;
  function chain(table, mode, patch) {
    const filters = [];
    const api = {
      select() { return api; },
      update(next) { return chain(table, "update", next); },
      insert(row) {
        events.push({ table, row });
        return Promise.resolve({ error: null });
      },
      eq(key, value) { filters.push([key, value]); return api; },
      gte() { return api; },
      maybeSingle() {
        if (mode === "update") {
          if (table === "appointments" && updateFailures > 0) {
            updateFailures -= 1;
            return Promise.resolve({ data: null, error: { message: "temporary" } });
          }
          const id = filters.find((item) => item[0] === "id")?.[1];
          const row = appointments.find((item) => item.id === id);
          if (row && patch) Object.assign(row, patch);
          return Promise.resolve({ data: row ? { id: row.id, status: row.status } : null, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      },
      then(resolve, reject) {
        return Promise.resolve({ data: table === "appointments" ? appointments : [], error: null }).then(resolve, reject);
      },
    };
    return api;
  }
  return { events, from(table) { return chain(table, "select", null); } };
}

function quoteDb(sheet) {
  let stored = sheet;
  const sends = [];
  return {
    sends,
    from(table) {
      const state = { patch: null };
      const api = {
        select() { return api; },
        update(patch) { state.patch = patch; return api; },
        eq() { return api; },
        lte() { return api; },
        order() { return api; },
        limit() { return api; },
        maybeSingle() {
          return Promise.resolve({
            data: { id: "lead-1", clients: { first_name: "Camille", phone: "33601020304" } },
            error: null,
          });
        },
        then(resolve, reject) {
          if (state.patch && table === "lead_events") {
            stored = JSON.parse(state.patch.note);
            return Promise.resolve({ error: null }).then(resolve, reject);
          }
          if (table === "centers") {
            return Promise.resolve({
              data: [{
                id: "center-1",
                name: "Institut Aurore",
                modules: { manual: { quotes: true } },
                negotiation: {
                  enabled: true,
                  followups: [
                    { afterDays: 2, message: "Premier rappel du devis.", template: "devis_relance" },
                    { afterDays: 7, message: "" },
                    { afterDays: 21, message: "" },
                  ],
                },
              }],
              error: null,
            }).then(resolve, reject);
          }
          if (table === "lead_events") {
            return Promise.resolve({
              data: [{
                id: "event-1",
                center_id: "center-1",
                lead_id: "lead-1",
                note: serializeQuoteSheet(stored),
                to_value: stored.nextDueOn || "2026-12-03",
                created_at: "2026-12-01T00:00:00.000Z",
              }],
              error: null,
            }).then(resolve, reject);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
      };
      return api;
    },
  };
}
