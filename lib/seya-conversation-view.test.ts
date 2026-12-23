import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeSeyaConversation,
  pickLoadedConversation,
} from "./seya-conversation-view.ts";

test("une conversation incomplète reste affichable", () => {
  const conversation = normalizeSeyaConversation({
    id: "fil-1",
    messages: undefined,
    proposedSlots: undefined,
    qualification: undefined,
    sendError: { message: "x" } as unknown as string,
  });
  assert.deepEqual(conversation.messages, []);
  assert.deepEqual(conversation.proposedSlots, []);
  assert.equal(conversation.qualification.zone, "");
  assert.equal(typeof conversation.sendError, "string");
});

test("un texte de message non textuel ne casse pas le fil", () => {
  const conversation = normalizeSeyaConversation({
    id: "fil-2",
    messages: [{ id: "m1", author: "lead", text: { caption: "photo" } as unknown as string, at: "2026-12-01T10:00:00.000Z" }],
  });
  assert.equal(conversation.messages[0].text, "");
});

test("le chargement au clic ne prend pas un autre fil par défaut", () => {
  const picked = pickLoadedConversation(
    [
      { id: "autre", leadId: "lead-b", phone: "0600000001", messages: [{ id: "a", author: "seya", text: "autre", at: "" }] },
      { id: "cible", leadId: "lead-a", phone: "0600000002", messages: [{ id: "b", author: "seya", text: "cible", at: "" }] },
    ],
    { id: "cible", leadId: "lead-a", phone: "0600000002" },
  );
  assert.equal(picked?.id, "cible");
  const missing = pickLoadedConversation(
    [{ id: "autre", leadId: "lead-b", phone: "0600000001", messages: [] }],
    { id: "cible", leadId: "lead-a", phone: "0600000002" },
  );
  assert.equal(missing, null);
});

test("un fil unique du même prospect peut être repris, jamais le premier venu", () => {
  const picked = pickLoadedConversation(
    [
      { id: "autre", leadId: "lead-b", phone: "0600000001", messages: [] },
      { id: "cible-2", leadId: "lead-a", phone: "0600000002", messages: [{ id: "b", author: "seya", text: "cible", at: "" }] },
    ],
    { id: "ancien-id", leadId: "lead-a", phone: "0600000002" },
  );
  assert.equal(picked?.id, "cible-2");
});
