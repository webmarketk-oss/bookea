const { confirmationHandlesService } = require("../seya/v2/automation-services");
const { normalizeConfirmation } = require("../seya/v2/confirmation");
const { moduleAllowed } = require("../seya/v2/modules");

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function seyaOwnsConfirmation(settings, serviceId) {
  const seya = asRecord(asRecord(settings).seya);
  return confirmationHandlesService({
    enabled: normalizeConfirmation(seya.confirmation).enabled === true,
    granted: moduleAllowed(seya, "confirmation") === true,
    automationServices: seya.automationServices,
    serviceId,
  });
}

module.exports = { seyaOwnsConfirmation };
