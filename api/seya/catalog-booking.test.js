const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolbelt } = require("./v2/tools");
const { policyFromCenter, serviceForOffer } = require("./v2/policy");
const { describeBooking, chosenAcceptedSlot } = require("./v2/booking");
const { isPauseRequest } = require("./lead-pause");
const { shouldSkipRelance } = require("./relance-rules");
const { confirmedAppointmentReply } = require("./agent");
const { guardReply } = require("./v2/guard");
const {
  losingBookingConflict,
  matchCatalogService,
  pickBookingAssignment,
  resourcesConflict,
  spokenSlots,
} = require("./catalog-booking");

const NOW = new Date("2026-12-31T09:00:00+01:00");
const DATE = "2027-01-05";

function hours() {
  return [1, 2, 3, 4, 5].map((weekday) => ({
    weekday,
    startTime: "10:00",
    endTime: "19:00",
    closed: false,
  }));
}

function center(overrides = {}) {
  return {
    id: overrides.id || "centre-a",
    name: overrides.name || "Centre A",
    settings: {
      agenda: {
        hours: hours(),
        team: overrides.team || {
          practitioners: [{ id: "lea", name: "Léa" }],
          schedules: [{ practitionerId: "lea", workingDays: [1, 2, 3, 4, 5], startTime: "10:00", endTime: "19:00", absences: [] }],
        },
        ...(overrides.agenda || {}),
      },
      public: {
        services: overrides.services || [
          {
            name: "Laser jambes",
            duration: 60,
            cabins: "Cabine A, Cabine B",
            practitioners: "Toutes",
            visible: true,
          },
        ],
      },
      seya: { engine: "v2", seyaMission: "book" },
    },
  };
}

const roomsA = [
  { id: "cab-a", name: "Cabine A" },
  { id: "cab-b", name: "Cabine B" },
  { id: "cab-c", name: "Cabine C" },
];

test("le catalogue choisit la prestation par son nom, pas par la famille", () => {
  const services = [
    { name: "Cryothérapie corps entier", duration: 30, cabins: "Cabine A, Cabine C" },
    { name: "Bilan minceur cryo", duration: 90, cabins: "Cabine A, Cabine B" },
  ];
  assert.equal(matchCatalogService(services, "Cryothérapie corps entier").duration, 30);
  assert.equal(matchCatalogService(services, "Bilan minceur cryo").duration, 90);
  assert.equal(
    matchCatalogService(services, "Cryo", {
      briefs: [{ name: "Cryo", title: "Bilan minceur cryo" }],
    }).duration,
    90,
  );
  const policy = policyFromCenter(center({
    services: services.map((item) => ({ ...item, visible: true, practitioners: "Toutes" })),
  }));
  assert.equal(serviceForOffer(policy, "Cryothérapie corps entier").name, "Cryothérapie corps entier");
});

test("si la première cabine autorisée est prise, la suivante libre est choisie", () => {
  const assigned = pickBookingAssignment({
    policy: policyFromCenter(center()),
    offer: "Laser jambes",
    rooms: roomsA,
    practitioners: [],
    appointments: [{ date: DATE, start: "10:00", duration: 60, status: "booked", cabinId: "cab-a" }],
    date: DATE,
    time: "10:00",
    duration: 60,
  });
  assert.equal(assigned.cabinId, "cab-b");
  assert.equal(assigned.cabinName, "Cabine B");
  assert.equal(assigned.duration, 60);
});

test("une cabine hors catalogue ne rend pas le créneau disponible", () => {
  const policy = policyFromCenter(center());
  const found = createToolbelt({
    policy,
    memory: {},
    agenda: {
      rooms: roomsA,
      appointments: [
        { date: DATE, start: "10:00", duration: 60, status: "booked", cabinId: "cab-a" },
        { date: DATE, start: "10:00", duration: 60, status: "booked", cabinId: "cab-b" },
      ],
    },
    now: NOW,
    text: "mardi 10h",
  }).execute("search_slots", { offer: "Laser jambes", date: DATE });
  assert.equal(found.slots.some((slot) => slot.time === "10:00"), false);
});

