const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  pickArrivalHome,
  pickPhoneHome,
  planRehome,
  rehomePhoneThread,
} = require("./center-route");
const { isSameSeyaConversation, mergeSeyaConversationLists } = require("./conversation-key");
const { clearConversationSourceCache } = require("./conversation-source");
const { createRehomeHandler } = require("./rehome");
const { staffCanUseCenter } = require("./_staff-auth");
const {
  closeConversationsForBooking,
  seyaStatusForCrmStatus,
  syncConversationsCrmStatus,
} = require("./booking-close");
const { conversationOnRelanceHold, loadRelanceHoldKeys } = require("./crm-sync");
const { lockedCrmStatuses } = require("./conversation");
const { decideCrmStatusWrite } = require("../../lib/crm-status-write.ts");

const gaillard = "center-gaillard";
const ilot = "center-ilot";
const clermont = "center-clermont";
const phone = "0611223344";
const last9 = "611223344";

function thread(centerId, extra = {}) {
  return {
    phone,
    centerId,
    firstName: "Camille",
    lastName: "Martin",
    leadId: extra.leadId || `lead-${centerId}`,
    status: extra.status || "Qualifié",
    messages: extra.messages || [
      { author: "lead", text: `Message ${centerId}`, at: "2026-10-01T10:00:00.000Z" },
      { author: "seya", text: `Réponse ${centerId}`, at: "2026-10-01T10:01:00.000Z" },
    ],
    ...extra,
  };
}

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    end() {
      return this;
    },
  };
}

function createTableDb({
  rows,
  owners,
  failDestWrite = false,
  failDelete = false,
  mutateDuringWrite = null,
  mutateDuringDelete = null,
} = {}) {
  const tableRows = rows.map((row) => structuredClone(row));
  const writes = [];
  const deletes = [];
  return {
    tableRows,
    writes,
    deletes,
    from(table) {
      if (table === "clients") {
        const payload = Promise.resolve({ data: owners, error: null });
        const chain = {
          is() { return chain; },
          or() { return chain; },
          in() { return chain; },
          eq() { return chain; },
          limit() { return payload; },
        };
        return { select() { return chain; } };
      }
      if (table === "leads") {
        const payload = Promise.resolve({ data: [], error: null });
        const chain = {
          is() { return chain; },
          or() { return chain; },
          in() { return chain; },
          eq() { return chain; },
          limit() { return payload; },
        };
        return { select() { return chain; } };
      }
      if (table === "seya_conversation_backfills") {
        return {
          select() {
            return {
              eq() {
                return {
                  maybeSingle: async () => ({ data: { read_source: "table" }, error: null }),
                };
              },
            };
          },
        };
      }
      if (table === "centers") {
        const ids = [...new Set(tableRows.map((row) => row.center_id).concat(owners.map((row) => row.center_id)))];
        const result = Promise.resolve({
          data: ids.map((id) => ({ id, settings: { seya: { conversations: [] } } })),
          error: null,
        });
        return {
          select() {
            return Object.assign(result, {
              or: () => result,
              in: () => result,
            });
          },
        };
      }
      if (table === "seya_conversations") {
        const filters = {};
        const query = {
          select() { return query; },
          eq(column, value) {
            filters[column] = value;
            return query;
          },
          then(resolve, reject) {
            return Promise.resolve({
              data: tableRows.filter((row) =>
                Object.entries(filters).every(([key, value]) => row[key] === value),
              ),
              error: null,
            }).then(resolve, reject);
          },
          update(payload) {
            const updateFilters = {};
            const updateQuery = {
              eq(column, value) {
                updateFilters[column] = value;
                return updateQuery;
              },
              select: async () => {
                if (mutateDuringWrite) {
                  mutateDuringWrite(tableRows);
                }
                const row = tableRows.find(
                  (item) =>
                    item.center_id === updateFilters.center_id &&
                    item.conversation_key === updateFilters.conversation_key &&
                    item.updated_at === updateFilters.updated_at,
                );
                if (!row) {
                  return { data: [], error: null };
                }
                Object.assign(row, payload, { updated_at: payload.updated_at || row.updated_at });
                writes.push({ type: "update", centerId: row.center_id });
                return { data: [{ id: "row" }], error: null };
              },
            };
            return updateQuery;
          },
          upsert: async (payload) => {
            if (failDestWrite && payload.center_id !== gaillard) {
              return { error: { message: "dest_write_failed" } };
            }
            if (mutateDuringWrite) {
              mutateDuringWrite(tableRows);
            }
            const existing = tableRows.find(
              (row) =>
                row.center_id === payload.center_id &&
                row.conversation_key === payload.conversation_key,
            );
            if (existing) {
              Object.assign(existing, payload);
            } else {
              tableRows.push({ ...payload });
            }
            writes.push({ type: "upsert", centerId: payload.center_id, phone: payload.phone_last9 });
            return { error: null };
          },
          delete() {
            const deleteFilters = {};
            const deleteQuery = {
              eq(column, value) {
                deleteFilters[column] = value;
                return deleteQuery;
              },
              select: async () => {
                if (mutateDuringDelete) {
                  mutateDuringDelete(tableRows);
                }
                if (failDelete) {
                  return { data: null, error: { message: "delete_failed" } };
                }
                const matched = tableRows.filter((row) =>
                  Object.entries(deleteFilters).every(([key, value]) => row[key] === value),
                );
                deletes.push({ ...deleteFilters });
                for (const row of matched) {
                  const index = tableRows.indexOf(row);
                  if (index >= 0) {
                    tableRows.splice(index, 1);
                  }
                }
                return { data: matched.map(() => ({ id: "row" })), error: null };
              },
            };
            return deleteQuery;
          },
        };
        return query;
      }
      throw new Error(`table inattendue ${table}`);
    },
  };
}

