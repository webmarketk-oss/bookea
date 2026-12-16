function fold(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

const CATEGORIES = [
  {
    slug: "coiffure",
    title: "Coiffure",
    aliases: ["coiffeur", "coiffure", "barbier"],
    photo: "/marketplace/offer-hair.jpg",
  },
  {
    slug: "soins-du-visage",
    title: "Soins du visage",
    aliases: ["soin du visage", "soin visage", "soins du visage", "visage"],
    photo: "/marketplace/offer-care.jpg",
  },
  {
    slug: "laser",
    title: "Laser",
    aliases: ["laser"],
    photo: "/marketplace/offer-spa.jpg",
  },
  {
    slug: "minceur",
    title: "Minceur",
    aliases: ["minceur", "soins minceur", "silhouette"],
    photo: "/marketplace/offer-spa.jpg",
  },
  {
    slug: "beaute-des-ongles",
    title: "Beauté des ongles",
    aliases: ["beaute des ongles", "ongles"],
    photo: "/marketplace/offer-nails.jpg",
  },
  {
    slug: "massage",
    title: "Massage",
    aliases: ["massage", "bien-etre", "spa"],
    photo: "/marketplace/offer-spa.jpg",
  },
  {
    slug: "beaute-du-regard",
    title: "Beauté du regard",
    aliases: ["beaute du regard"],
    photo: "/marketplace/offer-care.jpg",
  },
  {
    slug: "institut-beaute",
    title: "Institut beauté",
    aliases: ["institut beaute", "bilan"],
    photo: "/marketplace/hero-portrait.jpg",
  },
];

function marketplaceCategories() {
  return CATEGORIES.map((item) => ({ ...item }));
}

function categoryBySlug(slug) {
  const key = fold(slug);
  return CATEGORIES.find((item) => item.slug === key) || null;
}

function categorySlugForLabel(label) {
  const key = fold(label);
  if (!key) {
    return "";
  }
  const match = CATEGORIES.find(
    (item) => item.slug === key || item.aliases.includes(key),
  );
  return match ? match.slug : "";
}

function offerDeadline(offer) {
  if (!offer || !offer.timerEnabled || !offer.endsAt) {
    return null;
  }
  const time = /^\d{2}:\d{2}$/.test(String(offer.endsAtTime || ""))
    ? offer.endsAtTime
    : "23:59";
  const stamp = Date.parse(`${offer.endsAt}T${time}:00`);
  return Number.isNaN(stamp) ? null : stamp;
}

function offerIsActive(offer, now = Date.now()) {
  if (!offer || offer.visible === false) {
    return false;
  }
  if (offer.startsAt) {
    const start = Date.parse(`${offer.startsAt}T00:00:00`);
    if (!Number.isNaN(start) && start > now) {
      return false;
    }
  }
  const deadline = offerDeadline(offer);
  if (deadline != null && deadline <= now) {
    return false;
  }
  if (offer.spotsTracked && Number(offer.limitedSpots) <= 0) {
    return false;
  }
  return true;
}

function offerBadge(offer, now = Date.now()) {
  const spots = Number(offer.limitedSpots);
  if (offer.spotsTracked && spots === 1) {
    return "Plus qu’une place";
  }
  if (offer.spotsTracked && spots > 1 && spots <= 5) {
    return `Plus que ${spots} places`;
  }
  const deadline = offerDeadline(offer);
  if (deadline == null) {
    return "";
  }
  const left = deadline - now;
  if (left <= 24 * 60 * 60 * 1000) {
    return "Dernier jour";
  }
  if (left <= 7 * 24 * 60 * 60 * 1000) {
    const weekday = new Date(deadline).toLocaleDateString("fr-FR", {
      weekday: "long",
    });
    return `Se termine ${weekday}`;
  }
  return `Jusqu'au ${new Date(deadline).toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "short",
  })}`;
}

function cityMatches(centerCity, city) {
  const wanted = fold(city);
  if (!wanted) {
    return true;
  }
  return fold(centerCity).includes(wanted);
}

function nextSlots(hours, now = new Date(), count = 2) {
  const labels = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"];
  const list = Array.isArray(hours) ? hours : [];
  const slots = [];
  for (let offset = 0; offset < 14 && slots.length < count; offset += 1) {
    const date = new Date(now);
    date.setDate(date.getDate() + offset);
    const day = list.find(
      (item) =>
        Number(item.weekday) === date.getDay() &&
        !item.closed &&
        item.startTime,
    );
    if (!day) {
      continue;
    }
    const [hour = 0, minute = 0] = String(day.startTime)
      .split(":")
      .map((part) => Number(part) || 0);
    if (
      offset === 0 &&
      now.getHours() * 60 + now.getMinutes() >= hour * 60 + minute
    ) {
      continue;
    }
    const prefix =
      offset === 0 ? "Auj" : offset === 1 ? "Dem" : labels[date.getDay()];
    slots.push({
      label: `${prefix} ${day.startTime}`,
      sort: date.getTime() + hour * 60 + minute,
    });
  }
  return slots;
}

function serviceMatchesQuery(service, offer, query) {
  const wanted = fold(query);
  if (!wanted) {
    return true;
  }
  const text = fold(
    `${service?.name || ""} ${offer?.title || ""} ${offer?.serviceName || ""}`,
  );
  return text.includes(wanted);
}

function buildMarketplace({
  centers = [],
  bookings = [],
  category = "",
  city = "",
  query = "",
  now = Date.now(),
} = {}) {
  const page = categoryBySlug(category);
  const slug = page ? page.slug : "";
  const moment = new Date(now);
  const offers = [];
  const services = [];
  const slots = [];

  for (const center of centers) {
    if (!cityMatches(center.city, city)) {
      continue;
    }
    const centerServices = Array.isArray(center.services) ? center.services : [];
    const byName = new Map(
      centerServices.map((service) => [fold(service.name), service]),
    );
    for (const service of centerServices) {
      if (service.visible === false) {
        continue;
      }
      const serviceSlug = categorySlugForLabel(service.category);
      if (!serviceSlug || (slug && serviceSlug !== slug)) {
        continue;
      }
      if (!serviceMatchesQuery(service, null, query)) {
        continue;
      }
      services.push({
        id: `${center.name}-${service.id || service.name}`,
        name: service.name,
        category: service.category,
        categorySlug: serviceSlug,
        price: Number(service.price) || 0,
        photo: service.photo || "",
        center: center.name,
        city: center.city || "",
        duration: Number(service.duration) || 0,
      });
      for (const slot of nextSlots(center.hours, moment, 2)) {
        slots.push({
          id: `${center.name}-${service.name}-${slot.label}`,
          label: slot.label,
          sort: slot.sort,
          service: service.name,
          center: center.name,
          city: center.city || "",
          categorySlug: serviceSlug,
        });
      }
    }
    for (const offer of center.offers || []) {
      const linked = byName.get(fold(offer.serviceName));
      const offerSlug =
        categorySlugForLabel(offer.categoryId) ||
        categorySlugForLabel(linked?.category);
      if (!offerSlug || (slug && offerSlug !== slug)) {
        continue;
      }
      if (!offerIsActive(offer, now)) {
        continue;
      }
      if (!serviceMatchesQuery(linked, offer, query)) {
        continue;
      }
      offers.push({
        id: `${center.name}-${offer.id}`,
        title: offer.title,
        service: offer.serviceName || linked?.name || "",
        center: center.name,
        city: center.city || "",
        price: Number(offer.price) || 0,
        oldPrice: Number(offer.oldPrice) || 0,
        photo: offer.photo || linked?.photo || "",
        badge: offerBadge(offer, now),
        categorySlug: offerSlug,
        spots: Number(offer.limitedSpots) || 0,
      });
    }
  }

  slots.sort((a, b) => a.sort - b.sort);
  const since = now - 30 * 24 * 60 * 60 * 1000;
  const counts = new Map();
  for (const booking of bookings) {
    const at = Date.parse(booking.at || booking.appointment_date || "");
    if (Number.isNaN(at) || at < since) {
      continue;
    }
    const status = fold(booking.status);
    if (status && status !== "confirmed" && status !== "reserve") {
      continue;
    }
    if (!cityMatches(booking.city, city)) {
      continue;
    }
    const name = booking.treatment || booking.service || "";
    const service = services.find(
      (item) =>
        fold(item.name) === fold(name) &&
        (!booking.center || fold(item.center) === fold(booking.center)),
    );
    if (!service) {
      continue;
    }
    const key = `${service.center}::${service.name}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const ranked = services
    .map((service) => ({
      ...service,
      bookings: counts.get(`${service.center}::${service.name}`) || 0,
    }))
    .filter((service) => service.bookings > 0)
    .sort((a, b) => b.bookings - a.bookings);
  const popular = ranked.length >= 2 ? ranked : [];

  return {
    ok: true,
    category: page,
    city: String(city || ""),
    query: String(query || ""),
    offers,
    slots: slots.slice(0, 12),
    services,
    popular,
    seeAllHref: page
      ? `/categorie/${page.slug}/offres${city ? `?ville=${encodeURIComponent(city)}` : ""}`
      : "/offres",
  };
}

const PUBLIC_CENTER_COLUMNS =
  "id,name,city,public_profile_enabled,profile:settings->center,hours:settings->hours,services:settings->services,offers:settings->offers";
const PUBLIC_CACHE_MS = 60 * 1000;

let centerCache = null;
let bookingCache = null;

function publicHours(hours) {
  return (Array.isArray(hours) ? hours : []).map((item) => ({
    weekday: Number(item?.weekday),
    closed: Boolean(item?.closed),
    startTime: String(item?.startTime || ""),
    endTime: String(item?.endTime || ""),
  }));
}

function publicService(service) {
  if (!service || typeof service !== "object") {
    return null;
  }
  return {
    id: service.id || "",
    name: service.name || "",
    category: service.category || "",
    price: Number(service.price) || 0,
    photo: service.photo || "",
    duration: Number(service.duration) || 0,
    visible: service.visible !== false,
  };
}

function publicOffer(offer) {
  if (!offer || typeof offer !== "object") {
    return null;
  }
  return {
    id: offer.id || "",
    title: offer.title || "",
    serviceName: offer.serviceName || "",
    categoryId: offer.categoryId || "",
    price: Number(offer.price) || 0,
    oldPrice: Number(offer.oldPrice) || 0,
    photo: offer.photo || "",
    visible: offer.visible !== false,
    timerEnabled: Boolean(offer.timerEnabled),
    endsAt: offer.endsAt || "",
    endsAtTime: offer.endsAtTime || "",
    startsAt: offer.startsAt || "",
    spotsTracked: Boolean(offer.spotsTracked),
    limitedSpots: Number(offer.limitedSpots) || 0,
  };
}

function publicCenterFromRow(row) {
  const settings = row?.settings && typeof row.settings === "object" ? row.settings : {};
  const profile =
    row?.profile && typeof row.profile === "object"
      ? row.profile
      : settings.center && typeof settings.center === "object"
        ? settings.center
        : {};
  if (row?.public_profile_enabled === false || profile.published === false) {
    return null;
  }
  const hours = Array.isArray(row?.hours) ? row.hours : settings.hours;
  const services = Array.isArray(row?.services) ? row.services : settings.services;
  const offers = Array.isArray(row?.offers) ? row.offers : settings.offers;
  return {
    name: profile.name || row?.name || "Centre",
    city: profile.city || row?.city || "",
    hours: publicHours(hours),
    services: (services || []).map(publicService).filter(Boolean),
    offers: (offers || []).map(publicOffer).filter(Boolean),
  };
}

function relationOne(value) {
  if (Array.isArray(value)) {
    return value[0] || null;
  }
  return value && typeof value === "object" ? value : null;
}

function publicBooking(row) {
  if (!row || typeof row !== "object") {
    return null;
  }
  const service = relationOne(row.services);
  const place = relationOne(row.centers);
  return {
    treatment: row.treatment || service?.name || "",
    status: row.status || "",
    at: row.at || row.appointment_date || "",
    center: row.center || place?.name || "",
    city: row.city || place?.city || "",
  };
}

async function cachedPublicCenters(load, now = Date.now()) {
  if (centerCache && centerCache.expires > now) {
    return centerCache.value;
  }
  const rows = await load();
  const value = (rows || []).map(publicCenterFromRow).filter(Boolean);
  centerCache = { expires: now + PUBLIC_CACHE_MS, value };
  return value;
}

async function cachedPublicBookings(load, now = Date.now()) {
  if (bookingCache && bookingCache.expires > now) {
    return bookingCache.value;
  }
  const rows = await load();
  const value = (rows || []).map(publicBooking).filter(Boolean);
  bookingCache = { expires: now + PUBLIC_CACHE_MS, value };
  return value;
}

function clearPublicMarketplaceCache() {
  centerCache = null;
  bookingCache = null;
}

module.exports = {
  PUBLIC_CENTER_COLUMNS,
  PUBLIC_CACHE_MS,
  marketplaceCategories,
  categoryBySlug,
  categorySlugForLabel,
  offerIsActive,
  offerBadge,
  buildMarketplace,
  publicCenterFromRow,
  publicBooking,
  cachedPublicCenters,
  cachedPublicBookings,
  clearPublicMarketplaceCache,
};