test("une cabine autorisée libre suffit même si l'autre est occupée", () => {
  const policy = policyFromCenter(center());
  const found = createToolbelt({
    policy,
    memory: {},
    agenda: {
      rooms: roomsA,
      appointments: [{ date: DATE, start: "10:00", duration: 60, status: "booked", cabinId: "cab-a" }],
    },
    now: NOW,
    text: "mardi 10h",
  }).execute("search_slots", { offer: "Laser jambes", date: DATE });
  assert.equal(found.slots.some((slot) => slot.time === "10:00"), true);
});

test("chaque centre garde ses propres cabines autorisées", () => {
  const other = policyFromCenter(center({
    id: "centre-b",
    name: "Centre B",
    services: [{
      name: "Laser jambes",
      duration: 45,
      cabins: "Studio 2",
      practitioners: "Toutes",
      visible: true,
    }],
  }));
  const assigned = pickBookingAssignment({
    policy: other,
    offer: "Laser jambes",
    rooms: [
      { id: "s1", name: "Studio 1" },
      { id: "s2", name: "Studio 2" },
    ],
    appointments: [],
    date: DATE,
    time: "11:00",
    duration: 45,
  });
  assert.equal(assigned.cabinName, "Studio 2");
  assert.equal(assigned.duration, 45);
});

test("sans prestation catalogue, aucune cabine du centre n'est utilisée", () => {
  const assigned = pickBookingAssignment({
    policy: policyFromCenter(center()),
    offer: "",
    rooms: roomsA,
    practitioners: [],
    appointments: [],
    date: DATE,
    time: "10:00",
    duration: 60,
  });
  assert.equal(assigned, null);
  const found = createToolbelt({
    policy: policyFromCenter(center()),
    memory: {},
    agenda: { rooms: roomsA, appointments: [] },
    now: NOW,
    text: "mardi 10h",
  }).execute("search_slots", { date: DATE });
  assert.equal(found.slots.length, 0);
});

test("hold refuse le créneau quand toutes les cabines autorisées sont prises", () => {
  const policy = policyFromCenter(center());
  const slot = { id: `${DATE}|10:00`, date: DATE, time: "10:00", label: "mar. 05/01 à 10h00" };
  const belt = createToolbelt({
    policy,
    memory: {},
    agenda: {
      rooms: roomsA,
      appointments: [
        { date: DATE, start: "10:00", duration: 60, status: "booked", cabinId: "cab-a" },
        { date: DATE, start: "10:00", duration: 60, status: "booked", cabinId: "cab-b" },
      ],
    },
    now: NOW,
    text: "Le premier créneau me convient.",
    previousSlots: [slot],
    simulator: true,
  });
  belt.setOffer("Laser jambes");
  const held = belt.execute("hold_slot", { slotId: slot.id });
  assert.equal(held.ok, false);
  assert.equal(held.reason, "taken");
});

test("plusieurs créneaux proposés ne se réservent pas sur une demande de jour sans horaire choisi", () => {
  const policy = policyFromCenter(center());
  const slots = [
    { id: `${DATE}|11:00`, date: DATE, time: "11:00", label: "mar. 05/01 à 11h00" },
    { id: `${DATE}|12:30`, date: DATE, time: "12:30", label: "mar. 05/01 à 12h30" },
  ];
  const belt = createToolbelt({
    policy,
    memory: {},
    agenda: { rooms: roomsA, appointments: [] },
    now: NOW,
    text: "Je voudrais réserver la première séance mardi matin.",
    previousSlots: slots,
    history: [{ author: "seya", text: "mar. 05/01 à 11h00 ou mar. 05/01 à 12h30 ?" }],
    simulator: true,
  });
  belt.setOffer("Laser jambes");
  const held = belt.execute("hold_slot", { slotId: slots[0].id });
  assert.equal(held.ok, false);
  assert.equal(held.reason, "ambiguous");
});

