const assert = require("node:assert/strict");
const test = require("node:test");
const { applyAgentSettings } = require("../agent-settings");
const { SEYA_FICHE_KEYS, SEYA_FICHE_SELECT, ficheFromRow } = require("../fiche-select");
const { moduleAllowed, normalizeModules } = require("./modules");
const { policyFromCenter } = require("./policy");
const { quoteRights } = require("./quote-sheet");

const OPTIONS = ["confirmation", "recovery_cancel", "recovery_noshow", "quotes", "negotiation"];

function grantedModules() {
  const gifted = {};
  for (const id of OPTIONS) gifted[id] = true;
  return {
    gifted,
    formula: "essential",
    subscription: { status: null, formula: null },
  };
}

function ficheOf(seya) {
  const row = {};
  for (const key of SEYA_FICHE_KEYS) {
    row[key] = seya[key] == null ? null : seya[key];
  }
  return ficheFromRow(row);
}

test("les paramètres, le crm et le moteur lisent le même droit offert sans abonnement", () => {
  assert.match(SEYA_FICHE_SELECT, /modules:settings->seya->modules/);
  assert.match(SEYA_FICHE_SELECT, /confirmation:settings->seya->confirmation/);
  assert.match(SEYA_FICHE_SELECT, /recovery:settings->seya->recovery/);
  assert.match(SEYA_FICHE_SELECT, /negotiation:settings->seya->negotiation/);
  const fiche = ficheOf({
    seyaMission: "welcome_relance_book",
    brief: "Ne jamais proposer le samedi.",
    modules: grantedModules(),
    confirmation: { enabled: false, instructions: "Confirmer avec le prénom." },
    recovery: { cancelEnabled: false, noShowEnabled: false, instructions: "Rester douce." },
    negotiation: { enabled: false, commercialEnabled: false, instructions: "Pas de remise." },
  });
  const modules = normalizeModules(fiche.modules);
  const reread = normalizeModules(modules);
  for (const id of OPTIONS) {
    assert.equal(moduleAllowed({ modules: reread }, id), true, id);
  }
  const rights = quoteRights({ modules: reread, negotiation: fiche.negotiation });
  assert.equal(rights.quotes, true);
  assert.equal(rights.followEnabled, false);
  const policy = policyFromCenter({
    id: "clermont",
    name: "Centre",
    settings: { seya: { ...fiche, modules: reread } },
  });
  assert.equal(policy.confirmation.granted, true);
  assert.equal(policy.recovery.cancelGranted, true);
  assert.equal(policy.recovery.noShowGranted, true);
  assert.equal(policy.negotiation.quotesGranted, true);
  assert.equal(policy.negotiation.commercialGranted, true);
  assert.equal(policy.mission, "welcome_relance_book");
});

test("une autorisation manuelle ouvre les cinq options et une suspension les ferme", () => {
  const manual = {};
  for (const id of OPTIONS) manual[id] = true;
  const authorized = normalizeModules({ manual, subscription: { status: null } });
  for (const id of OPTIONS) {
    assert.equal(moduleAllowed({ modules: authorized }, id), true, id);
  }
  const suspended = normalizeModules({
    manual,
    suspended: { quotes: true, negotiation: true, confirmation: true, recovery_cancel: true, recovery_noshow: true },
  });
  for (const id of OPTIONS) {
    assert.equal(moduleAllowed({ modules: suspended }, id), false, id);
  }
  assert.equal(quoteRights({ modules: suspended, negotiation: { enabled: true } }).quotes, false);
  assert.equal(normalizeModules({ formula: "business", subscription: { status: null } }).grants.quotes, false);
});

test("activer une option autorisée n'écrit ni le quota, ni la mission, ni les autres droits", () => {
  const seya = {
    seyaMission: "welcome_relance_book",
    brief: "Ne jamais proposer le samedi.",
    whatsappAgentEnabled: true,
    modules: grantedModules(),
    confirmation: { enabled: false, instructions: "Confirmer avec le prénom.", delayPreset: "48h" },
    recovery: { cancelEnabled: false, noShowEnabled: false, instructions: "Rester douce." },
    negotiation: { enabled: false, commercialEnabled: false, instructions: "Pas de remise." },
  };
  const current = {
    seyaQuota: { conversationLimit: 100, packLeads: 100 },
    seya,
  };
  const saved = applyAgentSettings(current, {
    settings: {
      ...seya,
      modules: normalizeModules(seya.modules),
      confirmation: { ...seya.confirmation, enabled: true },
    },
    changedKeys: ["confirmation"],
  }, { id: "clermont", name: "JFG" });
  assert.equal(saved.seya.confirmation.enabled, true);
  assert.equal(saved.seya.confirmation.instructions, "Confirmer avec le prénom.");
  assert.equal(saved.seya.seyaMission, "welcome_relance_book");
  assert.equal(saved.seya.brief, "Ne jamais proposer le samedi.");
  assert.equal(saved.seya.recovery.instructions, "Rester douce.");
  assert.equal(saved.seyaQuota.conversationLimit, 100);
  for (const id of OPTIONS) {
    assert.equal(moduleAllowed(saved.seya, id), true, id);
  }

  const refused = applyAgentSettings({
    seyaQuota: { conversationLimit: 100 },
    seya: { ...seya, modules: {} },
  }, {
    settings: { confirmation: { enabled: true, instructions: "Autre texte." } },
    changedKeys: ["confirmation"],
  }, { id: "clermont" });
  assert.equal(refused.seya.confirmation.enabled, false);
  assert.equal(refused.seyaQuota.conversationLimit, 100);
  assert.equal(refused.seya.seyaMission, "welcome_relance_book");
});
