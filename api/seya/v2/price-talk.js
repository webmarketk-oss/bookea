const MODES = ["discovery_first", "packages_on_request", "all_relevant", "center_instructions"];

function plain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function normalizePriceDisclosure(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const mode = MODES.includes(source.mode) ? source.mode : "packages_on_request";
  return {
    mode,
    instructions: String(source.instructions || "").trim().slice(0, 2000),
  };
}

function asksDevis(text) {
  return /\bdevis\b/.test(plain(text));
}

function asksSeveralTariffs(text) {
  return /deux tarifs|les deux tarifs|tous les tarifs|chaque tarif|les tarifs (?:des|de ces|de vos)|donnez[- ]moi les (?:deux )?tarifs/.test(
    plain(text),
  );
}

function asksPrice(text) {
  const value = plain(text);
  if (
    /en fonction des tarifs|selon (?:les |vos )?tarifs|en fonction du prix|selon le prix/.test(value) &&
    !/combien|quel(?:le)?s? (?:est|sont) (?:le |les |la )?(?:prix|tarif)|c'?est combien|prix pour|tarif pour|prix d|tarif d/.test(value)
  ) {
    return false;
  }
  if (/combien de temps|combien de seances|duree|dure combien|combien de temps/.test(value) && !/prix|tarif|coute|\bcout\b/.test(value)) {
    return false;
  }
  return /prix|tarif|combien|coute|\bcout\b|\bdevis\b/.test(value) || /\bc'?est\s+\d+(?:[.,]\d+)?\s*(?:€|euros?)/.test(value);
}

const ZONE_PATTERNS = [
  ["demi-jambes", /demi[- ]?jambes?|demies?[- ]?jambes?/],
  ["trois-quarts jambes", /trois[- ]quarts? (?:des |de )?jambes?|3\s*\/\s*4 (?:des |de )?jambes?/],
  ["jambes entières", /jambes? entieres?|jambes? completes?/],
  ["aisselles", /aisselles?|dessous de bras/],
  ["maillot intégral", /maillot[- ]integral|integrale? (?:du |de mon |le )?maillot/],
  ["maillot brésilien", /maillot[- ]bresilien|bresilien/],
  ["maillot", /maillot/],
  ["jambes", /(?:^|[^a-z])jambes?(?=$|[^a-z])/],
  ["bras", /(?:^|[^a-z])bras(?=$|[^a-z])/],
  ["dos", /(?:^|[^a-z])dos(?=$|[^a-z])/],
  ["ventre", /(?:^|[^a-z])ventre(?=$|[^a-z])/],
  ["visage", /(?:^|[^a-z])visage(?=$|[^a-z])/],
  ["lèvre", /levres?|moustache/],
  ["menton", /menton/],
  ["torse", /torse|pectoraux/],
  ["fesses", /fesses|sillon/],
];

function leadContext(history) {
  return (Array.isArray(history) ? history : [])
    .filter((item) => {
      const author = String(item?.author || item?.role || "").toLowerCase();
      return !author || author === "lead" || author === "user" || author === "prospect";
    })
    .map((item) => String(item?.text || item?.content || ""))
    .join(" ");
}

function askedZones(text) {
  const value = ` ${plain(text)} `;
  const found = [];
  for (const [label, pattern] of ZONE_PATTERNS) {
    if (pattern.test(value) && !found.includes(label)) {
      found.push(label);
    }
  }
  let next = found;
  if (next.includes("demi-jambes") || next.includes("jambes entières") || next.includes("trois-quarts jambes")) {
    next = next.filter((item) => item !== "jambes");
  }
  if (next.includes("maillot intégral") || next.includes("maillot brésilien")) {
    next = next.filter((item) => item !== "maillot");
  }
  return next;
}

function isLaserCare(policy, offer, text) {
  const brief = byName(policy?.briefs || [], offer);
  const service = byName(policy?.services || [], offer);
  const blob = plain(`${offer || ""} ${text || ""} ${brief?.name || ""} ${service?.name || ""}`);
  return /epilation|laser/.test(blob);
}

function zoneGridLines(policy, offer, zones) {
  const { parseZoneGrid } = require("../laser-zone-price");
  const briefs = policy?.briefs || [];
  const brief = byName(briefs, offer) || (briefs.length === 1 ? briefs[0] : null);
  const sources = [
    brief?.brief,
    brief?.pricing?.package,
    brief?.pricing?.session,
    policy?.centerInstructions,
  ];
  const entries = [];
  for (const source of sources) {
    for (const entry of parseZoneGrid(source)) {
      if (!entries.some((item) => item.key === entry.key && item.amount === entry.amount)) {
        entries.push(entry);
      }
    }
  }
  if (!entries.length || !zones.length) {
    return [];
  }
  const lines = [];
  for (const zone of zones) {
    const needle = plain(zone);
    const match = entries.find((entry) => entry.key.includes(needle) || needle.includes(entry.key));
    if (match && match.amount != null) {
      lines.push(`${match.label} : ${match.amount} €`);
    }
  }
  return lines;
}

function genericLaserService(entry) {
  return entry?.kind === "service" && /epilation|laser/.test(plain(entry.line)) && !askedZones(entry.line).length;
}

