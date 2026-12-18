import assert from "node:assert/strict";
import test from "node:test";

import {
  auditSeyaAccess,
  describeLoadedSeyaAccess,
  describeSeyaAccess,
  quotaMenuValue,
  isNewSeyaConversationBlocked,
  normalizeSeyaQuota,
  quotaChangeRecord,
  settingsForNewCenter,
  seyaRemainingConversations,
} from "./seya-quota.ts";

test("sans pack Seya, les nouvelles conversations restent ouvertes", () => {
  assert.equal(normalizeSeyaQuota(undefined).conversationLimit, null);
  assert.equal(
    isNewSeyaConversationBlocked({ seyaQuota: {} }, [{ leadId: "1" }]),
    false,
  );
});

test("un plafond atteint bloque seulement les nouveaux fils", () => {
  const settings = { seyaQuota: { conversationLimit: 2 } };
  const conversations = [{ leadId: "1" }, { leadId: "2" }];

  assert.equal(isNewSeyaConversationBlocked(settings, conversations), true);
  assert.equal(
    isNewSeyaConversationBlocked(settings, conversations, conversations[0]),
    false,
  );
  assert.equal(seyaRemainingConversations(2, 2), 0);
});

test("une valeur vide n’est pas une autorisation Illimité, et un zéro isolé n’est pas un blocage demandé", () => {
  assert.equal(describeSeyaAccess({ conversationLimit: null }).status, "untraced");
  assert.equal(describeLoadedSeyaAccess(null, {}).label, "Bloqué");
  assert.equal(
    describeLoadedSeyaAccess(null, { seyaMission: "book", engine: "v2" }).status,
    "untraced",
  );
  assert.equal(describeLoadedSeyaAccess({ conversationLimit: null }, {}).status, "untraced");
  assert.equal(
    describeLoadedSeyaAccess(null, { whatsappAgentEnabled: false }).status,
    "blocked",
  );
  assert.equal(
    quotaMenuValue({ limit: 0, explicitBlock: true, agentEnabled: false }),
    "0",
  );
  assert.equal(
    quotaMenuValue({ limit: null, agentEnabled: false }),
    "0",
  );
  assert.equal(
    quotaMenuValue({ limit: null, explicitUnlimited: true, agentEnabled: true }),
    "unlimited",
  );
  assert.equal(describeSeyaAccess({ conversationLimit: null, explicitUnlimited: true }).status, "unlimited");
  assert.equal(describeSeyaAccess({ conversationLimit: 0 }).reason.includes("sans demande"), true);
  assert.equal(describeSeyaAccess({ conversationLimit: 0, explicitBlock: true }).status, "blocked");
  assert.deepEqual(
    auditSeyaAccess({ quota: { conversationLimit: null, packLeads: 200 }, whatsappAgentEnabled: true }),
    ["illimité sans autorisation enregistrée", "pack souscrit sans plafond"],
  );
  assert.equal(
    auditSeyaAccess({ quota: { conversationLimit: 100, packLeads: 100, explicitUnlimited: false }, whatsappAgentEnabled: true }).length,
    0,
  );
});

test("un plafond inchangé ne crée pas de trace, un plafond différent en crée une seule", () => {
  assert.equal(
    quotaChangeRecord({
      from: 100,
      to: 100,
      at: "2026-12-16T12:00:00.000Z",
      author: "paiement",
      reason: "renouvellement",
    }),
    null,
  );
  const change = quotaChangeRecord({
    from: 100,
    to: 0,
    at: "2026-12-16T12:00:00.000Z",
    author: "super_admin",
    reason: "super_admin_block",
  });
  assert.deepEqual(change, {
    at: "2026-12-16T12:00:00.000Z",
    author: "super_admin",
    reason: "super_admin_block",
    from: 100,
    to: 0,
  });
  assert.equal(normalizeSeyaQuota({ conversationLimit: 100, lastChange: change }).lastChange?.to, 0);
  assert.equal(normalizeSeyaQuota({ conversationLimit: 100 }).lastChange, null);
});

test("bloqué à 0 empêche toute nouvelle conversation", () => {
  assert.equal(
    isNewSeyaConversationBlocked({ seyaQuota: { conversationLimit: 0 } }, []),
    true,
  );
});

test("un nouveau centre attend une autorisation, un centre déjà ouvert reste ouvert", () => {
  const created = settingsForNewCenter();
  assert.equal(created.seyaQuota.conversationLimit, 0);
  assert.equal(created.seyaQuota.explicitUnlimited, false);
  assert.equal(created.seya.whatsappAgentEnabled, false);
  assert.equal(describeSeyaAccess(created.seyaQuota).status, "pending");
  assert.equal(isNewSeyaConversationBlocked(created, []), true);
  assert.equal(isNewSeyaConversationBlocked({ seyaQuota: {} }, []), false);
  assert.equal(describeSeyaAccess({ conversationLimit: null }).status, "untraced");
  assert.equal(describeSeyaAccess({ conversationLimit: 100, packLeads: 100 }).status, "pack");
});
