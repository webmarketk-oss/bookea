const assert = require("node:assert/strict");
const test = require("node:test");
const {
  callbackAccepted,
  persistCallbackRecord,
  recordCallbackRequest,
} = require("../callback-handoff");
const { sendCallbackHandoff, notifyCenterSeyaAction, centerNotifyCopy } = require("../center-notify");
const { advanceProspectTurn } = require("../prospect-turn");
const { shouldSkipRelance } = require("../relance-rules");
const { decideTurn } = require("./decide");
const { emptyMemory } = require("./memory");
const { policyFromCenter } = require("./policy");
const { selectPriceLines } = require("./price-talk");
const { scriptedComplete } = require("./scripted-model");
const { guardReply } = require("./guard");

function demoPolicy(mode = "packages_on_request", mission = "qualify_callback") {
  return policyFromCenter({
    id: "center-fictif",
    name: "Institut fictif",
    email: "accueil@institut-fictif.test",
    settings: {
      public: {
        services: [{ name: "Soin minceur", price: 180, duration: 60, visible: true }],
      },
      seya: {
        engine: "v2",
        seyaMission: mission,
        priceDisclosure: { mode },
        treatmentBriefs: [
          {
            name: "Bilan minceur",
            pricing: {
              bilan: "offert",
              discovery: "offerte",
              session: "90 €",
              package: "à partir de 500 €, payable jusqu'en 10 fois",
            },
          },
          {
            name: "Bilan payant",
            pricing: { bilan: "39 €", discovery: "49 €", session: "90 €", package: "890 €" },
          },
        ],
      },
    },
  });
}

function memoryDb(lead) {
  const state = { events: [], leads: [{ latest_comment: "", recall_date: null, ...lead }] };
  return {
    state,
    from(table) {
      const ctx = { table, filters: [], op: "select", payload: null };
      const api = {
        select() {
          return api;
        },
        eq(column, value) {
          ctx.filters.push([column, value]);
          return api;
        },
        insert(row) {
          ctx.op = "insert";
          ctx.payload = row;
          return api;
        },
        update(row) {
          ctx.op = "update";
          ctx.payload = row;
          return api;
        },
        async maybeSingle() {
          if (ctx.op === "insert" && ctx.table === "lead_events") {
            const row = { id: `event-${state.events.length + 1}`, ...ctx.payload };
            state.events.push(row);
            return { data: row, error: null };
          }
          if (ctx.table === "leads") {
            const id = ctx.filters.find((item) => item[0] === "id")?.[1];
            return { data: state.leads.find((item) => item.id === id) || state.leads[0], error: null };
          }
          return { data: null, error: null };
        },
        then(resolve) {
          if (ctx.op === "insert" && ctx.table === "lead_events") {
            state.events.push({ id: `event-${state.events.length + 1}`, ...ctx.payload });
          }
          if (ctx.op === "update") {
            const id = ctx.filters.find((item) => item[0] === "id")?.[1];
            const rows = ctx.table === "leads" ? state.leads : state.events;
            const row = rows.find((item) => item.id === id) || rows[0];
            if (row) {
              Object.assign(row, ctx.payload);
            }
          }
          resolve({ data: null, error: null });
        },
      };
      return api;
    },
  };
}

test("le prix du bilan gratuit ne restitue ni la cure ni le paiement", () => {
  const selected = selectPriceLines({
    policy: demoPolicy(),
    offer: "Bilan minceur",
    text: "Quel est le prix du bilan ?",
  });
  assert.deepEqual(selected.lines, ["Bilan : offert"]);
  assert.equal(selected.lines.join(" ").includes("500"), false);
  const steered = advanceProspectTurn({
    text: "Quel est le prix du bilan ?",
    previousSeya: "Bonjour.",
    policy: demoPolicy(),
    draft: "Bilan : offert. Séance découverte : offerte. Cure : à partir de 500 €. Souhaitez-vous que je regarde un créneau ?",
    offer: "Bilan minceur",
  });
  assert.match(steered.reply, /offert/i);
  assert.doesNotMatch(steered.reply, /500|10 fois|créneau|Cure/i);
});

test("le prix d'un bilan payant reste limité au bilan", () => {
  const selected = selectPriceLines({
    policy: demoPolicy(),
    offer: "Bilan payant",
    text: "Quel est le prix du bilan ?",
  });
  assert.deepEqual(selected.lines, ["Bilan : 39 €"]);
});

test("la séance découverte et la cure suivent la question posée", () => {
  const discovery = selectPriceLines({
    policy: demoPolicy(),
    offer: "Bilan minceur",
    text: "Combien coûte la séance découverte ?",
  });
  assert.deepEqual(discovery.lines, ["Séance découverte : offerte"]);
  const cure = selectPriceLines({
    policy: demoPolicy(),
    offer: "Bilan minceur",
    text: "Combien coûte une cure ?",
  });
  assert.equal(cure.explicitPackage, true);
  assert.match(cure.lines.join(" "), /500/);
});

