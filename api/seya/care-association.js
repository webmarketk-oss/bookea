function normalizeCare(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function compactOfferKey(value) {
  return normalizeCare(value)
    .replace(/copy/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

function keysEqual(left, right) {
  const a = normalizeCare(left);
  const b = normalizeCare(right);
  if (!a || !b) {
    return false;
  }
  if (a === b) {
    return true;
  }
  const ca = compactOfferKey(left);
  const cb = compactOfferKey(right);
  return Boolean(ca && cb && ca === cb && ca.length >= 2);
}

function escaped(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function nameInText(name, text) {
  const needle = normalizeCare(name);
  const hay = normalizeCare(text);
  if (!needle || !hay) {
    return false;
  }
  if (needle === hay) {
    return true;
  }
  return new RegExp(`(?:^|[^a-z0-9])${escaped(needle)}(?:$|[^a-z0-9])`).test(hay);
}

function isOpaqueCampaignCode(value) {
  const raw = String(value || "").trim();
  if (!raw || /\s/.test(raw)) {
    return false;
  }
  const compact = compactOfferKey(raw);
  if (!compact) {
    return false;
  }
  return /[0-9]/.test(compact) || compact.length <= 3;
}

function offerMapsOf(seya) {
  return (Array.isArray(seya?.offerMaps) ? seya.offerMaps : [])
    .map((item) => ({
      match: String(item?.match || "").trim(),
      label: String(item?.label || "").trim(),
      template: String(item?.template || "").trim(),
    }))
    .filter((item) => item.match);
}

function briefsOf(seya) {
  return (Array.isArray(seya?.treatmentBriefs) ? seya.treatmentBriefs : Array.isArray(seya?.briefs) ? seya.briefs : [])
    .map((item) => ({
      ...item,
      name: String(item?.name || item?.title || "").trim(),
      title: String(item?.title || "").trim(),
      brief: String(item?.brief || "").trim(),
    }))
    .filter((item) => item.name);
}

function exactOfferMap(seya, value) {
  const maps = offerMapsOf(seya);
  if (!normalizeCare(value)) {
    return null;
  }
  return maps.find((item) => keysEqual(item.match, value)) || maps.find((item) => item.label && keysEqual(item.label, value)) || null;
}

function exactBrief(seya, value) {
  const briefs = briefsOf(seya);
  if (!normalizeCare(value)) {
    return null;
  }
  return briefs.find((item) => keysEqual(item.name, value)) || null;
}

function uniqueLongest(items) {
  if (!items.length) {
    return null;
  }
  const ranked = [...items].sort((left, right) => String(right.name || right.match || "").length - String(left.name || left.match || "").length);
  const best = ranked[0];
  const bestLen = String(best.name || best.match || "").length;
  const ties = ranked.filter((item) => String(item.name || item.match || "").length === bestLen);
  return ties.length === 1 ? best : null;
}

function briefsMentioned(seya, text) {
  const briefs = briefsOf(seya);
  const hay = normalizeCare(text);
  if (!hay) {
    return [];
  }
  return briefs.filter((item) => {
    if ((keysEqual(item.name, text) || nameInText(item.name, text)) && !new RegExp(`(?:pas|non|sans|ni)\\s+(?:la |le |l'|une |un |de |d')?${escaped(normalizeCare(item.name))}`).test(hay)) {
      return true;
    }
    if (item.title && (keysEqual(item.title, text) || nameInText(item.title, text))) {
      return true;
    }
    return false;
  });
}

function briefForOfferMap(seya, map) {
  if (!map) {
    return null;
  }
  const briefs = briefsOf(seya);
  const byMatch = exactBrief(seya, map.match);
  if (byMatch) {
    return byMatch;
  }
  const mentionedMatch = uniqueLongest(briefsMentioned(seya, map.match));
  if (mentionedMatch) {
    return mentionedMatch;
  }
  const byTitle = briefs.filter((item) => item.title && keysEqual(item.title, map.label));
  if (byTitle.length === 1) {
    return byTitle[0];
  }
  const mentionedLabel = uniqueLongest(briefsMentioned(seya, map.label));
  if (mentionedLabel) {
    return mentionedLabel;
  }
  const tokenHits = briefs.filter((item) => {
    const tokens = normalizeCare(item.name)
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length > 3 && !/^(soin|seance|bilan)$/.test(token));
    return tokens.length > 0 && tokens.every((token) => nameInText(token, `${map.match} ${map.label}`));
  });
  return uniqueLongest(tokenHits);
}

function mapForBrief(seya, brief) {
  if (!brief?.name) {
    return null;
  }
  const maps = offerMapsOf(seya);
  const exact = maps.find((item) => keysEqual(item.match, brief.name));
  if (exact) {
    return exact;
  }
  const linked = maps.filter((item) => {
    const resolved = briefForOfferMap(seya, item);
    return resolved && keysEqual(resolved.name, brief.name);
  });
  return linked.length === 1 ? linked[0] : uniqueLongest(linked.map((item) => ({ ...item, name: item.match })));
}

function resolveCareAssociation(seya, input = {}) {
  const campaign = String(input.campaign || "").trim();
  const treatment = String(input.treatment || "").trim();
  const offer = String(input.offer || input.offerLabel || "").trim();
  const text = String(input.text || "").trim();
  const parts = [campaign, treatment, offer, text].filter(Boolean);
  const opaqueCampaign = isOpaqueCampaignCode(campaign);

  let map = exactOfferMap(seya, campaign);
  let source = map ? "campaign" : "";
  if (!map) {
    map = exactOfferMap(seya, treatment) || exactOfferMap(seya, offer);
    if (map) {
      source = "explicit";
    }
  }

  let brief = map ? briefForOfferMap(seya, map) : null;
  if (!brief) {
    brief = exactBrief(seya, treatment) || exactBrief(seya, campaign) || exactBrief(seya, offer) || exactBrief(seya, text);
    if (brief && !source) {
      source = "exact-name";
    }
  }
  if (!map && brief) {
    map = mapForBrief(seya, brief);
    if (map && !source) {
      source = "exact-name";
    }
  }

  if (!brief && !opaqueCampaign) {
    brief = uniqueLongest(briefsMentioned(seya, parts.join(" ")));
    if (brief && !source) {
      source = "inferred";
    }
    if (!map && brief) {
      map = mapForBrief(seya, brief);
    }
  }

  return {
    map: map || null,
    brief: brief || null,
    briefName: brief?.name || "",
    label: map?.label || "",
    template: map?.template || "",
    match: map?.match || "",
    source: source || "",
  };
}

function findAssociatedOfferMap(seya, parts) {
  const values = (Array.isArray(parts) ? parts : [parts]).map((item) => String(item || "").trim());
  const resolved = resolveCareAssociation(seya, {
    campaign: values[0] || "",
    treatment: values[1] || "",
    offer: values[2] || values[1] || "",
    text: values.join(" "),
  });
  if (resolved.map) {
    return resolved.map;
  }
  if (values.length === 1) {
    return exactOfferMap(seya, values[0]);
  }
  return null;
}

function applyLeadAssociation(seya, mapped) {
  const current = mapped && typeof mapped === "object" ? mapped : {};
  const resolved = resolveCareAssociation(seya, {
    campaign: current.campaign,
    treatment: current.treatment,
    offer: current.offer || current.campaign,
  });
  if (!resolved.briefName) {
    return current;
  }
  if (keysEqual(current.treatment, resolved.briefName)) {
    return current;
  }
  return {
    ...current,
    treatment: resolved.briefName,
  };
}

function associationCheckLabel(seya, offer) {
  const map = {
    match: String(offer?.match || "").trim(),
    label: String(offer?.label || "").trim(),
    template: String(offer?.template || "").trim(),
  };
  if (!map.match) {
    return { ok: false, text: "Code campagne manquant.", briefName: "" };
  }
  const brief = briefForOfferMap(seya, map);
  if (!brief) {
    return {
      ok: false,
      text: `« ${map.match} » : aucune fiche explicitement associée.`,
      briefName: "",
    };
  }
  return {
    ok: true,
    text: `${map.match} → fiche « ${brief.name} »`,
    briefName: brief.name,
  };
}

module.exports = {
  applyLeadAssociation,
  associationCheckLabel,
  briefForOfferMap,
  briefsOf,
  compactOfferKey,
  exactBrief,
  exactOfferMap,
  findAssociatedOfferMap,
  isOpaqueCampaignCode,
  keysEqual,
  normalizeCare,
  resolveCareAssociation,
};