test("describeBooking retient la cabine libre autorisée et la durée complète", () => {
  const settings = center().settings;
  const described = describeBooking({
    slot: { date: DATE, time: "10:00", label: "mar. 05/01 à 10h00" },
    policy: policyFromCenter(center()),
    seya: { ...settings.seya, agendaRooms: roomsA, catalogServices: settings.public.services, agendaPlanning: settings.agenda.team },
    conversation: { qualification: { need: "Laser jambes" }, treatment: "Laser jambes" },
    text: "10h",
    appointments: [{ date: DATE, start: "10:00", duration: 60, status: "booked", cabinId: "cab-a" }],
  });
  assert.equal(described.book, true);
  assert.equal(described.shouldBook.cabinId, "cab-b");
  assert.equal(described.shouldBook.duration, 60);
});

test("premier et dernier créneau ne lisent que les horaires réellement dits", () => {
  const pool = [
    { date: DATE, time: "12:00", label: "mar. 05/01 à 12h00" },
    { date: DATE, time: "13:30", label: "mar. 05/01 à 13h30" },
    { date: DATE, time: "16:00", label: "mar. 05/01 à 16h00" },
  ];
  const spoken = spokenSlots("Je peux vous proposer mar. 05/01 à 13h30 ou mar. 05/01 à 16h00.", pool);
  assert.deepEqual(spoken.map((slot) => slot.time), ["13:30", "16:00"]);
  const sameClock = spokenSlots("mar. 05/01 à 10h00 ou mar. 05/01 à 11h30", [
    { date: DATE, time: "10:00", label: "mar. 05/01 à 10h00" },
    { date: DATE, time: "11:30", label: "mar. 05/01 à 11h30" },
    { date: "2027-01-12", time: "10:00", label: "mar. 12/01 à 10h00" },
  ]);
  assert.deepEqual(sameClock.map((slot) => slot.label), ["mar. 05/01 à 10h00", "mar. 05/01 à 11h30"]);
  const paired = spokenSlots("mar. 05/01 à 17h30 ou mar. 12/01 à 16h00", [
    { date: DATE, time: "16:00", label: "mar. 05/01 à 16h00" },
    { date: DATE, time: "17:30", label: "mar. 05/01 à 17h30" },
    { date: "2027-01-12", time: "16:00", label: "mar. 12/01 à 16h00" },
  ]);
  assert.deepEqual(paired.map((slot) => slot.label), ["mar. 05/01 à 17h30", "mar. 12/01 à 16h00"]);
  const conversation = {
    messages: [{ author: "seya", text: "Je peux vous proposer 13h30 ou 16h00." }],
    proposedSlots: pool,
  };
  assert.equal(chosenAcceptedSlot("Le premier créneau me convient.", conversation, pool).time, "13:30");
  assert.equal(chosenAcceptedSlot("Le dernier me va.", conversation, pool).time, "16:00");
  assert.equal(chosenAcceptedSlot("Je voudrais réserver la première séance jeudi matin.", conversation, pool), null);
  assert.deepEqual(spokenSlots("Le tarif est de 79 €.", pool, [{ date: DATE, time: "13:30", label: "mar. 05/01 à 13h30" }]).map((slot) => slot.time), ["13:30"]);
  assert.deepEqual(spokenSlots("Le tarif est de 79 €.", pool).map((slot) => slot.time), []);
});

test("un code campagne sans prestation catalogue n'utilise aucune cabine", () => {
  const policy = policyFromCenter(center({
    services: [
      { name: "Laser jambes", duration: 60, cabins: "Cabine A, Cabine B", practitioners: "Toutes", visible: true },
    ],
  }));
  const assigned = pickBookingAssignment({
    policy,
    offer: "CT87",
    rooms: roomsA,
    practitioners: [],
    appointments: [],
    date: DATE,
    time: "10:00",
    duration: 30,
  });
  assert.equal(assigned, null);
});

