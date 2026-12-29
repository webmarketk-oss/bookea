const test = require("node:test");
const assert = require("node:assert/strict");
const {
  exactPhoneRows,
  filterOwnedConversations,
  loadOwnedPhones,
  ownershipFromRows,
  phoneThreadFilter,
  pickArrivalHome,
  pickPhoneHome,
  planRehome,
  rehomeMisplacedConversations,
  rehomePhoneThread,
} = require("./center-route");
const { isSameSeyaConversation, mergeSeyaConversationLists } = require("./conversation-key");
const { clearConversationSourceCache } = require("./conversation-source");

const clermont = "center-clermont";
const gaillard = "center-gaillard";
const ilot = "center-ilot";

test("un numéro approchant ne sert pas de fiche", () => {
  const rows = [
    { phone: "06124556750", center_id: gaillard },
    { phone: "0612455675", center_id: clermont },
  ];
  const matched = exactPhoneRows(rows, "612455675");
  assert.equal(matched.length, 1);
  assert.equal(matched[0].center_id, clermont);
});

test("sans fiche exacte, on ne prend pas le premier lead venu", () => {
  const homes = ownershipFromRows({
    clients: [{ id: "c1", center_id: gaillard, phone: "0699999999" }],
    leads: [{ id: "l1", center_id: gaillard, phone: "0699999999" }],
  });
  assert.equal(pickPhoneHome(homes.get("612455675")), null);
  assert.equal((homes.get("699999999") || []).length, 1);
});

test("Claudine sans fiche Gaillard revient à Clermont", () => {
  const ownership = ownershipFromRows({
    clients: [
      {
        id: "cli-claudine",
        center_id: clermont,
        phone: "0612455675",
        updated_at: "2026-10-01T10:00:00.000Z",
      },
    ],
    leads: [
      {
        id: "lead-claudine",
        center_id: clermont,
        client_id: "cli-claudine",
        phone: "33612455675",
        last_activity_at: "2026-10-08T10:00:00.000Z",
      },
    ],
  });
  const planned = planRehome(
    new Map([
      [
        gaillard,
        [
          {
            phone: "33612455675",
            firstName: "Claudine",
            lastName: "Kaminski",
            centerId: gaillard,
            messages: [
              { author: "lead", text: "Je suis éleveuse", at: "2026-10-09T10:00:00.000Z" },
            ],
          },
        ],
      ],
      [clermont, []],
    ]),
    ownership,
  );
  assert.equal(planned.moved.length, 1);
  assert.equal(planned.moved[0].from, gaillard);
  assert.equal(planned.moved[0].to, clermont);
  const gaillardNext = planned.updates.find((item) => item.centerId === gaillard);
  const clermontNext = planned.updates.find((item) => item.centerId === clermont);
  assert.equal(gaillardNext.conversations.length, 0);
  assert.equal(clermontNext.conversations.length, 1);
  assert.equal(clermontNext.conversations[0].centerId, clermont);
  assert.match(clermontNext.conversations[0].firstName, /Claudine/i);
});

test("Gaillard n’affiche pas un fil dont la fiche est ailleurs", () => {
  const kept = filterOwnedConversations(
    [
      {
        phone: "0612455675",
        centerId: gaillard,
        firstName: "Claudine",
      },
      {
        phone: "0611223344",
        centerId: gaillard,
        firstName: "Corinne",
      },
    ],
    gaillard,
    new Set(["611223344"]),
  );
  assert.equal(kept.length, 1);
  assert.equal(kept[0].firstName, "Corinne");
});

test("si la fiche existe dans les deux centres, on ne déplace pas", () => {
  const ownership = ownershipFromRows({
    clients: [
      { id: "a", center_id: clermont, phone: "0611223344" },
      { id: "b", center_id: gaillard, phone: "0611223344" },
    ],
  });
  const thread = {
    phone: "0611223344",
    centerId: gaillard,
    messages: [{ author: "lead", text: "hello", at: "2026-10-09T10:00:00.000Z" }],
  };
  const planned = planRehome(
    new Map([
      [gaillard, [thread]],
      [clermont, []],
    ]),
    ownership,
  );
  assert.equal(planned.moved.length, 0);
});

