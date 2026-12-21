const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const { TEAM_QUESTION_REPLY } = require("./center-knowledge");
const { notifyCenterSeyaAction } = require("./center-notify");
const { travelFromText } = require("./catchment");
const { withLeadPause } = require("./lead-pause");
const {
  advanceProspectTurn,
  applyProspectStatus,
  applySteeredTurn,
  pendingQuestionToSend,
  syncHandoffRecord,
} = require("./prospect-turn");
const { shouldSkipRelance } = require("./relance-rules");
const { policyFromCenter } = require("./v2/policy");

const COVERAGE = "Les soins minceur esthétiques ne sont pas pris en charge par la Sécurité sociale.";
const OFFER = "Bilan minceur";
const WELCOME = "Vous avez fait une demande pour notre offre. Qu'aimeriez-vous améliorer au niveau de votre silhouette et sur quelle zone ?";
const SUMMARY = [
  "Résumé prospect — Camille",
  "Intervention du centre nécessaire",
  "- Objectif : perte de poids, zone prioritaire ventre.",
  "- Plusieurs régimes essayés sans résultat déclaré.",
  "- Réside à Valbonne, à environ 80 km selon elle.",
  "- Demande des renseignements sur les tarifs et le remboursement.",
  "- Souhaite connaître l'adresse du centre.",
].join("\n");