test("plus tard dans la journée n'est pas une pause de relance", () => {
  assert.equal(isPauseRequest("Plus tard dans la journée ?"), false);
  assert.equal(isPauseRequest("Vous avez plus tard ?"), false);
  assert.equal(
    shouldSkipRelance({
      status: "Qualifié",
      messages: [
        { author: "seya", text: "Jeudi matin, 10h ou 11h ?" },
        { author: "lead", text: "Ceux-là ne me conviennent pas. Plus tard dans la journée ?" },
      ],
    }),
    false,
  );
});

test("le message d'enregistrement ne parle pas de confirmation de venue si le module est éteint", () => {
  const text = confirmedAppointmentReply({
    slot: { date: DATE, time: "10:00" },
    centerName: "Centre A",
    centerAddress: "1 rue Test",
    brief: "",
    confirmationEnabled: false,
    confirmationGranted: false,
  });
  assert.match(text, /enregistré/);
  assert.doesNotMatch(text, /confirmé|SMS 48 h/);
});

test("le garde refuse d'annoncer un rendez-vous avant l'enregistrement", () => {
  const verdict = guardReply({
    reply: "Parfait, votre rendez-vous est enregistré.",
    policy: { canBook: true, mission: "book" },
    facts: [],
    slots: [],
    action: "book",
    appointmentRecorded: false,
    holdRecorded: false,
  });
  assert.equal(verdict.ok, false);
});

test("une praticienne du catalogue reconnue par identifiant planning reste réservable", () => {
  const policy = policyFromCenter(center({
    team: {
      practitioners: [{ id: "samantha", name: "Léa" }],
      schedules: [{ practitionerId: "samantha", workingDays: [1, 2, 3, 4, 5], startTime: "10:00", endTime: "19:00", absences: [] }],
    },
    services: [{
      name: "Laser jambes",
      duration: 60,
      cabins: "Cabine A, Cabine B",
      practitioners: "Samantha",
      visible: true,
    }],
  }));
  const found = createToolbelt({
    policy,
    memory: {},
    agenda: { rooms: roomsA, appointments: [] },
    now: NOW,
    text: "mardi",
  }).execute("search_slots", { offer: "Laser jambes", date: DATE });
  assert.equal(found.slots.length > 0, true);
});

test("un chevauchement de cabine ou de praticienne est un conflit", () => {
  const candidate = {
    date: DATE,
    time: "10:00",
    duration: 90,
    cabinId: "b1",
    practitionerId: "lily",
  };
  assert.equal(resourcesConflict(candidate, {
    appointment_date: DATE,
    starts_at: "10:30",
    duration_minutes: 90,
    room_id: "b1",
    practitioner_id: "ingrid",
    status: "confirmed",
  }), true);
  assert.equal(resourcesConflict(candidate, {
    appointment_date: DATE,
    starts_at: "10:30",
    duration_minutes: 90,
    room_id: "b2",
    practitioner_id: "lily",
    status: "confirmed",
  }), true);
  assert.equal(resourcesConflict(candidate, {
    appointment_date: DATE,
    starts_at: "10:30",
    duration_minutes: 90,
    room_id: "b2",
    practitioner_id: "ingrid",
    status: "confirmed",
  }), false);
  assert.equal(losingBookingConflict(
    { id: "seya-2", origin: "seya", created_at: "2026-12-31T10:00:01.000Z" },
    [{
      id: "manual-1",
      origin: "manual",
      appointment_date: DATE,
      starts_at: "10:00",
      duration_minutes: 90,
      room_id: "b1",
      practitioner_id: "lily",
      status: "confirmed",
    }],
    candidate,
  ), true);
});

test("une fermeture exceptionnelle du centre retire la date", () => {
  const policy = policyFromCenter(center({
    agenda: { closedDates: [DATE] },
  }));
  const found = createToolbelt({
    policy,
    memory: {},
    agenda: { rooms: roomsA, appointments: [] },
    now: NOW,
    text: "mardi",
  }).execute("search_slots", { offer: "Laser jambes", date: DATE });
  assert.equal(found.slots.some((slot) => slot.date === DATE), false);
});