function asksPackagePrice(text) {
  const value = plain(text);
  if (/\bbilan\b|\bdiagnostic\b|decouverte/.test(value) && !/cure|forfait|traitement complet|protocole complet/.test(value)) {
    return false;
  }
  return /cure|forfait|traitement complet|protocole complet|plusieurs seances/.test(value);
}

function asksBilanPrice(text) {
  const value = plain(text);
  return asksPrice(text) && /\bbilan\b|\bdiagnostic\b/.test(value) && !/decouverte/.test(value);
}

function asksDiscoveryPrice(text) {
  return asksPrice(text) && /decouverte/.test(plain(text));
}

function asksSessionPrice(text) {
  const value = plain(text);
  if (/decouverte|bilan|diagnostic/.test(value)) {
    return false;
  }
  if (/a l'?unite|seance a l'?unite|une seule seance/.test(value) && asksPrice(text)) {
    return true;
  }
  return /seance suivante|une seance|la seance|par seance/.test(value) && asksPrice(text);
}

function asksPaymentTerms(text) {
  return /plusieurs fois|mensualit|facilite de paiement|en \d+ fois|modalites? de paiement|payer en/.test(plain(text));
}

function asksOfferPrice(text) {
  return asksPrice(text) && /cette offre|cette formule|ce programme|ce soin/.test(plain(text));
}

function asksNamedCarePrice(text, offer, policy) {
  if (!asksPrice(text) || asksBilanPrice(text) || asksDiscoveryPrice(text)) {
    return false;
  }
  const laserZone = isLaserCare(policy, offer, text) && askedZones(text).length;
  if (laserZone || asksPackagePrice(text) || asksSessionPrice(text) || asksOfferPrice(text)) {
    return true;
  }
  const value = plain(text);
  const offerPlain = plain(offer);
  return Boolean(offerPlain && offerPlain.length > 3 && value.includes(offerPlain));
}

function startingPriceLine(line) {
  return /a partir|selon la zone|selon le protocole|selon la zone a traiter/.test(plain(line));
}

function lineFitsRequestedZones(line, zones) {
  const named = askedZones(line);
  if (!zones.length) {
    return true;
  }
  if (!named.length) {
    return /selon la zone/.test(plain(line));
  }
  const covers = zones.every((zone) => named.includes(zone) || (zone === "maillot intégral" && named.includes("maillot")) || (zone === "maillot" && named.includes("maillot intégral")));
  const extra = named.some((zone) => !zones.includes(zone) && !(zone === "maillot" && zones.includes("maillot intégral")) && !(zone === "maillot intégral" && zones.includes("maillot")));
  return covers && !extra;
}

function asksAmbiguousTariffs(text) {
  const value = plain(text);
  if (!asksPrice(text) && !/vos tarifs|les tarifs/.test(value)) {
    return false;
  }
  return !/\bbilan\b|\bdiagnostic\b|decouverte|cure|forfait|traitement complet|protocole complet|seance|cette offre|cette formule/.test(value);
}

function sessionCommunicable(brief) {
  const policy = String(brief?.pricing?.sessionPolicy || "").trim();
  if (policy === "after_bilan" || policy === "callback") {
    return false;
  }
  return Boolean(String(brief?.pricing?.session || "").trim());
}

function isDiscoveryOffer(offer) {
  const value = plain(offer);
  if (!value) {
    return false;
  }
  if (/cure|forfait|complet/.test(value) && !/decouverte|bilan|diagnostic/.test(value)) {
    return false;
  }
  return /\bbilan\b|\bdiagnostic\b|decouverte/.test(value);
}