test("message entrant : seuls les centres contenant ce numéro (et le centre visé) sont relus", () => {
  const filter = phoneThreadFilter("611223344", gaillard);
  assert.ok(filter.startsWith(`id.eq.${gaillard},`));
  for (const pattern of ["611223344", "6 11 22 33 44", "6.11.22.33.44", "6-11-22-33-44"]) {
    assert.ok(filter.includes(`settings->seya->>conversations.ilike."*${pattern}*"`), pattern);
  }
});

test("déplacer un fil ne remet pas les anciens réglages Seya du centre", async () => {
  const typed = [
    { afterDays: 1, message: "Rebonjour {prenom}" },
    { afterDays: 5, message: "" },
    { afterDays: 14, message: "" },
  ];
  const rows = new Map([
    [
      gaillard,
      {
        seya: {
          relances: [],
          conversations: [
            {
              phone: "0611223344",
              centerId: gaillard,
              messages: [{ author: "lead", text: "hello", at: "2026-10-09T10:00:00.000Z" }],
            },
          ],
        },
      },
    ],
    [clermont, { seya: { conversations: [] } }],
  ]);
  const supabase = {
    from(table) {
      return {
        select(columns) {
          if (table === "clients") {
            const payload = Promise.resolve({
              data: [
                {
                  id: "cli-clermont",
                  center_id: clermont,
                  first_name: "Camille",
                  last_name: "Martin",
                  phone: "0611223344",
                  updated_at: "2026-10-01T10:00:00.000Z",
                },
              ],
              error: null,
            });
            const chain = {
              is() { return chain; },
              or() { return chain; },
              in() { return chain; },
              eq() { return chain; },
              limit() { return payload; },
            };
            return chain;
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
            return chain;
          }
          if (columns === "id,settings") {
            const snapshot = [...rows].map(([id, settings]) => ({
              id,
              settings: structuredClone(settings),
            }));
            rows.get(gaillard).seya.relances = typed;
            const result = Promise.resolve({ data: snapshot, error: null });
            return Object.assign(result, { or: () => result });
          }
          if (table === "seya_conversations" || columns === "updated_at") {
            const empty = Promise.resolve({ data: [], error: null });
            const chain = {
              eq() { return chain; },
              then: empty.then.bind(empty),
            };
            return chain;
          }
          return {
            eq: (_column, id) => ({
              maybeSingle: async () => ({
                data: { settings: structuredClone(rows.get(id)) },
                error: null,
              }),
            }),
          };
        },
        update(patch) {
          return {
            eq: async (_column, id) => {
              rows.set(id, patch.settings);
              return { error: null };
            },
          };
        },
        delete() {
          const filters = {};
          const query = {
            eq(column, value) {
              filters[column] = value;
              return query;
            },
            select: async () => ({ data: [{ id: "row" }], error: null }),
          };
          return query;
        },
      };
    },
  };

  const planned = await rehomePhoneThread(supabase, "0611223344", clermont);

  assert.equal(planned.moved.length, 1);
  assert.deepEqual(rows.get(gaillard).seya.relances, typed);
  assert.equal(rows.get(gaillard).seya.conversations.length, 0);
  assert.equal(rows.get(clermont).seya.conversations.length, 1);
});

test("les numéros au-delà des 1000 premières fiches restent visibles dans Seya", async () => {
  const clients = Array.from({ length: 1001 }, (_, index) => ({
    id: `c${index}`,
    phone: `060000${String(index).padStart(4, "0")}`,
  }));
  const late = clients[1000].phone;
  function table(rows) {
    const filters = [];
    const builder = {
      select() {
        return builder;
      },
      eq(column, value) {
        filters.push([column, value]);
        return builder;
      },
      is() {
        return builder;
      },
      order() {
        return builder;
      },
      range(from, to) {
        return Promise.resolve({ data: rows.slice(from, to + 1), error: null });
      },
    };
    return builder;
  }
  const supabase = {
    from(name) {
      return table(name === "clients" ? clients : []);
    },
  };
  const owned = await loadOwnedPhones(supabase, gaillard);
  assert.equal(owned.has(late.replace(/\D/g, "").slice(-9)), true);
  const kept = filterOwnedConversations(
    [{ phone: late, centerId: gaillard, firstName: "Arrue" }],
    gaillard,
    owned,
  );
  assert.equal(kept.length, 1);
  assert.equal(kept[0].firstName, "Arrue");
});

