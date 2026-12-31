function normalizeCare(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

const FAMILY_TOKEN =
  "epilation|epiler|epil|laser|definitive|depil|aisselle|maillot|bikini|pilosit|visage|hydrafacial|acne|glow|fermete|rides?|taches?|cernes?|pores?|relachement|ovale|hifu|anti[- ]?age|minceur|mincir|maigrir|cryo|ventre|poids|graisse|cellulite";

function familyFromToken(value) {
  const needle = normalizeCare(value);
  if (
    /epilation|\bepiler\b|\bepil\b|laser|definitive|depil|aisselle|maillot|bikini|pilosit/.test(
      needle,
    )
  ) {
    return "epilation";
  }
  if (
    /visage|hydrafacial|peau|acne|glow|fermete|rides?|taches?|cernes?|pores?|relachement|ovale|hifu|anti[- ]?age/.test(
      needle,
    )
  ) {
    return "visage";
  }
  if (/minceur|mincir|maigrir|cryo|ventre|poids|graisse|cellulite/.test(needle)) {
    return "minceur";
  }
  return "";
}

function inferCareFamily(text) {
  const needle = normalizeCare(text);
  if (!needle) {
    return "";
  }

  const wanted = needle.match(
    /(?:(?:^| )(?:plutot|cest pour|je (?:veux|voudrais|cherche)|faire)|(?:^| )non pour)(?:\s+\w+){0,4}?\s+(?:pour |du |de la |des |le |la |un |une )?(?:le |la |l[' ]|les )?(visage|hydrafacial|minceur|cryo|laser|epilation|epiler|aisselle|maillot|peau)/,
  );
  if (wanted) {
    return familyFromToken(wanted[1]) || familyFromToken(needle);
  }

  const mention = new RegExp(
    `(?:(pas|plus|sans)\\s+(?:du |de la |des |le |la |d[' ]?)?)?(${FAMILY_TOKEN})`,
    "g",
  );
  const kept = [];
  let hit = mention.exec(needle);
  while (hit) {
    const family = familyFromToken(hit[2]);
    if (family && !hit[1]) {
      kept.push(family);
    }
    hit = mention.exec(needle);
  }
  if (kept.length) {
    return kept[kept.length - 1];
  }

  if (/bilan|decouverte/.test(needle)) {
    if (/laser|epil|pilaire|depil/.test(needle)) {
      return "epilation";
    }
    if (/visage|peau|hydra|lift ?4|ultra[- ]personnal/.test(needle)) {
      return "visage";
    }
    return "minceur";
  }
  if (/peau/.test(needle)) {
    return "visage";
  }
  return "";
}

const ZONE_WORD =
  /^(?:aisselle|maillot|bikini|ventre|jambe|bras|cuisse|hanche|fesse|dos|menton|levre|sourcil)$/;

/** Soin demandé clairement. Une zone seule (jambes, aisselles, ventre) ne change pas le soin réglé. */
function requestedCareFamily(text) {
  const needle = normalizeCare(text);
  if (!needle) {
    return "";
  }
  const wanted = needle.match(
    /(?:(?:^| )(?:plutot|cest pour|je (?:veux|voudrais|cherche)|faire)|(?:^| )non pour)(?:\s+\w+){0,4}?\s+(?:pour |du |de la |des |le |la |un |une )?(?:le |la |l[' ]|les )?(visage|hydrafacial|minceur|cryo|laser|epilation|epiler|aisselle|maillot|peau)/,
  );
  if (wanted && !ZONE_WORD.test(wanted[1])) {
    return familyFromToken(wanted[1]) || "";
  }
  const mention = new RegExp(
    `(?:(pas|plus|sans)\\s+(?:du |de la |des |le |la |d[' ]?)?)?(${FAMILY_TOKEN})`,
    "g",
  );
  const kept = [];
  let hit = mention.exec(needle);
  while (hit) {
    if (!hit[1] && !ZONE_WORD.test(hit[2])) {
      const family = familyFromToken(hit[2]);
      if (family) {
        kept.push(family);
      }
    }
    hit = mention.exec(needle);
  }
  return kept.length ? kept[kept.length - 1] : "";
}

function axisFamilyFromPill(value) {
  const needle = normalizeCare(value).replace(/\s+/g, " ").trim();
  if (!needle || /a preciser|non precise|inconnu/.test(needle)) {
    return "";
  }
  if (/^(epilation definitive|epilation laser)$/.test(needle)) {
    return "epilation";
  }
  if (/^(soin visage|hydrafacial)$/.test(needle)) {
    return "visage";
  }
  if (/^(soin minceur|cryolipolyse)$/.test(needle)) {
    return "minceur";
  }
  if (/^(laser|epilation|laser definitif)$/.test(needle)) {
    return "epilation";
  }
  if (needle === "visage") {
    return "visage";
  }
  if (/^(minceur|cryo)$/.test(needle)) {
    return "minceur";
  }
  return "";
}

function dominantAxisFamily(...parts) {
  const values = parts.map((part) => String(part || "").trim()).filter(Boolean);
  for (const value of values) {
    const needle = normalizeCare(value);
    if (
      /^(epilation definitive|epilation laser|soin visage|soin minceur|hydrafacial|cryolipolyse)$/.test(
        needle,
      )
    ) {
      return axisFamilyFromPill(value);
    }
  }
  for (const value of values) {
    const family = axisFamilyFromPill(value);
    if (family) {
      return family;
    }
  }
  return "";
}

// La pastille du lead (Épilation définitive, Soin visage, Soin minceur) fixe l'axe.
// Le libellé d'offre, même collé ou vide, ne le remplace pas.
function storedAxisFamily(conversation) {
  const pill =
    axisFamilyFromPill(conversation?.treatment) ||
    axisFamilyFromPill(conversation?.qualification?.need);
  if (pill) {
    return pill;
  }
  return inferCareFamily(
    `${conversation?.qualification?.need || ""} ${conversation?.treatment || ""} ${conversation?.campaign || ""} ${conversation?.offerLabel || ""}`,
  );
}

function understandThread(conversation, extraText) {
  const lines = (Array.isArray(conversation?.messages) ? conversation.messages : [])
    .map((item) => ({
      author: item.author,
      text: String(item.text || "").replace(/\s+/g, " ").trim(),
    }))
    .filter((item) => item.text);
  const latest = String(extraText || "").replace(/\s+/g, " ").trim();
  if (latest) {
    const lastLead = [...lines].reverse().find((item) => item.author !== "seya");
    if (!(lastLead?.author === "lead" && lastLead.text === latest)) {
      lines.push({ author: "lead", text: latest });
    }
  }

  const leadTexts = lines
    .filter((item) => item.author === "lead")
    .map((item) => item.text);
  let family = "";
  let need = "";
  const newestFirst = [...leadTexts].reverse();
  const asksWithoutSwitching = (text) => {
    const raw = String(text || "").trim();
    const value = normalizeCare(raw);
    if (/(plutot|cest pour|je veux|je voudrais|je cherche|pour moi|interesse|finalement|non pour)/.test(value)) {
      return false;
    }
    return (
      /\?\s*$/.test(raw) ||
      /\b(vous faites|vous faisiez|vous proposez|faites[- ]vous|proposez[- ]vous)\b/.test(value)
    );
  };
  const sideQuestion = (text) => asksWithoutSwitching(text);
  const spokenFamily =
    newestFirst.map((text, index) => (sideQuestion(text, index) ? "" : inferCareFamily(text))).find(Boolean) ||
    newestFirst.map((text) => inferCareFamily(text)).find(Boolean) ||
    "";
  const storedFamily = storedAxisFamily(conversation);
  // Le soin vient des réglages du lead. Une zone ne le remplace pas.
  const requestedFamily = newestFirst
    .map((text, index) => (sideQuestion(text, index) ? "" : requestedCareFamily(text)))
    .find(Boolean);
  if (storedFamily) {
    family = requestedFamily && requestedFamily !== storedFamily ? requestedFamily : storedFamily;
    need = careLabelForFamily(family);
  } else if (spokenFamily) {
    family = spokenFamily;
    need = careLabelForFamily(spokenFamily);
  }

  const lastLead = leadTexts[leadTexts.length - 1] || latest;
  const asked = [];
  const needle = normalizeCare(lastLead);
  const openAsked = [];
  const askedPrice = leadTexts.some((text) => {
    const value = normalizeCare(text);
    return (
      /prix|tarif|coute|cout|combien/.test(value) &&
      !/combien de (temps|seance)/.test(value)
    );
  });
  if (askedPrice) {
    openAsked.push("prix");
  }
  if (/prix|tarif|coute|cout|combien|gratuit|offert/.test(needle) && !/combien de (temps|seance)/.test(needle)) {
    asked.push("prix");
  }
  if (/dure|combien de temps|minutes/.test(needle)) {
    asked.push("duree");
  }
  if (/technique|cest quoi comme|c est quoi le soin/.test(needle)) {
    asked.push("technique");
  }

  const staffTexts = lines
    .filter((item) => item.author === "centre")
    .map((item) => item.text);

  const summary = [
    family ? `Soin actuel, d’après tout le fil : ${need || family}.` : "Soin actuel encore flou.",
    asked.length ? `Elle demande maintenant : ${asked.join(", ")}.` : "",
    openAsked.includes("prix")
      ? "Le prospect a demandé un tarif dans le fil : tu y réponds, tu ne clôtures pas."
      : "",
    staffTexts.length
      ? `Messages de l’équipe (prioritaires sur l’agenda automatique) : ${staffTexts
          .slice(-6)
          .map((text) => text.slice(0, 160))
          .join(" · ")}`
      : "",
    leadTexts.length
      ? `Fil prospect : ${leadTexts
          .slice(-12)
          .map((text, index) => `${index + 1}) ${text.slice(0, 140)}`)
          .join(" · ")}`
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  return { family, need, asked, openAsked, summary };
}

function resolveActiveFamily(seya, conversation, extraText) {
  const fromThread = understandThread(conversation, extraText).family;
  if (fromThread) {
    return fromThread;
  }
  const offered = offeredFamilies(seya);
  if (offered.length === 1) {
    return offered[0];
  }
  return (
    lockedCenterFamily(seya, conversation) ||
    storedAxisFamily(conversation) ||
    inferCareFamily(extraText || "")
  );
}

function activeCareFamily(conversation, extraText) {
  return resolveActiveFamily(conversation?._seya, conversation, extraText);
}

function humanizeOfferTitle(value) {
  let text = String(value || "")
    .replace(/\+/g, " et ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) {
    return "";
  }
  const needle = normalizeCare(text);
  if (/^(le )?minceur$/.test(needle)) {
    return "un soin minceur";
  }
  if (/^(notre |le )?soin visage$/.test(needle) || /ultra[- ]personnal|lift ?4/.test(needle)) {
    return "un soin visage";
  }
  if (/^l['’]?epilation( definitive)?$/.test(needle)) {
    return "une épilation définitive";
  }
  text = text.charAt(0).toLowerCase() + text.slice(1);
  text = text
    .replace(/^bilan\b/i, "un bilan")
    .replace(/\bet seance\b/gi, "et une séance")
    .replace(/\bet séance\b/gi, "et une séance");
  if (/^offre\b/i.test(text)) {
    return `notre ${text}`;
  }
  if (!/^(un|une|le|la|les|l['’]|votre|notre)\b/i.test(text)) {
    if (/minceur|cryo/.test(needle)) {
      return /bilan|soin/.test(needle) ? `un ${text}` : "un soin minceur";
    }
    if (/visage|hydra/.test(needle)) {
      return "un soin visage";
    }
    if (/epilation|laser/.test(needle)) {
      return "une épilation définitive";
    }
  }
  return text;
}

function phraseFromCareTitle(value) {
  let text = String(value || "")
    .replace(/\s+[-–—]\s+.+$/u, "")
    .replace(/\s*\([^)]*sans chirurgie[^)]*\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) {
    return "";
  }
  text = text.charAt(0).toLowerCase() + text.slice(1);
  if (/^(un|une|le|la|les|des|l['’]|votre|notre)\b/i.test(text)) {
    return text;
  }
  if (/^soins\b/i.test(text) || /^séances\b/i.test(text) || /^seances\b/i.test(text)) {
    return `des ${text}`;
  }
  if (/^épilation\b/i.test(text) || /^epilation\b/i.test(text) || /^séance\b/i.test(text) || /^seance\b/i.test(text)) {
    return `une ${text}`;
  }
  if (/^offre\b/i.test(text)) {
    return `notre ${text}`;
  }
  return `un ${text}`;
}

function naturalOfferPhrase(family, rawOffer) {
  const humanized = humanizeOfferTitle(rawOffer);
  if (humanized) {
    return humanized;
  }
  if (family === "minceur") {
    return "un soin minceur";
  }
  if (family === "visage") {
    return "un soin visage";
  }
  if (family === "epilation") {
    return "une épilation définitive";
  }
  return "";
}

function careLabelForFamily(family) {
  if (family === "minceur") {
    return "Soin minceur";
  }
  if (family === "visage") {
    return "Soin visage";
  }
  if (family === "epilation") {
    return "Épilation définitive";
  }
  return "";
}

function welcomeTemplateNames(family) {
  if (family === "minceur") {
    return ["seya_accueil_minceur", "seya_acceuil_minceur"];
  }
  if (family === "epilation") {
    return [
      "seya_accueil_laser",
      "seya_acceuil_laser",
      "seya_accueil_epilation",
      "seya_accueil_epil",
    ];
  }
  if (family === "visage") {
    return [
      "seya_visage_accueil",
      "seya_visage_acceuil",
      "seya_accueil_visage",
      "seya_acceuil_visage",
      "seya_accueil_hydrafacial",
    ];
  }
  return [];
}

function isGenericWelcomeTemplate(name) {
  return /^(seya_accueil|seya_accueil_|seya_accueil_dispo)$/i.test(
    String(name || "").trim(),
  );
}

function isLegacyWelcomeTemplate(name) {
  const value = String(name || "").trim().toLowerCase();
  return (
    value.startsWith("seya_accueil") ||
    value.startsWith("seya_acceuil") ||
    value.startsWith("seya_visage_accueil") ||
    value.startsWith("seya_visage_acceuil")
  );
}

function templateFitsFamily(name, family) {
  const needle = normalizeCare(name);
  if (!family || /relance/.test(needle)) {
    return false;
  }
  if (family === "minceur") {
    return /minceur|cryo/.test(needle);
  }
  if (family === "epilation") {
    return /laser|epil/.test(needle);
  }
  if (family === "visage") {
    return /visage|hydra|peau/.test(needle);
  }
  return false;
}

function pickApprovedTemplate(templates, family, templateName = "") {
  const approved = (Array.isArray(templates) ? templates : []).filter(
    (item) => String(item?.status || "").toUpperCase() === "APPROVED",
  );
  const wanted = String(templateName || "").trim();
  if (wanted) {
    return approved.find((item) => item.name === wanted) || null;
  }
  // Champ vide : uniquement le modèle d’accueil partagé de CE soin.
  // Le compte Meta est commun : le premier modèle « minceur » ou « laser »
  // approuvé est souvent celui d’un autre centre (jerome, gaillard).
  const preferred = welcomeTemplateNames(family);
  for (const name of preferred) {
    const exact = approved.find((item) => item.name === name);
    if (exact) {
      return exact;
    }
  }
  return (
    approved.find((item) => isGenericWelcomeTemplate(item.name)) ||
    null
  );
}

function compactOfferKey(value) {
  return normalizeCare(value)
    .replace(/copy/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

function familyDefaultKeys(family) {
  if (family === "minceur") {
    return ["soin minceur", "minceur"];
  }
  if (family === "visage") {
    return ["soin visage", "visage"];
  }
  if (family === "epilation") {
    return ["epilation definitive", "epilation laser", "epilation", "laser"];
  }
  return [];
}

function offerMapRow(item) {
  return {
    match: String(item?.match || "").trim(),
    label: String(item?.label || "").trim(),
    template: String(item?.template || "").trim(),
  };
}

function familyDefaultOffer(maps, family) {
  const keys = familyDefaultKeys(family);
  let best = null;
  let bestRank = keys.length;
  for (const item of maps) {
    const row = offerMapRow(item);
    const rank = keys.indexOf(normalizeCare(row.match));
    if (rank === -1 || rank >= bestRank) {
      continue;
    }
    best = row;
    bestRank = rank;
  }
  return best;
}

function dedicatedBriefWithoutHistoricalMap(seya, parts) {
  const { briefsOf, exactBrief, keysEqual, normalizeCare } = require("./care-association");
  const briefs = briefsOf(seya);
  if (!briefs.length) {
    return null;
  }
  const historical = new Set(["soin minceur", "minceur", "soin visage", "visage", "epilation definitive", "epilation laser", "epilation", "laser"]);
  for (const part of parts) {
    const brief = exactBrief(seya, part);
    if (brief && !historical.has(normalizeCare(brief.name))) {
      return brief;
    }
  }
  const hay = parts.filter(Boolean).join(" ");
  const mentioned = briefs.filter((item) => {
    const name = normalizeCare(item.name);
    if (!name || historical.has(name)) {
      return false;
    }
    return keysEqual(item.name, hay) || new RegExp(`(?:^|[^a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z0-9])`).test(normalizeCare(hay));
  });
  return mentioned.length === 1 ? mentioned[0] : null;
}

function findOfferMap(seya, ...parts) {
  const { findAssociatedOfferMap, isOpaqueCampaignCode } = require("./care-association");
  const associated = findAssociatedOfferMap(seya, parts);
  if (associated) {
    return associated;
  }
  const campaign = parts[0];
  if (isOpaqueCampaignCode(campaign) && !parts.slice(1).some(Boolean)) {
    return null;
  }
  if (dedicatedBriefWithoutHistoricalMap(seya, parts)) {
    return null;
  }
  const maps = Array.isArray(seya?.offerMaps) ? seya.offerMaps : [];
  const treatment = parts[parts.length - 1];
  const hay = parts.filter(Boolean).join(" ");
  const needle = normalizeCare(hay);
  const compactHay = compactOfferKey(hay);
  const family =
    dominantAxisFamily(...parts) ||
    inferCareFamily(campaign) ||
    inferCareFamily(treatment) ||
    inferCareFamily(hay);
  if (!needle) {
    return null;
  }

  let best = null;
  let bestScore = 0;
  for (const item of maps) {
    const match = String(item?.match || "").trim();
    const label = String(item?.label || "").trim();
    if (!match) {
      continue;
    }
    const nMatch = normalizeCare(match);
    const cMatch = compactOfferKey(match);
    const nLabel = normalizeCare(label);
    const cLabel = compactOfferKey(label);
    if (nMatch.length < 2) {
      continue;
    }
    const labelHit = Boolean(
      nLabel.length > 8 &&
        (needle === nLabel ||
          compactHay === cLabel ||
          (nLabel.length > 12 && (needle.includes(nLabel) || nLabel.includes(needle)))),
    );
    const itemFamily = inferCareFamily(`${match} ${label}`);
    if (!labelHit && family && itemFamily && itemFamily !== family) {
      continue;
    }
    let score = 0;
    if (labelHit) {
      score = 4500 + nLabel.length;
    } else if (needle === nMatch || compactHay === cMatch) {
      score = 4000 + nMatch.length;
    } else if (nMatch.length >= 4 && (needle.includes(nMatch) || (nMatch.includes(needle) && needle.length >= 4))) {
      score = 2000 + nMatch.length;
    } else if (
      cMatch.length > 3 &&
      /[a-z]/.test(cMatch) &&
      !/[0-9]/.test(cMatch) &&
      compactHay.includes(cMatch)
    ) {
      score = 500 + cMatch.length;
    }
    if (score > bestScore) {
      bestScore = score;
      best = offerMapRow(item);
    }
  }
  if (best) {
    return best;
  }
  if (isOpaqueCampaignCode(campaign)) {
    return null;
  }
  return familyDefaultOffer(maps, family);
}

function offeredFamilies(seya) {
  const families = new Set(
    offeredTreatmentNames(seya)
      .map((name) => inferCareFamily(name))
      .filter(Boolean),
  );
  return [...families];
}

function axisClarifyQuestion(seya) {
  const offered = offeredFamilies(seya);
  const labels = [];
  if (!offered.length || offered.includes("minceur")) {
    labels.push("un soin minceur");
  }
  if (!offered.length || offered.includes("visage")) {
    labels.push("un soin visage");
  }
  if (!offered.length || offered.includes("epilation")) {
    labels.push("une épilation");
  }
  if (labels.length <= 1) {
    return "";
  }
  if (labels.length === 2) {
    return `Vous cherchez plutôt ${labels[0]} ou ${labels[1]} ?`;
  }
  return `Vous cherchez plutôt ${labels[0]}, ${labels[1]} ou ${labels[2]} ?`;
}

function lockedCenterFamily(seya, conversation) {
  if (offeredFamilies(seya).length > 1) {
    return "";
  }
  const blob = normalizeCare(
    [
      conversation?.centerName,
      conversation?.centerId,
      seya?.centerName,
      seya?.centerProfile?.activity,
      seya?.centerProfile?.positioning,
      seya?.centerProfile?.promise,
    ]
      .filter(Boolean)
      .join(" "),
  );
  if (!blob) {
    return "";
  }
  if (
    inferCareFamily(blob) === "epilation" &&
    !/minceur|cryo|maigrir/.test(blob)
  ) {
    return "epilation";
  }
  if (
    inferCareFamily(blob) === "minceur" &&
    !/laser|epil|depil/.test(blob)
  ) {
    return "minceur";
  }
  return "";
}

function briefsForFamily(seya, family) {
  const briefs = Array.isArray(seya?.treatmentBriefs) ? seya.treatmentBriefs : [];
  if (!family) {
    return briefs;
  }
  const matched = briefs.filter(
    (item) => inferCareFamily(item?.name) === family,
  );
  if (matched.length) {
    return matched;
  }
  if (family === "epilation" || family === "visage") {
    return [];
  }
  return briefs;
}

function offeredTreatmentNames(seya) {
  const briefs = Array.isArray(seya?.treatmentBriefs) ? seya.treatmentBriefs : [];
  const maps = Array.isArray(seya?.offerMaps) ? seya.offerMaps : [];
  return [
    ...briefs.map((item) => item?.name),
    ...maps.map((item) => `${item?.match || ""} ${item?.label || ""}`),
  ]
    .map((item) => String(item || "").trim())
    .filter(Boolean);
}

function serviceIsOffered(asked, seya) {
  const needle = normalizeCare(asked);
  if (!needle) {
    return false;
  }
  if (/yoga|pilates|massage|coiffure|ongle|manucure|pedicure/.test(needle)) {
    return offeredTreatmentNames(seya).some((name) =>
      /yoga|pilates|massage|coiffure|ongle/.test(normalizeCare(name)),
    );
  }
  if (
    offeredTreatmentNames(seya).some((name) => {
      const current = normalizeCare(name);
      return current.includes(needle) || needle.includes(current);
    })
  ) {
    return true;
  }
  const family = inferCareFamily(asked);
  return Boolean(
    family &&
      offeredTreatmentNames(seya).some((name) => inferCareFamily(name) === family),
  );
}

const SERVICE_ACCENTS = [
  [/\bepilation\b/g, "épilation"],
  [/\bdefinitive\b/g, "définitive"],
  [/\blumiere pulsee\b/g, "lumière pulsée"],
  [/\belectrolyse\b/g, "électrolyse"],
  [/\bradiofrequence\b/g, "radiofréquence"],
  [/\bmesotherapie\b/g, "mésothérapie"],
];

function phraseAskedService(asked) {
  const value = String(asked || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!value) {
    return "cette prestation";
  }
  const spelled = SERVICE_ACCENTS.reduce(
    (label, [pattern, accented]) => label.replace(pattern, accented),
    value,
  );
  if (/^(le |la |l'|les |un |une )/i.test(value)) {
    return spelled;
  }
  if (/^soins?\b/i.test(value)) {
    return /^soins\b/i.test(value) ? `les ${spelled}` : `un ${spelled}`;
  }
  if (/^epilation\b/i.test(value)) {
    return `l’${spelled}`;
  }
  return `le ${spelled}`;
}

function serviceOfferReply(text, seya, conversation) {
  const { askedServiceName, isServiceAsk, isGenericAskedService } = require("./conversation");
  if (!isServiceAsk(text)) {
    return "";
  }
  const asked = askedServiceName(text) || "cette prestation";
  if (isGenericAskedService(asked) && offeredTreatmentNames(seya).length) {
    const familyFromText = inferCareFamily(text);
    const familyBriefs = familyFromText ? briefsForFamily(seya, familyFromText) : [];
    if (familyFromText && familyBriefs.length) {
      return familyServiceReply(text, familyFromText, familyBriefs, []);
    }
    return `Oui, nous proposons ${offeredTreatmentNames(seya).slice(0, 3).join(", ")}.`;
  }
  const family = inferCareFamily(text);
  const familyBriefs = family ? briefsForFamily(seya, family) : [];
  if (family && familyBriefs.length && inferCareFamily(familyBriefs[0]?.name) === family) {
    const alreadySaid = (conversation?.messages || [])
      .filter((item) => item.author === "seya")
      .map((item) => normalizeCare(item.text));
    return familyServiceReply(text, family, familyBriefs, alreadySaid);
  }
  if (serviceIsOffered(asked, seya)) {
    return `Oui, nous proposons ${phraseAskedService(asked)}.`;
  }
  return `Non, nous ne faisons pas ${phraseAskedService(asked)}.`;
}

const FAMILY_SERVICE_LABEL = {
  minceur: "des soins minceur",
  visage: "des soins visage",
  epilation: "l’épilation",
};

const TECHNOLOGIES = [
  { pattern: /lumiere pulsee|\bipl\b/, label: "la lumière pulsée" },
  { pattern: /\blaser\b/, label: "le laser" },
  { pattern: /cryo/, label: "la cryo" },
  { pattern: /radio ?frequence/, label: "la radiofréquence" },
  { pattern: /hydra ?facial/, label: "l’HydraFacial" },
  { pattern: /\bhifu\b|ultraformer|ultherapy|ultrasons? focalis/, label: "le HIFU" },
  { pattern: /micro ?needling|dermapen/, label: "le microneedling" },
  { pattern: /cavitation/, label: "la cavitation" },
  { pattern: /presso ?therapie/, label: "la pressothérapie" },
];

/** « Bilan pilaire offert. » → « Le bilan pilaire est offert. » ; "" si la phrase n’est pas une offre simple. */
function offerSentence(fact) {
  const text = String(fact || "").trim().replace(/[.;]\s*$/, "");
  const match = text.match(/^(bilan|diagnostic|consultation)\b([^,.;:]*?)\s+(offerte?s?|gratuite?s?)\b([^,;]*)/i);
  if (!match) {
    return "";
  }
  const noun = match[1].toLowerCase();
  const article = noun === "consultation" ? "La" : "Le";
  const state = `${/gratuit/i.test(match[3]) ? "gratuit" : "offert"}${noun === "consultation" ? "e" : ""}`;
  return `${article} ${noun}${match[2]} est ${state}${match[4].trimEnd()}.`;
}

/** Réponse courte sur un autre soin du centre, tirée de sa fiche et reformulée, sans proposer d’action. */
function familyServiceReply(text, family, familyBriefs, alreadySaid = []) {
  const { findFacts } = require("./brief-facts");
  const { centerTechnologies, missingTechnologyReply } = require("./center-knowledge");
  const sources = familyBriefs.map((item) => item?.brief);
  const techs = centerTechnologies(sources, family).slice(0, 2);
  const offerFact = findFacts(sources, /(bilan|diagnostic|consultation)[^.]*\b(offert|gratuit)/, 1)
    .map(offerSentence)
    .find(Boolean);
  // « Le bilan minceur est offert » déjà dit dans le fil : on ne le répète pas.
  const offerNoun = normalizeCare(offerFact).match(/^(?:le|la) ([a-z' ]+?) est (offert|gratuit)/)?.[1];
  const offer = offerNoun && alreadySaid.some((said) => said.includes(offerNoun) && /offert|gratuit/.test(said))
    ? ""
    : offerFact;
  if (techs.length) {
    const value = normalizeCare(text);
    const askedTech = TECHNOLOGIES.find((item) => item.pattern.test(value));
    const names = techs.map((tech) => tech.name);
    const spokenNames = names.length > 1 ? `${names.slice(0, -1).join(", ")} et ${names.at(-1)}` : names[0];
    const usesAsked = askedTech && techs.some((tech) => tech.facts.some((fact) => askedTech.pattern.test(normalizeCare(fact))));
    if (askedTech && !usesAsked) {
      return [missingTechnologyReply({ text, family, sources }), offer].filter(Boolean).join(" ");
    }
    const opening = `Oui, nous proposons ${FAMILY_SERVICE_LABEL[family]}, avec ${spokenNames}.`;
    return [opening, offer].filter(Boolean).join(" ");
  }
  const facts = findFacts(
    familyBriefs.map((item) => item?.brief),
    /laser|lumiere|ipl|diode|appareil|technolog|cryo|radiofreq|hydra|hifu|offert|bilan|diagnostic|epilation|peau/,
    2,
  ).join(" ");
  const value = normalizeCare(text);
  const askedTech = TECHNOLOGIES.find((item) => item.pattern.test(value));
  const factsValue = normalizeCare(facts);
  if (askedTech && facts && !askedTech.pattern.test(factsValue)) {
    return [missingTechnologyReply({ text, family, sources }), facts].filter(Boolean).join(" ");
  }
  const yes = askedTech && facts ? "Oui." : `Oui, nous proposons ${FAMILY_SERVICE_LABEL[family]}.`;
  return [yes, facts].filter(Boolean).join(" ");
}

function phraseConfiguredOffer(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) {
    return "";
  }
  const lowered = text.charAt(0).toLowerCase() + text.slice(1);
  if (/^(un|une|le|la|les|des|l['’]|votre|notre)\b/i.test(lowered)) {
    return lowered;
  }
  if (/^offre\b/i.test(lowered)) {
    return `notre ${lowered}`;
  }
  return lowered;
}

module.exports = {
  activeCareFamily,
  axisClarifyQuestion,
  briefsForFamily,
  lockedCenterFamily,
  offeredFamilies,
  resolveActiveFamily,
  understandThread,
  careLabelForFamily,
  findOfferMap,
  humanizeOfferTitle,
  axisFamilyFromPill,
  dominantAxisFamily,
  inferCareFamily,
  isGenericWelcomeTemplate,
  naturalOfferPhrase,
  phraseConfiguredOffer,
  phraseAskedService,
  serviceIsOffered,
  serviceOfferReply,
  phraseFromCareTitle,
  pickApprovedTemplate,
  templateFitsFamily,
  welcomeTemplateNames,
};
