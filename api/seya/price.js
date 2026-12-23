const {
  activeCareFamily,
  briefsForFamily,
  inferCareFamily,
  lockedCenterFamily,
} = require("./care-family");
const { askZoneReply, hasZoneGrid, laserZonePriceReply } = require("./laser-zone-price");

const SESSION_POLICIES = ["fixed", "from", "range", "after_bilan", "callback"];

function emptyPricePolicy() {
  return {
    bilan: "",
    discovery: "",
    session: "",
    package: "",
    sessionPolicy: "after_bilan",
  };
}

function normalizePricePolicy(value, fallbackPrice = "", family = "") {
  const current = value && typeof value === "object" ? value : {};
  const legacy = String(fallbackPrice || current.price || "").trim();
  const policy = {
    bilan: String(current.bilan || "").trim(),
    discovery: String(current.discovery || "").trim(),
    session: String(current.session || "").trim(),
    package: String(current.package || "").trim(),
    sessionPolicy: SESSION_POLICIES.includes(current.sessionPolicy)
      ? current.sessionPolicy
      : inferSessionPolicy(current, legacy),
  };
  if (!policy.bilan && /bilan/.test(legacy) && /gratuit|offert/i.test(legacy)) {
    policy.bilan = "offert";
  }
  if (!policy.discovery && /decouverte|découverte/.test(legacy) && /gratuit|offert/i.test(legacy)) {
    policy.discovery = "offerte";
  }
  if (!policy.package && /500/.test(legacy) && family === "minceur") {
    policy.package = "à partir de 500€, payable jusqu’en 10 fois";
  }
  if (!policy.session && looksLikeSessionTariff(legacy)) {
    policy.session = legacy;
  }
  return policy;
}

function inferSessionPolicy(current, legacy) {
  const session = String(current?.session || "").trim();
  if (current?.sessionPolicy && SESSION_POLICIES.includes(current.sessionPolicy)) {
    return current.sessionPolicy;
  }
  if (/conseill|rappel/i.test(session || legacy)) return "callback";
  if (/entre |fourchette| et \d/i.test(session)) return "range";
  if (/à partir|a partir|dès /i.test(session)) return "from";
  if (/\d+\s*€/.test(session) && !/selon|depend|dépend|bilan/i.test(session)) {
    return "fixed";
  }
  return "after_bilan";
}

function looksLikeSessionTariff(value) {
  return (
    /\d+\s*€/.test(value) &&
    /seance|séance|seance suivante|à partir|fourchette/i.test(value) &&
    !/bilan et la séance découverte sont offerts/i.test(value)
  );
}

