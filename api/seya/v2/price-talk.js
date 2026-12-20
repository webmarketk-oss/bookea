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
  return /seance suivante|une seance|la seance|par seance/.test(value) && asksPrice(text);
}

function asksPaymentTerms(text) {
  return /plusieurs fois|mensualit|facilite de paiement|en \d+ fois|modalites? de paiement|payer en/.test(plain(text));
}

function asksOfferPrice(text) {
  return asksPrice(text) && /cette offre|cette formule|ce programme|ce soin/.test(plain(text));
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
  if (!brief && briefs.length === 1) {
    brief = briefs[0];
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

function nextQuestion(policy, text, offer) {
  if (asksAmbiguousTariffs(text) && !String(offer || "").trim()) {
    return "De quel soin ou de quelle offre souhaitez-vous connaître le tarif ?";
  }
  return "";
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

function pickKinds(entries, kinds) {
  return entries.filter((item) => kinds.includes(item.kind));
}

function briefForCatalog(policy, offer) {
  return byName(policy?.briefs || [], offer);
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
      nextQuestion: nextQuestion(policy, text, offer),
    };
  }
  const chosenOffer = offerForTurn(policy, offer, text);
  const entries = catalog(policy, chosenOffer);
  const brief = briefForCatalog(policy, chosenOffer);
  const explicitCure = asksPackagePrice(text);
  const explicitSession = asksSessionPrice(text);
  const explicitBilan = asksBilanPrice(text);
  const explicitDiscovery = asksDiscoveryPrice(text);
  const paymentOnly = asksPaymentTerms(text) && !asksPrice(text);
  const discovery = isDiscoveryOffer(chosenOffer);
  const withholdPackage = mode !== "all_relevant" || !explicitCure;
  let chosen = [];
  if (paymentOnly) {
    chosen = [];
  } else if (explicitBilan) {
    chosen = pickKinds(entries, ["bilan"]);
    if (!chosen.length) {
      chosen = pickKinds(entries, ["discovery"]);
    }
  } else if (explicitDiscovery) {
    chosen = pickKinds(entries, ["discovery"]);
    if (!chosen.length) {
      chosen = pickKinds(entries, ["bilan"]);
    }
  } else if (explicitCure) {
    chosen = pickKinds(entries, ["package"]);
    if (!chosen.length) {
      chosen = pickKinds(entries, ["service", "session"]);
    }
  } else if (explicitSession) {
    if (sessionCommunicable(brief) || mode === "all_relevant") {
      chosen = pickKinds(entries, ["session"]);
    }
    if (!chosen.length && sessionCommunicable(brief)) {
      chosen = pickKinds(entries, ["service"]);
    }
  } else if (asksAmbiguousTariffs(text) && !String(chosenOffer || "").trim()) {
    chosen = [];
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
  if (withholdPackage && !explicitCure) {
    chosen = chosen.filter((item) => item.kind !== "package");
  }
  return {
    mode,
    lines: chosen.map((item) => item.line),
    withheld: entries.filter((item) => !chosen.includes(item)).map((item) => item.line),
    explicitPackage: explicitCure,
    discoveryOffer: discovery,
    nextQuestion: nextQuestion(policy, text, chosenOffer),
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
      const value = rest.join(" : ").trim();
      if (!value) {
        return `${line}.`;
      }
      const name = String(label || "tarif").toLowerCase();
      const article = /^(séance|seance|cure)/i.test(name) ? "La" : "Le";
      if (/offert|offerte|gratuit/i.test(value)) {
        return `${article} ${name} est ${value} et sans engagement.`;
      }
      return `${article} tarif ${article === "La" ? "de la" : "du"} ${name} est de ${value}.`;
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
  if (/offert|offerte|gratuit/.test(plain(selected)) && /offert|offerte|gratuit/.test(spoken)) {
    return true;
  }
  if (selectedAmounts.some((amount) => new RegExp(`\\b${amount}\\b`).test(spoken))) {
    return true;
  }
  return plan.lines.some((line) => spoken.includes(plain(line.split(" : ").slice(1).join(" : ")).slice(0, 18)));
}

module.exports = {
  MODES,
  asksAmbiguousTariffs,
  asksBilanPrice,
  asksDiscoveryPrice,
  asksPackagePrice,
  asksPaymentTerms,
  asksPrice,
  asksSessionPrice,
  draftKeepsSelectedPrices,
  isDiscoveryOffer,
  normalizePriceDisclosure,
  recordedPriceLines,
  selectPriceLines,
  speakPrices,
};
