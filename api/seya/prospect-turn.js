const { canSeyaSetCrmStatus } = require("./crm-sync");
const { TEAM_QUESTION_MARK, TEAM_QUESTION_REPLY, commercialProspectReply } = require("./center-knowledge");
const { coverageSentence, hoursFact, practicalInfo } = require("./center-facts");
const { CATCHMENT_RADIUS_KM, travelFromText } = require("./catchment");
const { pushesBooking, withLeadPause } = require("./lead-pause");
const { applyMemoryPatch } = require("./v2/memory");
const { policyFromCenter } = require("./v2/policy");
const { callbackAccepted } = require("./callback-handoff");
const { askedZones, asksPrice, draftKeepsSelectedPrices, leadContext, recordedPriceLines, selectPriceLines, speakPrices } = require("./v2/price-talk");
const { commercialGuard } = require("./commercial-guard");

const ZONES = [
  "poignees d'amour",
  "culotte de cheval",
  "double menton",
  "ventre",
  "hanches",
  "cuisses",
  "jambes",
  "fesses",
  "bras",
  "dos",
  "visage",
  "taille",
  "genoux",
];

function plain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "'")
    .replace(/[^a-z0-9' ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function asksQuestion(text) {
  return /\?/.test(String(text || ""));
}

function asksTravel(text) {
  return /pouvez-vous vous deplacer|vous deplacer jusqu/.test(plain(text));
}

function asksWhere(text) {
  const value = plain(text);
  return /ou etes|ou est le centre|vous etes ou|ou vous trouvez|ou se trouve|ou se situe|\badresse\b/.test(value);
}

function asksCoverage(text) {
  return /securite sociale|rembours|prise en charge|mutuelle/.test(plain(text));
}


function asksHours(text) {
  return /horaire|heure d'ouverture|etes vous ouvert|vous etes ouvert/.test(plain(text));
}

function asksContact(text) {
  return /numero|telephone|vous appeler|adresse mail|e-mail|email/.test(plain(text));
}

function asksPractical(text) {
  return /parking|stationnement|comment venir|acces au centre|infos pratiques/.test(plain(text));
}

function isBareAck(text) {
  const value = plain(text);
  return /^(ok|okay|oui|oui merci|merci|merci beaucoup|oui bien sur|oui bien sur merci|d'accord|dac|entendu|parfait|c'est note|oui c'est bon|super|nickel)$/.test(value);
}

function isDeferral(text) {
  return /pas urgent|aucun creneau|pas de creneau|laissez les creneaux|on laisse/.test(plain(text));
}

function refusesTravel(text) {
  return /trop loin|je ne peux pas|je peux pas|impossible de (venir|me deplacer)|je ne me deplace pas|je ne viendrai pas/.test(plain(text));
}

function confirmsTravel(text) {
  return /je peux (me deplacer|venir)|je me deplace|le trajet est possible|je ferai le trajet|je peux faire le trajet/.test(plain(text));
}

function confirmsInterest(text) {
  return /je suis interesse|ca m'interesse|cela m'interesse|on peut (regarder|prendre|fixer)|je veux (venir|un rendez|le bilan)|finalement oui|allons-y|je prends/.test(plain(text));
}

function knownAmounts(policy, offer) {
  return plain(recordedPriceLines(policy, offer).join(" ")).replace(/\s/g, "");
}

function inventedDraft(draft, policy, offer, text, history) {
  const value = plain(draft);
  if (!value) {
    return "";
  }
  const context = leadContext(history);
  const selected = selectPriceLines({ policy, offer, text, context }).lines;
  const guarded = commercialGuard({ reply: draft, policy, offer, text, history, selectedLines: selected });
  if (!guarded.ok && guarded.errors.some((item) => /tarif|laser|séance|seance|remise|prestation|centre|promesse/.test(item))) {
    return "tarif";
  }
  const known = plain((selected.length ? selected : []).join(" ")).replace(/\s/g, "");
  const amounts = value.match(/\d+\s*(?:€|euros?)/g) || [];
  if (amounts.some((amount) => !known.includes(plain(amount).replace(/\s/g, "")))) {
    return "tarif";
  }
  if (/rembours|prise en charge|securite sociale/.test(value) && !coverageSentence(policy)) {
    return "remboursement";
  }
  if (/oui.{0,40}(rembours|prise en charge)|c'est rembours/.test(value) && coverageSentence(policy)) {
    return "remboursement";
  }
  if (/\d{1,3}\s+rue\b/.test(value) && policy.address && !value.includes(plain(policy.address).slice(0, 12))) {
    return "adresse";
  }
  if (/diagnostic|vous souffrez|c'est une maladie|resultat garanti|sans risque medical|je vous garantis/.test(value)) {
    return "medical";
  }
  return "";
}

function agreesToTravel(text) {
  if (refusesTravel(text)) {
    return false;
  }
  return /^(oui|ok|okay|d'accord|dac|bien sur|oui bien sur|oui je peux|je peux)\b/.test(plain(text)) || confirmsTravel(text);
}

function zoneFrom(text) {
  const named = askedZones(text);
  if (named.length) {
    return named.join(", ");
  }
  const value = plain(text);
  return ZONES.find((zone) => value.includes(zone)) || "";
}

function acceptsListedZones(text, previous) {
  const value = plain(text);
  if (!askedZones(previous).length) {
    return false;
  }
  return /^(oui|ouais|ok|d'accord|dac|les trois|les 3|toutes|toutes les zones|les trois zones|oui les trois|oui toutes|tout|tout ca|tout cela)( merci)?$/.test(value)
    || /les trois|toutes les zones|les 3 zones/.test(value);
}

function asksPriorLaser(text) {
  const value = plain(text);
  return /deja (fait|realise|essaye).{0,40}(laser|epilation)|(?:laser|epilation).{0,40}(deja|auparavant)|premiere (fois|seance)/.test(value);
}

const GOAL_RULES = [
  [/perdre (du |de la |des |le |la )?(poids|ventre|kilos?|cm|centimetres?)|perte de poids|maigrir|mincir/, "perte de poids"],
  [/raffermir/, "raffermir"],
  [/cellulite/, "cellulite"],
  [/minceur/, "minceur"],
  [/grain de peau/, "grain de peau"],
  [/points? noirs?/, "points noirs"],
  [/boutons?|\bacne\b/, "boutons"],
  [/rides?|ridules?/, "rides"],
  [/taches?/, "taches"],
  [/relachement/, "relâchement"],
  [/\beclat\b/, "éclat"],
  [/cernes?/, "cernes"],
  [/pilosite|\bpoils?\b|epilation/, "pilosité"],
];

function goalsFrom(text) {
  const value = plain(text);
  return GOAL_RULES.filter(([pattern]) => pattern.test(value)).map(([, label]) => label);
}

function mergeGoals(current, incoming) {
  const seen = new Set();
  const next = [];
  for (const item of [...String(current || "").split(","), ...(incoming || [])]) {
    const value = String(item || "").trim();
    if (!value) {
      continue;
    }
    const key = plain(value);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    next.push(value);
  }
  return next.join(", ");
}

function goalFrom(text) {
  return mergeGoals("", goalsFrom(text));
}

function learnLeadText(facts, text, previous) {
  const zone = acceptsListedZones(text, previous) ? zoneFrom(previous) : zoneFrom(text);
  const goals = goalsFrom(text);
  const tried = triedFrom(text);
  if (zone) {
    facts.zone = zone;
  }
  if (goals.length) {
    facts.goal = mergeGoals(facts.goal, goals);
  }
  if (tried) {
    facts.tried = tried;
  }
  if (asksPriorLaser(previous) && /^(oui|ouais|ok|d'accord)\b/.test(plain(text))) {
    facts.priorLaser = "yes";
  }
  if (asksPriorLaser(previous) && /^(non|nan|jamais|pas encore)\b/.test(plain(text))) {
    facts.priorLaser = "no";
  }
}

function learnHistory(facts, history) {
  let previous = "";
  for (const item of history || []) {
    if (item?.author === "lead") {
      learnLeadText(facts, item.text, previous);
    } else if (item?.author && item.author !== "lead") {
      previous = String(item.text || "");
    }
  }
}

function statedNeeds(history) {
  const facts = { zone: "", goal: "" };
  learnHistory(facts, history);
  return facts;
}

function triedFrom(text) {
  const value = plain(text);
  if (!/regime/.test(value)) {
    return "";
  }
  if (/rien|sans resultat|pas perdu|aucun/.test(value)) {
    return "Plusieurs régimes essayés sans résultat déclaré.";
  }
  return "A déjà essayé des régimes.";
}

function blocksBooking(facts) {
  if (facts.travel === "yes") {
    return false;
  }
  if (facts.km != null && facts.km <= CATCHMENT_RADIUS_KM && facts.travel !== "asked" && facts.travel !== "no") {
    return false;
  }
  if (facts.travel === "no" || facts.travel === "asked") {
    return true;
  }
  if (facts.km != null && facts.km > CATCHMENT_RADIUS_KM) {
    return true;
  }
  return Boolean(facts.promptedDistance && facts.km == null);
}

function hold(facts, text) {
  if (facts.closed) {
    return { at: new Date().toISOString(), reason: "cloture", text: String(text || "").slice(0, 200) };
  }
  if (facts.travel === "asked" || facts.travel === "no") {
    return { at: new Date().toISOString(), reason: "deplacement", text: String(text || "").slice(0, 200) };
  }
  return null;
}

function allowedStatus(current, desired) {
  if (!desired) {
    return null;
  }
  const now = String(current || "").trim();
  if (/rdv pris|rdv confirm|vendu|client converti|acompte|devis/i.test(now)) {
    return null;
  }
  if (/reviendra vers nous/i.test(now) && desired === "Demande de renseignement") {
    return null;
  }
  if (now.toLowerCase() === desired.toLowerCase()) {
    return null;
  }
  return desired;
}

function pack(facts, extra, status, text) {
  return {
    facts,
    reply: extra.reply ?? null,
    silence: Boolean(extra.silence),
    blockBooking: extra.blockBooking != null ? extra.blockBooking : blocksBooking(facts),
    pause: extra.clearPause ? null : hold(facts, text),
    clearPause: Boolean(extra.clearPause),
    crmStatus: allowedStatus(status, extra.crmStatus),
    handoff: extra.handoff || null,
  };
}

function travelQuestion(facts, policy) {
  const place = policy.city ? ` jusqu'à ${policy.city}` : "";
  if (facts.city && facts.km != null) {
    return `Vous êtes à ${facts.city}, à environ ${facts.km} km. Pouvez-vous vous déplacer${place} ?`;
  }
  if (facts.km != null) {
    return `Vous indiquez environ ${facts.km} km. Pouvez-vous vous déplacer${place} ?`;
  }
  return `Pouvez-vous vous déplacer${place} ?`;
}

function priceReply(lines) {
  return speakPrices(lines);
}

function prospectSummary(name, facts, intervention) {
  const who = String(name || "").trim() || "Prospect";
  const lines = [`Résumé prospect — ${who}`];
  if (intervention) {
    lines.push("Intervention du centre nécessaire");
  }
  if (facts.goal || facts.zone) {
    const bits = [];
    if (facts.goal) {
      bits.push(facts.goal);
    }
    if (facts.zone) {
      bits.push(`zone prioritaire ${facts.zone}`);
    }
    lines.push(`- Objectif : ${bits.join(", ")}.`);
  }
  if (facts.tried) {
    lines.push(`- ${facts.tried}`);
  }
  if (facts.city && facts.km != null) {
    lines.push(`- Réside à ${facts.city}, à environ ${facts.km} km selon elle.`);
  } else if (facts.city) {
    lines.push(`- Réside à ${facts.city}.`);
  } else if (facts.km != null) {
    lines.push(`- Distance déclarée d'environ ${facts.km} km.`);
  }
  if (facts.askedPrice || facts.askedCoverage) {
    lines.push("- Demande des renseignements sur les tarifs et le remboursement.");
  }
  if (facts.askedAddress) {
    lines.push("- Souhaite connaître l'adresse du centre.");
  }
  return lines.join("\n");
}

function missingTopics(facts, policy, offer) {
  const missing = [];
  if (facts.askedCoverage && !coverageSentence(policy)) {
    missing.push("remboursement");
  }
  if (facts.askedPrice && recordedPriceLines(policy, offer).length === 0) {
    missing.push("tarifs");
  }
  if (facts.askedAddress && !String(policy.address || "").trim()) {
    missing.push("adresse");
  }
  if (facts.askedHours && !hoursFact(policy.hours)) {
    missing.push("horaires");
  }
  if (facts.askedContact && !policy.phone && !policy.email) {
    missing.push("coordonnees");
  }
  if (facts.askedPractical && !practicalInfo(policy)) {
    missing.push("infos");
  }
  return missing;
}

function handoffFor(facts, policy, offer, firstName) {
  if (!missingTopics(facts, policy, offer).length) {
    return null;
  }
  return commercialHandoff(facts, firstName);
}

function commercialHandoff(facts, firstName) {
  facts.handoffKey = "intervention";
  facts.handoffAttempted = true;
  return {
    reply: TEAM_QUESTION_REPLY,
    handoff: {
      key: "intervention",
      summary: prospectSummary(firstName, facts, true),
      send: !facts.handoffMailed,
    },
    crmStatus: "Demande de renseignement",
  };
}

function emptyFacts(facts) {
  return {
    zone: "",
    goal: "",
    tried: "",
    city: "",
    km: null,
    travel: "",
    askedAddress: false,
    askedPrice: false,
    askedCoverage: false,
    askedHours: false,
    askedContact: false,
    askedPractical: false,
    promptedZone: false,
    promptedGoal: false,
    promptedDistance: false,
    priorLaser: "",
    closed: false,
    handoffKey: "",
    handoffAttempted: false,
    handoffMailed: false,
    handoffEventId: "",
    ...(facts || {}),
  };
}

function advanceProspectTurn(input = {}) {
  const policy = input.policy || policyFromCenter(input.center || {});
  const offer = input.offer || "";
  const text = String(input.text || "");
  const previous = String(input.previousSeya || "");
  const draft = String(input.draft || "");
  const status = input.status || "";
  const firstName = input.firstName || "";
  const facts = emptyFacts(input.facts);
  learnHistory(facts, input.history);
  const beforeKm = facts.km;
  const beforeTried = facts.tried;
  const where = asksWhere(text);
  const coverage = asksCoverage(text);
  const price = asksPrice(text);
  const hours = asksHours(text);
  const contact = asksContact(text);
  const practical = asksPractical(text);

  if (!where) {
    const travel = travelFromText(text, policy.city, policy.address);
    if (travel) {
      if (travel.label) {
        facts.city = travel.label;
      }
      if (travel.km != null) {
        facts.km = travel.km;
      }
      if (travel.far && facts.travel !== "yes" && facts.travel !== "no") {
        facts.travel = "asked";
      } else if (!travel.far && travel.km != null && travel.km <= CATCHMENT_RADIUS_KM) {
        facts.travel = "yes";
      }
    }
  }
  if (/tout pres|a cote|a deux pas|pres du centre|dans le quartier/.test(plain(text))) {
    facts.travel = "yes";
  }
  const zone = acceptsListedZones(text, previous) ? zoneFrom(previous) : zoneFrom(text);
  const goal = goalFrom(text);
  const tried = triedFrom(text);
  learnLeadText(facts, text, previous);
  const keepModelReply = input.keepModelReply === true;

  if (where) {
    facts.askedAddress = true;
    if (!(keepModelReply && draft)) {
      if (policy.address) {
        return pack(facts, {
          reply: `Nous sommes au ${policy.address}.`,
          crmStatus: "Demande de renseignement",
        }, status, text);
      }
      return pack(facts, handoffFor(facts, policy, offer, firstName) || { reply: null }, status, text);
    }
  }
  if (coverage) {
    facts.askedCoverage = true;
    const sentence = coverageSentence(policy);
    if (sentence) {
      return pack(facts, { reply: sentence, crmStatus: "Demande de renseignement" }, status, text);
    }
    return pack(facts, handoffFor(facts, policy, offer, firstName) || { reply: null }, status, text);
  }
  if (price) {
    facts.askedPrice = true;
    const context = leadContext(input.history);
    const plan = selectPriceLines({ policy, offer, text, context });
    const lines = plan.lines;
    if (lines.length) {
      if (draftKeepsSelectedPrices(draft, plan) && inventedDraft(draft, policy, offer, text, input.history) !== "tarif") {
        return pack(facts, { reply: null, crmStatus: "Demande de renseignement" }, status, text);
      }
      const spoken = priceReply(lines);
      const guarded = commercialGuard({ reply: spoken, policy, offer, text, history: input.history, selectedLines: lines });
      return pack(facts, { reply: guarded.ok ? spoken : (handoffFor(facts, policy, offer, firstName) || commercialHandoff(facts, firstName)).reply, crmStatus: "Demande de renseignement" }, status, text);
    }
    if (plan.nextQuestion) {
      const clarified = /\?/.test(draft) && /soin|offre|tarif/.test(plain(draft));
      return pack(facts, { reply: clarified ? null : plan.nextQuestion, crmStatus: "Demande de renseignement" }, status, text);
    }
    const recordedStart = recordedPriceLines(policy, offer).filter((line) => /bilan|découverte|decouverte|offert|offerte/i.test(line));
    if (recordedStart.length) {
      const spoken = `${speakPrices(recordedStart)} ${TEAM_QUESTION_REPLY}`;
      const guarded = commercialGuard({ reply: spoken, policy, offer, text, history: input.history, selectedLines: recordedStart });
      if (guarded.ok) {
        return pack(facts, { reply: spoken, crmStatus: "Demande de renseignement" }, status, text);
      }
    }
    const kept = draft && commercialGuard({ reply: draft, policy, offer, text, history: input.history, selectedLines: lines }).ok
      && !/\d+\s*(?:€|euros?)/i.test(draft);
    if (kept) {
      return pack(facts, { reply: null, crmStatus: "Demande de renseignement" }, status, text);
    }
    return pack(facts, commercialHandoff(facts, firstName), status, text);
  }
  if (hours) {
    facts.askedHours = true;
    if (!(keepModelReply && draft)) {
      const line = hoursFact(policy.hours);
      if (line) {
        return pack(facts, { reply: `Le centre est ouvert : ${line}.`, crmStatus: "Demande de renseignement" }, status, text);
      }
      return pack(facts, handoffFor(facts, policy, offer, firstName) || { reply: null }, status, text);
    }
  }
  if (contact) {
    facts.askedContact = true;
    if (!(keepModelReply && draft)) {
      if (policy.phone) {
        return pack(facts, { reply: `Vous pouvez joindre le centre au ${policy.phone}.`, crmStatus: "Demande de renseignement" }, status, text);
      }
      if (policy.email) {
        return pack(facts, { reply: `Vous pouvez écrire au centre à ${policy.email}.`, crmStatus: "Demande de renseignement" }, status, text);
      }
      return pack(facts, handoffFor(facts, policy, offer, firstName) || { reply: null }, status, text);
    }
  }
  if (practical) {
    facts.askedPractical = true;
    if (!(keepModelReply && draft)) {
      const info = practicalInfo(policy);
      if (info) {
        return pack(facts, { reply: info, crmStatus: "Demande de renseignement" }, status, text);
      }
      return pack(facts, handoffFor(facts, policy, offer, firstName) || { reply: null }, status, text);
    }
  }

  if (facts.travel === "asked" && refusesTravel(text)) {
    facts.travel = "no";
    if (!(keepModelReply && draft)) {
      return pack(facts, {
        reply: "Je note que le déplacement n'est pas possible pour le moment. Je reste disponible si cela change.",
        crmStatus: "Reviendra vers nous",
      }, status, text);
    }
  }

  const learnedFar = facts.travel === "asked"
    && facts.km != null
    && facts.km > CATCHMENT_RADIUS_KM
    && beforeKm !== facts.km
    && !asksTravel(previous);
  if (learnedFar && !(keepModelReply && draft)) {
    return pack(facts, { reply: travelQuestion(facts, policy) }, status, text);
  }

  if (callbackAccepted(text, previous)) {
    return pack(facts, { reply: null }, status, text);
  }

  if (!keepModelReply && zone && !facts.goal && !facts.promptedGoal && !asksQuestion(text)) {
    facts.promptedGoal = true;
    const named = askedZones(`${leadContext(input.history)} ${text}`);
    const zoneLabel = named.length ? named.join(" et ") : (facts.zone || zone);
    const offerLabel = String(offer || "").trim();
    const offerBit = offerLabel ? ` dans le cadre de votre demande ${offerLabel}` : "";
    return pack(facts, { reply: `Je note ${zoneLabel}${offerBit}. Quel est votre objectif ?` }, status, text);
  }
  if (!keepModelReply && goal && facts.travel !== "yes" && facts.travel !== "asked" && facts.km == null && !facts.promptedDistance) {
    facts.promptedDistance = true;
    return pack(facts, { reply: "Vous habitez à quelle distance du centre ?" }, status, text);
  }
  if (!keepModelReply && tried && beforeTried !== facts.tried) {
    return pack(facts, { reply: "Je note que plusieurs régimes n'ont pas donné de résultat." }, status, text);
  }

  const keepOpen = input.bookingOpen === true || input.commercialOpen === true;
  if (keepOpen && (isBareAck(text) || /^merci\b/.test(plain(text)))) {
    return pack(facts, { reply: null }, status, text);
  }
  if ((facts.closed || facts.travel === "no") && confirmsInterest(text)) {
    facts.closed = false;
    if (facts.travel === "no") {
      facts.travel = "asked";
    }
    return pack(facts, { reply: null, clearPause: true }, status, text);
  }

  if (!keepModelReply && isBareAck(text) && asksQuestion(previous) && !asksTravel(previous)) {
    if (!facts.zone && !facts.promptedZone) {
      facts.promptedZone = true;
      return pack(facts, { reply: "Quelle zone souhaitez-vous travailler en priorité ?" }, status, text);
    }
    if (!facts.goal && facts.zone && !facts.promptedGoal && !callbackAccepted(text, previous)) {
      facts.promptedGoal = true;
      return pack(facts, { reply: "Quel est votre objectif ?" }, status, text);
    }
    return pack(facts, { silence: true }, status, text);
  }

  let clearPause = false;
  if (facts.travel === "asked" && (confirmsTravel(text) || (asksTravel(previous) && agreesToTravel(text)))) {
    facts.travel = "yes";
    facts.closed = false;
    clearPause = true;
    if (!(keepModelReply && draft)) {
      return pack(facts, {
        reply: "Parfait. Vous pouvez venir jusqu'au centre.",
        clearPause: true,
      }, status, text);
    }
  }

  if (!keepModelReply && facts.closed && (isBareAck(text) || isDeferral(text))) {
    return pack(facts, { silence: true }, status, text);
  }
  if (!keepModelReply && (isDeferral(text) || (isBareAck(text) && !asksQuestion(previous)))) {
    facts.closed = true;
    return pack(facts, {
      reply: "Merci. Je reste disponible si vous avez une question.",
      crmStatus: "Reviendra vers nous",
    }, status, text);
  }

  const invented = inventedDraft(draft, policy, offer, text, input.history);
  if (invented === "remboursement" && coverageSentence(policy)) {
    return pack(facts, { reply: coverageSentence(policy) }, status, text);
  }
  if (invented === "tarif") {
    return pack(facts, commercialHandoff(facts, firstName), status, text);
  }
  if (invented === "adresse" && policy.address) {
    return pack(facts, { reply: `Nous sommes au ${policy.address}.` }, status, text);
  }
  if (invented) {
    const handed = handoffFor(facts, policy, offer, firstName) || commercialHandoff(facts, firstName);
    return pack(facts, handed, status, text);
  }
  if (/verifier|aupres de l'equipe|n'ai pas l'adresse|vais demander/.test(plain(draft))) {
    const sentence = coverageSentence(policy);
    if (/securite|rembours|prise en charge/.test(plain(draft)) && sentence) {
      return pack(facts, { reply: sentence }, status, text);
    }
    if (/adresse/.test(plain(draft)) && policy.address) {
      facts.askedAddress = true;
      return pack(facts, { reply: `Nous sommes au ${policy.address}.` }, status, text);
    }
    const context = leadContext(input.history);
    const lines = selectPriceLines({ policy, offer, text, context }).lines;
    if (/tarif|prix|combien/.test(plain(draft)) && lines.length) {
      const spoken = priceReply(lines);
      const guarded = commercialGuard({ reply: spoken, policy, offer, text, history: input.history, selectedLines: lines });
      return pack(facts, { reply: guarded.ok ? spoken : TEAM_QUESTION_REPLY }, status, text);
    }
    const handed = handoffFor(facts, policy, offer, firstName);
    if (handed) {
      return pack(facts, handed, status, text);
    }
  }
  if (blocksBooking(facts) && pushesBooking(draft)) {
    if (asksTravel(previous)) {
      return pack(facts, { reply: "Je note votre message." }, status, text);
    }
    return pack(facts, { reply: travelQuestion(facts, policy) }, status, text);
  }
  if (commercialProspectReply(draft) === TEAM_QUESTION_REPLY && draft && commercialProspectReply(draft) !== String(draft).trim()) {
    return pack(facts, commercialHandoff(facts, firstName), status, text);
  }
  return pack(facts, { reply: null, clearPause }, status, text);
}

function writeReply(messages, text) {
  const list = [...(messages || [])];
  const index = list.map((item) => item.author).lastIndexOf("seya");
  if (index >= 0) {
    list[index] = { ...list[index], text };
  } else {
    list.push({ author: "seya", text, at: new Date().toISOString() });
  }
  return list;
}

function dropDraft(messages, draft) {
  const list = [...(messages || [])];
  const index = list.map((item) => item.author).lastIndexOf("seya");
  if (index >= 0 && String(list[index].text || "").trim() === String(draft || "").trim()) {
    list.splice(index, 1);
  }
  return list;
}

function memoryFromFacts(facts) {
  return {
    zones: facts.zone ? String(facts.zone).split(",").map((item) => item.trim()).filter(Boolean) : [],
    motivations: facts.goal ? [facts.goal] : [],
    factsTold: [
      facts.city ? `Habite ${facts.city}` : "",
      facts.km != null ? `Distance déclarée ${facts.km} km` : "",
      facts.tried || "",
      facts.travel === "asked" ? "Déplacement à confirmer" : "",
      facts.travel === "yes" ? "Peut se déplacer" : "",
      facts.travel === "no" ? "Ne peut pas se déplacer pour le moment" : "",
      facts.priorLaser === "yes" ? "A déjà réalisé une épilation laser" : "",
      facts.priorLaser === "no" ? "N'a pas encore réalisé d'épilation laser" : "",
    ].filter(Boolean),
  };
}

function applySteeredTurn(conversation, draftedReply, steered) {
  conversation.prospectFacts = steered.facts;
  conversation.prospectSilence = Boolean(steered.silence);
  if (steered.crmStatus) {
    conversation.prospectCrm = steered.crmStatus;
  }
  if (steered.silence) {
    conversation.messages = dropDraft(conversation.messages, draftedReply);
  } else if (steered.reply) {
    conversation.messages = writeReply(conversation.messages, commercialProspectReply(steered.reply));
  }
  if (steered.clearPause) {
    conversation.leadPause = null;
  } else if (steered.pause) {
    const paused = withLeadPause(conversation, steered.pause);
    conversation.leadPause = paused.leadPause;
    conversation.welcomeSendAt = null;
    conversation.proposedSlots = [];
    conversation.bookingState = paused.bookingState;
  }
  if (steered.handoff) {
    const previous = conversation.teamNotes?.question;
    const sent = previous?.handoff === true && previous.status === "sent" && previous.at === steered.handoff.key;
    conversation.teamNotes = {
      ...(conversation.teamNotes || {}),
      question: {
        text: steered.handoff.summary,
        at: steered.handoff.key,
        status: sent ? "sent" : "pending",
        handoff: true,
      },
    };
  } else if (
    conversation.teamNotes?.question?.status === "pending" &&
    (steered.silence || (steered.reply && !String(steered.reply).includes(TEAM_QUESTION_MARK) && !String(steered.reply).includes("Je transmets votre question")))
  ) {
    const notes = { ...conversation.teamNotes };
    delete notes.question;
    conversation.teamNotes = notes;
  }
  if (conversation.v2Memory) {
    conversation.v2Memory = applyMemoryPatch(conversation.v2Memory, memoryFromFacts(steered.facts));
  }
  return steered.silence ? "" : commercialProspectReply(steered.reply || draftedReply);
}

function pendingQuestionToSend(existing, next) {
  const question = next?.teamNotes?.question;
  if (!question || question.status !== "pending") {
    return null;
  }
  const previous = existing?.teamNotes?.question;
  if (question.handoff === true) {
    if (previous?.handoff === true && previous.status === "sent" && previous.at === question.at) {
      return null;
    }
    return question;
  }
  if (question.at && question.at === previous?.at) {
    return null;
  }
  return question;
}

async function rememberSummary(supabase, centerId, leadId, summary) {
  const { data } = await supabase
    .from("leads")
    .select("id,latest_comment")
    .eq("id", leadId)
    .eq("center_id", centerId)
    .maybeSingle();
  const current = String(data?.latest_comment || "").trim();
  const text = String(summary || "").slice(0, 2000);
  if (!text || current === text || current.includes(text)) {
    return;
  }
  const next = !current
    ? text
    : current.startsWith("Résumé prospect")
      ? text
      : `${current}\n${text}`.slice(0, 2000);
  await supabase.from("leads").update({ latest_comment: next }).eq("id", leadId).eq("center_id", centerId);
}

async function syncHandoffRecord({ supabase, centerId, leadId, summary, facts }) {
  const next = emptyFacts(facts);
  if (!supabase?.from || !centerId || !leadId || !summary) {
    return next;
  }
  if (!next.handoffEventId) {
    const inserted = await supabase
      .from("lead_events")
      .insert({
        center_id: centerId,
        lead_id: leadId,
        event_type: "seya_handoff",
        from_value: "",
        to_value: "intervention",
        note: summary,
      })
      .select("id")
      .maybeSingle();
    if (!inserted?.error && inserted?.data?.id) {
      next.handoffEventId = inserted.data.id;
    }
  } else {
    await supabase
      .from("lead_events")
      .update({ note: summary })
      .eq("id", next.handoffEventId)
      .eq("center_id", centerId);
  }
  await rememberSummary(supabase, centerId, leadId, summary);
  return next;
}

async function applyProspectStatus({ supabase, centerId, leadId, status, now = new Date() }) {
  if (!supabase?.from || !centerId || !leadId || !status) {
    return null;
  }
  const { data: lead, error: readError } = await supabase
    .from("leads")
    .select("id,status,recall_date")
    .eq("id", leadId)
    .eq("center_id", centerId)
    .maybeSingle();
  if (readError || !canSeyaSetCrmStatus(lead, { status })) {
    return null;
  }
  const at = now.toISOString();
  const patch = {
    status,
    next_action: status,
    last_activity_at: at,
    updated_at: at,
  };
  const { error } = await supabase.from("leads").update(patch).eq("id", leadId).eq("center_id", centerId);
  if (error) {
    return null;
  }
  await supabase.from("lead_events").insert({
    center_id: centerId,
    lead_id: leadId,
    event_type: "status",
    from_value: lead.status || "",
    to_value: status,
    note: "Seya WhatsApp.",
  });
  return patch;
}

module.exports = {
  advanceProspectTurn,
  applyProspectStatus,
  applySteeredTurn,
  goalsFrom,
  pendingQuestionToSend,
  prospectSummary,
  statedNeeds,
  syncHandoffRecord,
};
