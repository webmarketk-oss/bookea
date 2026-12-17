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

function asksPrice(text) {
  return /prix|tarif|combien|coute|\bcout\b/.test(plain(text));
}

function asksPackagePrice(text) {
  const value = plain(text);
  return /cure|forfait|traitement complet|protocole complet|plusieurs seances/.test(value);
}

function asksSessionPrice(text) {
  const value = plain(text);
  if (/decouverte|bilan|diagnostic/.test(value)) {
    return false;
  }
  return /seance suivante|une seance|la seance|par seance/.test(value) && asksPrice(text);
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

function byName(items, offer) {
  const needle = plain(offer);
  const list = items || [];
  const exact = list.find((item) => plain(item.name) === needle);
  if (exact) {
    return exact;
  }
  const partial = list.find((item) => {
    const name = plain(item.name);
    return name && needle && (needle.includes(name) || name.includes(needle));
  });
  if (partial) {
    return partial;
  }
  const tokens = needle.split(/[^a-z0-9]+/).filter((token) => token.length > 4);
  return list.find((item) => tokens.some((token) => plain(item.name).includes(token))) || null;
}

function catalog(policy, offer) {
  const briefs = policy?.briefs || [];
  let brief = byName(briefs, offer);
  if (!brief && isDiscoveryOffer(offer)) {
    const priced = briefs.filter((item) => String(item.pricing?.bilan || item.pricing?.discovery || "").trim());
    brief = priced.length === 1 ? priced[0] : null;
  }
  const service = byName(policy?.services, offer);
  const pricing = brief?.pricing || {};
  const entries = [];
  const push = (kind, label, value) => {
    const text = String(value || "").trim();
    if (text) {
      entries.push({ kind, line: `${label} : ${text}` });
    }
  };
  push("bilan", "Bilan", pricing.bilan);
  push("discovery", "Séance découverte", pricing.discovery);
  push("session", brief?.name || "Séance", pricing.session);
  push("package", "Cure", pricing.package);
  if (service?.price != null && Number.isFinite(Number(service.price))) {
    push("service", service.name, `${service.price} €`);
  }
  return entries;
}

function offerForTurn(policy, formOffer, text) {
  if (!asksPackagePrice(text)) {
    return formOffer;
  }
  const named = (policy?.briefs || []).find((item) => {
    const name = plain(item.name);
    return name.length > 3 && plain(text).includes(name);
  });
  return named?.name || formOffer;
}

function nextQuestion(policy) {
  if (policy?.canBook) {
    return "Souhaitez-vous que je regarde un créneau ?";
  }
  if (policy?.mission === "qualify_callback") {
    return "Souhaitez-vous qu'une experte du centre vous rappelle ?";
  }
  return "Souhaitez-vous que l'équipe du centre vous rappelle ?";
}

function namedCares(policy, text) {
  const value = plain(text);
  if (!asksPrice(text) || !value) {
    return [];
  }
  const names = [];
  for (const item of [...(policy?.briefs || []), ...(policy?.services || [])]) {
    const name = plain(item?.name);
    if (name.length > 3 && value.includes(name) && !names.includes(item.name)) {
      names.push(item.name);
    }
  }
  return names;
}

function selectPriceLines({ policy, offer, text }) {
  const disclosure = normalizePriceDisclosure(policy?.priceDisclosure);
  const mode = effectiveMode(disclosure, policy?.centerInstructions);
  const several = namedCares(policy, text);
  if (several.length > 1) {
    const lines = [];
    for (const name of several) {
      const entries = catalog(policy, name);
      const line = entries.find((item) => item.kind === "service")
        || entries.find((item) => item.kind === "bilan" || item.kind === "discovery" || item.kind === "session");
      if (line && !lines.includes(line.line)) {
        lines.push(line.line);
      }
    }
    return {
      mode,
      lines,
      withheld: [],
      explicitPackage: false,
      discoveryOffer: false,
      nextQuestion: nextQuestion(policy),
    };
  }
  const chosenOffer = offerForTurn(policy, offer, text);
  const entries = catalog(policy, chosenOffer);
  const explicitCure = asksPackagePrice(text);
  const explicitSession = asksSessionPrice(text);
  const explicit = explicitCure || explicitSession;
  const discovery = isDiscoveryOffer(chosenOffer);
  let chosen;
  if (explicit) {
    chosen = entries.filter((item) => (explicitCure && item.kind === "package") || (explicitSession && item.kind === "session"));
    if (!chosen.length) {
      chosen = entries.filter((item) => item.kind === "package" || item.kind === "session" || item.kind === "service");
    }
  } else if (mode === "all_relevant") {
    const detailed = entries.some((item) => item.kind !== "service");
    chosen = entries.filter((item) => (detailed ? item.kind !== "service" : true));
  } else if (mode === "discovery_first" || discovery) {
    const kinds = /decouverte/.test(plain(chosenOffer)) ? ["discovery"] : ["bilan", "discovery"];
    chosen = entries.filter((item) => kinds.includes(item.kind));
    if (!chosen.length) {
      chosen = entries.filter((item) => item.kind === "bilan" || item.kind === "discovery");
    }
  } else {
    chosen = entries.filter((item) => item.kind === "service");
    if (!chosen.length) {
      chosen = entries.filter((item) => item.kind === "session" || item.kind === "discovery" || item.kind === "bilan");
    }
  }
  return {
    mode,
    lines: chosen.map((item) => item.line),
    withheld: entries.filter((item) => !chosen.includes(item)).map((item) => item.line),
    explicitPackage: explicit,
    discoveryOffer: discovery,
    nextQuestion: nextQuestion(policy),
  };
}

function recordedPriceLines(policy, offer) {
  return catalog(policy, offer).map((item) => item.line);
}

function speakPrices(lines) {
  if (!lines?.length) {
    return "Le tarif de cette offre n'est pas encore enregistré. Je le vérifie auprès de l'équipe.";
  }
  return lines
    .map((line) => {
      const [label, ...rest] = String(line).split(" : ");
      const value = rest.join(" : ");
      return value ? `${label} : ${value}.` : `${line}.`;
    })
    .join(" ");
}

module.exports = {
  MODES,
  asksPackagePrice,
  asksPrice,
  isDiscoveryOffer,
  normalizePriceDisclosure,
  recordedPriceLines,
  selectPriceLines,
  speakPrices,
};
