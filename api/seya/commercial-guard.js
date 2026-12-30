const { TEAM_QUESTION_REPLY } = require("./center-knowledge");
const { classifyHealthMessage } = require("./health");
const { policyFromCenter } = require("./v2/policy");
const { askedZones, asksPriceTurn, completePriceReply, isLaserCare, leadContext, selectPriceLines, speakPrices } = require("./v2/price-talk");

function plain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "'");
}

function qualifyPlain(text) {
  return plain(text).replace(/\s+/g, " ").trim();
}

function offersCallbackAsk(text) {
  const value = qualifyPlain(text);
  return /souhaitez-vous .{0,90}rappelle|notre experte vous rappelle afin|du centre vous rappelle pour/.test(value);
}

function deadEndReply(text) {
  const value = qualifyPlain(text).replace(/[😊]+/g, "").trim();
  return /^(je note votre message|merci pour ces precisions|c'est note|je note)([ .!]|$)/.test(value)
    && !/\?/.test(String(text || ""))
    && !/rappelle|experte|disponib/.test(value);
}

function refusedCallback(text) {
  const value = qualifyPlain(text);
  if (/jamais|premiere|pas encore|pas fait/.test(value) && !/rappel|rappeler|appeler/.test(value)) {
    return false;
  }
  return /^(non merci|pas maintenant|pas pour l'instant|pas pour le moment)\b/.test(value)
    || /^non\b/.test(value) && !/jamais/.test(value)
    || /ne (me )?rappelez pas|pas de rappel|je ne veux pas (etre|qu'on me) rappel/.test(value);
}

function needKnown({ text, history } = {}) {
  const leads = (history || [])
    .filter((item) => !item?.author || item.author === "lead")
    .map((item) => item?.text || "")
    .filter(Boolean);
  const current = String(text || "").trim();
  if (current && leads.at(-1) !== current) {
    leads.push(current);
  }
  const blob = qualifyPlain(leads.join(" "));
  const hasNeed = /ventre|hanche|cuisse|visage|ride|ovale|relachement|minceur|cellulite|kilo|laser|epil|aisselle|maillot|poil|tache|rafferm|silhouette/.test(blob);
  if (!hasNeed) {
    return false;
  }
  const deepened = leads.length >= 2
    || /jamais|deja (?:fait|essaye)|premiere (?:fois|seance)|objectif|depuis|seance/.test(blob);
  return deepened;
}

function amountsIn(text) {
  const found = [];
  for (const match of String(text || "").matchAll(/(\d+(?:[.,]\d+)?)\s*(?:€|euros?)/gi)) {
    found.push(Number(String(match[1]).replace(",", ".")));
  }
  return found;
}

function lineAmounts(line) {
  const found = amountsIn(String(line || "").replace(/\buros\b/gi, "euros"));
  if (found.length) {
    return found;
  }
  if (/offert|offerte|gratuit/i.test(String(line || ""))) {
    return [0];
  }
  return [];
}

function lineAmount(line) {
  const found = lineAmounts(line);
  return found.length ? found[0] : null;
}

function lineHasAmount(line, amount) {
  return lineAmounts(line).some((value) => Math.abs(value - amount) < 0.01);
}

function lineLabel(line) {
  return plain(String(line || "").split(" : ")[0] || "");
}

function historyText(history) {
  return leadContext(history);
}

function recordedBlob(policy) {
  const briefs = policy?.briefs || [];
  const services = policy?.services || [];
  return plain(
    [
      policy?.centerName,
      policy?.centerInstructions,
      ...(policy?.offerMaps || []).map((item) => `${item.label} ${item.match}`),
      ...services.map((item) => `${item.name} ${item.price ?? ""}`),
      ...briefs.map((item) => `${item.name} ${item.brief} ${JSON.stringify(item.pricing || {})}`),
    ].join(" "),
  );
}

function claimsCenterHas(replyPlain, name) {
  const escaped = String(name || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) {
    return false;
  }
  return new RegExp(
    `(?:centre|nous|on|ici).{0,48}(?:utilise|avons|propose|fait|dispose|travaill).{0,24}${escaped}|${escaped}.{0,36}(?:au centre|ici|chez nous)|(?:utilise|proposons|avons|faisons|travaillons avec)\\s+(?:le |la |l'|les |du |de la |des )?${escaped}`,
  ).test(replyPlain);
}

function catalogNames(policy) {
  return [
    ...(policy?.services || []).map((item) => plain(item.name)),
    ...(policy?.briefs || []).map((item) => plain(item.name)),
    ...(policy?.offerMaps || []).map((item) => plain(item.label || item.match)),
  ].filter((name) => name.length > 3);
}

function sessionCountsIn(text) {
  const found = [];
  for (const match of plain(text).matchAll(/\b(\d{1,2})\s*seances?\b/g)) {
    found.push(Number(match[1]));
  }
  return found;
}

function recordedSessionCounts(policy) {
  const blob = recordedBlob(policy);
  const found = new Set();
  for (const match of blob.matchAll(/\b(\d{1,2})\s*seances?\b/g)) {
    found.add(Number(match[1]));
  }
  return found;
}

function discountPercents(text) {
  const found = [];
  const source = String(text || "");
  const patterns = [
    /(\d+(?:[.,]\d+)?)\s*%\s*(?:de\s+)?(?:remise|r[ée]duction)/gi,
    /(?:remise|r[ée]duction)\s*(?:de\s+|accord[ée]e\s*:\s*)?(\d+(?:[.,]\d+)?)\s*%/gi,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      found.push(Number(String(match[1]).replace(",", ".")));
    }
  }
  return found;
}

function quoteFactLines(quote) {
  if (!quote) {
    return [];
  }
  if (typeof quote === "string") {
    return quote.split("\n").map((line) => line.trim()).filter(Boolean);
  }
  if (typeof quote !== "object") {
    return [];
  }
  const lines = [];
  if (quote.amount != null) {
    lines.push(`Montant du devis : ${quote.amount} €`);
  }
  if (quote.net != null) {
    lines.push(`Montant net : ${quote.net} €`);
  }
  if (quote.installments?.label) {
    lines.push(String(quote.installments.label));
  }
  return lines;
}

function depositFactLines(policy) {
  const lines = [];
  for (const service of policy?.services || []) {
    if (service?.depositEnabled && service.depositAmount != null) {
      lines.push(`Acompte ${service.name} : ${service.depositAmount} €`);
    }
  }
  for (const link of policy?.depositLinks || []) {
    const amounts = amountsIn(`${link?.message || ""} ${link?.url || ""}`);
    if (amounts.length) {
      lines.push(`Acompte ${link.name || "réservation"} : ${amounts[0]} €`);
    }
  }
  return lines;
}

function commercialFacts(input = {}) {
  return [
    ...(Array.isArray(input.facts) ? input.facts : []),
    ...quoteFactLines(input.quote),
    ...depositFactLines(input.policy),
  ].filter(Boolean);
}

function isSettlementLine(line) {
  return /montant|mensual|acompte|depot/.test(lineLabel(line) || plain(line));
}

function isGenericLaserLine(line) {
  const value = plain(line);
  return /epilation|laser/.test(value) && !askedZones(line).length && !/bilan|decouverte|acompte|depot|montant|mensual/.test(value);
}

function namedCaresIn(text, policy) {
  const value = plain(text);
  return catalogNames(policy).filter((name) => value.includes(name));
}

function lineMatchesCare(line, care) {
  const value = plain(line);
  const label = plain(lineLabel(line));
  if (!care) {
    return false;
  }
  if (value.includes(care) || care.includes(label)) {
    return true;
  }
  return /^(cure|bilan|seance decouverte|seance|forfait)\b/.test(label);
}

function associatedAmount({ amount, replyPlain, offer, zones, policy, matches }) {
  let candidates = [...new Set(matches.filter((line) => lineHasAmount(line, amount)))];
  if (!candidates.length) {
    return false;
  }
  if (zones.length) {
    candidates = candidates.filter((line) => {
      if (isSettlementLine(line)) {
        return true;
      }
      const lineZones = askedZones(line);
      if (lineZones.length) {
        return lineZones.some((zone) => zones.includes(zone));
      }
      return !isGenericLaserLine(line);
    });
  }
  if (!candidates.length) {
    return false;
  }

  const replyZones = askedZones(replyPlain);
  if (replyZones.length) {
    const zoneOk = candidates.some((line) => {
      if (isSettlementLine(line)) {
        return true;
      }
      const lineZones = askedZones(line);
      if (lineZones.length) {
        return lineZones.some((zone) => replyZones.includes(zone));
      }
      return !isGenericLaserLine(line);
    });
    if (!zoneOk) {
      return false;
    }
  }

  const replyCares = namedCaresIn(replyPlain, policy);
  if (replyCares.length) {
    const careOk = candidates.some((line) => isSettlementLine(line) || replyCares.some((care) => lineMatchesCare(line, care)));
    if (!careOk) {
      return false;
    }
  }

  if (candidates.some((line) => isSettlementLine(line) && /montant|mensual|acompte|depot|net/.test(replyPlain))) {
    return true;
  }
  if (candidates.length === 1) {
    const only = candidates[0];
    if (isGenericLaserLine(only) && zones.length) {
      return false;
    }
    return true;
  }
  const offerPlain = plain(offer);
  if (offerPlain && replyPlain.includes(offerPlain) && candidates.every((line) => lineHasAmount(line, amount))) {
    return true;
  }
  return candidates.some((line) => {
    const label = lineLabel(line);
    return (label && replyPlain.includes(label))
      || askedZones(line).some((zone) => replyPlain.includes(plain(zone)))
      || (offerPlain && plain(line).includes(offerPlain));
  });
}

function commercialGuard({
  reply,
  policy,
  offer,
  text,
  history,
  selectedLines,
  facts,
  advantages,
  quote,
} = {}) {
  const errors = [];
  const spoken = String(reply || "").trim();
  if (!spoken) {
    return { ok: true, errors };
  }
  const context = historyText(history);
  const plan = Array.isArray(selectedLines)
    ? { lines: selectedLines }
    : policy
      ? selectPriceLines({
          policy,
          offer,
          text,
          context,
          history,
        })
      : { lines: [] };
  const asked = `${context} ${text || ""}`;
  const replyPlain = plain(spoken);
  const zones = askedZones(asked);
  const laserAsk = isLaserCare(policy, offer, asked);
  const allowedLines = [...(plan.lines || []), ...commercialFacts({ policy, facts, quote })].filter((line) => {
    if (laserAsk && zones.length && isGenericLaserLine(line) && !/a partir|selon la zone|selon le protocole/.test(plain(line))) {
      return false;
    }
    return true;
  });

  for (const amount of amountsIn(spoken)) {
    const matches = allowedLines.filter((line) => lineHasAmount(line, amount));
    if (!matches.length) {
      errors.push(`tarif ${amount} hors contexte`);
      continue;
    }
    if (!associatedAmount({ amount, replyPlain, offer, zones, policy, matches })) {
      errors.push(`tarif ${amount} non associé à la prestation demandée`);
    }
  }

  if (laserAsk && zones.length && amountsIn(spoken).length) {
    const genericLaser = /tarif d[eu] l?[e']? ?epilation laser|tarif du epilation laser|epilation laser est (?:de|a)/.test(replyPlain);
    const starting = /a partir|selon la zone|selon le protocole/.test(replyPlain);
    if (genericLaser && !starting) {
      errors.push("tarif laser générique présenté pour une zone");
    }
  }

  const grantedDiscount = (advantages || [])
    .filter((item) => item?.kind === "discount")
    .reduce((sum, item) => sum + Number(item.percent || 0), 0);
  if (discountPercents(spoken).some((percent) => percent > grantedDiscount + 0.01)) {
    errors.push("remise inventée");
  }

  const recordedCounts = recordedSessionCounts(policy);
  for (const count of sessionCountsIn(spoken)) {
    if (!recordedCounts.has(count)) {
      errors.push("nombre de séances non confirmé");
    }
  }

  if (/\b(bilan|diagnostic|test|d[ée]couverte|s[ée]ance)\b.{0,40}\b(offert|offerte|gratuit|gratuite)\b|\b(offert|offerte|gratuit|gratuite)\b.{0,40}\b(bilan|diagnostic|test|d[ée]couverte)\b/i.test(spoken)) {
    const brief = (policy?.briefs || []).find((item) => plain(item.name) === plain(offer))
      || ((policy?.briefs || []).length === 1 ? policy.briefs[0] : null);
    const axisFree = brief
      ? `${brief.name} ${brief.brief} ${JSON.stringify(brief.pricing || {})}`
      : "";
    const spokenFree = plain(spoken);
    const selected = plain((plan.lines || []).join(" "));
    const bilanRecorded = /offert|offerte|gratuit/i.test(String(brief?.pricing?.bilan || ""))
      || /\b(bilan|diagnostic)\b.{0,40}(offert|offerte|gratuit)|(offert|offerte|gratuit).{0,40}\b(bilan|diagnostic)\b/i.test(String(brief?.brief || ""));
    const discoveryRecorded = /offert|offerte|gratuit/i.test(String(brief?.pricing?.discovery || ""))
      || /(decouverte|\btest\b).{0,40}(offert|offerte|gratuit)|(offert|offerte|gratuit).{0,40}(decouverte|\btest\b)/i.test(plain(brief?.brief || ""));
    const asksBilanFree = /\b(bilan|diagnostic)\b/.test(spokenFree);
    const asksDiscoveryFree = /decouverte|\btest\b/.test(spokenFree);
    const recordedFree = (asksBilanFree && (bilanRecorded || /\b(bilan|diagnostic)\b.{0,24}(offert|offerte|gratuit)/.test(selected)))
      || (asksDiscoveryFree && (discoveryRecorded || /(decouverte|\btest\b).{0,24}(offert|offerte|gratuit)/.test(selected)))
      || (!asksBilanFree && !asksDiscoveryFree && /offert|offerte|gratuit/.test(selected));
    if (!recordedFree) {
      errors.push("gratuité absente de la fiche");
    }
  }

  const names = catalogNames(policy);
  const recorded = recordedBlob(policy);
  const askedPlain = plain(asked);
  const inventedNames = ["hydrafacial", "cryolipolyse", "radiofrequence", "lumiere pulsee", "hifu", "microneedling", "cavitation", "pressotherapie", "botox", "acide hyaluronique"];
  const inventedCare = inventedNames.filter((name) => {
    if (!replyPlain.includes(name)) {
      return false;
    }
    if (recorded.includes(name) || names.some((item) => item.includes(name) || name.includes(item))) {
      return false;
    }
    if (askedPlain.includes(name) && !claimsCenterHas(replyPlain, name)) {
      return false;
    }
    return true;
  });
  if (inventedCare.length) {
    errors.push("prestation inventée");
  }

  const centerName = plain(policy?.centerName);
  if (centerName && /chez |au centre |a l'institut |institut /.test(replyPlain)) {
    const other = replyPlain.match(/(?:chez|au centre|a l'institut|institut)\s+([a-z0-9' -]{4,40})/);
    if (other && !centerName.includes(plain(other[1])) && !plain(other[1]).includes(centerName)) {
      errors.push("offre d'un autre centre");
    }
  }

  const deniesGuarantee = /ne (?:peux|peut|pouvons) pas .{0,40}garanti|pas vous garantir|aucune garantie/.test(replyPlain);
  if (!deniesGuarantee && /garanti|sans risque|aucun risque|100\s*%|resultat definitif|poils? ne reviendront/.test(replyPlain)) {
    const source = recordedBlob(policy);
    if (!/garanti|sans risque|resultat definitif/.test(source)) {
      errors.push("promesse de résultat non autorisée");
    }
  }

  return { ok: errors.length === 0, errors };
}

function commercialFallback(input, policy) {
  const selected = selectPriceLines({
    policy,
    offer: input.offer,
    text: input.text,
    context: leadContext(input.history),
    history: input.history,
  });
  if (selected.lines.length) {
    return speakPrices(selected.lines);
  }
  if (selected.nextQuestion) {
    return selected.nextQuestion;
  }
  return "Je reste avec vous sur ce point. Dites-moi ce que vous aimeriez améliorer en priorité.";
}

function secureCommercialReply(input = {}) {
  const reply = String(input.reply || "").trim().replace(/\buros\b/gi, "euros");
  if (!reply) {
    return reply;
  }
  if (classifyHealthMessage(input.text).personal) {
    return reply;
  }
  const policy = input.policy || policyFromCenter(input.center || {});
  if (input.keepCommercialReply === true && reply === TEAM_QUESTION_REPLY && asksPriceTurn(policy, input.text, leadContext(input.history))) {
    const selected = selectPriceLines({
      policy,
      offer: input.offer,
      text: input.text,
      context: leadContext(input.history),
      history: input.history,
    });
    if (selected.lines.length) {
      return completePriceReply("", selected);
    }
  }
  const verdict = commercialGuard({ ...input, policy, reply });
  if (verdict.ok) {
    return reply;
  }
  if (input.keepCommercialReply === true) {
    const selected = selectPriceLines({
      policy,
      offer: input.offer,
      text: input.text,
      context: leadContext(input.history),
      history: input.history,
    });
    if (asksPriceTurn(policy, input.text, leadContext(input.history)) && selected.lines.length) {
      return completePriceReply(reply, selected);
    }
    return commercialFallback(input, policy);
  }
  return TEAM_QUESTION_REPLY;
}

module.exports = {
  amountsIn,
  commercialGuard,
  deadEndReply,
  needKnown,
  offersCallbackAsk,
  refusedCallback,
  secureCommercialReply,
};