test("un numéro possédé par Gaillard et L'Îlot n'est pas déplacé et les historiques ne se mélangent pas", async () => {
  const phone = "0611223344";
  const gaillardThread = {
    phone,
    centerId: gaillard,
    firstName: "Camille",
    messages: [
      { author: "lead", text: "Bonjour, je viens de JFG Clinic Gaillard", at: "2026-12-01T10:00:00.000Z" },
      { author: "seya", text: "Bienvenue à JFG Clinic Gaillard", at: "2026-12-01T10:01:00.000Z" },
    ],
  };
  const ilotThread = {
    phone,
    centerId: ilot,
    firstName: "Camille",
    messages: [
      { author: "lead", text: "Bonjour, je viens de L'Îlot du bien-être", at: "2026-12-02T10:00:00.000Z" },
      { author: "seya", text: "Bienvenue à L'Îlot du bien-être", at: "2026-12-02T10:01:00.000Z" },
    ],
  };
  const ownership = ownershipFromRows({
    clients: [
      { id: "cli-gaillard", center_id: gaillard, phone, updated_at: "2026-12-01T09:00:00.000Z" },
      { id: "cli-ilot", center_id: ilot, phone, updated_at: "2026-12-08T09:00:00.000Z" },
    ],
    leads: [
      { id: "lead-gaillard", center_id: gaillard, client_id: "cli-gaillard", phone, status: "Nouveau", created_at: "2026-12-01T09:00:00.000Z" },
      { id: "lead-ilot", center_id: ilot, client_id: "cli-ilot", phone, status: "Nouveau", created_at: "2026-12-02T09:00:00.000Z", last_activity_at: "2026-12-08T09:00:00.000Z" },
    ],
  });
  const planned = planRehome(
    new Map([
      [gaillard, [gaillardThread]],
      [ilot, [ilotThread]],
    ]),
    ownership,
  );
  assert.equal(planned.moved.length, 0);
  const merged = mergeSeyaConversationLists([gaillardThread], [ilotThread]);
  assert.equal(merged.length, 2);
  assert.equal(isSameSeyaConversation(gaillardThread, ilotThread), false);
  const gaillardTexts = merged.find((item) => item.centerId === gaillard).messages.map((item) => item.text).join(" ");
  const ilotTexts = merged.find((item) => item.centerId === ilot).messages.map((item) => item.text).join(" ");
  assert.match(gaillardTexts, /JFG Clinic Gaillard/);
  assert.doesNotMatch(gaillardTexts, /Îlot/);
  assert.match(ilotTexts, /Îlot/);
  assert.doesNotMatch(ilotTexts, /JFG Clinic Gaillard/);

  const rows = new Map([
    [gaillard, { seya: { conversations: [structuredClone(gaillardThread)] } }],
    [ilot, { seya: { conversations: [structuredClone(ilotThread)] } }],
  ]);
  const owners = [
    { id: "cli-gaillard", center_id: gaillard, first_name: "Camille", last_name: "Martin", phone, updated_at: "2026-12-01T09:00:00.000Z" },
    { id: "cli-ilot", center_id: ilot, first_name: "Camille", last_name: "Martin", phone, updated_at: "2026-12-08T09:00:00.000Z" },
  ];
  const supabase = {
    from(table) {
      return {
        select(columns) {
          if (table === "clients") {
            const payload = Promise.resolve({ data: owners, error: null });
            const chain = {
              is() { return chain; },
              or() { return chain; },
              in() { return chain; },
              eq() { return chain; },
              limit() { return payload; },
            };
            return chain;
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
            return chain;
          }
          if (columns === "id,settings") {
            const snapshot = [...rows].map(([id, settings]) => ({
              id,
              settings: structuredClone(settings),
            }));
            const result = Promise.resolve({ data: snapshot, error: null });
            return Object.assign(result, { or: () => result });
          }
          return {
            eq() {
              return { maybeSingle: async () => ({ data: null, error: null }) };
            },
          };
        },
        update(patch) {
          return {
            eq: async (_column, id) => {
              rows.set(id, patch.settings);
              return { error: null };
            },
          };
        },
      };
    },
  };

  const moved = await rehomePhoneThread(supabase, phone, ilot);
  assert.equal(moved.moved.length, 0);
  const keptGaillard = rows.get(gaillard).seya.conversations[0].messages.map((item) => item.text).join(" ");
  const keptIlot = rows.get(ilot).seya.conversations[0].messages.map((item) => item.text).join(" ");
  assert.match(keptGaillard, /JFG Clinic Gaillard/);
  assert.doesNotMatch(keptGaillard, /Îlot/);
  assert.match(keptIlot, /Îlot/);
  assert.doesNotMatch(keptIlot, /JFG Clinic Gaillard/);
  assert.equal(rows.get(gaillard).seya.conversations.length, 1);
  assert.equal(rows.get(ilot).seya.conversations.length, 1);
});