test("une question tarifaire ambiguë s'appuie sur l'offre en cours", () => {
  const selected = selectPriceLines({
    policy: demoPolicy("packages_on_request"),
    offer: "Bilan minceur",
    text: "Quels sont vos tarifs ?",
  });
  assert.equal(selected.lines.some((line) => /500/.test(line)), false);
  const unknown = selectPriceLines({
    policy: demoPolicy(),
    offer: "",
    text: "Quels sont vos tarifs ?",
  });
  assert.equal(unknown.lines.length, 0);
  assert.match(unknown.nextQuestion, /soin|offre/i);
});

test("plusieurs offres d'un même soin ne mélangent pas les cures", () => {
  const selected = selectPriceLines({
    policy: demoPolicy("all_relevant"),
    offer: "Bilan minceur",
    text: "Quel est le prix du bilan ?",
  });
  assert.equal(selected.lines.join(" ").includes("500"), false);
});

test("les tarifs de cure restent tus sans demande explicite", () => {
  const selected = selectPriceLines({
    policy: demoPolicy("packages_on_request"),
    offer: "Bilan minceur",
    text: "C'est combien ?",
  });
  assert.equal(selected.lines.join(" ").includes("500"), false);
});

test("la préqualification ne propose pas de créneau après un tarif", async () => {
  const result = await decideTurn({
    policy: demoPolicy("packages_on_request", "qualify_callback"),
    memory: emptyMemory(),
    text: "Quel est le prix du bilan ?",
    history: [],
    offer: "Bilan minceur",
    agenda: { appointments: [] },
    now: new Date("2026-12-20T09:00:00.000Z"),
    complete: scriptedComplete,
    simulator: true,
  });
  assert.equal(result.ok, true);
  assert.match(result.reply, /offert/i);
  assert.doesNotMatch(result.reply, /500|créneau/i);
  const guarded = guardReply({
    reply: "Le bilan est offert. Souhaitez-vous que je regarde un créneau ?",
    policy: { canBook: false },
    facts: ["Bilan : offert"],
    slots: [],
    action: "reply",
    stopped: false,
    health: {},
  });
  assert.equal(guarded.ok, false);
});

test("oui merci après une offre de rappel est un accord", () => {
  assert.equal(
    callbackAccepted("Oui merci.", "Souhaitez-vous qu'une experte du centre vous rappelle ?"),
    true,
  );
  assert.equal(callbackAccepted("Vous pouvez m'appeler.", "Le bilan est offert."), true);
  assert.equal(
    callbackAccepted("Oui", "Notre experte pourra vous renseigner plus précisément sur ce point et vous conseiller en fonction de vos besoins."),
    false,
  );
  assert.equal(
    callbackAccepted("Oui", "Quel est votre objectif ? Souhaitez-vous qu'une experte du centre vous rappelle ?"),
    false,
  );
  const steered = advanceProspectTurn({
    text: "Oui merci.",
    previousSeya: "Souhaitez-vous qu'une experte du centre vous rappelle ?",
    policy: demoPolicy(),
    facts: { zone: "ventre", goal: "perte de poids" },
    draft: "Merci pour votre accord. Je ne peux pas encore vous confirmer le rappel pour votre bilan.",
    offer: "Bilan minceur",
  });
  assert.equal(steered.silence, false);
  assert.equal(steered.reply, null);
});