function demoCenter({ address = true, brief = COVERAGE, pricing, extras } = {}) {
  return {
    id: "center-demo",
    name: "Centre Démo",
    email: "centre-demo@example.com",
    phone: "0400000000",
    address_line1: address ? "12 rue des Tilleuls" : "",
    postal_code: address ? "69001" : "",
    city: address ? "Lyon" : "",
    settings: {
      agenda: {
        hours: [{ weekday: 1, startTime: "10:15", endTime: "18:45", closed: false }],
      },
      public: {
        center: address ? { address: "ancienne adresse" } : {},
        services: [],
      },
      seya: {
        centerProfile: {
          extras: extras === undefined ? "Parking gratuit dans la cour." : extras,
          supportPhone: "0499999999",
        },
        treatmentBriefs: [
          {
            name: OFFER,
            brief,
            pricing: pricing === undefined
              ? { bilan: "offert", discovery: "offerte", package: "890 €" }
              : pricing,
          },
        ],
      },
    },
  };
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
            const row = {
              id: `event-${state.events.length + 1}`,
              created_at: "2026-12-17T12:00:00.000Z",
              ...ctx.payload,
            };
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
            state.events.push({
              id: `event-${state.events.length + 1}`,
              created_at: "2026-12-17T12:00:00.000Z",
              ...ctx.payload,
            });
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

const SCRIPT = [
  ["Oui merci", ""],
  ["Le ventre", ""],
  ["Perdre du poids", "Quels jours vous conviendraient pour venir ?"],
  ["Je suis de Valbonne à 80 km du centre", "Quels jours vous conviendraient pour venir ?"],
  ["Plein de régime mais rien perdu", "Quels jours vous conviendraient pour venir ?"],
  ["C est pris en charge par la sécurité sociale ou il faut payer ?", "Je vais vérifier auprès de l'équipe si la Sécurité sociale peut prendre en charge ce parcours."],
  ["Et combien ?", "Je vais vérifier auprès de l'équipe."],
  ["Vous êtes où ?", "Je n'ai pas l'adresse exacte du centre."],
  ["Oui bien sur", "Je vais demander à l'équipe de la vérifier."],
  ["Ok", "On laisse les créneaux de côté pour le moment."],
  ["Oui bien sur, c est pas urgent. Merci", "On laisse les créneaux de côté pour le moment."],
  ["Oui bien sur", "Entendu, on laisse les créneaux de côté."],
  ["Oui, aucun créneau ok", "Bien compris, je ne vous proposerai pas de créneau."],
];

function replay(policy) {
  let previous = WELCOME;
  let facts = null;
  const replies = [];
  const turns = [];
  for (const [text, draft] of SCRIPT) {
    const steered = advanceProspectTurn({
      text,
      previousSeya: previous,
      policy,
      facts,
      draft,
      status: turns.at(-1)?.crmStatus || "Nouveau",
      firstName: "Camille",
      offer: OFFER,
    });
    facts = steered.facts;
    const reply = steered.silence ? "" : steered.reply || "";
    replies.push(reply);
    turns.push(steered);
    if (reply) {
      previous = reply;
    }
  }
  return { replies, turns, facts };
}

test("merci garde un rendez-vous ou un devis ouvert, et l'intérêt reprend", () => {
  const policy = policyFromCenter(demoCenter());
  const booking = advanceProspectTurn({
    text: "Merci",
    previousSeya: "Je vous propose jeudi à 10:15.",
    policy,
    facts: { zone: "ventre", goal: "perte de poids", travel: "yes" },
    bookingOpen: true,
    status: "RDV proposé",
    offer: OFFER,
  });
  assert.equal(booking.reply, null);
  assert.equal(booking.crmStatus, null);
  assert.equal(booking.pause, null);
  assert.equal(booking.facts.closed, false);
  const quote = advanceProspectTurn({
    text: "Merci beaucoup",
    previousSeya: "Le forfait est à 890 €.",
    policy,
    facts: { askedPrice: true },
    commercialOpen: true,
    status: "Devis",
    offer: OFFER,
  });
  assert.equal(quote.crmStatus, null);
  assert.equal(quote.facts.closed, false);
  const resumed = advanceProspectTurn({
    text: "Finalement oui, je suis intéressée",
    previousSeya: "Je reste disponible si cela change.",
    policy,
    facts: { travel: "no", closed: true },
    status: "Reviendra vers nous",
    offer: OFFER,
  });
  assert.equal(resumed.clearPause, true);
  assert.equal(resumed.facts.closed, false);
  assert.notEqual(resumed.crmStatus, "Prospect perdu");
});

test("vivre loin ne ferme pas, et un tarif inventé ne part pas", () => {
  const policy = policyFromCenter(demoCenter());
  const far = advanceProspectTurn({
    text: "J'habite loin, à 80 km",
    previousSeya: "Quel est votre objectif ?",
    policy,
    facts: { zone: "ventre", goal: "perte de poids" },
    status: "Nouveau",
    offer: OFFER,
  });
  assert.notEqual(far.crmStatus, "Hors zone");
  assert.notEqual(far.crmStatus, "Prospect perdu");
  assert.match(far.reply || "", /déplacer|80/);
  const invented = advanceProspectTurn({
    text: "C'est combien ?",
    previousSeya: "Bonjour.",
    policy,
    draft: "C'est 50 € et c'est remboursé, au 4 rue de la Paix.",
    offer: OFFER,
  });
  assert.doesNotMatch(invented.reply || "", /50/);
  assert.doesNotMatch(invented.reply || "", /rue de la Paix/);
  assert.match(invented.reply || "", /offert/);
  assert.doesNotMatch(invented.reply || "", /890/);
});

test("une distance déclarée prime sur une commune inconnue", () => {
  const far = travelFromText("Je suis de Valbonne à 80 km du centre", "Lyon", "12 rue des Tilleuls, 69001, Lyon");
  assert.equal(far.far, true);
  assert.equal(far.km, 80);
  assert.equal(far.label, "Valbonne");
  const near = travelFromText("Je suis de Villeurbanne à 10 km", "Lyon", "12 rue des Tilleuls, 69001, Lyon");
  assert.equal(near.far, false);
  assert.equal(near.km, 10);
});

test("la fiche fournit l'adresse, les horaires, le téléphone et le stationnement", () => {
  const policy = policyFromCenter(demoCenter());
  assert.equal(policy.address, "12 rue des Tilleuls, 69001, Lyon");
  assert.equal(policy.phone, "0400000000");
  const hours = advanceProspectTurn({
    text: "Quels sont vos horaires ?",
    previousSeya: "Bonjour.",
    policy,
    offer: OFFER,
  });
  const phone = advanceProspectTurn({
    text: "Quel est votre numéro ?",
    previousSeya: "Bonjour.",
    policy,
    offer: OFFER,
  });
  const parking = advanceProspectTurn({
    text: "Y a-t-il un parking ?",
    previousSeya: "Bonjour.",
    policy,
    offer: OFFER,
  });
  assert.match(hours.reply, /10:15/);
  assert.match(hours.reply, /18:45/);
  assert.match(phone.reply, /0400000000/);
  assert.match(parking.reply, /Parking gratuit dans la cour/);
  assert.equal(hours.handoff, null);
  assert.equal(phone.handoff, null);
  assert.equal(parking.handoff, null);
});

test("une personne proche n'est pas arrêtée, une fiche sans info pratique part au centre", () => {
  const policy = policyFromCenter(demoCenter());
  const near = advanceProspectTurn({
    text: "Je suis de Villeurbanne à 10 km du centre",
    previousSeya: "Quel est votre objectif ?",
    policy,
    facts: { zone: "ventre", goal: "perte de poids", promptedGoal: true },
    offer: OFFER,
  });
  assert.equal(near.facts.travel, "yes");
  assert.equal(near.blockBooking, false);
  assert.equal(near.reply, null);
  const missing = advanceProspectTurn({
    text: "Y a-t-il un parking ?",
    previousSeya: "Bonjour.",
    policy: policyFromCenter(demoCenter({ extras: "" })),
    offer: OFFER,
    firstName: "Camille",
  });
  assert.equal(missing.reply, TEAM_QUESTION_REPLY);
  assert.equal(missing.handoff.key, "intervention");
});

test("la conversation est répondue depuis la fiche, sans créneau ni promesse", () => {
  const policy = policyFromCenter(demoCenter());
  const { replies, turns } = replay(policy);
  assert.match(replies[0], /zone/i);
  assert.match(replies[1], /objectif/i);
  assert.doesNotMatch(replies[1], /ventre/i);
  assert.match(replies[2], /distance/i);
  assert.match(replies[3], /Valbonne/);
  assert.match(replies[3], /80/);
  assert.match(replies[3], /déplacer/);
  assert.doesNotMatch(replies[3], /jour/i);
  assert.match(replies[4], /régimes/);
  assert.doesNotMatch(replies[4], /déplacer|jour/i);
  assert.equal(replies[5], COVERAGE);
  assert.match(replies[6], /offert/);
  assert.doesNotMatch(replies[6], /890/);
  assert.doesNotMatch(replies[6], /créneau/);
  assert.match(replies[7], /12 rue des Tilleuls/);
  assert.match(replies[8], /Je reste disponible/);
  assert.deepEqual(replies.slice(9), ["", "", "", ""]);
  for (const reply of replies) {
    assert.doesNotMatch(reply, /je vais v[eé]rifier|je n'ai pas l'adresse|je vais demander|cr[eé]neau|quels jours/i);
  }
  assert.equal(replies.filter((reply) => /déplacer/.test(reply)).length, 1);
  assert.equal(replies.filter((reply) => /Je reste disponible/.test(reply)).length, 1);
  assert.equal(turns.every((turn) => turn.handoff == null), true);
  assert.equal(turns[3].blockBooking, true);
  assert.equal(turns[6].blockBooking, true);
  assert.equal(turns[3].facts.zone, "ventre");
  assert.equal(turns[3].facts.goal, "perte de poids");
  assert.equal(turns[8].crmStatus, "Reviendra vers nous");
  assert.equal(shouldSkipRelance(withLeadPause({ messages: [], status: "En cours" }, turns[3].pause)), true);
  assert.equal(shouldSkipRelance(withLeadPause({ messages: [], status: "En cours" }, turns[8].pause)), true);
});

test("une information absente produit un seul e-mail, une seule notification et le résumé", async () => {
  const center = demoCenter({ address: false, brief: "", pricing: {} });
  const policy = policyFromCenter(center);
  const db = memoryDb({ id: "lead-1", center_id: "center-demo", status: "Nouveau" });
  let previous = WELCOME;
  let facts = null;
  let status = "Nouveau";
  let savedQuestion = null;
  const payloads = [];
  for (const [text, draft] of SCRIPT) {
    const steered = advanceProspectTurn({
      text,
      previousSeya: previous,
      policy,
      facts,
      draft,
      status,
      firstName: "Camille",
      offer: OFFER,
    });
    const existing = { teamNotes: savedQuestion ? { question: savedQuestion } : {} };
    const conversation = {
      ...existing,
      prospectFacts: steered.facts,
      firstName: "Camille",
      phone: "0600000000",
      messages: [{ author: "seya", text: draft || previous }],
    };
    const reply = applySteeredTurn(conversation, draft, steered);
    facts = conversation.prospectFacts;
    if (conversation.teamNotes?.question?.handoff) {
      facts = await syncHandoffRecord({
        supabase: db,
        centerId: center.id,
        leadId: "lead-1",
        summary: conversation.teamNotes.question.text,
        facts,
      });
      conversation.prospectFacts = facts;
    }
    const pending = pendingQuestionToSend(existing, conversation);
    if (pending) {
      const mailed = await notifyCenterSeyaAction({
        center,
        conversation,
        kind: "question",
        deliver: async (payload) => {
          payloads.push(payload);
          return { sent: true, to: payload.to };
        },
      });
      assert.equal(mailed.sent, true);
      savedQuestion = { ...conversation.teamNotes.question, status: "sent" };
      facts = { ...facts, handoffMailed: true };
    } else if (conversation.teamNotes?.question) {
      savedQuestion = conversation.teamNotes.question;
    }
    if (steered.crmStatus) {
      const written = await applyProspectStatus({
        supabase: db,
        centerId: center.id,
        leadId: "lead-1",
        status: steered.crmStatus,
      });
      if (written) {
        status = written.status;
      }
    }
    if (reply) {
      previous = reply;
    }
  }
  const handoffs = db.state.events.filter((item) => item.event_type === "seya_handoff");
  assert.equal(payloads.length, 1);
  assert.equal(handoffs.length, 1);
  assert.match(payloads[0].text, /0600000000/);
  assert.match(payloads[0].text, /Valbonne/);
  assert.match(payloads[0].text, /Intervention du centre nécessaire/);
  assert.equal(handoffs[0].note, SUMMARY);
  assert.equal(db.state.leads[0].latest_comment, SUMMARY);
  assert.equal(db.state.leads[0].status, "Reviendra vers nous");
  assert.equal(shouldSkipRelance(withLeadPause({ messages: [], status }, { at: "2026-12-17T12:00:00.000Z", reason: "cloture", text: "ok" })), true);
});

test("une note déjà écrite par le centre n'est pas remplacée", async () => {
  const db = memoryDb({
    id: "lead-1",
    center_id: "center-demo",
    status: "Nouveau",
    latest_comment: "Note de la secrétaire",
  });
  await syncHandoffRecord({
    supabase: db,
    centerId: "center-demo",
    leadId: "lead-1",
    summary: SUMMARY,
    facts: {},
  });
  assert.match(db.state.leads[0].latest_comment, /^Note de la secrétaire/);
  assert.match(db.state.leads[0].latest_comment, /Résumé prospect/);
  assert.equal(db.state.events.length, 1);
});

test("un rendez-vous déjà pris ne revient pas à un statut commercial", async () => {
  const db = memoryDb({ id: "lead-1", center_id: "center-demo", status: "RDV pris" });
  const written = await applyProspectStatus({
    supabase: db,
    centerId: "center-demo",
    leadId: "lead-1",
    status: "Reviendra vers nous",
  });
  assert.equal(written, null);
  assert.equal(db.state.leads[0].status, "RDV pris");
  assert.equal(db.state.events.length, 0);
});

test("une réponse factuelle retire une promesse, une question laissée au modèle reste transmissible", () => {
  const kept = {
    teamNotes: { question: { text: "question médicale", at: "2026-12-17T12:00:00.000Z", status: "pending" } },
    messages: [{ author: "seya", text: "Je transmets votre question à l'équipe du centre." }],
  };
  const untouched = advanceProspectTurn({
    text: "J'ai une question sur le protocole",
    previousSeya: "Bonjour.",
    policy: policyFromCenter(demoCenter()),
    offer: OFFER,
  });
  applySteeredTurn(kept, kept.messages[0].text, untouched);
  assert.equal(kept.teamNotes.question.status, "pending");

  const replaced = {
    teamNotes: { question: { text: "adresse", at: "2026-12-17T12:00:00.000Z", status: "pending" } },
    messages: [{ author: "seya", text: "Je n'ai pas l'adresse exacte du centre." }],
  };
  const factual = advanceProspectTurn({
    text: "Vous êtes où ?",
    previousSeya: "Bonjour.",
    policy: policyFromCenter(demoCenter()),
    offer: OFFER,
    firstName: "Camille",
  });
  applySteeredTurn(replaced, replaced.messages[0].text, factual);
  assert.equal(replaced.teamNotes.question, undefined);
  assert.match(replaced.messages[0].text, /12 rue des Tilleuls/);
});

test("un devis, un no-show ou une annulation laissent Seya répondre", () => {
  const policy = policyFromCenter(demoCenter());
  const objection = advanceProspectTurn({
    text: "C'est chère",
    previousSeya: "Je souhaitais faire un petit point avec vous concernant le devis.",
    policy,
    status: "Devis",
    commercialOpen: true,
    offer: OFFER,
    draft: "Je comprends. Le centre peut en parler avec vous.",
  });
  assert.equal(objection.silence, false);
  assert.equal(objection.reply, null);
  assert.equal(
    shouldSkipRelance({ crmStatus: "Devis", messages: [], status: "En cours" }, {}),
    true,
  );
  assert.equal(
    shouldSkipRelance({ crmStatus: "No show", messages: [], status: "En cours" }, {}),
    true,
  );

  for (const status of ["Devis", "No show", "Annulation"]) {
    const price = advanceProspectTurn({
      text: "Bonjour je voudrais avoir Cryo de ventre et je voudrais savoir le tarif",
      previousSeya: "Bonjour, bienvenue.",
      policy,
      status,
      commercialOpen: true,
      offer: OFFER,
      firstName: "Camille",
    });
    assert.equal(price.silence, false, status);
    assert.match(price.reply, /offert/i);
    assert.doesNotMatch(price.reply, /890/);
    const missing = advanceProspectTurn({
      text: "Je voudrais savoir le tarif",
      previousSeya: "Bonjour.",
      policy: policyFromCenter(demoCenter({ pricing: {} })),
      status,
      commercialOpen: true,
      offer: OFFER,
      firstName: "Camille",
    });
    assert.equal(missing.silence, false, status);
    assert.equal(missing.reply, TEAM_QUESTION_REPLY);
    assert.doesNotMatch(missing.reply, /fiche|réglage|pas cette information|pas disponible/i);
  }
});

test("un brouillon inventé sans sujet manquant ne parle jamais de la fiche", () => {
  const invented = advanceProspectTurn({
    text: "Est-ce que ça marche vraiment ?",
    previousSeya: "Bonjour.",
    policy: policyFromCenter(demoCenter()),
    draft: "Je vous garantis un résultat, c'est 50 €.",
    offer: OFFER,
    firstName: "Camille",
  });
  assert.equal(invented.reply, TEAM_QUESTION_REPLY);
  assert.doesNotMatch(invented.reply, /fiche|réglage|pas cette information|pas disponible/i);
  assert.equal(invented.handoff.key, "intervention");
});

test("les besoins visage déjà dits ne sont pas redemandés", () => {
  const policy = policyFromCenter(demoCenter());
  const first = advanceProspectTurn({
    text: "Le visage, grain de peau, boutons, points noirs et rides",
    previousSeya: "Quelle zone souhaitez-vous travailler en priorité ?",
    policy,
    offer: "Soin visage",
    history: [
      { author: "seya", text: "Quelle zone souhaitez-vous travailler en priorité ?" },
      { author: "lead", text: "Le visage, grain de peau, boutons, points noirs et rides" },
    ],
  });
  assert.match(first.facts.goal, /grain de peau/);
  assert.match(first.facts.goal, /boutons/);
  assert.match(first.facts.goal, /points noirs/);
  assert.match(first.facts.goal, /rides/);
  assert.doesNotMatch(first.reply || "", /objectif/i);

  const again = advanceProspectTurn({
    text: "Oui",
    previousSeya: "Je vous explique le soin visage.",
    policy,
    facts: first.facts,
    offer: "Soin visage",
    history: [
      { author: "lead", text: "Le visage, grain de peau, boutons, points noirs et rides" },
      { author: "seya", text: "Je vous explique le soin visage." },
      { author: "lead", text: "Oui" },
    ],
  });
  assert.match(again.facts.goal, /grain de peau/);
  assert.match(again.facts.goal, /rides/);
  assert.doesNotMatch(again.reply || "", /Quel est votre objectif/);
});

test("une phrase technique du modèle est remplacée par l'orientation experte", () => {
  const steered = advanceProspectTurn({
    text: "Vous utilisez quel appareil pour les pores ?",
    previousSeya: "Bonjour.",
    policy: policyFromCenter(demoCenter()),
    draft: "Cette information n'est pas dans la fiche du centre.",
    offer: "Soin visage",
    firstName: "Camille",
  });
  assert.equal(steered.reply, TEAM_QUESTION_REPLY);
  const conversation = { messages: [{ author: "seya", text: "Cette information n'est pas dans la fiche du centre." }] };
  const reply = applySteeredTurn(conversation, "Cette information n'est pas dans la fiche du centre.", steered);
  assert.equal(reply, TEAM_QUESTION_REPLY);
});

test("le parcours WhatsApp et la cloche lisent la même intervention", () => {
  const whatsapp = fs.readFileSync(require.resolve("./whatsapp.js"), "utf8");
  const notifications = fs.readFileSync(require.resolve("../../lib/center-notifications.ts"), "utf8");
  assert.match(whatsapp, /advanceProspectTurn/);
  assert.match(whatsapp, /syncHandoffRecord/);
  assert.match(whatsapp, /pendingQuestionToSend/);
  assert.match(whatsapp, /applyProspectStatus/);
  assert.match(notifications, /event_type", "seya_handoff"/);
  assert.match(notifications, /Intervention du centre nécessaire/);
});