function sourceRow(centerId, conversation) {
  return {
    center_id: centerId,
    conversation_key: `phone:${last9}`,
    phone_last9: last9,
    lead_id: conversation.leadId || null,
    updated_at: "2026-12-01T10:00:00.000Z",
    data: conversation,
  };
}

test.beforeEach(() => clearConversationSourceCache());

test("ancien prospect mal rangé : le fil et ses messages reviennent au centre de la fiche", async () => {
  const conversation = thread(gaillard, {
    messages: [
      { author: "lead", text: "Ancien message 2024", at: "2024-03-01T10:00:00.000Z" },
      { author: "seya", text: "Ancienne réponse", at: "2024-03-01T10:01:00.000Z" },
    ],
  });
  const db = createTableDb({
    rows: [sourceRow(gaillard, conversation)],
    owners: [{ id: "cli-clermont", center_id: clermont, phone, updated_at: "2024-03-01T09:00:00.000Z" }],
  });
  const planned = await rehomePhoneThread(db, phone, clermont);
  assert.equal(planned.moved.length, 1);
  const dest = db.tableRows.find((row) => row.center_id === clermont);
  assert.equal(dest.data.messages.length, 2);
  assert.equal(dest.data.messages[0].text, "Ancien message 2024");
  assert.equal(db.tableRows.some((row) => row.center_id === gaillard), false);
});

test("doublon : le lead Doublon ne vole pas le fil du lead encore actif", () => {
  const homes = [
    {
      centerId: gaillard,
      leadId: "lg",
      arrivalRow: { status: "Nouveau", created_at: "2026-12-08T00:00:00.000Z" },
      row: { status: "Nouveau", created_at: "2026-12-08T00:00:00.000Z" },
    },
    {
      centerId: ilot,
      leadId: "li",
      arrivalRow: { status: "Doublon", created_at: "2026-12-07T00:00:00.000Z" },
      row: { status: "Doublon", created_at: "2026-12-07T00:00:00.000Z" },
    },
  ];
  assert.equal(pickArrivalHome(homes).centerId, gaillard);
  const planned = planRehome(
    new Map([[gaillard, [thread(gaillard, { leadId: "lg" })]]]),
    new Map([[last9, homes]]),
  );
  assert.equal(planned.moved.length, 0);
  assert.equal(planned.updates.length, 0);
});

