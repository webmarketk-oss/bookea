const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

delete process.env.OPENAI_API_KEY;
delete process.env.WHATSAPP_TOKEN;
delete process.env.WHATSAPP_PHONE_NUMBER_ID;

const whatsapp = require("./whatsapp");

function conversationStore(message) {
  const row = {
    id: "row-1",
    updated_at: "2026-12-01T10:00:00.000Z",
    data: {
      phone: "33600000000",
      messages: [message],
    },
  };
  const tables = [];
  return {
    row,
    tables,
    from(table) {
      tables.push(table);
      const state = { action: "", payload: null };
      const chain = {
        select() {
          if (state.action !== "update") {
            state.action = "select";
          }
          return chain;
        },
        update(payload) {
          state.action = "update";
          state.payload = payload;
          return chain;
        },
        eq() {
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          return chain;
        },
        then(resolve) {
          if (state.action === "update") {
            row.data = state.payload.data;
            if (state.payload.updated_at) {
              row.updated_at = state.payload.updated_at;
            }
            return Promise.resolve({ data: [{ id: row.id }], error: null }).then(resolve);
          }
          return Promise.resolve({
            data: [{ id: row.id, data: row.data, updated_at: row.updated_at }],
            error: null,
          }).then(resolve);
        },
      };
      return chain;
    },
  };
}

test("un accusé Meta met à jour le message déjà accepté, sans redescendre un lu", async () => {
  const store = conversationStore({
    author: "seya",
    text: "Bonjour",
    waId: "wamid.test",
    delivery: "sent",
  });
  const delivered = await whatsapp.applyDeliveryReceipts(store, [
    { id: "wamid.test", status: "delivered", timestamp: "1766000000", recipientId: "33600000000" },
  ]);
  assert.equal(delivered[0].updated, true);
  assert.equal(store.row.data.messages[0].delivery, "delivered");
  assert.notEqual(store.row.updated_at, "2026-12-01T10:00:00.000Z");

  const older = await whatsapp.applyDeliveryReceipts(store, [
    { id: "wamid.test", status: "sent", timestamp: "1765990000", recipientId: "33600000000" },
  ]);
  assert.equal(older[0].updated, false);
  assert.equal(store.row.data.messages[0].delivery, "delivered");

  await whatsapp.applyDeliveryReceipts(store, [
    { id: "wamid.test", status: "read", timestamp: "1766001000", recipientId: "33600000000" },
  ]);
  assert.equal(store.row.data.messages[0].delivery, "read");

  const failed = await whatsapp.applyDeliveryReceipts(store, [
    { id: "wamid.test", status: "failed", timestamp: "1766002000", recipientId: "33600000000" },
  ]);
  assert.equal(failed[0].updated, false);
  assert.equal(store.row.data.messages[0].delivery, "read");
  assert.deepEqual(new Set(store.tables), new Set(["seya_conversations"]));
});

test("un échec remplace un envoi accepté, un identifiant inconnu ne change rien", async () => {
  const store = conversationStore({
    author: "seya",
    text: "Bonjour",
    waId: "wamid.test",
    delivery: "sent",
  });
  const failed = await whatsapp.applyDeliveryReceipts(store, [
    { id: "wamid.test", status: "failed", recipientId: "33600000000" },
  ]);
  assert.equal(failed[0].updated, true);
  assert.equal(store.row.data.messages[0].delivery, "failed");

  const unknown = await whatsapp.applyDeliveryReceipts(store, [
    { id: "wamid.autre", status: "delivered", recipientId: "33600000000" },
  ]);
  assert.equal(unknown[0].updated, false);
  assert.equal(store.row.data.messages[0].delivery, "failed");
});

test("le webhook lit les accusés et les messages, et la réponse n'attend pas la file des relances", () => {
  const body = {
    entry: [
      {
        changes: [
          {
            value: {
              messages: [{ id: "in-1", from: "33600000000", type: "text", text: { body: "Oui" } }],
              statuses: [{ id: "wamid.test", status: "delivered", recipient_id: "33600000000", timestamp: "1766000000" }],
            },
          },
        ],
      },
    ],
  };
  assert.equal(whatsapp.extractDeliveryStatuses(body).length, 1);
  assert.equal(whatsapp.extractIncomingMessages(body).length, 1);
  assert.equal(whatsapp.extractDeliveryStatuses({ entry: [{ changes: [{ value: { messages: [] } }] }] }).length, 0);

  const source = fs.readFileSync(path.join(__dirname, "whatsapp.js"), "utf8");
  const handler = source.slice(source.indexOf("async function handler"), source.indexOf("function scheduleAfterAck"));
  assert.doesNotMatch(handler, /loadDueRows|runPilotDuePass|shareDueRows/);
  assert.match(handler, /applyDeliveryReceipts/);
  assert.match(source, /const key = last9Phone\(incoming\.phone\)/);
});
