const assert = require("node:assert/strict");
const test = require("node:test");
const { quoteSendBlock, selectQuoteSends, sendDueQuoteFollowUps, sendOneQuoteFollowUp } = require("./quote-due");
const {
  advanceQuoteSheet,
  buildQuoteSheet,
  draftFromQuote,
  latestDueQuotes,
  quoteFacts,
  quotePublicSummary,
  quoteRights,
  serializeQuoteSheet,
} = require("./quote-sheet");

const NOW = new Date("2026-12-16T09:00:00.000Z");

function grantedSeya(extra = {}) {
  return {
    modules: {
      manual: { quotes: true, negotiation: extra.negotiation === true },
    },
    negotiation: {
      enabled: extra.enabled !== false,
      commercialEnabled: extra.commercial === true,
      maxDiscountPercent: extra.maxDiscountPercent ?? 15,
      freeSessions: extra.freeSessions ?? 2,
      paymentOptions: "Règlement en 4 fois.",
      followups: [
        { afterDays: 4, message: "Votre devis est toujours disponible.", template: "devis_relance_centre" },
        { afterDays: 10, message: "" },
        { afterDays: 18, message: "Dernier message du centre." },
      ],
    },
  };
}

test("un centre sans l'option n'ouvre pas le suivi", () => {
  const rights = quoteRights({ negotiation: { enabled: true, maxDiscountPercent: 20 } });
  assert.equal(rights.quotes, false);
  assert.equal(rights.followEnabled, false);
  const sheet = buildQuoteSheet({
    draft: { care: "Laser", amount: "890", sessions: "6", seyaFollow: true },
    rights,
    now: NOW,
  });
  assert.equal(sheet.seyaFollow, false);
  assert.equal(sheet.nextDueOn, "");
  assert.equal(sheet.maxDiscountPercent, 0);
});

test("le devis reprend les délais et les plafonds du centre", () => {
  const rights = quoteRights(grantedSeya({ negotiation: true, commercial: true }));
  const sheet = buildQuoteSheet({
    draft: {
      care: "Laser jambes",
      amount: "890",
      sessions: "6",
      payment: "4 fois",
      comment: "Compare avec un autre institut",
      seyaFollow: true,
    },
    rights,
    now: NOW,
  });
  assert.equal(sheet.seyaFollow, true);
  assert.deepEqual(sheet.followups.map((item) => item.afterDays), [4, 10, 18]);
  assert.equal(sheet.nextDueOn, "2026-12-20");
  assert.equal(sheet.nextMessage, "Votre devis est toujours disponible.");
  assert.equal(sheet.maxDiscountPercent, 15);
  assert.equal(sheet.freeSessions, 2);
  assert.equal(sheet.amount, 890);
  assert.equal(sheet.sessions, 6);
});

test("la négociation reste fermée si le centre ne l'a pas autorisée", () => {
  const rights = quoteRights(grantedSeya({ commercial: false }));
  assert.equal(rights.commercial, false);
  assert.equal(rights.maxDiscountPercent, 0);
  assert.equal(rights.freeSessions, 0);
  const sheet = buildQuoteSheet({
    draft: { care: "Visage", amount: "49", seyaFollow: false },
    rights,
    now: NOW,
  });
  assert.equal(sheet.nextDueOn, "");
  assert.equal(sheet.commercial, false);
});

