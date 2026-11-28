/**
 * Recherche publique Seya : soin, ville, créneau.
 * Le catalogue reste côté Bookea. Seya ne reçoit que la demande et renvoie au plus trois résultats.
 * Aucun tarif n’est mis dans le texte ni dans les cartes.
 */

const { coordsForPlace, haversineKm, PLACE_COORDS } = require("../api/seya/catchment");
const { categorySlugForLabel, offerIsActive } = require("./marketplace-catalog");

const RADIUS_KM = 10;
const UNMATCHED_STORAGE_KEY = "bookea-seya-unmatched";

const EXTRA_COORDS = {
  romagnat: [45.729, 3.103],
  "saint genes champanelle": [45.718, 3.02],
};

const POSTAL = {
  63000: "clermont ferrand",
  63170: "aubiere",
  63400: "chamalieres",
  63540: "romagnat",
  63800: "cournon d auvergne",
};

const LABELS = {
  "clermont ferrand": "Clermont-Ferrand",
  clermont: "Clermont-Ferrand",
  aubiere: "Aubière",
  cournon: "Cournon-d’Auvergne",
  "cournon d auvergne": "Cournon-d’Auvergne",
  chamalieres: "Chamalières",
  romagnat: "Romagnat",
  "saint etienne": "Saint-Étienne",
  "saint genes champanelle": "Saint-Genès-Champanelle",
};

const GROUPS = [
  {
    id: "remplissage",
    label: "remplissage gel",
    terms: [
      "remplissage en gel",
      "remplissage gel",
      "entretien de ma pose gel",
      "entretien de pose gel",
      "entretien pose gel",
    ],
  },
  {
    id: "pose-gel",
    label: "pose de gel",
    terms: ["nouvelle pose de gel", "pose complete de gel", "pose gel complete", "pose gel"],
  },
  {
    id: "depose",
    label: "dépose",
    terms: ["depose gel", "depose"],
  },
  {
    id: "semi",
    label: "semi-permanent",
    terms: ["semi permanent"],
  },
  {
    id: "lpg",
    label: "LPG / endermologie",
    zone: true,
    terms: ["cellu m6", "endermologie", "lpg", "m6"],
  },
  {
    id: "madero",
    label: "madérothérapie",
    terms: ["maderotherapie", "massage aux rouleaux en bois", "rouleaux en bois", "madero"],
  },
  {
    id: "cryolipolyse",
    label: "cryolipolyse",
    terms: ["cryolipolyse", "cryolipo", "cryo minceur"],
  },
];

const DAY_NAMES = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const DAY_PREFIX = { dim: 0, lun: 1, mar: 2, mer: 3, jeu: 4, ven: 5, sam: 6, auj: "today", dem: "tomorrow" };

function fold(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, " ")
    .replace(/-/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function editDistance(left, right) {
  const a = fold(left);
  const b = fold(right);
  if (Math.abs(a.length - b.length) > 2) {
    return 3;
  }
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j];
      row[j] =
        a[i - 1] === b[j - 1]
          ? previous
          : 1 + Math.min(previous, row[j], row[j - 1]);
      previous = current;
    }
  }
  return row[b.length];
}

function coordsFor(name) {
  const key = fold(name);
  return coordsForPlace(name) || EXTRA_COORDS[key] || null;
}