test("une arrivée nouvelle reste sur le lead du centre, pas sur le doublon le plus récent", () => {
  const homes = ownershipFromRows({
    clients: [
      { id: "g", center_id: gaillard, phone: "0611223344", updated_at: "2026-10-01T00:00:00.000Z" },
      { id: "i", center_id: ilot, phone: "0611223344", updated_at: "2026-12-01T00:00:00.000Z" },
    ],
    leads: [
      {
        id: "lg",
        center_id: gaillard,
        client_id: "g",
        phone: "0611223344",
        status: "Nouveau",
        created_at: "2026-12-08T00:00:00.000Z",
        last_activity_at: "2026-12-08T00:00:00.000Z",
      },
      {
        id: "li",
        center_id: ilot,
        client_id: "i",
        phone: "0611223344",
        status: "Doublon",
        created_at: "2026-12-07T00:00:00.000Z",
        last_activity_at: "2026-12-08T02:00:00.000Z",
      },
    ],
  });
  const list = homes.get("611223344");
  assert.equal(pickPhoneHome(list).centerId, ilot);
  assert.equal(pickArrivalHome(list).centerId, gaillard);
});

test("le rattachement global de toute la plateforme est désactivé", async () => {
  await assert.rejects(() => rehomeMisplacedConversations(), /rehome_global_scan_disabled/);
});

test("un fil table ne déplace que le numéro concerné et n'efface pas les autres conversations", async () => {
  clearConversationSourceCache();
  const phone = "0611223344";
  const otherPhone = "0699887766";
  const tableRows = [
    {
      center_id: gaillard,
      conversation_key: "phone:611223344",
      phone_last9: "611223344",
      lead_id: null,
      updated_at: "2026-12-01T10:00:00.000Z",
      data: {
        phone,
        centerId: gaillard,
        firstName: "Camille",
        messages: [{ author: "lead", text: "hello", at: "2026-12-01T10:00:00.000Z" }],
      },
    },
    {
      center_id: gaillard,
      conversation_key: "phone:699887766",
      phone_last9: "699887766",
      lead_id: null,
      updated_at: "2026-12-01T11:00:00.000Z",
      data: {
        phone: otherPhone,
        centerId: gaillard,
        firstName: "Autre",
        messages: [{ author: "lead", text: "autre fil", at: "2026-12-01T11:00:00.000Z" }],
      },
    },
  ];
  const writes = [];
  const deletes = [];
  const owners = [
    {
      id: "cli-clermont",
      center_id: clermont,
      first_name: "Camille",
      last_name: "Martin",
      phone,
      updated_at: "2026-10-01T10:00:00.000Z",
    },
  ];
  const supabase = {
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
              eq(_column, centerId) {
                return {
                  maybeSingle: async () => ({
                    data: { read_source: "table" },
                    error: null,
                    centerId,
                  }),
                };
              },
            };
          },
        };
      }
      if (table === "centers") {
        const snapshot = [
          { id: gaillard, settings: { seya: { conversations: [] } } },
          { id: clermont, settings: { seya: { conversations: [] } } },
        ];
        const result = Promise.resolve({ data: snapshot, error: null });
        return {
          select() {
            return Object.assign(result, { or: () => result });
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
                const row = tableRows.find(
                  (item) =>
                    item.center_id === updateFilters.center_id &&
                    item.conversation_key === updateFilters.conversation_key &&
                    item.updated_at === updateFilters.updated_at,
                );
                if (!row) {
                  return { data: [], error: null };
                }
                Object.assign(row, payload);
                writes.push({ type: "update", centerId: row.center_id, phone: row.phone_last9 });
                return { data: [{ id: "row" }], error: null };
              },
            };
            return updateQuery;
          },
          upsert: async (payload) => {
            tableRows.push({
              ...payload,
              updated_at: payload.updated_at,
            });
            writes.push({
              type: "upsert",
              centerId: payload.center_id,
              phone: payload.phone_last9,
            });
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

  const planned = await rehomePhoneThread(supabase, phone, clermont);
  assert.equal(planned.moved.length, 1);
  assert.equal(planned.moved[0].from, gaillard);
  assert.equal(planned.moved[0].to, clermont);
  assert.equal(writes[0].centerId, clermont);
  assert.equal(deletes[0].center_id, gaillard);
  assert.equal(deletes[0].phone_last9, "611223344");
  assert.equal(Boolean(deletes[0].updated_at), true);
  assert.equal(
    tableRows.some((row) => row.center_id === gaillard && row.phone_last9 === "699887766"),
    true,
  );
  assert.equal(
    tableRows.some((row) => row.center_id === clermont && row.phone_last9 === "611223344"),
    true,
  );
  assert.equal(
    tableRows.some((row) => row.center_id === gaillard && row.phone_last9 === "611223344"),
    false,
  );
});

