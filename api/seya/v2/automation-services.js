/**
 * Prestations autorisées pour les automatisations Seya.
 * Seul l'identifiant réel d'une prestation Bookéa compte.
 * Une liste vide n'autorise rien. Le nom du soin n'ouvre aucun envoi.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIMIT = 200;

function cleanServiceId(value) {
  const id = String(value || "").trim();
  return UUID.test(id) ? id.toLowerCase() : "";
}

function idList(value) {
  const seen = new Set();
  const ids = [];
  for (const item of Array.isArray(value) ? value : []) {
    const id = cleanServiceId(item);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    ids.push(id);
    if (ids.length >= LIMIT) {
      break;
    }
  }
  return ids;
}

function normalizeAutomationServices(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    confirmation: idList(source.confirmation),
    recoveryCancel: idList(source.recoveryCancel || source.recovery_cancel),
    recoveryNoShow: idList(source.recoveryNoShow || source.recovery_noshow),
  };
}

function listForChannel(lists, channel) {
  const normalized = normalizeAutomationServices(lists);
  if (channel === "confirmation") {
    return normalized.confirmation;
  }
  if (channel === "recovery_cancel") {
    return normalized.recoveryCancel;
  }
  if (channel === "recovery_noshow") {
    return normalized.recoveryNoShow;
  }
  return [];
}

function serviceAllowed(lists, channel, serviceId) {
  const id = cleanServiceId(serviceId);
  if (!id) {
    return false;
  }
  return listForChannel(lists, channel).includes(id);
}

function confirmationHandlesService({ enabled, granted, automationServices, serviceId }) {
  return enabled === true && granted === true && serviceAllowed(automationServices, "confirmation", serviceId);
}

module.exports = {
  cleanServiceId,
  confirmationHandlesService,
  normalizeAutomationServices,
  serviceAllowed,
};
