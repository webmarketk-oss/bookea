const { inferCareFamily } = require("./care-family");
const { matchCatalogService } = require("./catalog-booking");

function normalize(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function catalogServices(seya) {
  if (Array.isArray(seya?.catalogServices) && seya.catalogServices.length) {
    return seya.catalogServices;
  }
  const publicSettings =
    seya?.public && typeof seya.public === "object" ? seya.public : {};
  return Array.isArray(publicSettings.services) ? publicSettings.services : [];
}

function pickCatalogService(seya, family, offer) {
  const services = catalogServices(seya);
  const named = matchCatalogService(services, offer || family, seya);
  if (named) {
    return named;
  }
  if (!family) {
    return null;
  }
  return (
    services.find(
      (item) =>
        inferCareFamily(`${item?.name || ""} ${item?.category || ""}`) === family,
    ) || null
  );
}

function matchByFamily(items, family, textOf) {
  if (!family || !Array.isArray(items) || !items.length) {
    return null;
  }
  return (
    items.find((item) => inferCareFamily(textOf(item) || "") === family) || null
  );
}

function namesList(value) {
  return String(value || "")
    .split(/[,/;]+/)
    .map((item) => normalize(item))
    .filter((item) => item.length > 1 && !/^(toutes?|tous)$/.test(item));
}

function pickByListedName(items, listed, textOf) {
  const needles = namesList(listed);
  if (!needles.length || !Array.isArray(items)) {
    return null;
  }
  return (
    items.find((item) => {
      const current = normalize(textOf(item));
      return needles.some(
        (needle) => current === needle || current.includes(needle) || needle.includes(current),
      );
    }) || null
  );
}

function matchCenterResource(items, wanted, textOf, fallback) {
  const list = Array.isArray(items) ? items : [];
  const id = String(wanted?.id || "").trim();
  if (id) {
    return list.find((item) => String(item?.id || "") === id) || null;
  }
  const label = String(wanted?.label || "").trim();
  if (label) {
    return pickByListedName(list, label, textOf) || null;
  }
  return fallback || null;
}

function pickBookingResources({
  rooms,
  practitioners,
  services,
  seya,
  family,
  offer,
} = {}) {
  const catalog = pickCatalogService(seya, family, offer);
  const practitionerName = (item) =>
    `${item?.first_name || ""} ${item?.last_name || item?.name || ""}`.trim();
  const service =
    matchByFamily(services, family, (item) => item?.name) ||
    pickByListedName(services, catalog?.name, (item) => item?.name) ||
    null;
  const listedCabins = namesList(catalog?.cabins);
  const listedStaff = namesList(catalog?.practitioners);
  const room =
    pickByListedName(rooms, catalog?.cabins, (item) => item?.name) ||
    (listedCabins.length
      ? null
      : matchByFamily(rooms, family, (item) => item?.name) || rooms?.[0] || null);
  const practitioner =
    pickByListedName(practitioners, catalog?.practitioners, practitionerName) ||
    (listedStaff.length
      ? null
      : matchByFamily(practitioners, family, practitionerName) ||
        practitioners?.[0] ||
        null);
  const catalogDuration = Number(catalog?.duration);
  return {
    catalog,
    service,
    room,
    practitioner,
    durationMinutes:
      Number.isFinite(catalogDuration) && catalogDuration > 0
        ? catalogDuration
        : 0,
    cabinId: room?.id || "",
  };
}

module.exports = {
  catalogServices,
  matchCenterResource,
  pickBookingResources,
  pickCatalogService,
};