test("numéro présent dans deux centres : aucun historique n'est fusionné ni déplacé", async () => {
  const gaillardThread = thread(gaillard, {
    messages: [{ author: "lead", text: "Gaillard seulement", at: "2026-12-01T10:00:00.000Z" }],
  });
  const ilotThread = thread(ilot, {
    messages: [{ author: "lead", text: "Îlot seulement", at: "2026-12-02T10:00:00.000Z" }],
  });
  const db = createTableDb({
    rows: [sourceRow(gaillard, gaillardThread), sourceRow(ilot, ilotThread)],
    owners: [
      { id: "cli-g", center_id: gaillard, phone, updated_at: "2026-12-01T09:00:00.000Z" },
      { id: "cli-i", center_id: ilot, phone, updated_at: "2026-12-08T09:00:00.000Z" },
    ],
  });
  const planned = await rehomePhoneThread(db, phone, ilot);
  assert.equal(planned.moved.length, 0);
  assert.equal(db.tableRows.length, 2);
  assert.equal(db.tableRows.find((row) => row.center_id === gaillard).data.messages[0].text, "Gaillard seulement");
  assert.equal(db.tableRows.find((row) => row.center_id === ilot).data.messages[0].text, "Îlot seulement");
  assert.equal(isSameSeyaConversation(gaillardThread, ilotThread), false);
  assert.equal(mergeSeyaConversationLists([gaillardThread], [ilotThread]).length, 2);
});

test("écriture destination en échec : le fil d'origine et ses messages restent en place", async () => {
  const conversation = thread(gaillard);
  const db = createTableDb({
    rows: [sourceRow(gaillard, conversation)],
    owners: [{ id: "cli-clermont", center_id: clermont, phone, updated_at: "2026-10-01T09:00:00.000Z" }],
    failDestWrite: true,
  });
  await assert.rejects(() => rehomePhoneThread(db, phone, clermont), /dest_write_failed|rehome_write_failed/);
  assert.equal(db.tableRows.length, 1);
  assert.equal(db.tableRows[0].center_id, gaillard);
  assert.equal(db.tableRows[0].data.messages.length, 2);
  assert.equal(db.deletes.length, 0);
});

test("suppression source en échec : le destinataire a déjà le fil, rien n'est perdu", async () => {
  const conversation = thread(gaillard);
  const db = createTableDb({
    rows: [sourceRow(gaillard, conversation)],
    owners: [{ id: "cli-clermont", center_id: clermont, phone, updated_at: "2026-10-01T09:00:00.000Z" }],
    failDelete: true,
  });
  await assert.rejects(() => rehomePhoneThread(db, phone, clermont), /rehome_source_cleanup_failed/);
  const dest = db.tableRows.find((row) => row.center_id === clermont);
  const source = db.tableRows.find((row) => row.center_id === gaillard);
  assert.equal(dest.data.messages.length, 2);
  assert.equal(source.data.messages.length, 2);
});

test("message entre la fusion et la suppression source : le compare-and-swap empêche la perte", async () => {
  const conversation = thread(gaillard);
  let injected = false;
  const db = createTableDb({
    rows: [sourceRow(gaillard, conversation)],
    owners: [{ id: "cli-clermont", center_id: clermont, phone, updated_at: "2026-10-01T09:00:00.000Z" }],
    mutateDuringDelete(rows) {
      if (injected) {
        return;
      }
      injected = true;
      const row = rows.find((item) => item.center_id === gaillard);
      if (row) {
        row.updated_at = "2026-12-01T10:06:00.000Z";
        row.data = {
          ...row.data,
          messages: [
            ...row.data.messages,
            {
              author: "lead",
              text: "Message arrivé avant la suppression",
              at: "2026-12-01T10:06:00.000Z",
            },
          ],
        };
      }
    },
  });
  await rehomePhoneThread(db, phone, clermont);
  const dest = db.tableRows.find((row) => row.center_id === clermont);
  const surviving = db.tableRows.flatMap((row) => row.data?.messages || []);
  assert.equal(
    surviving.some((item) => item.text === "Message arrivé avant la suppression"),
    true,
  );
  assert.equal(dest.data.messages.some((item) => item.text === "Message arrivé avant la suppression"), true);
  assert.equal(db.tableRows.some((row) => row.center_id === gaillard), false);
});