function labelFor(key) {
  return LABELS[key] || key.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function placeCatalog() {
  const keys = [...Object.keys(PLACE_COORDS), ...Object.keys(EXTRA_COORDS)];
  return keys.map((key) => ({
    key,
    coords: PLACE_COORDS[key] || EXTRA_COORDS[key],
  }));
}

function collapsePlaces(list) {
  const groups = new Map();
  for (const place of list) {
    const id = place.coords ? place.coords.join(",") : place.key;
    const current = groups.get(id);
    if (!current || place.key.length > current.key.length) {
      groups.set(id, place);
    }
  }
  return [...groups.values()];
}

function matchPlaces(fragment) {
  const key = fold(fragment);
  if (!key || key.length < 3) {
    return [];
  }
  const places = placeCatalog();
  const exact = places.filter(
    (place) =>
      place.key === key ||
      place.key.startsWith(`${key} `) ||
      key.startsWith(`${place.key} `),
  );
  if (exact.length) {
    return collapsePlaces(exact);
  }
  const limit = key.length >= 8 ? 2 : 1;
  const fuzzy = places
    .map((place) => ({ ...place, distance: editDistance(key, place.key) }))
    .filter((place) => place.distance > 0 && place.distance <= limit);
  if (!fuzzy.length) {
    return [];
  }
  const best = Math.min(...fuzzy.map((place) => place.distance));
  return collapsePlaces(fuzzy.filter((place) => place.distance === best));
}

function cityFromText(text) {
  const folded = fold(text);
  const postal = folded.match(/\b(\d{5})\b/);
  if (postal && POSTAL[postal[1]]) {
    return { places: matchPlaces(POSTAL[postal[1]]), onlyHere: /uniquement/.test(folded) };
  }
  if (/autour de moi|pres de moi|pres d ici|a cote de chez moi/.test(folded)) {
    return { aroundMe: true, onlyHere: false };
  }
  const only = /uniquement/.test(folded);
  let best = [];
  for (const place of placeCatalog()) {
    if (folded.includes(place.key) && (!best.length || place.key.length > best[0].key.length)) {
      best = [place];
    }
  }
  if (best.length) {
    return { places: collapsePlaces(best), onlyHere: only };
  }
  const hinted = folded.match(
    /(?:uniquement\s+)?(?:pres d|pres de|proche d|proche de|vers|a)\s+([a-z]{3,}(?:\s+[a-z]{2,}){0,3})/,
  );
  if (hinted) {
    const token = hinted[1]
      .replace(/\b(samedi|dimanche|lundi|mardi|mercredi|jeudi|vendredi|demain|matin|soir|aprem|apres).*$/, "")
      .trim();
    return { places: matchPlaces(token), onlyHere: only };
  }
  return { places: [], onlyHere: only };
}

function kmBetween(origin, destination) {
  if (!origin || !destination) {
    return null;
  }
  if (fold(origin) === fold(destination) || matchPlaces(origin).some((place) => place.key === fold(destination) || fold(destination).startsWith(place.key))) {
    const left = coordsFor(origin);
    const right = coordsFor(destination);
    if (left && right && left[0] === right[0] && left[1] === right[1]) {
      return 0;
    }
  }
  const left = coordsFor(origin);
  const right = coordsFor(destination);
  if (!left || !right) {
    return null;
  }
  return Math.round(haversineKm(left, right));
}

function sameCommune(origin, destination) {
  const distance = kmBetween(origin, destination);
  return distance === 0;
}

function serviceDocument(service) {
  return fold(
    [
      service?.name,
      service?.category,
      service?.description,
      service?.publicDescription,
      service?.keywords,
      service?.technique,
      service?.brand,
      service?.zone,
    ].join(" "),
  );
}

function serviceSearchDocument(service) {
  const document = serviceDocument(service);
  const extras = GROUPS.flatMap((group) =>
    group.terms.some((term) => document.includes(term)) ? group.terms : [],
  );
  return fold(`${document} ${extras.join(" ")}`);
}

function suggestServiceMeta(service) {
  const document = fold(service?.name || "");
  const group = GROUPS.find((item) =>
    item.terms.some((term) => document.includes(term) || (document.length > 3 && term.includes(document))),
  );
  if (!group) {
    return null;
  }
  const category =
    group.id === "lpg" || group.id === "madero" || group.id === "cryolipolyse"
      ? "Minceur"
      : "Beauté des ongles";
  return {
    keywords: group.terms
      .slice(0, 4)
      .map((term) => labelFor(term))
      .join(", "),
    category,
  };
}

function groupInText(text) {
  return GROUPS.find((group) => group.terms.some((term) => text.includes(term))) || null;
}

function parsePeriod(text, now) {
  const folded = fold(text);
  const date = new Date(now);
  let weekday = null;
  let dayName = "";
  if (/\bdemain\b/.test(folded)) {
    const next = new Date(date);
    next.setDate(date.getDate() + 1);
    weekday = next.getDay();
    dayName = "demain";
  } else if (/\baujourd/.test(folded)) {
    weekday = date.getDay();
    dayName = "aujourd'hui";
  } else {
    const found = DAY_NAMES.find((name) => folded.includes(name));
    if (found) {
      weekday = DAY_NAMES.indexOf(found);
      dayName = found;
    }
  }
  const weekend = /week end|weekend/.test(folded);
  let part = "";
  if (/apres midi|aprem/.test(folded)) {
    part = "afternoon";
  } else if (/\bmatin\b/.test(folded)) {
    part = "morning";
  } else if (/\bsoir\b/.test(folded)) {
    part = "evening";
  }
  const clock = folded.match(/\b(\d{1,2})\s*h(?:\s*(\d{2}))?\b/);
  return {
    weekday,
    dayName,
    weekend,
    part,
    time: clock ? `${String(clock[1]).padStart(2, "0")}:${clock[2] || "00"}` : "",
  };
}

function periodSpeech(period) {
  if (!period) {
    return "";
  }
  const part =
    period.part === "afternoon"
      ? "après-midi"
      : period.part === "morning"
        ? "matin"
        : period.part === "evening"
          ? "soir"
          : "";
  const day = period.weekend ? "ce week-end" : period.dayName;
  return [day, part].filter(Boolean).join(" ");
}

function hourSpeech(time) {
  const [hour, minute] = String(time || "00:00").split(":");
  const hours = Number(hour);
  if (Number(minute) === 0) {
    return `${hours} h`;
  }
  return `${hours} h ${minute}`;
}

function parseSlotLabel(label, now) {
  const match = String(label || "").trim().match(/^(Auj|Dem|Dim|Lun|Mar|Mer|Jeu|Ven|Sam)\s+(\d{1,2}):(\d{2})$/i);
  if (!match) {
    return null;
  }
  const prefix = match[1].toLowerCase();
  const date = new Date(now);
  let weekday = DAY_PREFIX[prefix];
  if (weekday === "today") {
    weekday = date.getDay();
  } else if (weekday === "tomorrow") {
    const next = new Date(date);
    next.setDate(date.getDate() + 1);
    weekday = next.getDay();
  }
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  return {
    weekday,
    time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    minutes: hour * 60 + minute,
    label: `${match[1][0].toUpperCase()}${match[1].slice(1).toLowerCase()} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  };
}

function slotsFor(center, service, now) {
  const labels = service.slots?.length ? service.slots : center.slots || [];
  const parsed = labels.map((label) => parseSlotLabel(label, now)).filter(Boolean);
  if (parsed.length) {
    return parsed;
  }
  const hours = Array.isArray(center.hours) ? center.hours : [];
  const slots = [];
  for (const day of hours) {
    if (day.closed || !day.startTime) {
      continue;
    }
    const slot = parseSlotLabel(`${["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"][Number(day.weekday)]} ${day.startTime}`, now);
    if (slot) {
      slots.push(slot);
    }
  }
  return slots;
}

function slotFits(slot, period) {
  if (!period) {
    return true;
  }
  if (period.time && slot.time !== period.time) {
    return false;
  }
  if (period.part === "afternoon" && (slot.minutes < 13 * 60 || slot.minutes >= 18 * 60)) {
    return false;
  }
  if (period.part === "morning" && (slot.minutes < 8 * 60 || slot.minutes >= 13 * 60)) {
    return false;
  }
  if (period.part === "evening" && slot.minutes < 18 * 60) {
    return false;
  }
  if (period.weekend) {
    return slot.weekday === 6 || slot.weekday === 0;
  }
  if (period.weekday != null) {
    return slot.weekday === period.weekday;
  }
  return true;
}

function visibleServices(catalog) {
  const rows = [];
  for (const center of catalog || []) {
    for (const service of center.services || []) {
      if (service.visible === false) {
        continue;
      }
      rows.push({ center, service, document: serviceSearchDocument(service) });
    }
  }
  return rows;
}

function servicesForGroup(rows, group, zone) {
  return rows.filter((row) => {
    const hit = group.terms.some((term) => row.document.includes(term));
    if (!hit) {
      return false;
    }
    if (!zone) {
      return true;
    }
    return row.document.includes(zone);
  });
}

function resolveCare(text, catalog, state) {
  const folded = fold(`${state.careQuery || ""} ${text}`);
  if (/\bcryo\b/.test(folded) && !groupInText(folded.replace(/\bcryo\b/g, " "))) {
    return {
      ask: "« Cryo » peut désigner plusieurs soins. Vous pensez à une cryolipolyse, ou à un autre soin au froid ?",
      asked: "cryo",
    };
  }
  const rows = visibleServices(catalog);
  const group = groupInText(folded);
  if (/\bgel\b/.test(folded) && !group) {
    return {
      ask: "Vous cherchez un remplissage sur une pose existante ou une nouvelle pose de gel ?",
      asked: "gel",
    };
  }
  if (group?.zone && !/\bvisage\b/.test(folded) && !/\bcorps\b/.test(folded)) {
    const zoned = servicesForGroup(rows, group, "");
    const hasFace = zoned.some((row) => row.document.includes("visage"));
    const hasBody = zoned.some((row) => row.document.includes("corps"));
    if (hasFace && hasBody) {
      return {
        ask: "Vous cherchez un LPG visage ou un LPG corps ?",
        asked: "zone",
        query: group.label,
      };
    }
  }
  const zone = /\bvisage\b/.test(folded) ? "visage" : /\bcorps\b/.test(folded) ? "corps" : "";
  if (group) {
    const matches = servicesForGroup(rows, group, zone);
    if (matches.length) {
      return { matches, query: group.label, group };
    }
    return { missing: group.label, query: group.label };
  }
  const tokens = folded.split(" ").filter((token) => token.length > 3);
  const scored = rows
    .map((row) => {
      const name = fold(row.service.name);
      let score = 0;
      if (folded.includes(name) && name.length > 3) {
        score = 100;
      }
      for (const token of tokens) {
        if (row.document.includes(token)) {
          score += 20;
        } else if ([...row.document.split(" ")].some((word) => editDistance(word, token) === 1 && word.length > 4)) {
          score += 12;
        }
      }
      return { ...row, score };
    })
    .filter((row) => row.score >= 20)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) {
    return { missing: "", query: "" };
  }
  if (scored.length > 1 && scored[0].score - scored[1].score < 15 && fold(scored[0].service.name) !== fold(scored[1].service.name)) {
    return {
      ask: `Vous cherchez ${scored[0].service.name} ou ${scored[1].service.name} ?`,
      asked: "care",
    };
  }
  return { matches: scored.filter((row) => row.score === scored[0].score || row.score >= 80), query: scored[0].service.name };
}

function collectOpenings(matches, period, origin, now, taken) {
  const openings = [];
  for (const row of matches) {
    for (const slot of slotsFor(row.center, row.service, now)) {
      if (!slotFits(slot, period)) {
        continue;
      }
      const takenHit = (taken || []).some(
        (item) =>
          fold(item.center) === fold(row.center.name) &&
          fold(item.service) === fold(row.service.name) &&
          item.slot === slot.label,
      );
      if (takenHit) {
        continue;
      }
      openings.push({
        ...row,
        slot,
        distanceKm: origin ? kmBetween(origin, row.center.city) : 0,
      });
    }
  }
  return openings.sort((a, b) => (a.distanceKm ?? 99) - (b.distanceKm ?? 99) || a.slot.minutes - b.slot.minutes);
}

function slotCard(opening) {
  return {
    action: "slot",
    title: opening.service.name,
    service: opening.service.name,
    center: opening.center.name,
    city: opening.center.city,
    distanceKm: opening.distanceKm,
    when: opening.slot.label,
    slot: opening.slot.label,
    button: "Voir le créneau",
  };
}

function alternativeName(catalog, missing) {
  const rows = visibleServices(catalog);
  const massage = rows.find((row) => row.document.includes("massage") || row.document.includes("madero"));
  if (missing.includes("madero") && massage) {
    return massage.service.name;
  }
  return rows[0]?.service.name || "";
}

function nextCriterion(period) {
  if (period?.dayName === "samedi" || period?.weekday === 6) {
    return "dimanche";
  }
  if (period?.dayName === "demain") {
    return "un autre jour";
  }
  return "un autre jour";
}

function activeOffers(catalog, now) {
  const offers = [];
  for (const center of catalog || []) {
    for (const offer of center.offers || []) {
      if (!offerIsActive(offer, now)) {
        continue;
      }
      const linked = (center.services || []).find((service) => fold(service.name) === fold(offer.serviceName));
      const slug =
        categorySlugForLabel(offer.categoryId) ||
        categorySlugForLabel(linked?.category) ||
        categorySlugForLabel(offer.title);
      offers.push({ offer, center, slug, service: linked });
    }
  }
  return offers;
}

function replyPublicSeya({
  text,
  catalog = [],
  context = {},
  state = {},
  now = Date.now(),
  taken = [],
  misses = [],
} = {}) {
  const folded = fold(text);
  const next = { ...state };
  let working = text;
  if (state.asked === "zone" && /\b(visage|corps)\b/.test(folded)) {
    working = `${state.careQuery || "lpg"} ${text}`;
    next.asked = "";
    next.zone = folded.includes("visage") ? "visage" : "corps";
  }
  if (state.asked === "cryo" && /cryolipolyse|lipo|minceur|froid|autre/.test(folded)) {
    working = folded.includes("froid") || folded.includes("autre") ? "soin au froid" : "cryolipolyse";
    next.asked = "";
  }
  if (state.asked === "gel" && /remplissage|pose|depose|semi/.test(folded)) {
    working = text;
    next.asked = "";
  }
  if (state.asked === "city") {
    working = `${state.careQuery || ""} à ${text}`;
    next.asked = "";
  }
  if (state.asked === "alternative" && /^(oui|ok|d accord|allez|vas y)\b/.test(folded)) {
    working = state.alternative || text;
    next.asked = "";
    next.acceptedAlternative = true;
  }
  if (state.asked === "nearby" && /oui|voisin|elarg|alentour/.test(folded)) {
    next.allowNearby = true;
    next.asked = "";
    working = state.careQuery || text;
  }

  const priceAsked = /c est combien|combien ca coute|quel (est le )?prix|quel tarif|le tarif|c est cher/.test(fold(working));
  if (priceAsked) {
    const care = state.careQuery || context.service || "";
    return {
      text: care
        ? `Vous pouvez consulter le tarif de ${care} sur la fiche du soin. Souhaitez-vous aussi que je vous trouve un créneau ?`
        : "Vous pouvez consulter le tarif sur la fiche du soin. Dites-moi le soin qui vous intéresse, je vous trouve un créneau.",
      cards: care
        ? [{ action: "fiche", title: care, service: care, center: context.centerName || "", city: context.city || "", button: "Voir la fiche" }]
        : [],
      state: next,
      unmatched: null,
      misses,
    };
  }

  if (/contre indication|enceinte|allerg|probleme de sante|probleme de peau|cancer|diabet|medicament/.test(fold(working))) {
    const place = context.centerName || "l’établissement";
    return {
      text: `Pour une question de santé ou de contre-indication, le mieux est d’en parler directement avec ${place}. Je peux vous trouver un créneau pour en discuter, si vous le souhaitez.`,
      cards: [],
      state: next,
      unmatched: null,
      misses,
    };
  }

  const cityParsed = cityFromText(working);
  if (cityParsed.places && cityParsed.places.length > 1) {
    const options = cityParsed.places.map((place) => labelFor(place.key));
    return {
      text: `Plusieurs communes correspondent. Vous pensez à ${options.slice(0, 3).join(" ou ")} ?`,
      cards: [],
      state: { ...next, asked: "city", careQuery: next.careQuery || "" },
      unmatched: null,
      misses,
    };
  }
  const chosenPlace = cityParsed.places?.[0];
  const city = chosenPlace
    ? labelFor(chosenPlace.key)
    : cityParsed.aroundMe
      ? context.city || ""
      : next.city || context.city || "";
  if (city) {
    next.city = city;
  }
  if (cityParsed.onlyHere) {
    next.onlyHere = true;
  }
  const onlyCenter = Boolean(context.onlyCenter) && !next.allowNearby && !/voisin|elarg|autres centres|alentour/.test(fold(working));
  const period = parsePeriod(`${state.periodText || ""} ${working}`, now);
  if (period.weekday != null || period.part || period.weekend) {
    next.periodText = [
      period.dayName,
      period.part === "afternoon" ? "apres midi" : period.part,
    ]
      .filter(Boolean)
      .join(" ");
  }
  const when = periodSpeech(period);
  const promo = /promo|promotion|offre|bon plan|voir les offres/.test(fold(working));
  const categoryFromWords = [
    ["minceur", "minceur"],
    ["laser", "laser"],
    ["visage", "soins-du-visage"],
    ["ongle", "beaute-des-ongles"],
    ["massage", "massage"],
    ["coiff", "coiffure"],
  ].find(([word]) => fold(working).includes(word))?.[1] || "";
  const help = /aider a choisir|choisir un soin|m aider a choisir/.test(fold(working));

  if (help && !groupInText(fold(working))) {
    const pool = visibleServices(catalog).filter((row) => {
      if (onlyCenter && fold(row.center.name) !== fold(context.centerName)) {
        return false;
      }
      if (context.categorySlug) {
        return categorySlugForLabel(row.service.category) === context.categorySlug;
      }
      return true;
    });
    const names = [...new Map(pool.map((row) => [fold(row.service.name), row])).values()].slice(0, 3);
    return {
      text: names.length
        ? `Pour vous aider à choisir, je peux regarder ${names.map((row) => row.service.name).join(", ")}. Lequel vous intéresse ?`
        : "Dites-moi ce que vous recherchez : le visage, la minceur, ou un autre soin.",
      cards: [],
      state: next,
      unmatched: null,
      misses,
    };
  }

  if (promo) {
    const wantedSlug =
      categoryFromWords ||
      (groupInText(fold(working))?.id === "cryolipolyse" || groupInText(fold(working))?.id === "lpg" || groupInText(fold(working))?.id === "madero"
        ? "minceur"
        : "") ||
      context.categorySlug ||
      "";
    const offers = activeOffers(catalog, now).filter((item) => {
      if (wantedSlug && item.slug !== wantedSlug && !fold(item.offer.title).includes(wantedSlug)) {
        return false;
      }
      if (onlyCenter && fold(item.center.name) !== fold(context.centerName)) {
        return false;
      }
      const distance = city ? kmBetween(city, item.center.city) : 0;
      if (next.onlyHere) {
        return distance === 0;
      }
      return distance == null || distance <= RADIUS_KM;
    });
    const ville = city ? `?ville=${encodeURIComponent(city)}` : "";
    const href = wantedSlug ? `/categorie/${wantedSlug}/offres${ville}` : `/categorie/minceur/offres${ville}`;
    if (!offers.length) {
      return {
        text: city
          ? `Aucune offre en cours${wantedSlug ? "" : ""} à ${city}. Je peux élargir la distance, si vous le souhaitez.`
          : "Aucune offre en cours pour le moment. Je peux chercher un créneau au tarif habituel, si vous le souhaitez.",
        cards: [],
        state: next,
        unmatched: null,
        misses,
      };
    }
    const away = offers.some((item) => city && kmBetween(city, item.center.city) > 0);
    return {
      text: away
        ? `Je n’ai pas d’offre à ${city}. Il y en a dans une commune voisine.`
        : `Voici les offres actives${city ? ` à ${city}` : ""}. Le détail et les conditions sont sur la fiche.`,
      cards: [
        ...offers.slice(0, 3).map((item) => ({
          action: "offer",
          title: item.offer.title,
          service: item.offer.serviceName || item.service?.name || "",
          center: item.center.name,
          city: item.center.city,
          distanceKm: city ? kmBetween(city, item.center.city) : null,
          button: "Voir l’offre",
          href,
        })),
        { action: "offers", title: "Toutes les offres", button: "Voir toutes les offres", href, city },
      ],
      state: next,
      unmatched: null,
      misses,
    };
  }

  const care = resolveCare(working, onlyCenter
    ? catalog.filter((center) => fold(center.name) === fold(context.centerName))
    : catalog, next);
  if (care.ask) {
    return {
      text: care.ask,
      cards: [],
      state: { ...next, asked: care.asked, careQuery: care.query || next.careQuery || "" },
      unmatched: null,
      misses,
    };
  }

  let matches = care.matches || [];
  if (!matches.length && context.categorySlug && !care.missing && !care.query) {
    matches = visibleServices(catalog).filter(
      (row) => categorySlugForLabel(row.service.category) === context.categorySlug,
    );
  }
  if (onlyCenter) {
    matches = matches.filter((row) => fold(row.center.name) === fold(context.centerName));
  }
  const budget = fold(working).match(/(?:moins de|budget|maximum|max)\s+(\d{2,4})/);
  if (budget) {
    const limit = Number(budget[1]);
    matches = matches.filter((row) => Number(row.service.price) <= limit);
  }

  if (!matches.length && !care.missing && !care.query && /creneau|week end|horaire/.test(fold(working))) {
    return {
      text: "Quel soin souhaitez-vous ? Par exemple un laser, un soin du visage ou une séance minceur.",
      cards: [],
      state: next,
      unmatched: null,
      misses,
    };
  }

  if (!matches.length) {
    const missing = care.missing || care.query || "ce soin";
    const alternative = care.missing ? alternativeName(catalog, care.missing) : "";
    const updated = rememberUnmatched(misses, text);
    return {
      text: alternative && !next.acceptedAlternative
        ? `Je n’ai pas trouvé « ${missing} » dans les prestations publiées. Je peux vous proposer ${alternative} comme alternative, si vous le souhaitez.`
        : `Je n’ai pas trouvé ce soin dans les prestations publiées. On peut revoir le nom du soin, ou la ville.`,
      cards: [],
      state: { ...next, asked: alternative ? "alternative" : "", alternative, careQuery: missing },
      unmatched: { query: text },
      misses: updated,
    };
  }

  next.careQuery = care.query || matches[0].service.name;
  const local = collectOpenings(matches, period, city, now, taken).filter((item) => !city || item.distanceKm === 0);
  const nearby = next.onlyHere || onlyCenter
    ? []
    : collectOpenings(matches, period, city, now, taken).filter(
        (item) => item.distanceKm != null && item.distanceKm > 0 && item.distanceKm <= RADIUS_KM,
      );
  const chosen = local.length ? local : nearby;
  if (!chosen.length) {
    const other = nextCriterion(period);
    if (onlyCenter) {
      return {
        text: `Je n’ai pas de créneau${when ? ` ${when}` : ""} chez ${context.centerName}. Souhaitez-vous que je regarde les établissements voisins ?`,
        cards: [],
        state: { ...next, asked: "nearby" },
        unmatched: null,
        misses,
      };
    }
    return {
      text: next.onlyHere
        ? `Je n’ai pas trouvé de créneau à ${city}${when ? ` ${when}` : ""}. Souhaitez-vous que je cherche ${other} ?`
        : `Je n’ai rien dans les 10 km${when ? ` ${when}` : ""} pour ce soin. Je peux chercher ${other}, ou élargir la distance. Que préférez-vous ?`,
      cards: [],
      state: next,
      unmatched: null,
      misses,
    };
  }
  const widened = !local.length && nearby.length > 0;
  const cards = chosen.slice(0, 3).map(slotCard);
  const first = cards[0];
  const careName = first?.title || next.careQuery;
  let message = `J’ai ${cards.length > 1 ? "ces créneaux" : "un créneau"} pour ${careName}${when ? ` ${when}` : ""}${city ? ` à ${city}` : ""}.`;
  if (widened && first) {
    message = `Je n’ai pas trouvé de créneau à ${city}${when ? ` ${when}` : ""}. Il y en a un à ${first.city}, à ${first.distanceKm} km, à ${hourSpeech(first.when.split(" ")[1] || "")}.`;
  }
  return {
    text: message,
    cards,
    state: next,
    unmatched: null,
    misses,
  };
}

function rememberUnmatched(list, query) {
  const key = fold(query);
  if (!key) {
    return list || [];
  }
  const next = Array.isArray(list) ? list.map((item) => ({ ...item })) : [];
  const found = next.find((item) => item.key === key);
  if (found) {
    found.count += 1;
  } else {
    next.push({ key, query: String(query || "").trim(), count: 1 });
  }
  return next.sort((a, b) => b.count - a.count).slice(0, 30);
}

function frequentUnmatched(list) {
  return (Array.isArray(list) ? list : [])
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count);
}

module.exports = {
  RADIUS_KM,
  UNMATCHED_STORAGE_KEY,
  frequentUnmatched,
  kmBetween,
  rememberUnmatched,
  replyPublicSeya,
  serviceSearchDocument,
  suggestServiceMeta,
};
