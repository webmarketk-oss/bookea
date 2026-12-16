const assert = require("node:assert/strict");
const test = require("node:test");
const { buildMarketplace, categorySlugForLabel } = require("./marketplace-catalog");

const now = Date.parse("2026-11-28T10:00:00");

const center = {
  name: "JFG Clinique",
  city: "Clermont-Ferrand",
  hours: [
    { weekday: 6, startTime: "09:00", closed: false },
    { weekday: 1, startTime: "10:00", closed: false },
  ],
  services: [
    { id: 1, name: "Cryolipolyse", category: "Silhouette", price: 180, visible: true },
    { id: 2, name: "Épilation Laser", category: "Laser", price: 120, visible: true },
    { id: 3, name: "Hydrafacial", category: "Soin du visage", price: 89, visible: true },
    { id: 4, name: "Soin sans rayon", category: "", price: 40, visible: true },
  ],
  offers: [
    {
      id: 10,
      title: "Bilan minceur + soin découverte",
      serviceName: "Cryolipolyse",
      price: 39,
      oldPrice: 180,
      visible: true,
      timerEnabled: true,
      endsAt: "2026-12-20",
      endsAtTime: "18:00",
      limitedSpots: 4,
      spotsTracked: true,
    },
    {
      id: 11,
      title: "Laser jambes",
      serviceName: "Épilation Laser",
      price: 99,
      oldPrice: 150,
      visible: true,
      timerEnabled: true,
      endsAt: "2026-12-08",
      limitedSpots: 2,
      spotsTracked: true,
    },
    {
      id: 12,
      title: "Promo expirée",
      serviceName: "Hydrafacial",
      price: 19,
      oldPrice: 89,
      visible: true,
      timerEnabled: true,
      endsAt: "2026-11-01",
      limitedSpots: 3,
      spotsTracked: true,
    },
    {
      id: 13,
      title: "Promo pas encore commencée",
      serviceName: "Hydrafacial",
      price: 29,
      oldPrice: 89,
      visible: true,
      startsAt: "2026-12-01",
      limitedSpots: 5,
      spotsTracked: true,
    },
    {
      id: 14,
      title: "Quota épuisé",
      serviceName: "Épilation Laser",
      price: 49,
      oldPrice: 120,
      visible: true,
      limitedSpots: 0,
      spotsTracked: true,
    },
  ],
};

test("une prestation hérite de sa catégorie marketplace", () => {
  assert.equal(categorySlugForLabel("Silhouette"), "minceur");
  assert.equal(categorySlugForLabel("Laser"), "laser");
  assert.equal(categorySlugForLabel(""), "");
});

test("le même centre envoie la minceur et le laser dans leur page", () => {
  const minceur = buildMarketplace({ centers: [center], category: "minceur", now });
  const laser = buildMarketplace({ centers: [center], category: "laser", now });

  assert.deepEqual(
    minceur.offers.map((offer) => offer.title),
    ["Bilan minceur + soin découverte"],
  );
  assert.deepEqual(
    laser.offers.map((offer) => offer.title),
    ["Laser jambes"],
  );
  assert.equal(laser.offers[0].badge, "Plus que 2 places");
  assert.ok(minceur.services.some((service) => service.name === "Cryolipolyse"));
  assert.ok(laser.services.some((service) => service.name === "Épilation Laser"));
  assert.equal(
    minceur.services.some((service) => service.name === "Épilation Laser"),
    false,
  );
  assert.ok(minceur.slots.length > 0);
  assert.ok(minceur.slots.every((slot) => slot.service === "Cryolipolyse"));
  assert.ok(laser.slots.length > 0);
  assert.ok(laser.slots.every((slot) => slot.service === "Épilation Laser"));
});

test("une promo expirée, future ou sans place sort de l’accueil et de sa catégorie", () => {
  const home = buildMarketplace({ centers: [center], now });
  const titles = home.offers.map((offer) => offer.title);
  assert.deepEqual(titles.sort(), ["Bilan minceur + soin découverte", "Laser jambes"]);
  const visage = buildMarketplace({
    centers: [center],
    category: "soins-du-visage",
    now,
  });
  assert.deepEqual(visage.offers, []);
  assert.ok(visage.services.some((service) => service.name === "Hydrafacial"));
});

test("voir toutes les offres garde la catégorie et la ville", () => {
  const page = buildMarketplace({
    centers: [center],
    category: "laser",
    city: "Clermont-Ferrand",
    now,
  });
  assert.equal(
    page.seeAllHref,
    "/categorie/laser/offres?ville=Clermont-Ferrand",
  );
  const otherCity = buildMarketplace({
    centers: [center],
    category: "laser",
    city: "Lyon",
    now,
  });
  assert.deepEqual(otherCity.offers, []);
  assert.deepEqual(otherCity.services, []);
});