test("reprise après conflit : le rattachement aboutit sans perdre le fil", async () => {
  const conversation = thread(gaillard);
  let writes = 0;
  const db = createTableDb({
    rows: [sourceRow(gaillard, conversation)],
    owners: [{ id: "cli-clermont", center_id: clermont, phone, updated_at: "2026-10-01T09:00:00.000Z" }],
    mutateDuringWrite(rows) {
      writes += 1;
      if (writes !== 1) {
        return;
      }
      const row = rows.find((item) => item.center_id === gaillard);
      if (row) {
        row.updated_at = "2026-12-01T10:07:00.000Z";
        row.data = {
          ...row.data,
          messages: [
            ...row.data.messages,
            { author: "lead", text: "Message pendant la reprise", at: "2026-12-01T10:07:00.000Z" },
          ],
        };
      }
    },
  });
  await rehomePhoneThread(db, phone, clermont);
  const dest = db.tableRows.find((row) => row.center_id === clermont);
  assert.equal(dest.data.messages.some((item) => item.text === "Message pendant la reprise"), true);
  assert.equal(dest.data.messages.some((item) => item.text === "Message center-gaillard"), true);
});

test("message simultané pendant le rattachement : aucun message n'est perdu", async () => {
  const conversation = thread(gaillard);
  let injected = false;
  const db = createTableDb({
    rows: [sourceRow(gaillard, conversation)],
    owners: [{ id: "cli-clermont", center_id: clermont, phone, updated_at: "2026-10-01T09:00:00.000Z" }],
    mutateDuringWrite(rows) {
      if (injected) {
        return;
      }
      injected = true;
      const row = rows.find((item) => item.center_id === gaillard);
      if (row) {
        row.updated_at = "2026-12-01T10:05:00.000Z";
        row.data = {
          ...row.data,
          messages: [
            ...row.data.messages,
            {
              author: "lead",
              text: "Message arrivé pendant le rattachement",
              at: "2026-12-01T10:05:00.000Z",
            },
          ],
        };
      }
    },
  });
  try {
    await rehomePhoneThread(db, phone, clermont);
  } catch {
    // Un conflit peut interrompre le rattachement ; le message doit rester lisible.
  }
  const surviving = db.tableRows.flatMap((row) => row.data?.messages || []);
  assert.equal(
    surviving.some((item) => item.text === "Message arrivé pendant le rattachement"),
    true,
  );
  assert.equal(
    surviving.some((item) => item.text === "Message center-gaillard"),
    true,
  );
});

test("message simultané dans le fil destinataire : la version avancée empêche l'écrasement", async () => {
  const source = thread(gaillard);
  const destConversation = thread(clermont, {
    messages: [{ author: "seya", text: "Déjà au destinataire", at: "2026-10-01T09:00:00.000Z" }],
  });
  let injected = false;
  const db = createTableDb({
    rows: [sourceRow(gaillard, source), sourceRow(clermont, destConversation)],
    owners: [{ id: "cli-clermont", center_id: clermont, phone, updated_at: "2026-10-01T09:00:00.000Z" }],
    mutateDuringWrite(rows) {
      if (injected) {
        return;
      }
      injected = true;
      const row = rows.find((item) => item.center_id === clermont);
      if (row) {
        row.updated_at = "2026-12-01T10:08:00.000Z";
        row.data = {
          ...row.data,
          messages: [
            ...row.data.messages,
            {
              author: "lead",
              text: "Message arrivé dans le fil destinataire",
              at: "2026-12-01T10:08:00.000Z",
            },
          ],
        };
      }
    },
  });
  await rehomePhoneThread(db, phone, clermont);
  const dest = db.tableRows.find((row) => row.center_id === clermont);
  assert.equal(
    dest.data.messages.some((item) => item.text === "Message arrivé dans le fil destinataire"),
    true,
  );
  assert.equal(dest.data.messages.some((item) => item.text === "Message center-gaillard"), true);
  assert.equal(db.tableRows.some((row) => row.center_id === gaillard), false);
});

test("les écritures de messages actualisent la version du fil", () => {
  const files = [
    "conversation-mirror.js",
    "automation-send.js",
    "whatsapp.js",
    "v2/automation-event.js",
  ];
  for (const file of files) {
    const source = fs.readFileSync(path.join(__dirname, file), "utf8");
    assert.match(source, /updated_at/);
    assert.match(source, /nextConversationUpdatedAt/);
  }
});

