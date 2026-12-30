const { readHours } = require("../agent");
const { formatCenterAddress, formatCenterEmail, formatCenterPhone } = require("../center-facts");
const { centerNotifyEmails } = require("../center-notify");
const { isLegacyGeneralBrief } = require("../general-brief");
const { canBookSeya, resolveSeyaMission } = require("../mission");
const { normalizeNegotiation } = require("./negotiation");
const { normalizePriceDisclosure, selectPriceLines } = require("./price-talk");
const { normalizeConfirmation } = require("./confirmation");
const { normalizeRecovery } = require("./recovery");
const { normalizeAutomationServices } = require("./automation-services");
const { moduleAllowed } = require("./modules");

const MISSIONS = ["book", "welcome_relance", "welcome_relance_book", "qualify_callback"];

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function asList(value) {
  return Array.isArray(value) ? value : [];
}

function policyFromCenter(center) {
  const settings = asRecord(center?.settings);
  const seya = asRecord(settings.seya);
  const publicSettings = asRecord(settings.public);
  const profile = asRecord(publicSettings.center);
  const missionRaw = String(seya.seyaMission || "").trim();
  const mission = resolveSeyaMission(seya);
  const relances = [0, 1, 2].map((index) => {
    const row = asRecord(asList(seya.relances)[index]);
    const day = Math.floor(Number(row.afterDays));
    return {
      afterDays: Number.isFinite(day) && day > 0 ? Math.min(365, day) : [1, 5, 14][index],
      message: String(row.message || "").trim(),
    };
  });
  const services = asList(publicSettings.services)
    .filter((item) => item && item.visible !== false)
    .map((item) => ({
      name: String(item.name || "").trim(),
      price: item.price == null || item.price === "" ? null : Number(item.price),
      duration: Number(item.duration) > 0 ? Number(item.duration) : null,
      depositEnabled: item.depositEnabled === true,
      depositAmount: Number(item.depositAmount) > 0 ? Number(item.depositAmount) : null,
      cabins: String(item.cabins || "").trim(),
      practitioners: String(item.practitioners || "").trim(),
    }))
    .filter((item) => item.name);
  const briefs = asList(seya.treatmentBriefs).map((item) => ({
    name: String(item?.name || item?.title || "").trim(),
    brief: String(item?.brief || "").trim(),
    pricing: asRecord(item?.pricing),
    health: asRecord(item?.health),
  }));
  const storedBrief = String(seya.brief || "").trim();
  const address = formatCenterAddress(center);
  const planning = asRecord(asRecord(settings.agenda).team);
  const horizonMonths = Math.max(
    3,
    ...asList(planning.schedules).map((item) => Number(item?.months) || 0),
  );

  return {
    centerId: String(center?.id || ""),
    centerName: String(center?.name || profile.name || "").trim(),
    slug: String(center?.slug || "").trim(),
    city: String(center?.city || profile.city || asRecord(settings.center).city || "").trim(),
    address,
    phone: formatCenterPhone(center),
    email: formatCenterEmail(center),
    mission,
    missionRecorded: MISSIONS.includes(missionRaw),
    canBook: canBookSeya(mission) && moduleAllowed(seya, "booking"),
    whatsappEnabled: seya.whatsappAgentEnabled !== false,
    relanceEnabled: typeof seya.relanceEnabled === "boolean" ? seya.relanceEnabled : mission === "welcome_relance" || mission === "welcome_relance_book",
    relances,
    hours: readHours(settings),
    planning,
    bookingHorizonDays: Math.min(186, Math.max(62, horizonMonths * 31)),
    services,
    briefs,
    offerMaps: asList(seya.offerMaps).map((item) => ({
      match: String(item?.match || "").trim(),
      label: String(item?.label || "").trim(),
      template: String(item?.template || "").trim(),
    })),
    centerInstructions: storedBrief && !isLegacyGeneralBrief(storedBrief) ? storedBrief : "",
    priceDisclosure: normalizePriceDisclosure(seya.priceDisclosure),
    centerProfile: asRecord(seya.centerProfile),
    depositLinks: asList(publicSettings.depositLinks)
      .filter((item) => item && item.active !== false && String(item.url || "").trim())
      .map((item) => ({
        name: String(item.name || "").trim(),
        url: String(item.url || "").trim(),
        message: String(item.message || "").trim(),
      })),
    notifyEmails: notifyEmails(center, seya),
    negotiation: {
      ...normalizeNegotiation(seya.negotiation),
      quotesGranted: moduleAllowed(seya, "quotes"),
      commercialGranted: moduleAllowed(seya, "negotiation"),
    },
    recovery: {
      ...normalizeRecovery(seya.recovery),
      cancelGranted: moduleAllowed(seya, "recovery_cancel"),
      noShowGranted: moduleAllowed(seya, "recovery_noshow"),
    },
    confirmation: {
      ...normalizeConfirmation(seya.confirmation),
      granted: moduleAllowed(seya, "confirmation"),
    },
    automationServices: normalizeAutomationServices(seya.automationServices),
    sms: {
      reminder48hEnabled: asRecord(settings.sms).reminder48hEnabled === true,
      reminder24hEnabled: asRecord(settings.sms).reminder24hEnabled === true,
    },
  };
}

function notifyEmails(center, seya) {
  try {
    return centerNotifyEmails(center, seya);
  } catch {
    return [];
  }
}

function serviceForOffer(policy, offer) {
  const needle = String(offer || "").trim().toLowerCase();
  if (!needle) {
    return null;
  }
  return (
    policy.services.find((item) => item.name.toLowerCase() === needle) ||
    policy.services.find((item) => needle.includes(item.name.toLowerCase()) || item.name.toLowerCase().includes(needle)) ||
    null
  );
}

function briefForOffer(policy, offer) {
  const needle = String(offer || "").trim().toLowerCase();
  if (!needle) {
    return null;
  }
  return (
    policy.briefs.find((item) => item.name.toLowerCase() === needle) ||
    policy.briefs.find((item) => needle.includes(item.name.toLowerCase()) || item.name.toLowerCase().includes(needle)) ||
    null
  );
}

function priceLines(policy, offer, text = "") {
  return selectPriceLines({ policy, offer, text }).lines;
}

function hoursLine(policy) {
  const names = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
  return policy.hours
    .map((item) => {
      const name = names[Number(item.weekday)] || `jour ${item.weekday}`;
      return item.closed ? `${name} fermé` : `${name} ${item.startTime}–${item.endTime}`;
    })
    .join(", ");
}

module.exports = {
  briefForOffer,
  hoursLine,
  policyFromCenter,
  priceLines,
  serviceForOffer,
};