test("le classement des prestations réservées n’apparaît qu’avec assez de données", () => {
  const empty = buildMarketplace({ centers: [center], category: "laser", now });
  assert.deepEqual(empty.popular, []);
  const ranked = buildMarketplace({
    centers: [center],
    category: "minceur",
    now,
    bookings: [],
  });
  assert.deepEqual(ranked.popular, []);
  const withBookings = buildMarketplace({
    centers: [
      {
        ...center,
        services: [
          ...center.services,
          { id: 5, name: "Bilan minceur", category: "Minceur", price: 39, visible: true },
        ],
      },
    ],
    category: "minceur",
    now,
    bookings: [
      { treatment: "Cryolipolyse", status: "confirmed", at: "2026-11-20", center: "JFG Clinique", city: "Clermont-Ferrand" },
      { treatment: "Cryolipolyse", status: "confirmed", at: "2026-11-21", center: "JFG Clinique", city: "Clermont-Ferrand" },
      { treatment: "Bilan minceur", status: "confirmed", at: "2026-11-22", center: "JFG Clinique", city: "Clermont-Ferrand" },
    ],
  });
  assert.equal(withBookings.popular[0].name, "Cryolipolyse");
  assert.equal(withBookings.popular[0].bookings, 2);
});

const {
  PUBLIC_CENTER_COLUMNS,
  cachedPublicCenters,
  clearPublicMarketplaceCache,
  publicBooking,
  publicCenterFromRow,
} = require("./marketplace-catalog");

test("la fiche publique ne garde pas les réglages internes", () => {
  const card = publicCenterFromRow({
    name: "Centre Public",
    city: "Vichy",
    public_profile_enabled: true,
    settings: {
      center: { name: "Centre Public", city: "Vichy", email: "secret@centre.fr" },
      hours: [{ weekday: 1, startTime: "09:00", endTime: "19:00", closed: false, staffNote: "privé" }],
      services: [{ id: 1, name: "Soin", category: "Visage", price: 49, photo: "/marketplace/offer-care.jpg", note: "interne" }],
      offers: [{ id: 2, title: "Bilan", serviceName: "Soin", price: 39, oldPrice: 59, photo: "/marketplace/offer-care.jpg", internalNote: "marge" }],
      seya: { prompt: "consigne secrète" },
      sms: { jobs: [{ phone: "0600000000" }] },
    },
  });
  const encoded = JSON.stringify(card);
  assert.equal(encoded.includes("secret@"), false);
  assert.equal(encoded.includes("consigne secrète"), false);
  assert.equal(encoded.includes("0600000000"), false);
  assert.equal(encoded.includes("interne"), false);
  assert.equal(card.services[0].name, "Soin");
  assert.equal(card.services[0].price, 49);
  assert.equal(card.services[0].photo, "/marketplace/offer-care.jpg");
  assert.equal(card.offers[0].title, "Bilan");
  assert.equal(card.offers[0].price, 39);
  assert.equal(card.offers[0].oldPrice, 59);
  assert.equal(card.offers[0].photo, "/marketplace/offer-care.jpg");
  assert.equal(card.hours[0].startTime, "09:00");
  assert.equal(card.hours[0].endTime, "19:00");
  assert.equal(card.name, "Centre Public");
  assert.equal(card.city, "Vichy");
});

test("un centre non publié n'entre pas dans la marketplace", () => {
  assert.equal(publicCenterFromRow({ name: "Fermé", public_profile_enabled: false, settings: {} }), null);
});

test("le classement public ne conserve que le soin, le centre et la ville", () => {
  const booking = publicBooking({
    status: "confirmed",
    appointment_date: "2026-12-01",
    services: { name: "Laser", secret: "dossier" },
    centers: { name: "Centre", city: "Vichy", phone: "0600000000" },
    client_name: "Camille",
  });
  assert.deepEqual(booking, {
    treatment: "Laser",
    status: "confirmed",
    at: "2026-12-01",
    center: "Centre",
    city: "Vichy",
  });
});

test("le catalogue public est réutilisé pendant une minute", async () => {
  clearPublicMarketplaceCache();
  let reads = 0;
  const load = async () => {
    reads += 1;
    return [{ name: "Centre", city: "Vichy", public_profile_enabled: true, settings: { services: [] } }];
  };
  const now = Date.parse("2026-12-16T10:00:00Z");
  await cachedPublicCenters(load, now);
  await cachedPublicCenters(load, now + 30_000);
  assert.equal(reads, 1);
  await cachedPublicCenters(load, now + 61_000);
  assert.equal(reads, 2);
  assert.match(PUBLIC_CENTER_COLUMNS, /settings->hours/);
  assert.equal(PUBLIC_CENTER_COLUMNS.includes("settings,") , false);
  clearPublicMarketplaceCache();
});
