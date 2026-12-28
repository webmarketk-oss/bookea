const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectCenter, inspectConversation, resumeCandidate } = require("./continuity");
const { loadRelanceHoldKeys } = require("./crm-sync");

const NOW = new Date("2026-12-28T10:00:00.000Z");

function thread(overrides = {}) {
  return {
    leadId: "lead-1",
    phone: "0611223344",
    status: "En cours",
    lastInboundIds: ["wamid.1"],
    messages: [
      { author: "seya", text: "Bonjour.", at: "2026-12-27T09:00:00.000Z" },
      { author: "lead", text: "Le prix ?", at: "2026-12-27T10:00:00.000Z" },
    ],
    ...overrides,
  };
}

test("un message resté sans réponse est une anomalie reprenable", () => {
  const issue = inspectConversation(thread(), { now: NOW });
  assert.equal(issue.kind, "unanswered");
  assert.equal(issue.resume, true);
  assert.equal(resumeCandidate(thread(), NOW).text, "Le prix ?");
});

test("une prise en main humaine, un refus ou un plafond restent des arrêts légitimes", () => {
  assert.equal(
    inspectConversation(thread({ crmStatus: "Discussion avec le centre" }), { now: NOW }).kind,
    "legitimate",
  );
  assert.equal(
    inspectConversation(thread({ stopped: true }), { now: NOW }).reason,
    "refused",
  );
  assert.equal(
    inspectConversation(thread({ quotaBlocked: true }), { now: NOW }).reason,
    "quota",
  );
  assert.equal(resumeCandidate(thread({ quotaBlocked: true }), NOW), null);
});

test("après trois reprises, l’anomalie demande une intervention humaine", () => {
  const issue = inspectConversation(
    thread({ continuityResume: { attempts: 3 }, sendError: "Seya n’a pas pu répondre. Reprenez la conversation." }),
    { now: NOW },
  );
  assert.equal(issue.human, true);
  assert.equal(issue.resume, false);
});

test("À relancer ne bloque pas, Devis retient la relance sans masquer un message sans réponse", () => {
  const waiting = inspectCenter({
    conversations: [
      thread({
        crmStatus: "À relancer",
        messages: [
          { author: "seya", text: "Bonjour.", at: "2026-12-20T09:00:00.000Z" },
        ],
      }),
    ],
    seya: { whatsappAgentEnabled: true, relances: [{ afterDays: 1 }, { afterDays: 5 }, { afterDays: 14 }] },
    settings: { seyaQuota: { conversationLimit: 100 } },
    centerName: "Centre test",
    now: NOW,
  });
  assert.equal(waiting.counts.relanceDue, 1);

  const devis = inspectConversation(
    thread({ crmStatus: "Devis" }),
    { now: NOW },
  );
  assert.equal(devis.kind, "unanswered");
});

test("une lecture CRM impossible reste visible pour le centre", async () => {
  const hold = await loadRelanceHoldKeys(null, "center-1", NOW);
  const report = inspectCenter({
    conversations: [thread({ messages: [{ author: "seya", text: "Bonjour.", at: "2026-12-20T09:00:00.000Z" }] })],
    seya: { whatsappAgentEnabled: true },
    settings: { seyaQuota: { conversationLimit: 100 } },
    centerName: "Centre test",
    crmHold: hold,
    now: NOW,
  });
  assert.equal(report.blocked[0].reason, "crm_unreadable");
  assert.equal(report.human.length > 0, true);
});

test("le rapport Super Admin ne renvoie pas le texte des conversations", () => {
  const report = inspectCenter({
    conversations: [thread({ sendError: "Seya n’a pas pu envoyer sa réponse WhatsApp." })],
    seya: { whatsappAgentEnabled: true },
    settings: { seyaQuota: { conversationLimit: 100 } },
    centerName: "Centre test",
    now: NOW,
  });
  const dumped = JSON.stringify(report);
  assert.doesNotMatch(dumped, /Le prix/);
  assert.equal(report.unanswered[0].phoneTail, "3344");
});
