const assert = require("node:assert/strict");
const test = require("node:test");
const { bookingIntent } = require("./booking");
const { cancelOwnedAppointment, notePresence } = require("./agenda-effect");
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
    conversation,
    appointments: [{ date: "2026-12-17", start: "18:30", status: "confirmed", duration: 45 }],
    seya: center.settings.seya,
  });
  assert.equal(taken.book, false);
  assert.equal(taken.reason, "taken");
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
  const replied = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation: {
      messages: [],
      bookedSlot: { date: "2026-12-17", time: "18:00" },
      v2Memory: { appointment: { date: "2026-12-17", time: "18:00", status: "confirmed" } },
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

test("le suivi de devis part une fois pour le palier dû", async () => {
  const rights = {
    followEnabled: true,
    followups: [
      { afterDays: 2, message: "Premier rappel du devis." },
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
    return { sent: true };
  };
  const first = await sendDueQuoteFollowUps({ supabase: db, now: NOW, isQuiet: () => false, deliver });
  const second = await sendDueQuoteFollowUps({ supabase: db, now: NOW, isQuiet: () => false, deliver });
  assert.equal(first.length, 1);
  assert.deepEqual(db.sends, ["Premier rappel du devis."]);
  assert.equal(second.length, 0);
});

function memoryDb(appointments) {
  const events = [];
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
                    { afterDays: 2, message: "Premier rappel du devis." },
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