test("un membre d'un centre ne peut pas lancer le rattachement d'un autre établissement", async () => {
  let called = false;
  const handler = createRehomeHandler({
    createSupabase: () => ({}),
    canUseCenter: async (_supabase, _req, centerId) => (centerId === gaillard ? { userId: "u-g" } : null),
    rehomePhone: async () => {
      called = true;
      return { moved: [] };
    },
  });
  const res = mockRes();
  await handler(
    {
      method: "POST",
      body: { centerId: ilot, phone },
      headers: { authorization: "Bearer token" },
      socket: { remoteAddress: "10.0.0.2" },
    },
    res,
  );
  assert.equal(res.statusCode, 401);
  assert.equal(called, false);
});

test("staffCanUseCenter refuse un utilisateur authentifié hors du centre demandé", async () => {
  const supabase = {
    auth: {
      getUser: async () => ({ data: { user: { id: "user-gaillard" } }, error: null }),
    },
    from(table) {
      return {
        select() {
          return {
            eq(column, value) {
              return {
                eq() {
                  return {
                    eq() {
                      return {
                        maybeSingle: async () => ({
                          data:
                            table === "center_members" && value === gaillard
                              ? { profile_id: "user-gaillard" }
                              : null,
                          error: null,
                        }),
                      };
                    },
                    maybeSingle: async () => ({ data: null, error: null }),
                  };
                },
                maybeSingle: async () => ({ data: null, error: null }),
              };
            },
          };
        },
      };
    },
  };
  const allowed = await staffCanUseCenter(
    supabase,
    { headers: { authorization: "Bearer token" } },
    gaillard,
  );
  const denied = await staffCanUseCenter(
    supabase,
    { headers: { authorization: "Bearer token" } },
    ilot,
  );
  assert.equal(Boolean(allowed), true);
  assert.equal(denied, null);
});

test("les politiques RLS des conversations restent bornées au centre du membre", () => {
  const sql = fs.readFileSync(
    path.join(__dirname, "../../supabase/migrations/0006_seya_conversations.sql"),
    "utf8",
  );
  assert.match(sql, /seya_conversations_member_select[\s\S]*is_center_member\(center_id\)/);
  assert.match(sql, /seya_conversations_member_write[\s\S]*is_center_member\(center_id\)/);
  const memberFn = fs.readFileSync(
    path.join(__dirname, "../../supabase/migrations/0001_bookea_core.sql"),
    "utf8",
  );
  assert.match(memberFn, /center_id = target_center_id/);
  assert.match(memberFn, /profile_id = auth\.uid\(\)/);
  const tableOnly = fs.readFileSync(
    path.join(__dirname, "../../supabase/migrations/0010_seya_conversations_table_only.sql"),
    "utf8",
  );
  assert.match(
    tableOnly,
    /seya_conversations_member_select[\s\S]*center_id in \(select public\.member_center_ids\(\)\)/,
  );
  assert.match(
    tableOnly,
    /seya_conversations_member_write[\s\S]*center_id in \(select public\.member_center_ids\(\)\)/,
  );
});

const ALL_STATUSES = [
  "Nouveau",
  "Apl en abs",
  "Appel 1",
  "Appel 2",
  "Appel 3",
  "Appel 4",
  "Appel 5",
  "Appel 6",
  "Appel 7",
  "Appel 8",
  "Appel 9",
  "Appel 10",
  "Appel 11",
  "Appel 12",
  "Appel 12+",
  "Appel fixe",
  "Pas intéressé",
  "Reviendra vers nous",
  "En réflexion",
  "Discussion avec le centre",
  "Prospect froid",
  "Demande de renseignement",
  "À relancer",
  "RDV pris",
  "RDV confirmé",
  "No show",
  "Annulation",
  "Client converti",
  "Création de compte",
  "Acompte envoyé",
  "Acompte reçu",
  "Acompte en attente",
  "Devis",
  "Vendu",
  "Prospect perdu",
  "Intraitable",
  "Numéro invalide",
  "Doublon",
  "Hors zone",
  "Contre-indications",
  "Message WhatsApp envoyé",
  "SMS envoyé",
  "Message vocal envoyé",
  "Msg vocal laissé + SMS envoyé",
  "Mail envoyé",
  "Mail/SMS Injoignable",
  "Message vocal",
  "Pour Gaillard",
  "Pour Sallanches",
];