function classifyPriceQuestion(text) {
  const value = normalize(text);
  if (!value) {
    return "";
  }
  if (isPriceRepeatComplaint(text)) {
    return "repeat_complaint";
  }
  if (
    /combien de (temps|rdv|fois|jours)/.test(value) &&
    !/prix|tarif|coute|cout|gratuit|offert/.test(value)
  ) {
    return "";
  }
  // « Ok je vais faire la séance gratuit ensuite je verrai » = acceptation, pas une demande de tarif.
  if (
    /(seance|bilan) (gratuit|offert)/.test(value) &&
    !/prix|tarif|coute|cout|combien/.test(value) &&
    (/je (vais|veux) (faire|venir)/.test(value) || /^(ok|oui|okay|d'accord|dac)\b/.test(value))
  ) {
    return "";
  }
  // « samedi après-midi » n’est pas « après le bilan ».
  const clock = value.replace(/apres[- ]?midi/g, " ");
  // Un bilan déjà annoncé gratuit + un créneau n’est pas une demande de tarif.
  if (
    /disponibilit|\bdispo\b|rendez|creneau/.test(clock) &&
    /gratuit|offert|bilan|seance|decouverte/.test(value) &&
    !/prix|tarif|coute|cout|combien/.test(value)
  ) {
    return "";
  }
  // Un forfait sans mot de prix (« des paquets intéressants ») n’est pas une demande de tarif.
  if (
    /\b(paquets?|packs?|forfaits?|formules?)\b/.test(value) &&
    /prix|tarif|coute|cout|combien/.test(value)
  ) {
    return "package";
  }
  const asks =
    /prix|tarif|coute|cout|combien|gratuit|offert/.test(value);
  if (/forfait|cure|pack/.test(value) && asks) {
    return "package";
  }
  if (
    (/continuer|ensuite|suivant|poursuiv/.test(clock) ||
      /\bapres\b/.test(clock) ||
      /les seances|seances suivantes|autre seance/.test(value) ||
      /\d+\s*seances?/.test(value) ||
      /prix avant|tarif avant|avant toute/.test(value)) &&
    asks
  ) {
    return "next_session";
  }
  if (
    (/decouverte/.test(value) ||
      /(1[eè]?re|premiere|1ere|1iere) seance/.test(value) ||
      (/essai/.test(value) && /gratuit|offert/.test(value))) &&
    asks
  ) {
    return "discovery";
  }
  if (/bilan/.test(value) && asks) {
    return "bilan";
  }
  if (asksPrice(text)) {
    return "generic";
  }
  return "";
}

function isPriceRepeatComplaint(text) {
  const value = normalize(text);
  return /pourquoi.*(repet|meme chose)|tu (repetes|rabaches)|deja (dit|repondu)|tu dis (toujours )?la meme/.test(
    value,
  );
}

function asksPrice(text) {
  const raw = String(text || "");
  if (
    /combien de (temps|rdv|fois|jours)/i.test(raw) &&
    !/prix|tarif|co[uû]te|\bcout\b|gratuit|offert/i.test(raw)
  ) {
    return false;
  }
  return (
    /prix|tarif|co[uû]te|\bcout\b|donne le prix|c['’ ]?est combien|combien (coute|le bilan|les seances|pour|les|le|la|un|une)/i.test(
      raw,
    ) ||
    /(ça|ca|cela) (fait|fera|ferait|revient|reviendrait) combien|combien (ça|ca|cela) (fait|fera|ferait|revient)|\bcombien\s*\?*\s*$/i.test(
      raw,
    )
  );
}

function resolvePricePolicy(seya, conversation, extraText) {
  const family =
    activeCareFamily(conversation, extraText) ||
    lockedCenterFamily(seya, conversation);
  const briefs = briefsForFamily(seya, family);
  const need = normalize(conversation?.qualification?.need || "");
  const treatment = normalize(conversation?.treatment || "");
  const needFamily = inferCareFamily(need);
  const byNeed =
    need && (!family || !needFamily || needFamily === family)
      ? briefs.find((item) => {
          const name = normalize(item?.name);
          return name && (name === need || name.includes(need) || need.includes(name));
        })
      : null;
  const byFamily = family
    ? briefs.find((item) => inferCareFamily(item?.name) === family)
    : null;
  const needle = normalize(
    `${conversation?.qualification?.need || ""} ${conversation?.bookingState?.serviceIntent || ""}`,
  );
  const brief =
    byNeed ||
    byFamily ||
    briefs.find((item) => needle && normalize(item?.name).includes(needle)) ||
    briefs.find((item) => needle && needle.includes(normalize(item?.name))) ||
    (family === "minceur" ||
    (!family && /minceur|cryo|ventre|poids/.test(treatment))
      ? briefs.find((item) => /minceur|cryo/i.test(item?.name || ""))
      : null);
  const policy = overlayOfferPricing(
    normalizePricePolicy(brief?.pricing, brief?.price, family),
    seya,
    conversation,
  );
  if (shouldIgnoreLeakedOfferedDefault(seya, conversation, policy)) {
    return overlayOfferPricing(emptyPricePolicy(), seya, conversation);
  }
  const zoneGrid = [brief?.pricing?.package, brief?.pricing?.session, brief?.price, brief?.brief]
    .map((value) => String(value || "").trim())
    .filter(Boolean)
    .join(" ");
  return withoutPastedGrid(policy, zoneGrid);
}

// Une grille ou une consigne collée dans un champ prix ne doit jamais être lue telle quelle au prospect.
function withoutPastedGrid(policy, zoneGrid) {
  const pasted = (value) => looksLikeInternalBrief(value) || hasZoneGrid(value);
  const next = { ...policy, zoneGrid };
  if (pasted(next.session)) {
    next.session = "";
    next.sessionPolicy = "after_bilan";
  }
  if (pasted(next.package)) {
    next.package = "";
  }
  return next;
}

function matchOfferMap(seya, conversation) {
  const maps = Array.isArray(seya?.offerMaps) ? seya.offerMaps : [];
  const family = activeCareFamily(conversation);
  const needHay = normalize(`${conversation?.qualification?.need || ""} ${family}`);
  const campaignHay = normalize(
    `${conversation?.campaign || ""} ${conversation?.treatment || ""} ${conversation?.offerLabel || ""}`,
  );
  const campaignFamily = inferCareFamily(campaignHay);

  let best = null;
  let bestScore = 0;
  for (const item of maps) {
    const match = normalize(item?.match);
    if (match.length < 2) {
      continue;
    }
    const itemFamily = inferCareFamily(`${item?.match || ""} ${item?.label || ""}`);
    if (family && itemFamily && itemFamily !== family) {
      continue;
    }
    const campaignHit = Boolean(campaignHay && campaignHay.includes(match));
    const needHit = Boolean(
      needHay && (needHay.includes(match) || match.includes(needHay)),
    );
    let score = 0;
    if (needHit && family && itemFamily === family) {
      score = 40 + match.length;
    } else if (campaignHit) {
      score = 30 + match.length;
    } else if (family && itemFamily === family) {
      score = 10 + match.length;
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  if (
    family &&
    campaignFamily &&
    family !== campaignFamily &&
    inferCareFamily(`${best?.match || ""} ${best?.label || ""}`) !== family
  ) {
    return null;
  }
  return best;
}

function priceFromOfferText(text) {
  const raw = String(text || "").trim();
  if (!raw) {
    return null;
  }
  const euro = raw.match(/(\d+)\s*€/);
  if (euro) {
    return { amount: `${euro[1]}€`, free: false };
  }
  if (/offert|offerte|gratuit/i.test(raw)) {
    return { amount: "", free: true };
  }
  return null;
}

function overlayOfferPricing(policy, seya, conversation) {
  const family = activeCareFamily(conversation);
  const matched = matchOfferMap(seya, conversation);
  const offerLabelFamily = inferCareFamily(conversation?.offerLabel);
  const offer =
    priceFromOfferText(matched?.label) ||
    (family && offerLabelFamily && offerLabelFamily !== family
      ? null
      : priceFromOfferText(conversation?.offerLabel)) ||
    priceFromOfferText(conversation?.campaign);
  if (!offer) {
    return policy;
  }
  if (family === "epilation" && /minceur|corporelle|cryo/.test(normalize(`${matched?.label || ""} ${conversation?.offerLabel || ""}`))) {
    return policy;
  }
  if (offer.free) {
    return {
      ...policy,
      bilan: policy.bilan || "offert",
      discovery: policy.discovery || "offerte",
    };
  }
  return {
    ...policy,
    bilan: offer.amount,
    discovery: offer.amount,
  };
}

function hasPaidOfferMaps(seya) {
  return (Array.isArray(seya?.offerMaps) ? seya.offerMaps : []).some(
    (item) => /\d+\s*€/.test(String(item?.label || "")) && !/offert|gratuit/i.test(String(item?.label || "")),
  );
}

function isDefaultOfferedPolicy(policy) {
  return (
    isFree(policy.bilan) &&
    (isFree(policy.discovery) || !policy.discovery) &&
    /500/.test(policy.package || "")
  );
}

function shouldIgnoreLeakedOfferedDefault(seya, conversation, policy) {
  if (!hasPaidOfferMaps(seya) || matchOfferMap(seya, conversation)) {
    return false;
  }
  return isFree(policy.bilan) || isDefaultOfferedPolicy(policy);
}

function unknownPriceReply() {
  return "Je n’ai pas ce tarif en fiche pour ce centre. Je peux demander à l’équipe.";
}

function priceReplyForIntent(intent, policy, options = {}) {
  const target = intent === "repeat_complaint" ? options.previousIntent || "next_session" : intent;
  if (target === "next_session") {
    return nextSessionReply(policy, options);
  }
  if (target === "package") {
    return packageReply(policy, options);
  }
  if (target === "discovery") {
    return discoveryReply(policy);
  }
  if (target === "bilan") {
    return bilanReply(policy, options);
  }
  return genericPriceReply(policy, options);
}

function analysisPhrase(family) {
  if (family === "visage") {
    return "un diagnostic de la peau";
  }
  if (family === "minceur") {
    return "une analyse corporelle";
  }
  return "un bilan pilaire";
}

function bilanReply(policy, options = {}) {
  if (!policy.bilan) {
    return unknownPriceReply();
  }
  if (isFree(policy.bilan)) {
    return `Le bilan est offert. On y fait ${analysisPhrase(options.family)} pour établir le protocole.`;
  }
  return `Le bilan est à ${policy.bilan}.`;
}

function discoveryReply(policy) {
  if (!policy.discovery) {
    return unknownPriceReply();
  }
  if (isFree(policy.discovery)) {
    return "La séance découverte est offerte.";
  }
  return `La séance découverte est à ${policy.discovery}.`;
}

function alreadyGaveSessionPrice(conversation) {
  return /prix fiable|fourchette|seances suivantes|apres la decouverte|tarif des seances/.test(
    normalize(lastSeyaText(conversation)),
  );
}

function alreadyGaveBilanPrice(conversation) {
  return /bilan pilaire|bilan et la seance decouverte sont offerts|analyse corporelle|devis personnalise/.test(
    normalize(lastSeyaText(conversation)),
  );
}

function nextSessionReply(policy, options = {}) {
  const analysis = analysisPhrase(options.family);
  if (options.alreadyAnsweredSessions) {
    return "Je comprends, vous voulez le tarif avant de venir. Je n’ai pas de montant à vous donner ici : je peux demander au centre une fourchette pour ces séances, ou qu’une conseillère vous rappelle. Qu’est-ce que vous préférez ?";
  }
  if (policy.session && ["fixed", "from", "range"].includes(policy.sessionPolicy)) {
    return `${announceSession(policy)} Le protocole exact se précise après ${analysis}.`;
  }
  if (policy.sessionPolicy === "callback") {
    return `Je comprends, vous souhaitez connaître le prix des séances si vous poursuivez après ${analysis}. Je n’ai pas de tarif à annoncer ici : une conseillère du centre peut vous donner une fourchette. Je peux lui demander de vous rappeler.`;
  }
  if (policy.package) {
    return [
      "Je n’ai pas de tarif fixe à la séance.",
      packageSentence(policy.package),
      `Le détail dépend du protocole proposé après ${analysis}.`,
    ]
      .filter(Boolean)
      .join(" ");
  }
  return `Vous parlez du tarif des séances après ${analysis}, c’est bien ça. Il dépend du protocole conseillé après ${analysis}. Je n’ai pas de prix fiable à vous donner avant ce bilan, mais je peux demander au centre s’il peut vous communiquer une fourchette.`;
}

function packageReply(policy, options = {}) {
  const after = analysisPhrase(options.family);
  if (policy.package) {
    return [packageSentence(policy.package), `Le devis précis se fait après ${after}.`]
      .filter(Boolean)
      .join(" ");
  }
  if (options.family === "epilation") {
    return "Je n’ai pas le tarif du forfait en fiche pour cette zone. Il se précise après le bilan pilaire. Je peux demander au centre une fourchette.";
  }
  return "Je n’ai pas de tarif de cure renseigné. Je peux demander au centre de vous donner une fourchette.";
}

function genericPriceReply(policy, options = {}) {
  const family = options.family || "";
  if (options.alreadyAnsweredBilan && (family === "epilation" || !family)) {
    return nextSessionReply(policy, options);
  }
  const parts = [];
  if (family === "epilation") {
    if (isFree(policy.bilan) || isFree(policy.discovery)) {
      const freeBits = [];
      if (policy.bilan) {
        freeBits.push(
          /sans engagement/i.test(policy.bilan)
            ? `Le bilan pilaire est ${policy.bilan}.`
            : "Le bilan pilaire est offert, c’est gratuit.",
        );
      }
      if (policy.discovery && !isNearDuplicate(policy.discovery, policy.bilan)) {
        freeBits.push(
          /test laser|sans engagement/i.test(policy.discovery)
            ? `La séance découverte : ${policy.discovery}.`
            : "La séance découverte est offerte.",
        );
      }
      parts.push(freeBits.join(" ") || "Le bilan pilaire est offert, c’est gratuit.");
    } else if (policy.bilan) {
      parts.push(`Le bilan pilaire : ${policy.bilan}.`);
    } else if (!policy.session && !policy.package) {
      return "Pour l’épilation laser, le tarif de la zone se précise après le bilan pilaire. Je n’ai pas ce montant en fiche, je peux demander au centre.";
    }
    if (policy.session && ["fixed", "from", "range"].includes(policy.sessionPolicy)) {
      parts.push(announceSession(policy));
    } else if (policy.package) {
      parts.push(
        ["Je n’ai pas de tarif fixe à la séance.", packageSentence(policy.package)]
          .filter(Boolean)
          .join(" "),
      );
    } else {
      parts.push(
        "On y analyse la pilosité et on vous établit un devis personnalisé pour la zone.",
      );
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  }
  if (family && family !== "minceur" && family !== "visage") {
    return unknownPriceReply();
  }
  if (isFree(policy.bilan) || isFree(policy.discovery)) {
    parts.push(
      family === "visage"
        ? "Le diagnostic visage est offert, c’est gratuit."
        : "Le bilan et la séance découverte sont offerts, c’est gratuit.",
    );
  } else if (policy.bilan || policy.discovery) {
    if (family === "visage" && policy.bilan) {
      parts.push(`Le diagnostic et le soin du visage commencent à ${policy.bilan}.`);
    } else {
      if (policy.bilan) parts.push(`Le bilan : ${policy.bilan}.`);
      if (policy.discovery) parts.push(`La séance découverte : ${policy.discovery}.`);
    }
  } else if (!policy.session && !policy.package) {
    return unknownPriceReply();
  }
  if (policy.session && ["fixed", "from", "range"].includes(policy.sessionPolicy)) {
    parts.push(announceSession(policy));
  } else if (family === "visage") {
    parts.push(
      policy.package
        ? ["Le tarif du soin dépend du protocole proposé lors du diagnostic.", packageSentence(policy.package)]
            .filter(Boolean)
            .join(" ")
        : "Le tarif du soin dépend du protocole adapté à votre peau, il vous est précisé lors du diagnostic.",
    );
  } else {
    parts.push(
      "Le bilan permet de réaliser une analyse corporelle et de vous établir un devis personnalisé en fonction de vos objectifs.",
    );
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function announceSession(policy) {
  const value = policy.session;
  if (policy.sessionPolicy === "from" || /à partir|a partir/i.test(value)) {
    return `Les séances suivantes sont ${/à partir|a partir/i.test(value) ? value : `à partir de ${value}`}.`;
  }
  if (policy.sessionPolicy === "range") {
    return `Les séances suivantes sont ${value}.`;
  }
  return `Les séances suivantes sont à ${value}.`;
}

function looksLikeInternalBrief(value) {
  const text = String(value || "").trim();
  if (!text) {
    return false;
  }
  const normalized = normalize(text);
  if (
    /mission est|qualifier le prospect|regles de reponse|ne pas inventer|ne pas envoyer|ne filtre pas|transmets-la|consignes internes/.test(
      normalized,
    )
  ) {
    return true;
  }
  return text.length > 700 && /prospect|ne pas |phototype/.test(normalized);
}

function isProsePackage(text) {
  const body = String(text || "").trim();
  if (!body) {
    return false;
  }
  if (/le client|la cliente|possibilite de paiement|offre exceptionnelle|devis personnalise etabli/i.test(normalize(body))) {
    return true;
  }
  const sentences = body.split(/[.!?]/).filter((part) => part.trim().length > 15);
  return sentences.length >= 3 || body.length > 220;
}

function spokenDiscount(text) {
  const match = String(text || "").match(/jusqu['’]?\s*à\s*-?\s*(\d+)\s*%/i);
  if (!match) {
    return "";
  }
  return `En ce moment, la remise peut aller jusqu’à ${match[1]} % selon les zones.`;
}

function packageSentence(value) {
  const text = String(value || "").trim();
  if (!text || looksLikeInternalBrief(text)) {
    return "";
  }
  if (isProsePackage(text)) {
    return spokenDiscount(text);
  }
  if (
    /^(nos cures|les cures|cures|programme|s[ée]ances?|forfait|grille|zones?|aisselles?)\b/i.test(
      text,
    )
  ) {
    return text.endsWith(".") ? text : `${text}.`;
  }
  if (text.length > 90) {
    return spokenDiscount(text);
  }
  if (!/\d+\s*€/.test(text) && !/à partir|a partir|devis|sur demande/i.test(text)) {
    return "";
  }
  return `Nos cures commencent ${/à partir|a partir/i.test(text) ? text : `à partir de ${text}`}.`.replace(
    /à partir de à partir/i,
    "à partir",
  );
}

function isFree(value) {
  return /offert|gratuit|^0\s*€?$/i.test(String(value || "").trim());
}

function lastSeyaText(conversation) {
  return (
    [...(conversation?.messages || [])]
      .reverse()
      .find((item) => item.author === "seya")?.text || ""
  );
}

function normalizeForCompare(value) {
  return normalize(value)
    .replace(/[«»"'’.,;:!?()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isNearDuplicate(draft, previous) {
  const a = normalizeForCompare(draft);
  const b = normalizeForCompare(previous);
  if (!a || !b) {
    return false;
  }
  if (a === b) {
    return true;
  }
  if (a.includes(b) || b.includes(a)) {
    return a.length > 40 && b.length > 40;
  }
  const wordsA = new Set(a.split(" ").filter((word) => word.length > 3));
  const wordsB = b.split(" ").filter((word) => word.length > 3);
  if (wordsB.length < 6) {
    return false;
  }
  const overlap = wordsB.filter((word) => wordsA.has(word)).length;
  return overlap / wordsB.length >= 0.78;
}

function draftMissesCurrentQuestion(draft, text, conversation) {
  const intent = classifyPriceQuestion(text) || "";
  const previous = lastSeyaText(conversation);
  if (
    intent === "discovery" &&
    /decouverte|premiere seance|1[eè]?re seance/.test(normalize(draft)) &&
    /offert|gratuit/.test(normalize(draft))
  ) {
    return false;
  }
  if (/€/.test(draft) && /forfait|8 seances|zone/.test(normalize(draft))) {
    return false;
  }
  if (isNearDuplicate(draft, previous)) {
    return true;
  }
  if (intent === "repeat_complaint" && !/vous avez raison|j['’]ai (répondu|repondu|répété|repete)/.test(normalize(draft))) {
    return true;
  }
  if (intent === "next_session" || intent === "repeat_complaint") {
    const repeatsBilan =
      /bilan et la seance decouverte sont offerts|bilan et la séance découverte sont offerts/.test(
        normalize(draft),
      );
    const answersSessions =
      /seances suivantes|apres la decouverte|bilan pilaire|tarif fixe|prix fiable|fourchette|a partir|à partir|rappeler/.test(
        normalize(draft),
      );
    if (repeatsBilan && !answersSessions) {
      return true;
    }
    if (!answersSessions && !/protocole/.test(normalize(draft))) {
      return true;
    }
  }
  if (intent === "package" && !/cure|forfait|500|fourchette/.test(normalize(draft))) {
    return true;
  }
  const family = activeCareFamily(conversation, text);
  if (
    family === "epilation" &&
    /analyse corporelle|seance decouverte sont offerts/.test(normalize(draft))
  ) {
    return true;
  }
  return false;
}

function apologyForRepeat(previousIntent) {
  if (previousIntent === "next_session" || !previousIntent) {
    return "Vous avez raison, j’ai répondu à côté. Vous demandiez le prix des séances suivantes, pas celui du bilan. Je vais vérifier si le centre peut vous donner une fourchette avant que vous preniez rendez-vous.";
  }
  if (previousIntent === "package") {
    return "Vous avez raison, je n’avais pas répondu sur le prix de la cure.";
  }
  return "Vous avez raison, j’ai répété une ancienne réponse au lieu de traiter votre question.";
}

function recentLeadPriceIntents(conversation, text) {
  const leads = [
    text,
    ...[...(conversation?.messages || [])]
      .reverse()
      .filter((item) => item.author === "lead")
      .map((item) => item.text)
      .slice(0, 3),
  ];
  const intents = [];
  for (const message of leads) {
    const intent = classifyPriceQuestion(message);
    if (intent && intent !== "repeat_complaint" && !intents.includes(intent)) {
      intents.push(intent);
    }
  }
  return intents;
}

function buildPriceReply(text, seya, conversation) {
  const intent = classifyPriceQuestion(text);
  const previousIntent =
    conversation?.bookingState?.unansweredPriceIntent ||
    conversation?.bookingState?.lastPriceIntent ||
    "next_session";
  const policy = resolvePricePolicy(seya, conversation, text);
  const family =
    activeCareFamily(conversation, text) ||
    lockedCenterFamily(seya, conversation);
  const options = {
    previousIntent,
    family,
    alreadyAnsweredSessions: alreadyGaveSessionPrice(conversation),
    alreadyAnsweredBilan: alreadyGaveBilanPrice(conversation),
  };
  if (
    (family === "epilation" || !family) &&
    hasZoneGrid(policy.zoneGrid) &&
    !["bilan", "discovery", "repeat_complaint"].includes(intent) &&
    (intent || asksPrice(text))
  ) {
    const qualification = conversation?.qualification || {};
    const zoneHay = [
      text,
      qualification.zone,
      qualification.detail,
      ...[...(conversation?.messages || [])]
        .filter((item) => item.author === "lead")
        .map((item) => item.text)
        .slice(-6),
    ]
      .filter(Boolean)
      .join(" ");
    return (
      laserZonePriceReply(policy.zoneGrid, zoneHay) ||
      laserZonePriceReply(policy.zoneGrid, `${qualification.zone || ""} ${qualification.detail || ""}`) ||
      askZoneReply(policy.zoneGrid, isFree(policy.bilan) || isFree(policy.discovery))
    );
  }
  if (intent === "repeat_complaint") {
    if (previousIntent === "next_session" || !previousIntent) {
      return apologyForRepeat(previousIntent);
    }
    return `${apologyForRepeat(previousIntent)} ${priceReplyForIntent(previousIntent, policy, options)}`;
  }
  const bundled = recentLeadPriceIntents(conversation, text);
  if (bundled.length > 1) {
    const parts = bundled
      .map((item) => priceReplyForIntent(item, policy, options))
      .filter(Boolean);
    const unique = [];
    for (const part of parts) {
      if (!unique.some((item) => isNearDuplicate(item, part))) {
        unique.push(part);
      }
    }
    if (unique.length) {
      return unique.join(" ");
    }
  }
  if (!intent) {
    return "";
  }
  return priceReplyForIntent(intent, policy, options);
}

function enforcePriceReply(draft, text, seya, conversation) {
  const intent = classifyPriceQuestion(text);
  if (!intent && !isPriceRepeatComplaint(text)) {
    return { text: draft, replaced: false };
  }
  if (!draftMissesCurrentQuestion(draft, text, conversation)) {
    return { text: draft, replaced: false };
  }
  const rebuilt = buildPriceReply(text, seya, conversation);
  return { text: rebuilt || draft, replaced: Boolean(rebuilt) };
}

function normalize(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "'");
}

module.exports = {
  SESSION_POLICIES,
  asksPrice,
  buildPriceReply,
  classifyPriceQuestion,
  draftMissesCurrentQuestion,
  emptyPricePolicy,
  enforcePriceReply,
  genericPriceReply,
  isNearDuplicate,
  isPriceRepeatComplaint,
  normalizePricePolicy,
  priceReplyForIntent,
  overlayOfferPricing,
  resolvePricePolicy,
  unknownPriceReply,
};
