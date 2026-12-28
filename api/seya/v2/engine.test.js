const assert = require("node:assert/strict");
const test = require("node:test");
const { conversationEngine, engineChoice } = require("./engine");
const admin = require("./modules-admin");
const { keepFilledSeya } = require("../settings-patch");
const { tryLiveV2Reply } = require("./live-reply");
const { shouldSkipRelance } = require("../relance");

test("un centre sans choix reste sur V1, y compris avec une valeur proche", () => {
  assert.equal(conversationEngine({}), "v1");
  assert.equal(conversationEngine({ engine: "V2" }), "v1");
  assert.equal(conversationEngine({ engine: true }), "v1");
  assert.equal(conversationEngine({ engine: "v2" }), "v2");
  assert.equal(engineChoice("v2"), "v2");
  assert.equal(engineChoice("preview"), "");
});

test("le super admin bascule un seul centre et laisse les autres champs", () => {
  const before = {
    seya: { brief: "Ne jamais proposer le samedi.", whatsappAgentEnabled: true },
    seyaQuota: { conversationLimit: 100 },
  };
  const opened = admin.settingsAfterAdminAccess(before, { engine: "v2" });
  assert.equal(opened.seya.engine, "v2");
  assert.equal(opened.seya.brief, before.seya.brief);
  assert.deepEqual(opened.seyaQuota, before.seyaQuota);
  assert.equal(opened.seya.modules.grants.quotes, false);
  assert.equal(opened.seya.modules.grants.loyalty, false);

  const granted = admin.settingsAfterAdminAccess(opened, { grants: { quotes: true } });
  assert.equal(granted.seya.engine, "v2");
  assert.equal(granted.seya.modules.manual.quotes, true);

  const closed = admin.settingsAfterAdminAccess(granted, { engine: "v1" });
  assert.equal(closed.seya.engine, "v1");
  assert.equal(closed.seya.modules.manual.quotes, true);

  const ignored = admin.settingsAfterAdminAccess(closed, { engine: "preview" });
  assert.equal(ignored.seya.engine, "v1");
});

test("un enregistrement de fiche ne retire pas le moteur choisi", () => {
  const kept = keepFilledSeya({ engine: "v2", brief: "Ouvert le jeudi." }, { brief: "Ouvert le jeudi soir." });
  assert.equal(kept.engine, "v2");
  assert.equal(kept.brief, "Ouvert le jeudi soir.");
});

test("un changement de moteur ou une fiche incomplète laisse les relances devis du centre", () => {
  const before = {
    seyaQuota: { conversationLimit: 80 },
    sms: { quota: 10 },
    seya: {
      engine: "v2",
      seyaMission: "welcome_relance_book",
      brief: "Consignes du centre.",
      whatsappAgentEnabled: true,
      treatmentBriefs: [{ name: "Cryo", brief: "Tarif enregistré." }],
      offerMaps: [{ match: "minceur", template: "offre_minceur" }],
      relances: [{ day: 2, message: "Relance du centre." }],
      negotiation: {
        enabled: true,
        commercialEnabled: true,
        followups: [{ afterDays: 2, message: "Bonjour {{1}}", template: "devis_relance" }],
      },
    },
  };
  const switched = admin.settingsAfterAdminAccess(before, { engine: "v1" });
  assert.equal(switched.seya.engine, "v1");
  assert.equal(switched.seya.brief, "Consignes du centre.");
  assert.equal(switched.seya.negotiation.followups[0].template, "devis_relance");
  assert.equal(switched.seya.offerMaps[0].template, "offre_minceur");
  assert.deepEqual(switched.seyaQuota, before.seyaQuota);
  assert.deepEqual(switched.sms, before.sms);
  const wiped = keepFilledSeya(before.seya, {
    ...before.seya,
    negotiation: { enabled: true, followups: [] },
    offerMaps: [],
    treatmentBriefs: [],
    relances: [],
    brief: "",
  });
  assert.equal(wiped.negotiation.followups[0].template, "devis_relance");
  assert.equal(wiped.offerMaps[0].template, "offre_minceur");
  assert.equal(wiped.treatmentBriefs[0].name, "Cryo");
  assert.equal(wiped.relances[0].message, "Relance du centre.");
  assert.equal(wiped.brief, "Consignes du centre.");
  assert.equal(wiped.engine, "v2");
});

test("V2 répond sans réserver, et un échec laisse la main à V1", async () => {
  const center = {
    id: "centre-essai",
    name: "Centre Essai",
    settings: {
      seya: {
        engine: "v2",
        seyaMission: "qualify_callback",
        modules: { manual: { quotes: true } },
      },
    },
  };
  let calls = 0;
  const answered = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation: { messages: [], qualification: { need: "Bilan" } },
    text: "Bonjour, je m'appelle Camille.",
    appointments: [],
    now: new Date("2026-12-16T10:00:00.000Z"),
    complete: async () => {
      calls += 1;
      return {
        calls: [
          {
            name: "commit",
            callId: "1",
            arguments: { reply: "Bonjour Camille, je transmets votre demande.", action: "reply" },
          },
        ],
      };
    },
  });
  assert.equal(calls, 1);
  assert.equal(answered.via, "v2");
  assert.equal(answered.shouldBook, null);
  assert.equal(answered.conversation.messages.at(-1).text, "Bonjour Camille, je transmets votre demande.");
  assert.equal(answered.conversation.stopped, false);

  const stopped = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation: answered.conversation,
    text: "Ne m'écrivez plus, s'il vous plaît.",
    appointments: [],
    now: new Date("2026-12-16T10:05:00.000Z"),
    complete: async () => ({
      calls: [
        {
          name: "commit",
          callId: "2",
          arguments: { reply: "C'est noté, je ne vous relancerai pas.", action: "reply" },
        },
      ],
    }),
  });
  assert.equal(stopped.conversation.stopped, true);
  assert.equal(stopped.conversation.v2Memory.stopped, true);
  assert.equal(shouldSkipRelance(stopped.conversation), true);
  assert.equal(stopped.shouldBook, null);

  const v1 = {
    id: "centre-v1",
    name: "Centre V1",
    settings: { seya: { seyaMission: "book" } },
  };
  const untouched = await tryLiveV2Reply({
    center: v1,
    seya: v1.settings.seya,
    conversation: { messages: [] },
    text: "Bonjour",
    complete: async () => {
      throw new Error("V1 ne doit pas appeler le modèle");
    },
  });
  assert.equal(untouched, null);

  const failed = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation: { messages: [] },
    text: "Bonjour",
    complete: async () => {
      throw new Error("modèle indisponible");
    },
  });
  assert.equal(failed?.via, "v2");
  assert.match(String(failed?.conversation?.messages?.at(-1)?.text || ""), /reste avec vous/);
  assert.equal(failed?.shouldBook, null);
});