function effectiveMode(disclosure, instructions) {
  if (disclosure.mode !== "center_instructions") {
    return disclosure.mode;
  }
  const text = plain(`${disclosure.instructions} ${instructions || ""}`);
  if (/tous les tarifs|tous les prix|annonce tout|directement/.test(text)) {
    return "all_relevant";
  }
  if (/uniquement (le |la |l')?(bilan|decouverte|offre)|seulement (le |la )?(bilan|decouverte)/.test(text)) {
    return "discovery_first";
  }
  return "packages_on_request";
}

function escaped(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function nameInText(name, text) {
  const needle = plain(name);
  const hay = plain(text);
  if (!needle || !hay) {
    return false;
  }
  if (needle === hay) {
    return true;
  }
  return new RegExp(`(?:^|[^a-z0-9])${escaped(needle)}(?:$|[^a-z0-9])`).test(hay);
}

function negatedName(name, text) {
  const needle = plain(name);
  const hay = plain(text);
  if (!needle || !hay) {
    return false;
  }
  return new RegExp(`(?:pas|non|sans|ni)\\s+(?:la |le |l'|une |un |de |d')?${escaped(needle)}`).test(hay);
}

function byName(items, offer) {
  const needle = plain(offer);
  const list = items || [];
  const exact = list.find((item) => plain(item.name) === needle);
  if (exact) {
    return exact;
  }
  const contained = list
    .filter((item) => {
      const name = plain(item.name);
      if (!name || !needle) {
        return false;
      }
      if (nameInText(name, needle)) {
        return true;
      }
      return name.includes(needle) && needle.length > 4;
    })
    .sort((left, right) => plain(right.name).length - plain(left.name).length);
  if (contained[0]) {
    return contained[0];
  }
  const tokens = needle.split(/[^a-z0-9]+/).filter((token) => token.length > 4);
  const tokenHits = list
    .filter((item) => tokens.some((token) => nameInText(token, item.name) || plain(item.name) === token))
    .sort((left, right) => plain(right.name).length - plain(left.name).length);
  return tokenHits[0] || null;
}

function offerMapFor(policy, offer) {
  const { resolveCareAssociation } = require("../care-association");
  const needle = plain(offer);
  if (!needle) {
    return null;
  }
  const resolved = resolveCareAssociation(
    { offerMaps: policy?.offerMaps || [], treatmentBriefs: policy?.briefs || [] },
    { campaign: offer, treatment: offer, offer },
  );
  if (resolved.map) {
    return resolved.map;
  }
  if (resolved.brief) {
    return null;
  }
  const maps = policy?.offerMaps || [];
  const exact = maps.find((item) => plain(item.label) === needle || plain(item.match) === needle);
  if (exact) {
    return exact;
  }
  if (String(offer || "").trim().split(/\s+/).length > 4) {
    return null;
  }
  return maps.find((item) => {
    const label = plain(item.label);
    const match = plain(item.match);
    return (label && (needle.includes(label) || label.includes(needle)))
      || (match && nameInText(match, needle) && !negatedName(match, offer));
  }) || null;
}

function briefForOfferName(policy, offer) {
  const { resolveCareAssociation, briefForOfferMap } = require("../care-association");
  const resolved = resolveCareAssociation(
    { offerMaps: policy?.offerMaps || [], treatmentBriefs: policy?.briefs || [] },
    { campaign: offer, treatment: offer, offer },
  );
  if (resolved.brief) {
    return resolved.brief;
  }
  const mapped = offerMapFor(policy, offer);
  if (mapped) {
    const matched = briefForOfferMap(
      { offerMaps: policy?.offerMaps || [], treatmentBriefs: policy?.briefs || [] },
      mapped,
    );
    if (matched) {
      return matched;
    }
  }
  return byName(policy?.briefs || [], offer);
}

function amountFromLabel(label) {
  const match = String(label || "").match(/(\d+(?:[.,]\d+)?)\s*(?:€|euros?)/i);
  return match ? `${String(match[1]).replace(".", ",")} €`.replace(",00 €", " €") : "";
}

function recordedDurationMinutes(brief) {
  const stored = Number(brief?.durationMinutes);
  if (Number.isFinite(stored) && stored > 0) {
    return stored;
  }
  const text = String(brief?.brief || "");
  const hours = text.match(/(\d+)\s*h(?:eures?)?(?:\s*(\d+))?/i) || text.match(/(\d+)\s*heures?/i);
  if (hours) {
    return Number(hours[1]) * 60 + Number(hours[2] || 0);
  }
  const minutes = text.match(/(\d+)\s*minutes?/i);
  return minutes ? Number(minutes[1]) : 0;
}

function recordedDurationLine(brief) {
  const minutes = recordedDurationMinutes(brief);
  if (!minutes) {
    return "";
  }
  if (minutes % 60 === 0) {
    return `Durée : ${minutes / 60} h`;
  }
  if (minutes > 60) {
    return `Durée : ${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
  }
  return `Durée : ${minutes} minutes`;
}

function sameRecordedAmount(left, right) {
  const a = recordedAmounts([left])[0];
  const b = recordedAmounts([right])[0];
  return Boolean(a && b && a === b);
}

function priceFromBrief(brief, kind) {
  const text = String(brief || "");
  if (!text) {
    return "";
  }
  const topic = kind === "discovery" ? "(?:s[ée]ance\\s+)?d[ée]couverte|test(?:\\s+laser)?" : "bilan|diagnostic";
  const free = text.match(new RegExp(`(?:${topic})[^.\\n]{0,48}(offert(?:e)?|gratuit(?:e)?)`, "i"));
  if (free) {
    return free[1];
  }
  const amount = text.match(new RegExp(`(?:${topic})[^.\\n]{0,48}(\\d+(?:[.,]\\d+)?)\\s*€`, "i"));
  return amount ? `${amount[1]} €` : "";
}

function catalog(policy, offer) {
  const briefs = policy?.briefs || [];
  let brief = briefForOfferName(policy, offer);
  if (!brief && isDiscoveryOffer(offer)) {
    const priced = briefs.filter((item) => String(item.pricing?.bilan || item.pricing?.discovery || "").trim());
    brief = priced.length === 1 ? priced[0] : null;
  }
  const service = byName(policy?.services, offer);
  if (!brief && !service && briefs.length === 1) {
    brief = briefs[0];
  }
  const pricing = brief?.pricing || {};
  const entries = [];
  const push = (kind, label, value) => {
    const text = String(value || "").trim().replace(/\buros\b/gi, "euros");
    if (text) {
      entries.push({ kind, line: `${label} : ${text}` });
    }
  };
  const mapped = offerMapFor(policy, offer) || (brief ? offerMapFor(policy, brief.name) : null);
  const offerAmount = amountFromLabel(mapped?.label || offer);
  if (offerAmount) {
    push("offer", "Offre", `${offerAmount} pour l'ensemble`);
  }
  push("bilan", "Bilan", pricing.bilan);
  push("discovery", "Séance découverte", pricing.discovery);
  push("session", brief?.name || "Séance", pricing.session);
  push("package", "Cure", pricing.package);
  const pack = String(brief?.brief || "").match(/(\d+)\s*s[ée]ances?[^\n.]{0,48}?(\d+(?:[.,]\d+)?)\s*€/i);
  if (pack && !entries.some((item) => item.kind === "offer" && recordedAmounts([item.line]).includes(String(pack[2]).replace(/[.,]\d+$/, "")))) {
    push("offer", "Offre", `${pack[2]} € pour l'ensemble`);
  }
  if (service?.price != null && Number.isFinite(Number(service.price)) && Number(service.price) > 0) {
    push("service", service.name, `${service.price} €`);
  }
  const bilan = entries.find((item) => item.kind === "bilan");
  const discovery = entries.find((item) => item.kind === "discovery");
  if (bilan && discovery && sameRecordedAmount(bilan.line, discovery.line) && hasRecordedTariff(bilan.line) && !entries.some((item) => item.kind === "offer")) {
    const amount = recordedAmounts([bilan.line])[0];
    entries.unshift({ kind: "offer", line: `Offre : ${amount} € pour l'ensemble` });
  }
  return entries;
}

function careFamily(text) {
  const value = plain(text);
  if (/soin visage|lift\s*4/.test(value) && !/epilation|laser/.test(value)) {
    return "visage";
  }
  const cryotherapieNegated = /(?:pas|non|sans|ni)\s+(?:la |le |l'|une |un |de |d')?cryotherapie/.test(value);
  if (/cryotherapie/.test(value) && !cryotherapieNegated) {
    return "cryotherapie";
  }
  if (/\bcryo\b/.test(value) && (!/cryotherapie/.test(value) || cryotherapieNegated)) {
    return "cryo";
  }
  if (/\bminceur\b/.test(value) && !/epilation|laser/.test(value)) {
    return "minceur";
  }
  if (/epilation|\blaser\b/.test(value)) {
    return "laser";
  }
  return "";
}

function briefForFamily(policy, family, text = "") {
  const briefs = policy?.briefs || [];
  const asked = plain(text);
  if (family === "visage") {
    const matches = briefs.filter((item) => /visage|lift|hydra/.test(plain(`${item.name} ${item.brief}`)));
    if (/hydra/.test(asked)) {
      return matches.find((item) => /hydra/.test(plain(`${item.name} ${item.brief}`))) || matches[0] || null;
    }
    return matches.find((item) => /soin visage/.test(plain(item.name)))
      || matches.find((item) => !/hydra/.test(plain(`${item.name} ${item.brief}`)))
      || matches[0]
      || null;
  }
  if (family === "cryotherapie") {
    return briefs.find((item) => /cryotherapie/.test(plain(item.name))) || briefs.find((item) => /cryotherapie/.test(plain(item.brief))) || null;
  }
  if (family === "cryo") {
    return briefs.find((item) => /\bcryo\b/.test(plain(item.name)) && !/cryotherapie/.test(plain(item.name)))
      || briefs.find((item) => /\bcryo\b/.test(plain(`${item.name} ${item.brief}`)) && !/cryotherapie/.test(plain(item.name)))
      || null;
  }
  if (family === "minceur") {
    const matches = briefs.filter((item) => /minceur|silhouette/.test(plain(`${item.name} ${item.brief}`)));
    return matches.find((item) => /minceur|silhouette/.test(plain(item.name))) || matches[0] || null;
  }
  if (family === "laser") {
    return briefs.find((item) => /laser|epilation/.test(plain(item.name)));
  }
  return null;
}

function offerForTurn(policy, formOffer, text) {
  const { isOpaqueCampaignCode, exactBrief } = require("../care-association");
  const mentioned = (policy?.briefs || []).filter((item) => nameInText(item.name, text) && !negatedName(item.name, text));
  if (mentioned.length === 1 && mentioned[0]?.name) {
    return mentioned[0].name;
  }
  if (
    isOpaqueCampaignCode(formOffer) &&
    !offerMapFor(policy, formOffer) &&
    !exactBrief({ treatmentBriefs: policy?.briefs || [] }, formOffer)
  ) {
    return formOffer;
  }
  const mappedFromText = String(text || "").trim().split(/\s+/).length <= 4 ? offerMapFor(policy, text) : null;
  if (mappedFromText?.match) {
    return mappedFromText.label && plain(text) === plain(mappedFromText.label) ? mappedFromText.label : mappedFromText.match;
  }
  const current = careFamily(formOffer) || (/\bvisage\b/.test(plain(formOffer)) ? "visage" : "");
  let family = careFamily(text);
  if (!family && /\bvisage\b/.test(plain(text)) && current && current !== "laser") {
    family = "visage";
  }
  if (!family && current === "visage" && /\b(ventre|minceur|silhouette)\b/.test(plain(text))) {
    family = "minceur";
  }
  if (family && family !== current) {
    const brief = briefForFamily(policy, family, text);
    if (brief?.name) {
      return brief.name;
    }
  }
  const mappedFromOffer = offerMapFor(policy, formOffer);
  if (mappedFromOffer?.match) {
    return formOffer;
  }
  if (!asksPackagePrice(text)) {
    return formOffer;
  }
  return formOffer;
}

function offerForConversation(policy, formOffer, text, history) {
  const rows = (Array.isArray(history) ? history : [])
    .filter((item) => {
      const author = String(item?.author || item?.role || "").toLowerCase();
      return !author || author === "lead" || author === "user" || author === "prospect";
    })
    .map((item) => String(item?.text || item?.content || ""));
  let current = formOffer;
  for (const item of [...rows, text]) {
    current = offerForTurn(policy, current, item) || current;
  }
  return current;
}

function nextQuestion(policy, text, offer) {
  if (asksAmbiguousTariffs(text) && !String(offer || "").trim()) {
    return "De quel soin ou de quelle offre souhaitez-vous connaître le tarif ?";
  }
  return "";
}

function caresMentioned(policy, text) {
  const value = plain(text);
  if (!value) {
    return [];
  }
  const names = [];
  const push = (name) => {
    const label = String(name || "").trim();
    if (label && !names.includes(label)) {
      names.push(label);
    }
  };
  for (const item of [...(policy?.briefs || []), ...(policy?.services || [])]) {
    const name = plain(item?.name);
    if (name.length > 3 && value.includes(name)) {
      push(item.name);
    }
  }
  if (names.length) {
    return names;
  }
  const family = careFamily(text);
  if (family) {
    push(briefForFamily(policy, family, text)?.name);
  }
  if ((/\bvisage\b/.test(value) || /\btaches?\b/.test(value)) && family !== "laser" && !/epilation|laser/.test(value)) {
    push(briefForFamily(policy, "visage", text)?.name);
  }
  if (family === "cryotherapie") {
    push(briefForFamily(policy, "cryotherapie", text)?.name);
  } else if (family === "cryo") {
    push(briefForFamily(policy, "cryo", text)?.name);
  } else if (/\b(minceur|silhouette|ventre)\b/.test(value) && family !== "laser") {
    push(briefForFamily(policy, "minceur", text)?.name);
  }
  return names;
}

function namedCares(policy, text) {
  if (!asksPrice(text) && !asksSeveralTariffs(text) && !asksDevis(text)) {
    return [];
  }
  return caresMentioned(policy, text);
}

function asksPriceTurn(policy, text, context) {
  if (asksPrice(text) || asksDevis(text) || asksSeveralTariffs(text)) {
    return true;
  }
  const prior = String(context || "");
  if (!asksPrice(prior) && !asksDevis(prior) && !asksSeveralTariffs(prior)) {
    return false;
  }
  return askedZones(text).length > 0 || caresMentioned(policy, text).length > 0;
}

function requestedCares(policy, text, context, offer) {
  const namedNow = caresMentioned(policy, text);
  if (namedNow.length > 1 || (namedNow.length && asksSeveralTariffs(text))) {
    return namedNow;
  }
  if (asksSeveralTariffs(text) || (asksPriceTurn(policy, text, context) && asksSeveralTariffs(`${context || ""} ${text || ""}`))) {
    const fromThread = caresMentioned(policy, `${context || ""} ${text || ""}`);
    if (fromThread.length) {
      return fromThread;
    }
  }
  if (namedNow.length === 1) {
    return namedNow;
  }
  const current = offerForTurn(policy, offer, `${context || ""} ${text || ""}`) || offer;
  return current ? [current] : [];
}

function careTariffEntries(policy, name) {
  const entries = catalog(policy, name);
  const brief = briefForCatalog(policy, name);
  if (/\bessai\b/.test(plain(name))) {
    const trial = pickKinds(entries, ["discovery", "session", "service"]).filter((item) => !genericLaserService(item));
    if (trial.length) {
      return trial;
    }
  }
  const packages = pickKinds(entries, ["package"]);
  const offers = pickKinds(entries, ["offer"]).filter((item) => hasRecordedTariff(item.line));
  const starting = entries.filter((item) => startingPriceLine(item.line) && hasRecordedTariff(item.line));
  const sessions = sessionCommunicable(brief) ? pickKinds(entries, ["session"]).filter((item) => hasRecordedTariff(item.line)) : [];
  const services = pickKinds(entries, ["service"]);
  if (offers.length) {
    return offers;
  }
  if (starting.some((item) => item.kind === "package" || item.kind === "session")) {
    return starting;
  }
  if (sessions.length) {
    return sessions;
  }
  if (services.length) {
    return services;
  }
  const pricedPackages = packages.filter((item) => hasRecordedTariff(item.line));
  if (pricedPackages.length) {
    return pricedPackages;
  }
  const entryPrices = pickKinds(entries, ["discovery", "bilan"]).filter((item) => hasRecordedTariff(item.line));
  if (entryPrices.length) {
    return entryPrices;
  }
  return packages;
}

function hasRecordedTariff(line) {
  return recordedAmounts([line]).length > 0 || /offert|offerte|gratuit/i.test(String(line || ""));
}

function recordedAmounts(lines) {
  return [...new Set((String((lines || []).join(" ")).match(/\d+/g) || []).filter((amount) => amount !== "0" && amount !== "10"))];
}

function pickKinds(entries, kinds) {
  return entries.filter((item) => kinds.includes(item.kind));
}

function briefForCatalog(policy, offer) {
  return briefForOfferName(policy, offer);
}

function selectPriceLines({ policy, offer, text, context, history }) {
  const disclosure = normalizePriceDisclosure(policy?.priceDisclosure);
  const mode = effectiveMode(disclosure, policy?.centerInstructions);
  const thread = context || leadContext(history);
  const hay = `${thread || ""} ${text || ""}`.trim();
  const pricedOffer = offerForConversation(policy, offer, text, history) || offerForTurn(policy, offer, hay) || offer;
  const latestFamily = careFamily(text);
  const laser = latestFamily && latestFamily !== "laser" ? false : isLaserCare(policy, pricedOffer, hay);
  const zones = laser ? askedZones(latestFamily === "laser" || askedZones(text).length ? text : hay) : [];
  const zoneLines = zoneGridLines(policy, pricedOffer, zones);
  const priceAsked = asksPriceTurn(policy, text, thread);
  const several = requestedCares(policy, text, thread, pricedOffer);
  if (several.length > 1 && (priceAsked || asksSeveralTariffs(text) || namedCares(policy, text).length > 1)) {
    const lines = [];
    const missing = [];
    for (const name of several) {
      const tariffs = careTariffEntries(policy, name);
      const zoneSafe = zones.length && isLaserCare(policy, name, hay)
        ? (zoneLines.length ? zoneLines.map((line) => ({ line })) : tariffs.filter((item) => lineFitsRequestedZones(item.line, zones)))
        : tariffs;
      if (!zoneSafe.length) {
        missing.push(name);
      }
      for (const item of zoneSafe) {
        if (item?.line && !genericLaserService(item) && !lines.includes(item.line)) {
          lines.push(item.line);
        }
      }
    }
    const safeLines = zones.length && zoneLines.length ? zoneLines : lines;
    return {
      mode,
      lines: safeLines,
      withheld: [],
      missing,
      cares: several,
      amounts: recordedAmounts(safeLines),
      explicitPackage: false,
      discoveryOffer: false,
      nextQuestion: nextQuestion(policy, text, offer),
      zones,
    };
  }
  const chosenOffer = pricedOffer;
  const entries = catalog(policy, chosenOffer);
  const brief = briefForCatalog(policy, chosenOffer);
  const explicitCure = asksPackagePrice(text);
  const explicitSession = asksSessionPrice(text);
  const explicitBilan = asksBilanPrice(text);
  const explicitDiscovery = asksDiscoveryPrice(text);
  const paymentOnly = asksPaymentTerms(text) && !priceAsked;
  const discovery = isDiscoveryOffer(chosenOffer);
  const trialOffer = /\bessai\b/.test(plain(chosenOffer));
  const withholdPackage = (mode !== "all_relevant" || !explicitCure) && !explicitCure;
  const offerLine = entries.find((item) => item.kind === "offer" && hasRecordedTariff(item.line));
  let chosen = [];
  if (paymentOnly) {
    chosen = entries.filter((item) => /paiement|plusieurs fois|mensualit|en \d+ fois|jusqu.?a \d+ fois/.test(plain(item.line)));
    if (!chosen.length) {
      const source = `${brief?.pricing?.package || ""} ${brief?.brief || ""}`;
      const pay = source.match(/(\d+)\s*(?:x|fois)/i);
      if (pay) {
        chosen = [{ kind: "payment", line: `Paiement : jusqu'à ${pay[1]} fois` }];
      } else if (/paiement|plusieurs fois|mensualit/.test(plain(source))) {
        chosen = [{ kind: "payment", line: `Paiement : ${String(brief?.pricing?.package || "").trim()}` }];
      }
    }
  } else if (offerLine && priceAsked && !explicitSession && !explicitCure && !explicitBilan && !explicitDiscovery) {
    chosen = [offerLine];
  } else if (explicitBilan) {
    chosen = pickKinds(entries, ["bilan"]);
    if (!chosen.length) {
      chosen = pickKinds(entries, ["discovery"]);
    }
    if (!chosen.length) {
      const fromBrief = priceFromBrief(brief?.brief, "bilan");
      if (fromBrief) {
        chosen = [{ kind: "bilan", line: `Bilan : ${fromBrief}` }];
      }
    }
  } else if (explicitDiscovery) {
    chosen = pickKinds(entries, ["discovery"]);
    if (!chosen.length) {
      chosen = pickKinds(entries, ["bilan"]);
    }
    if (!chosen.length) {
      const fromBrief = priceFromBrief(brief?.brief, "discovery") || priceFromBrief(brief?.brief, "bilan");
      if (fromBrief) {
        chosen = [{ kind: "discovery", line: `Séance découverte : ${fromBrief}` }];
      }
    }
  } else if (explicitCure) {
    chosen = pickKinds(entries, ["package"]);
    if (!chosen.length) {
      chosen = pickKinds(entries, ["service", "session"]);
    }
  } else if (explicitSession) {
    chosen = pickKinds(entries, ["session"]).filter((item) => hasRecordedTariff(item.line));
    if (!chosen.length) {
      chosen = pickKinds(entries, ["service"]).filter((item) => hasRecordedTariff(item.line));
    }
  } else if (asksAmbiguousTariffs(text) && !String(chosenOffer || "").trim()) {
    chosen = [];
  } else if (priceAsked && !discovery && !explicitBilan && !explicitDiscovery) {
    chosen = careTariffEntries(policy, chosenOffer);
    if (trialOffer && !chosen.length) {
      chosen = pickKinds(entries, ["discovery", "session", "service"]);
    }
    if (!chosen.length) {
      chosen = pickKinds(entries, ["bilan", "discovery"]);
    }
  } else if (mode === "discovery_first" || discovery) {
    const kinds = /decouverte/.test(plain(chosenOffer)) ? ["discovery"] : ["bilan", "discovery"];
    chosen = pickKinds(entries, kinds);
    if (!chosen.length) {
      chosen = pickKinds(entries, ["bilan", "discovery"]);
    }
  } else if (mode === "all_relevant") {
    chosen = entries.filter((item) => item.kind !== "package" && item.kind !== "service");
    if (!chosen.length) {
      chosen = pickKinds(entries, ["service", "session"]);
    }
  } else {
    chosen = pickKinds(entries, ["service"]);
    if (!chosen.length) {
      chosen = entries.filter((item) => item.kind === "session" || item.kind === "discovery" || item.kind === "bilan");
    }
  }
  if (!paymentOnly && withholdPackage && !explicitCure) {
    const kept = chosen.filter((item) => item.kind !== "package");
    chosen = kept.some((item) => hasRecordedTariff(item.line)) || !chosen.some((item) => item.kind === "package" && startingPriceLine(item.line))
      ? kept
      : chosen.filter((item) => item.kind === "package");
  }
  if (!paymentOnly && !explicitCure && !explicitSession && !explicitBilan && !explicitDiscovery && String(brief?.pricing?.sessionPolicy || "").trim() === "after_bilan" && !zones.length) {
    if (offerLine) {
      chosen = [offerLine];
    } else {
      const first = pickKinds(entries, ["bilan", "discovery"]).filter((item) => hasRecordedTariff(item.line));
      if (first.length) {
        chosen = first;
      }
    }
  }
  if (offerLine && !paymentOnly && !explicitCure && !explicitSession && chosen.some((item) => item.kind === "bilan" || item.kind === "discovery" || item.kind === "offer")) {
    const amounts = [...new Set(chosen.flatMap((item) => recordedAmounts([item.line])))];
    if (amounts.length <= 1) {
      chosen = [offerLine];
    }
  }
  if (!paymentOnly && zones.length && zoneLines.length) {
    chosen = zoneLines.map((line) => ({ kind: "zone", line }));
  } else if (!paymentOnly && zones.length && (laser || zoneLines.length)) {
    chosen = chosen.filter((item) => !genericLaserService(item) && item.kind !== "service");
    chosen = chosen.filter((item) => lineFitsRequestedZones(item.line, zones) && (askedZones(item.line).length || /selon la zone/.test(plain(item.line)) || item.kind === "bilan" || item.kind === "discovery" || item.kind === "offer"));
    if (!chosen.length) {
      const fitted = entries.filter((item) => (item.kind === "session" || item.kind === "package") && lineFitsRequestedZones(item.line, zones) && (item.kind === "session" || explicitCure || /selon la zone/.test(plain(item.line))));
      chosen = offerLine ? [offerLine, ...fitted] : [...pickKinds(entries, ["bilan", "discovery"]), ...fitted];
    }
    if (offerLine && chosen.some((item) => item.kind === "bilan" || item.kind === "discovery" || item.kind === "offer")) {
      const amounts = [...new Set(chosen.flatMap((item) => recordedAmounts([item.line])))];
      if (amounts.length <= 1) {
        chosen = [offerLine];
      }
    }
  } else if (!paymentOnly && laser && !zones.length && !explicitBilan && !explicitDiscovery && !discovery) {
    const sessionPolicy = String(brief?.pricing?.sessionPolicy || "").trim();
    if (sessionPolicy === "after_bilan" || sessionPolicy === "callback") {
      chosen = chosen.filter((item) => !genericLaserService(item) && item.kind !== "session");
      if (!chosen.length) {
        chosen = entries.filter((item) => item.kind === "bilan" || item.kind === "discovery");
      }
    }
  }
  const question = zones.length && !chosen.length
    ? ""
    : nextQuestion(policy, text, chosenOffer);
  const lines = chosen.map((item) => item.line);
  const zonePriceMissing = Boolean(
    zones.length &&
      !lines.some((line) => askedZones(line).length && recordedAmounts([line]).length),
  );
  const missing = priceAsked && chosenOffer && (
    zonePriceMissing
    || (!recordedAmounts(lines).length && !lines.some((line) => /offert|offerte|gratuit/i.test(line)))
  )
    ? [chosenOffer]
    : [];
  return {
    mode,
    lines,
    withheld: entries.filter((item) => !chosen.includes(item)).map((item) => item.line),
    missing,
    cares: chosenOffer ? [chosenOffer] : [],
    amounts: recordedAmounts(lines),
    explicitPackage: explicitCure,
    discoveryOffer: discovery,
    nextQuestion: question,
    zones,
  };
}

function recordedPriceLines(policy, offer) {
  return catalog(policy, offer).map((item) => item.line);
}

function speakPrices(lines) {
  if (!lines?.length) {
    return "Le tarif dépend du soin. Dites-moi lequel vous intéresse, et je vous indique ce qui est prévu au centre.";
  }
  return lines
    .map((line) => {
      const [label, ...rest] = String(line).split(" : ");
      const value = rest.join(" : ").trim();
      if (!value) {
        return `${line}.`;
      }
      const name = String(label || "tarif").toLowerCase();
      const article = /^(séance|seance|cure|offre)/i.test(name) ? (/^offre/i.test(name) ? "L'" : "La") : /^[aeiouyàâéèêëîïôùû]/i.test(name) ? "L'" : "Le";
      const spokenName = article === "L'" ? `${article}${name}` : `${article} ${name}`;
      const clean = value.replace(/\buros\b/gi, "euros").replace(/à partir d\s+/gi, "à partir de ").replace(/a partir d\s+/gi, "à partir de ");
      if (!/\d/.test(clean) && !/offert|offerte|gratuit/i.test(clean)) {
        return /[.!?]$/.test(clean) ? clean : `${clean}.`;
      }
      if (/offert|offerte|gratuit/i.test(clean)) {
        const offered = /^(séance|seance)/i.test(name) ? clean.replace(/offert\b/i, "offerte") : clean;
        return `${spokenName} est ${offered}.`;
      }
      if (/^à partir|^a partir|selon /i.test(clean)) {
        return `${spokenName} est ${clean.replace(/\.$/, "")}.`;
      }
      return `${spokenName} est à ${clean}.`;
    })
    .join(" ");
}

function draftKeepsSelectedPrices(draft, plan) {
  const text = String(draft || "").trim();
  if (!text || !plan?.lines?.length) {
    return false;
  }
  const spoken = plain(text);
  if (/regarde un creneau|proposer un creneau/.test(spoken) && plan.nextQuestion === "") {
    return false;
  }
  const selected = plan.lines.join(" ");
  const withheld = (plan.withheld || []).join(" ");
  const selectedAmounts = selected.match(/\d+/g) || [];
  const withheldAmounts = (withheld.match(/\d+/g) || []).filter((amount) => !selectedAmounts.includes(amount));
  if (withheldAmounts.some((amount) => new RegExp(`\\b${amount}\\b`).test(spoken))) {
    return false;
  }
  if (/bilan\s*:|seance decouverte\s*:|cure\s*:/.test(spoken) && plan.lines.length === 1) {
    return false;
  }
  const pricedAmounts = selectedAmounts.filter((amount) => amount !== "0" && amount !== "10");
  if (pricedAmounts.length) {
    return pricedAmounts.every((amount) => new RegExp(`\\b${amount}\\b`).test(spoken));
  }
  if (/offert|offerte|gratuit/.test(plain(selected)) && /offert|offerte|gratuit/.test(spoken)) {
    return true;
  }
  if (selectedAmounts.some((amount) => new RegExp(`\\b${amount}\\b`).test(spoken))) {
    return true;
  }
  return plan.lines.some((line) => spoken.includes(plain(line.split(" : ").slice(1).join(" : ")).slice(0, 18)));
}

function missingSelectedLines(draft, plan) {
  const spoken = plain(draft);
  return (plan?.lines || []).filter((line) => {
    const amounts = recordedAmounts([line]);
    if (amounts.length) {
      return amounts.some((amount) => !new RegExp(`\\b${amount}\\b`).test(spoken));
    }
    if (/offert|offerte|gratuit/i.test(line)) {
      return !/offert|offerte|gratuit/.test(spoken);
    }
    return false;
  });
}

function completePriceReply(draft, plan) {
  const text = String(draft || "").trim();
  if (draftKeepsSelectedPrices(text, plan)) {
    return text;
  }
  const missing = missingSelectedLines(text, plan);
  if (!missing.length) {
    return text;
  }
  const spoken = speakPrices(missing);
  if (!text || /experte pourra vous renseigner/i.test(text)) {
    return spoken;
  }
  return `${text.replace(/\s+$/, "")} ${spoken}`.trim();
}

module.exports = {
  MODES,
  askedZones,
  asksDevis,
  asksPriceTurn,
  asksSeveralTariffs,
  caresMentioned,
  completePriceReply,
  leadContext,
  asksAmbiguousTariffs,
  asksBilanPrice,
  asksDiscoveryPrice,
  asksNamedCarePrice,
  asksPackagePrice,
  asksPaymentTerms,
  asksPrice,
  asksSessionPrice,
  draftKeepsSelectedPrices,
  isDiscoveryOffer,
  isLaserCare,
  missingSelectedLines,
  offerForConversation,
  offerForTurn,
  normalizePriceDisclosure,
  recordedAmounts,
  recordedDurationLine,
  recordedDurationMinutes,
  recordedPriceLines,
  requestedCares,
  resolveBrief: briefForOfferName,
  selectPriceLines,
  speakPrices,
};