test("deux centres propriétaires gardent chacun leur historique en mode table", async () => {
  clearConversationSourceCache();
  const phone = "0611223344";
  const tableRows = [
    {
      center_id: gaillard,
      conversation_key: "phone:611223344",
      phone_last9: "611223344",
      updated_at: "2026-12-01T10:00:00.000Z",
      data: {
        phone,
        centerId: gaillard,
        messages: [{ author: "lead", text: "JFG Clinic Gaillard", at: "2026-12-01T10:00:00.000Z" }],
      },
    },
    {
      center_id: ilot,
      conversation_key: "phone:611223344",
      phone_last9: "611223344",
      updated_at: "2026-12-02T10:00:00.000Z",
      data: {
        phone,
        centerId: ilot,
        messages: [{ author: "lead", text: "Îlot du bien-être", at: "2026-12-02T10:00:00.000Z" }],
      },
    },
  ];
  const owners = [
    { id: "cli-gaillard", center_id: gaillard, phone, updated_at: "2026-12-01T09:00:00.000Z" },
    { id: "cli-ilot", center_id: ilot, phone, updated_at: "2026-12-08T09:00:00.000Z" },
  ];
  const supabase = {
    from(table) {
      if (table === "clients") {
        const payload = Promise.resolve({ data: owners, error: null });
        const chain = {
          is() { return chain; },
          or() { return chain; },
          limit() { return payload; },
        };
        return { select() { return chain; } };
      }
      if (table === "leads") {
        const payload = Promise.resolve({ data: [], error: null });
        const chain = {
          in() { return chain; },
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
        const result = Promise.resolve({
          data: [
            { id: gaillard, settings: { seya: { conversations: [] } } },
            { id: ilot, settings: { seya: { conversations: [] } } },
          ],
          error: null,
        });
        return { select() { return Object.assign(result, { or: () => result }); } };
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
          update() {
            throw new Error("aucune écriture attendue");
          },
          upsert() {
            throw new Error("aucune écriture attendue");
          },
          delete() {
            throw new Error("aucune suppression attendue");
          },
        };
        return query;
      }
      throw new Error(`table inattendue ${table}`);
    },
  };

  const planned = await rehomePhoneThread(supabase, phone, ilot);
  assert.equal(planned.moved.length, 0);
  assert.equal(tableRows.length, 2);
  assert.match(tableRows[0].data.messages[0].text, /Gaillard/);
  assert.match(tableRows[1].data.messages[0].text, /Îlot/);
});