function leadsTable(rows) {
  return {
    from(table) {
      assert.equal(table, "leads");
      return {
        select() {
          return { eq: async () => ({ data: rows, error: null }) };
        },
      };
    },
  };
}

test("la matrice de statuts couvre tous les libellés CRM du centre", () => {
  const { leadStatuses, gaillardOnlyLeadStatuses, sallanchesOnlyLeadStatuses } = require("../../lib/lead-statuses.ts");
  const expected = [...leadStatuses, ...gaillardOnlyLeadStatuses, ...sallanchesOnlyLeadStatuses];
  assert.deepEqual([...ALL_STATUSES].sort(), [...expected].sort());
});

test("chaque statut CRM est reporté sur le seul fil du prospect, sans toucher les autres", async () => {
  const target = thread(gaillard, { leadId: "lead-1", status: "Qualifié" });
  const other = thread(gaillard, {
    leadId: "lead-2",
    phone: "0699887766",
    messages: [{ author: "lead", text: "autre", at: "2026-10-01T10:00:00.000Z" }],
  });
  for (const status of ALL_STATUSES) {
    const next = syncConversationsCrmStatus([target, other], { leadId: "lead-1", phone }, status, null);
    assert.equal(next[0].crmStatus, status === "Pour Sallanches" || status === "Pour Gaillard" ? status : status);
    assert.equal(next[1], other);
    const closing = seyaStatusForCrmStatus(status);
    if (closing) {
      assert.equal(next[0].status, closing, status);
    } else if (status === "RDV pris" || status === "RDV confirmé") {
      const booked = closeConversationsForBooking([target], { leadId: "lead-1", phone }, { status });
      const synced = syncConversationsCrmStatus(booked, { leadId: "lead-1", phone }, status, null);
      assert.equal(synced[0].status, status);
    } else {
      assert.equal(next[0].status, "Qualifié", status);
    }
  }
});

test("relances, devis, acomptes et rendez-vous suivent les règles de statut déjà en place", async () => {
  const holdStatuses = [
    "Pas intéressé",
    "Reviendra vers nous",
    "Hors zone",
    "Intraitable",
    "Contre-indications",
    "Prospect perdu",
    "No show",
    "Doublon",
    "Numéro invalide",
    "Discussion avec le centre",
    "Acompte envoyé",
    "Acompte reçu",
    "Acompte en attente",
    "Devis",
    "Vendu",
    "RDV pris",
    "RDV confirmé",
    "Client converti",
    "Pour Gaillard",
    "Pour Sallanches",
  ];
  const openStatuses = ["Nouveau", "À relancer", "En réflexion", "Message WhatsApp envoyé", "Apl en abs"];
  for (const status of holdStatuses) {
    const hold = await loadRelanceHoldKeys(
      leadsTable([{ id: "lead-1", client_id: "c1", status, recall_date: null, clients: { phone } }]),
      gaillard,
      new Date("2026-10-13T10:00:00Z"),
    );
    assert.equal(conversationOnRelanceHold(thread(gaillard, { leadId: "lead-1" }), hold), true, status);
  }
  for (const status of openStatuses) {
    const hold = await loadRelanceHoldKeys(
      leadsTable([{ id: "lead-1", client_id: "c1", status, recall_date: null, clients: { phone } }]),
      gaillard,
      new Date("2026-10-13T10:00:00Z"),
    );
    assert.equal(conversationOnRelanceHold(thread(gaillard, { leadId: "lead-1" }), hold), false, status);
  }
  assert.equal(lockedCrmStatuses().includes("Devis"), true);
  assert.equal(lockedCrmStatuses().includes("Acompte envoyé"), true);
  assert.equal(lockedCrmStatuses().includes("RDV pris"), true);
});

test("un statut plus récent n'est jamais écrasé, un statut déjà enregistré peut relancer Seya", () => {
  assert.equal(
    decideCrmStatusWrite({
      snapshotStatus: "Nouveau",
      storedStatus: "RDV pris",
      requestedStatus: "À relancer",
    }),
    "stale",
  );
  assert.equal(
    decideCrmStatusWrite({
      snapshotStatus: "Nouveau",
      storedStatus: "RDV pris",
      requestedStatus: "RDV pris",
    }),
    "skip",
  );
});