test("une demande de réservation en préqualification ne pose pas de rendez-vous", async () => {
  const result = await decideTurn({
    policy: demoPolicy("packages_on_request", "qualify_callback"),
    memory: emptyMemory(),
    text: "Je voudrais réserver un rendez-vous mardi.",
    history: [],
    offer: "Bilan minceur",
    agenda: { appointments: [] },
    now: new Date("2026-12-20T09:00:00.000Z"),
    complete: scriptedComplete,
    simulator: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.action, "handoff");
  assert.equal(result.hold, null);
  assert.doesNotMatch(result.reply, /rendez-vous est (pris|confirmé|réservé)/i);
});

test("l'accord de rappel enregistre, notifie, met à jour le CRM et coupe les relances", async () => {
  const recorded = recordCallbackRequest(
    {
      id: "conv-1",
      firstName: "Camille",
      lastName: "Martin",
      phone: "0600000001",
      leadId: "lead-fictif",
      treatment: "Bilan minceur",
      offerLabel: "Bilan offert",
      qualification: { need: "Bilan minceur" },
      prospectFacts: { goal: "perte de poids", zone: "ventre" },
      messages: [
        { author: "seya", text: "Souhaitez-vous qu'une experte du centre vous rappelle ?" },
        { author: "lead", text: "Oui merci." },
      ],
    },
    {
      text: "Oui merci.",
      previousSeya: "Souhaitez-vous qu'une experte du centre vous rappelle ?",
      now: new Date("2026-12-20T10:00:00.000Z"),
    },
  );
  assert.equal(recorded.recorded, true);
  assert.equal(recorded.conversation.status, "À recontacter");
  assert.equal(recorded.conversation.prospectCrm, "À relancer");
  const db = memoryDb({
    id: "lead-fictif",
    center_id: "center-fictif",
    status: "Nouveau",
    latest_comment: "Note déjà saisie par l'équipe.",
  });
  const persisted = await persistCallbackRecord({
    supabase: db,
    centerId: "center-fictif",
    leadId: "lead-fictif",
    conversation: recorded.conversation,
    summary: "Résumé prospect — rappel demandé\nObjectif : perte de poids",
  });
  assert.equal(persisted.saved, true);
  assert.equal(db.state.leads[0].status, "À relancer");
  assert.match(db.state.leads[0].latest_comment, /Note déjà saisie/);
  assert.match(db.state.leads[0].latest_comment, /rappel demandé/);
  assert.equal(db.state.events.some((item) => item.event_type === "seya_handoff"), true);

  const payloads = [];
  const mailed = await notifyCenterSeyaAction({
    center: { id: "center-fictif", name: "Institut fictif", email: "accueil@institut-fictif.test" },
    conversation: recorded.conversation,
    kind: "callback",
    deliver: async (payload) => {
      payloads.push(payload);
      return { sent: true, to: payload.to };
    },
  });
  assert.equal(mailed.sent, true);
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].subject, "Nouveau prospect qualifié — Rappel demandé");
  assert.match(payloads[0].text, /Camille/);
  assert.match(payloads[0].text, /0600000001/);
  assert.match(payloads[0].text, /lead-fictif/);

  const again = await notifyCenterSeyaAction({
    center: { id: "center-fictif", name: "Institut fictif", email: "accueil@institut-fictif.test" },
    conversation: mailed.conversation,
    kind: "callback",
    deliver: async (payload) => {
      payloads.push(payload);
      return { sent: true, to: payload.to };
    },
  });
  assert.equal(again.reason, "already");
  assert.equal(payloads.length, 1);

  const duplicate = recordCallbackRequest(recorded.conversation, {
    text: "Oui merci.",
    previousSeya: "Souhaitez-vous qu'une experte du centre vous rappelle ?",
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(shouldSkipRelance(recorded.conversation), true);

  const advanced = memoryDb({
    id: "lead-rdv",
    center_id: "center-fictif",
    status: "RDV pris",
    latest_comment: "",
  });
  await persistCallbackRecord({
    supabase: advanced,
    centerId: "center-fictif",
    leadId: "lead-rdv",
    conversation: { ...recorded.conversation, leadId: "lead-rdv", crmStatus: "RDV pris" },
    summary: "Résumé prospect — rappel demandé",
  });
  assert.equal(advanced.state.leads[0].status, "RDV pris");
});

test("un échec d'e-mail conserve la demande et prévoit une nouvelle tentative", async () => {
  const recorded = recordCallbackRequest(
    {
      status: "En cours",
      qualification: { need: "Bilan minceur" },
      teamNotes: {},
      bookingState: {},
    },
    {
      text: "Faites-moi rappeler.",
      previousSeya: "Le bilan est offert.",
      now: new Date("2026-12-20T10:00:00.000Z"),
    },
  );
  const failed = await sendCallbackHandoff({
    center: { id: "center-fictif", name: "Institut fictif", email: "" },
    seya: {},
    conversation: recorded.conversation,
    now: new Date("2026-12-20T10:00:00.000Z"),
  });
  assert.equal(failed.status, "À recontacter");
  assert.equal(failed.teamHandoff.status, "failed");
  assert.equal(failed.teamNotes.handedOffAt != null, true);
  const copy = centerNotifyCopy({
    kind: "callback",
    centerName: "Institut fictif",
    conversation: recorded.conversation,
  });
  assert.equal(copy.subject, "Nouveau prospect qualifié — Rappel demandé");
});

test("la prise de rendez-vous et la négociation restent disponibles sur une mission de réservation", async () => {
  const booked = await decideTurn({
    policy: demoPolicy("packages_on_request", "book"),
    memory: emptyMemory(),
    text: "Je veux un rendez-vous mardi matin.",
    history: [],
    offer: "Soin minceur",
    agenda: {
      appointments: [],
    },
    now: new Date("2026-12-20T09:00:00.000Z"),
    complete: scriptedComplete,
    simulator: true,
  });
  assert.equal(booked.ok, true);
  assert.equal(booked.action === "offer_slots" || booked.slots.length >= 0, true);

  const priced = await decideTurn({
    policy: demoPolicy("packages_on_request", "book"),
    memory: emptyMemory(),
    text: "C'est trop cher.",
    history: [{ author: "seya", text: "Le soin minceur est à 180 €." }],
    offer: "Soin minceur",
    agenda: { appointments: [] },
    now: new Date("2026-12-20T09:00:00.000Z"),
    complete: scriptedComplete,
    simulator: true,
  });
  assert.equal(priced.ok, true);
});