test("la date choisie fixe la première relance et le devis reste lisible", () => {
  const rights = quoteRights(grantedSeya({ negotiation: true, commercial: true }));
  const sheet = buildQuoteSheet({
    draft: {
      care: "Cure laser",
      amount: "890",
      included: "6 séances et le bilan",
      payment: "4 fois",
      comment: "Prix jugé élevé",
      details: "Disponible le mardi",
      firstFollowOn: "2026-12-18",
      seyaFollow: true,
    },
    rights,
    now: NOW,
  });
  assert.equal(sheet.nextDueOn, "2026-12-18");
  assert.equal(sheet.firstFollowOn, "2026-12-18");
  assert.equal(sheet.included, "6 séances et le bilan");
  assert.equal(sheet.details, "Disponible le mardi");
  const facts = quoteFacts(sheet);
  assert.match(facts, /Cure laser/);
  assert.match(facts, /890/);
  assert.match(facts, /Prix jugé élevé/);
  const summary = quotePublicSummary(serializeQuoteSheet(sheet));
  assert.match(summary, /Soin ou cure : Cure laser/);
  assert.match(summary, /Montant du devis : 890 €/);
  assert.match(summary, /Prestations comprises : 6 séances et le bilan/);
  assert.match(summary, /Modalités de paiement : 4 fois/);
  assert.match(summary, /Objections : Prix jugé élevé/);
  assert.match(summary, /Commentaire : Disponible le mardi/);
  assert.match(summary, /Suivi Seya actif/);
  assert.match(summary, /Prochaine relance : 18\/12\/2026/);
  assert.doesNotMatch(summary, /Votre devis est toujours disponible/);
  assert.doesNotMatch(summary, /followups|nextMessage|maxDiscount|template|Remise maximale/);
  assert.doesNotMatch(summary, /\{/);
  const closed = buildQuoteSheet({
    draft: { care: "Cure laser", firstFollowOn: "2026-12-18", seyaFollow: false },
    rights,
    now: NOW,
  });
  assert.equal(closed.nextDueOn, "");
  assert.equal(closed.firstFollowOn, "");
  const inactive = quotePublicSummary(closed);
  assert.match(inactive, /Suivi Seya inactif/);
  assert.doesNotMatch(inactive, /Prochaine relance/);
});

test("un devis déjà enregistré préremplit la fenêtre", () => {
  const rights = quoteRights(grantedSeya());
  const stored = buildQuoteSheet({
    draft: { care: "Épilation", amount: "300", sessions: "4", payment: "3 fois", comment: "Hésite sur le prix", seyaFollow: true },
    rights,
    now: NOW,
  });
  const draft = draftFromQuote(stored, { treatment: "Autre", dealAmount: 10 }, rights);
  assert.equal(draft.care, "Épilation");
  assert.equal(draft.amount, "300");
  assert.equal(draft.sessions, "4");
  assert.equal(draft.payment, "3 fois");
  assert.equal(draft.comment, "Hésite sur le prix");
  assert.equal(draft.seyaFollow, true);
});

test("la file ne retient que le dernier devis échu de ce prospect", () => {
  const older = { care: "Ancien", seyaFollow: true, sentCount: 0, nextDueOn: "2026-12-10", nextMessage: "Ancien message", followups: [] };
  const newer = { care: "Actuel", seyaFollow: true, sentCount: 0, nextDueOn: "2026-12-20", nextMessage: "Plus tard", followups: [] };
  const due = latestDueQuotes(
    [
      { id: "new", lead_id: "lead-1", center_id: "a", created_at: "2026-12-16T12:00:00Z", to_value: "2026-12-20", note: JSON.stringify(newer) },
      { id: "old", lead_id: "lead-1", center_id: "a", created_at: "2026-12-10T12:00:00Z", to_value: "2026-12-10", note: JSON.stringify(older) },
      { id: "other", lead_id: "lead-2", center_id: "b", created_at: "2026-12-12T12:00:00Z", to_value: "2026-12-12", note: JSON.stringify(older) },
    ],
    "2026-12-16",
  );
  assert.equal(due.length, 1);
  assert.equal(due[0].leadId, "lead-2");
});

test("l'échéance envoie le message du centre puis passe au palier suivant", async () => {
  const rights = quoteRights(grantedSeya({ negotiation: true, commercial: true }));
  const sheet = buildQuoteSheet({
    draft: { care: "Laser", amount: "890", sessions: "6", seyaFollow: true },
    rights,
    now: new Date("2026-12-12T09:00:00.000Z"),
  });
  assert.equal(sheet.nextDueOn, "2026-12-16");
  const calls = [];
  const updates = [];
  const tables = [];
  const supabase = fakeDb({
    centers: [
      { id: "closed", name: "Fermé", modules: {}, negotiation: { enabled: true } },
      {
        id: "open",
        name: "Ouvert",
        modules: grantedSeya({ negotiation: true, commercial: true }).modules,
        negotiation: grantedSeya({ negotiation: true, commercial: true }).negotiation,
      },
    ],
    events: [
      {
        id: "event-1",
        center_id: "open",
        lead_id: "lead-1",
        to_value: sheet.nextDueOn,
        note: serializeQuoteSheet(sheet),
        created_at: "2026-12-12T10:00:00Z",
      },
    ],
    leads: [{ id: "lead-1", center_id: "open", clients: { first_name: "Camille", phone: "+33600000000" } }],
    tables,
    updates,
  });
  const sent = await sendDueQuoteFollowUps({
    supabase,
    now: NOW,
    isQuiet: (center) => center.id === "closed",
    deliver: async (item) => {
      calls.push(item);
      return { sent: true, id: "wamid.test" };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].centerId, "open");
  assert.equal(calls[0].message, "Votre devis est toujours disponible.");
  assert.equal(calls[0].template, "devis_relance_centre");
  assert.equal(calls[0].leadId, "lead-1");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, "quote");
  assert.equal(updates.length, 1);
  assert.equal(updates[0].filters.some((item) => item[0] === "center_id" && item[1] === "open"), true);
  const next = JSON.parse(updates[0].patch.note);
  assert.equal(next.sentCount, 1);
  assert.equal(next.nextDueOn, "2026-12-22");
  assert.equal(next.nextMessage, "");
  assert.equal(next.lastProviderId, "wamid.test");
});

test("une relance sans identifiant Meta n'est pas comptée comme envoyée", async () => {
  const rights = quoteRights(grantedSeya({ negotiation: true, commercial: true }));
  const sheet = buildQuoteSheet({
    draft: { care: "Laser", amount: "890", sessions: "6", seyaFollow: true, firstFollowOn: "2026-12-16" },
    rights,
    now: new Date("2026-12-12T09:00:00.000Z"),
  });
  const calls = [];
  const updates = [];
  const supabase = fakeDb({
    centers: [
      {
        id: "open",
        name: "Ouvert",
        modules: grantedSeya({ negotiation: true, commercial: true }).modules,
        negotiation: grantedSeya({ negotiation: true, commercial: true }).negotiation,
      },
    ],
    events: [
      {
        id: "event-unproven",
        center_id: "open",
        lead_id: "lead-1",
        to_value: sheet.nextDueOn,
        note: serializeQuoteSheet(sheet),
        created_at: "2026-12-12T10:00:00Z",
      },
    ],
    leads: [{ id: "lead-1", center_id: "open", clients: { first_name: "Camille", phone: "+33600000000" } }],
    tables: [],
    updates,
  });
  const sent = await sendDueQuoteFollowUps({
    supabase,
    now: NOW,
    isQuiet: () => false,
    deliver: async (item) => {
      calls.push(item);
      return { sent: true };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(sent.length, 0);
  assert.equal(updates.length, 1);
  const failed = JSON.parse(updates[0].patch.note);
  assert.equal(failed.sentCount || 0, 0);
  assert.match(String(failed.lastSendError), /non confirmé|not_sent|WhatsApp/i);
});

test("l'envoi explicite ne concerne que le prospect demandé et exige un identifiant Meta", async () => {
  const rights = quoteRights(grantedSeya({ negotiation: true, commercial: true }));
  const sheet = buildQuoteSheet({
    draft: { care: "Laser", amount: "1900", seyaFollow: true, firstFollowOn: "2026-12-17" },
    rights,
    now: new Date("2026-12-17T08:00:00.000Z"),
  });
  sheet.sentCount = 1;
  sheet.nextDueOn = "2026-12-24";
  const calls = [];
  const updates = [];
  const supabase = fakeDb({
    centers: [
      {
        id: "clermont",
        name: "Clermont",
        modules: grantedSeya({ negotiation: true, commercial: true }).modules,
        negotiation: grantedSeya({ negotiation: true, commercial: true }).negotiation,
      },
    ],
    events: [
      {
        id: "event-test",
        event_type: "seya_quote",
        center_id: "clermont",
        lead_id: "lead-test",
        to_value: "2026-12-24",
        note: serializeQuoteSheet(sheet),
        created_at: "2026-12-17T15:00:00Z",
      },
      {
        id: "event-other",
        event_type: "seya_quote",
        center_id: "clermont",
        lead_id: "lead-other",
        to_value: "2026-12-17",
        note: serializeQuoteSheet({ ...sheet, care: "Autre" }),
        created_at: "2026-12-17T15:00:00Z",
      },
    ],
    leads: [{ id: "lead-test", center_id: "clermont", status: "Devis", clients: { first_name: "test", phone: "+33600000000" } }],
    tables: [],
    updates,
  });
  const refused = await sendOneQuoteFollowUp({
    supabase,
    centerId: "clermont",
    leadId: "lead-test",
    now: new Date("2026-12-17T16:00:00.000Z"),
    deliver: async (item) => {
      calls.push(item);
      return { sent: true };
    },
  });
  assert.equal(refused.ok, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].leadId, "lead-test");
  assert.equal(updates.length, 0);
  const accepted = await sendOneQuoteFollowUp({
    supabase,
    centerId: "clermont",
    leadId: "lead-test",
    now: new Date("2026-12-17T16:00:00.000Z"),
    deliver: async () => ({ sent: true, id: "wamid.quote" }),
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.providerId, "wamid.quote");
  assert.equal(updates.length, 1);
  const next = JSON.parse(updates[0].patch.note);
  assert.equal(next.sentCount, 1);
  assert.equal(next.lastProviderId, "wamid.quote");
  assert.equal(updates[0].filters.some((item) => item[0] === "id" && item[1] === "event-test"), true);
});

test("un devis recompté sans preuve reprend la date choisie", () => {
  const rights = quoteRights(grantedSeya({ negotiation: true, commercial: true }));
  const previous = buildQuoteSheet({
    draft: { care: "Laser", amount: "890", seyaFollow: true, firstFollowOn: "2026-12-17" },
    rights,
    now: new Date("2026-12-17T08:00:00.000Z"),
  });
  previous.sentCount = 1;
  previous.nextDueOn = "2026-12-24";
  const again = buildQuoteSheet({
    draft: { care: "Laser", amount: "890", seyaFollow: true, firstFollowOn: "2026-12-17" },
    rights,
    previous,
    now: new Date("2026-12-17T16:00:00.000Z"),
  });
  assert.equal(again.sentCount, 0);
  assert.equal(again.nextDueOn, "2026-12-17");
  assert.equal(again.lastProviderId, "");
  previous.lastProviderId = "wamid.kept";
  const kept = buildQuoteSheet({
    draft: { care: "Laser", amount: "890", seyaFollow: true, firstFollowOn: "2026-12-17" },
    rights,
    previous,
    now: new Date("2026-12-17T16:00:00.000Z"),
  });
  assert.equal(kept.sentCount, 1);
  assert.equal(kept.lastProviderId, "wamid.kept");
  assert.notEqual(kept.nextDueOn, "2026-12-17");
});

test("un palier sans texte n'envoie rien et reste à échéance", async () => {
  const sheet = {
    care: "Laser",
    seyaFollow: true,
    sentCount: 1,
    followups: [
      { afterDays: 4, date: "2026-12-16", message: "Premier" },
      { afterDays: 10, date: "2026-12-22", message: "" },
    ],
    nextDueOn: "2026-12-16",
    nextMessage: "",
  };
  const calls = [];
  const updates = [];
  const supabase = fakeDb({
    centers: [
      {
        id: "open",
        name: "Ouvert",
        modules: grantedSeya().modules,
        negotiation: grantedSeya().negotiation,
      },
    ],
    events: [
      {
        id: "event-2",
        center_id: "open",
        lead_id: "lead-1",
        to_value: "2026-12-16",
        note: serializeQuoteSheet(sheet),
        created_at: "2026-12-16T08:00:00Z",
      },
    ],
    leads: [],
    tables: [],
    updates,
  });
  const sent = await sendDueQuoteFollowUps({
    supabase,
    now: NOW,
    isQuiet: () => false,
    deliver: async (item) => {
      calls.push(item);
      return { sent: true, id: "wamid.test" };
    },
  });
  assert.equal(calls.length, 0);
  assert.equal(sent.length, 0);
  assert.equal(updates.length, 0);
});

test("sans modèle approuvé, la relance devis n'appelle pas WhatsApp", async () => {
  const source = grantedSeya({ negotiation: true });
  source.negotiation.followups[0].template = "";
  const rights = quoteRights(source);
  const sheet = buildQuoteSheet({
    draft: { care: "Laser", amount: "890", seyaFollow: true },
    rights,
    now: new Date("2026-12-12T09:00:00.000Z"),
  });
  const calls = [];
  const updates = [];
  const supabase = fakeDb({
    centers: [
      {
        id: "open",
        name: "Ouvert",
        modules: source.modules,
        negotiation: source.negotiation,
      },
    ],
    events: [
      {
        id: "event-3",
        center_id: "open",
        lead_id: "lead-1",
        to_value: sheet.nextDueOn,
        note: serializeQuoteSheet(sheet),
        created_at: "2026-12-12T10:00:00Z",
      },
    ],
    leads: [{ id: "lead-1", center_id: "open", clients: { first_name: "Camille", phone: "+33600000000" } }],
    tables: [],
    updates,
  });
  const sent = await sendDueQuoteFollowUps({
    supabase,
    now: NOW,
    isQuiet: () => false,
    deliver: async (item) => {
      calls.push(item);
      return { sent: true, id: "wamid.test" };
    },
  });
  assert.equal(calls.length, 0);
  assert.equal(sent.length, 0);
  assert.equal(updates.length, 0);
});

test("sans plafond, un devis échu avant aujourd'hui part encore", async () => {
  const rights = quoteRights(grantedSeya({ negotiation: true }));
  const sheet = buildQuoteSheet({
    draft: { care: "Laser", amount: "890", seyaFollow: true },
    rights,
    now: new Date("2026-12-10T09:00:00.000Z"),
  });
  sheet.nextDueOn = "2026-12-15";
  const calls = [];
  const supabase = fakeDb({
    centers: [
      {
        id: "open",
        name: "Ouvert",
        modules: grantedSeya({ negotiation: true }).modules,
        negotiation: grantedSeya({ negotiation: true }).negotiation,
      },
    ],
    events: [
      {
        id: "event-old",
        center_id: "open",
        lead_id: "lead-1",
        to_value: "2026-12-15",
        note: serializeQuoteSheet(sheet),
        created_at: "2026-12-10T10:00:00Z",
      },
    ],
    leads: [{ id: "lead-1", center_id: "open", clients: { first_name: "Camille", phone: "+33600000000" } }],
    tables: [],
    updates: [],
  });
  const sent = await sendDueQuoteFollowUps({
    supabase,
    now: NOW,
    isQuiet: () => false,
    deliver: async (item) => {
      calls.push(item);
      return { sent: true, id: "wamid.test" };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(sent.length, 1);
});

test("deux centres dus le même jour partagent le plafond, sans vider la file d'un seul", () => {
  const items = [
    { centerId: "a", dueOn: "2026-12-16" },
    { centerId: "a", dueOn: "2026-12-16" },
    { centerId: "a", dueOn: "2026-12-16" },
    { centerId: "b", dueOn: "2026-12-16" },
    { centerId: "b", dueOn: "2026-12-15" },
  ];
  const picked = selectQuoteSends(items, "2026-12-16", { total: 20, perCenter: 2 });
  assert.equal(picked.length, 3);
  assert.equal(picked.filter((item) => item.centerId === "a").length, 2);
  assert.equal(picked.filter((item) => item.centerId === "b").length, 1);
});

test("un devis déjà vendu ou un arrêt ne partent pas", async () => {
  assert.equal(quoteSendBlock("Vendu"), "vendu");
  assert.equal(quoteSendBlock("Pas intéressé"), "arret");
  assert.equal(quoteSendBlock("Devis"), "");
  assert.equal(quoteSendBlock("Discussion avec le centre"), "discussion");
  const rights = quoteRights(grantedSeya({ negotiation: true }));
  const sheet = buildQuoteSheet({
    draft: { care: "Laser", amount: "890", seyaFollow: true },
    rights,
    now: new Date("2026-12-12T09:00:00.000Z"),
  });
  for (const status of ["Vendu", "Pas intéressé"]) {
    const calls = [];
    const updates = [];
    const supabase = fakeDb({
      centers: [
        {
          id: "open",
          name: "Ouvert",
          modules: grantedSeya({ negotiation: true }).modules,
          negotiation: grantedSeya({ negotiation: true }).negotiation,
        },
      ],
      events: [
        {
          id: `event-${status}`,
          center_id: "open",
          lead_id: "lead-1",
          to_value: sheet.nextDueOn,
          note: serializeQuoteSheet(sheet),
          created_at: "2026-12-12T10:00:00Z",
        },
      ],
      leads: [{ id: "lead-1", center_id: "open", status, clients: { first_name: "Camille", phone: "+33600000000" } }],
      tables: [],
      updates,
    });
    const sent = await sendDueQuoteFollowUps({
      supabase,
      now: NOW,
      isQuiet: () => false,
      deliver: async (item) => {
        calls.push(item);
        return { sent: true, id: "wamid.test" };
      },
    });
    assert.equal(calls.length, 0);
    assert.equal(sent.length, 0);
    assert.equal(updates.length, 1);
    assert.equal(updates[0].patch.to_value, null);
    const closed = JSON.parse(updates[0].patch.note);
    assert.equal(closed.seyaFollow, false);
    assert.equal(closed.nextDueOn, "");
  }
});

function fakeDb({ centers, events, leads, tables, updates }) {
  return {
    from(table) {
      tables.push(table);
      const state = { filters: [], patch: null };
      const builder = {
        select() {
          return builder;
        },
        eq(column, value) {
          state.filters.push([column, value]);
          return builder;
        },
        in(column, values) {
          state.filters.push([column, values]);
          return builder;
        },
        lte() {
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        update(patch) {
          state.patch = patch;
          return builder;
        },
        maybeSingle() {
          const id = state.filters.find((item) => item[0] === "id")?.[1];
          const centerId = state.filters.find((item) => item[0] === "center_id")?.[1];
          const lead = leads.find((item) => item.id === id && item.center_id === centerId) || null;
          return Promise.resolve({ data: lead, error: null });
        },
        then(resolve, reject) {
          if (state.patch) {
            updates.push({ table, patch: state.patch, filters: state.filters.slice() });
            return Promise.resolve({ error: null }).then(resolve, reject);
          }
          if (table === "centers") {
            return Promise.resolve({ data: centers, error: null }).then(resolve, reject);
          }
          if (table === "lead_events") {
            let rows = events.slice();
            for (const [column, value] of state.filters) {
              if (Array.isArray(value)) {
                const allowed = new Set(value.map((item) => String(item)));
                rows = rows.filter((item) => allowed.has(String(item[column])));
              } else if (column === "event_type" && rows.some((item) => item.event_type == null)) {
                rows = rows.filter((item) => item.event_type == null || item[column] === value);
              } else {
                rows = rows.filter((item) => item[column] === value);
              }
            }
            return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}
