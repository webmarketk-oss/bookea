/* eslint-disable @typescript-eslint/no-require-imports */
const { createClient } = require("@supabase/supabase-js");
const { careLabelForFamily, inferCareFamily } = require("../seya/care-family");
const { welcomeNewLead } = require("../seya/welcome");
const { resolvePersonName, sanitizePersonName } = require("../../lib/seya-person-name");
const { explicitZonedInstant, leadWriteTimes } = require("../../lib/center-timezone");
const { findCenterBySlug } = require("./center-slug");
const { notifyNewLead } = require("../center/_lead-notify");

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, User-Agent");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method === "GET") {
    return res.status(200).json({
      ok: true,
      endpoint: "saveleads",
      method: "POST",
      url: "https://www.bookeai.fr/api/leads?center=SLUG_DU_CENTRE&source=savemyleads",
      body: {
        first_name: "Marie",
        last_name: "Dupont",
        email: "marie@cliente.fr",
        phone: "0612345678",
        offre: "Soin minceur",
      },
      notes: [
        "Dans SaveMyLeads : Facebook Lead Ads → Webhooks → POST json vers cette URL.",
        "Name = champ Bookea, Value = champ Facebook (First name, Last name, Phone number, Email ou user_email, Form name).",
        "Mapper email ← Email / user_email. C’est le mail du prospect Facebook, pas celui du compte.",
        "Ne pas envoyer le mail du compte SaveMyLeads / Facebook dans email.",
        "Consentement d'appel : un champ nommé consentement, valeur Oui ou Non. Ça alimente l'icône, pas le commentaire à droite.",
      ],
    });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const payload = await readRequestPayload(req);
    const centerSlug = firstValue(
      req.query.center,
      req.query.center_slug,
      payload.center_slug,
      payload.center,
    );

    if (!centerSlug) {
      return res.status(400).json({ ok: false, error: "missing_center" });
    }

    const fields = incomingLeadFields(payload, req.query);
    const origin = leadOrigin(
      resolveIncomingSource(payload, req.query, "Facebook", req),
      fields,
      Boolean(
        firstValue(
          req.query?.source,
          req.query?.origin,
          payload?.source,
          payload?.origin,
          payload?.via,
        ),
      ),
    );
    const sourceName = origin.source;
    const received = recoverIncomingLead(mapIncomingLead(payload, req.query), fields);
    const phone = isPlaceholderValue(received.phone) ? "" : received.phone;
    const firstName = isJunkLeadName(received.firstName) ? "" : received.firstName;

    if (!phone && !received.email) {
      return res.status(400).json({ ok: false, error: "missing_contact" });
    }

    const supabase = createServiceClient();
    const center = await findCenter(supabase, centerSlug);

    if (!center) {
      return res.status(404).json({
        ok: false,
        error: "unknown_center",
        center: centerSlug,
      });
    }

    const email = pickLeadEmail(
      fields,
      await ownerEmailsForCenter(supabase, center, fields),
    );

    const mapped = withSystemeIoAxis(
      applyCenterOfferRoute(received, fields, center.settings),
      sourceName,
    );
    const imported = {
      ...mapped,
      firstName: firstName || "Prospect",
      phone,
      email,
    };
    const recentId = await findRecentSameSubmission(supabase, center.id, imported);
    const existingId =
      recentId ||
      (await findExistingLeadByPhone(supabase, center.id, imported.phone));
    const existingOffer = existingId
      ? (await loadExistingLeadOffer(supabase, existingId)) || { id: existingId }
      : null;
    const newOffer = incomingHasNewOffer(imported, existingOffer);

    if (existingId && newOffer) {
      await rememberCallConsent(supabase, center.id, existingId, imported.callConsent);
      await attachOfferToExistingLead(supabase, center.id, existingOffer, imported, {
        sourceName,
        importTool: origin.importTool,
      });
      const notifyFlag = firstValue(req.query?.notify, payload?.notify);
      const notification = isNoFlag(notifyFlag)
        ? { sent: false, reason: "notify_disabled" }
        : await notifyNewLead(supabase, {
            center,
            leadId: existingId,
            lead: {
              ...imported,
              offer: imported.offer || imported.campaign || imported.treatment,
            },
          });
      return res.status(200).json({
        ok: true,
        duplicate: true,
        attached: true,
        id: existingId,
        center: center.slug,
        center_name: center.name,
        whatsapp: { sent: false, skipped: "existing_phone" },
        notification: { sent: notification.sent, reason: notification.reason },
      });
    }

    if (recentId) {
      await rememberCallConsent(supabase, center.id, recentId, imported.callConsent);
      await supabase.from("lead_events").insert({
        center_id: center.id,
        lead_id: recentId,
        event_type: "system",
        note: `Même prospect reçu une seconde fois via ${sourceName}${origin.importTool ? ` (${origin.importTool})` : ""} : aucune nouvelle fiche créée.${imported.phone ? ` Téléphone reçu : ${imported.phone}.` : ""}`,
      });
      return res.status(200).json({
        ok: true,
        duplicate: true,
        skipped: "recent_same_submission",
        id: recentId,
        center: center.slug,
        center_name: center.name,
      });
    }
    if (existingId && isYesFlag(firstValue(req.query?.doublon, payload?.doublon))) {
      await rememberCallConsent(supabase, center.id, existingId, imported.callConsent);
      return res.status(200).json({
        ok: true,
        duplicate: true,
        skipped: "existing_phone",
        id: existingId,
        center: center.slug,
        center_name: center.name,
      });
    }
    const fileImport = isFileImport(payload, req.query);
    const welcomeOff = isNoFlag(firstValue(req.query?.welcome, payload?.welcome));
    const leadId = await importPostedLead(supabase, center.id, imported, {
      possibleDuplicate: Boolean(existingId),
      sourceName,
      importTool: origin.importTool,
      fields,
      fileImport,
    });

    const notifyFlag = firstValue(req.query?.notify, payload?.notify);
    const skipNotify =
      Boolean(existingId) ||
      isNoFlag(notifyFlag) ||
      ((fileImport || welcomeOff) && !isYesFlag(notifyFlag));
    const notifying = skipNotify
      ? Promise.resolve({ sent: false, reason: existingId ? "duplicate" : "import" })
      : notifyNewLead(supabase, {
          center,
          leadId,
          lead: { ...imported, offer: imported.offer || imported.campaign || imported.treatment },
        });

    let whatsapp = { sent: false, skipped: "no_phone" };
    const welcomeSkip = seyaWelcomeSkip(imported, welcomeOff);
    if (welcomeSkip) {
      whatsapp = { sent: false, skipped: welcomeSkip };
    } else if (imported.phone) {
      whatsapp = await welcomeNewLead(supabase, center, {
        leadId,
        firstName: imported.firstName,
        lastName: imported.lastName,
        phone: imported.phone,
        treatment: mapped.treatment,
        campaign: mapped.campaign,
      }).catch((error) => {
        console.error("[meta/saveleads] seya welcome", error);
        return { sent: false, skipped: "welcome_failed" };
      });
    }
    const notification = await notifying;

    return res.status(200).json({
      ok: true,
      duplicate: Boolean(existingId),
      id: leadId,
      center: center.slug,
      center_name: center.name,
      whatsapp,
      notification: { sent: notification.sent, reason: notification.reason },
    });
  } catch (error) {
    console.error("[meta/saveleads]", error);
    return res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : "Unable to import lead",
    });
  }
};

function parseJsonLenient(text) {
  try {
    return JSON.parse(text);
  } catch {
    const repaired = String(text || "").replace(
      /:\s*(OUI\/NON|oui\/non|OUI|NON|oui|non)\s*([,}])/g,
      ':"$1"$2',
    );
    try {
      return JSON.parse(repaired);
    } catch {
      return null;
    }
  }
}

function parsePayload(body) {
  if (!body) {
    return {};
  }

  if (Array.isArray(body)) {
    return parsePayload(body[0]);
  }

  if (typeof body === "string") {
    const text = body.trim();

    if (!text) {
      return {};
    }

    if (text.startsWith("{") || text.startsWith("[")) {
      const parsed = parseJsonLenient(text);
      if (parsed) {
        return parsed;
      }
      const loose = extractLooseContact(text);
      if (loose.phone || loose.email) {
        return loose;
      }
      return {};
    }

    const loose = extractLooseContact(text);
    if (loose.phone || loose.email) {
      return loose;
    }

    return Object.fromEntries(new URLSearchParams(text).entries());
  }

  return body;
}

function stringifyBody(body) {
  if (typeof body === "string") {
    return body;
  }
  if (body == null) {
    return "";
  }
  if (typeof body === "object") {
    try {
      return JSON.stringify(body);
    } catch {
      return Object.values(body).join("\n");
    }
  }
  return String(body);
}

function firstNonEmpty(...values) {
  for (const value of values) {
    const text = String(value ?? "").trim();
    if (text) {
      return text;
    }
  }
  return "";
}

function looksLikeJsonBlob(value) {
  const text = String(value || "").trim();
  return (
    text.startsWith("{") ||
    text.startsWith("[") ||
    /[{}\[\]]/.test(text)
  );
}

function extractLooseContact(text) {
  const raw = String(text || "").replace(/\u00a0/g, " ");
  if (looksLikeJsonBlob(raw) && (raw.startsWith("{") || raw.startsWith("["))) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        return extractLooseContact(
          [
            parsed.full_name,
            parsed.fullname,
            parsed.first_name,
            parsed.last_name,
            parsed.phone,
            parsed.number,
            parsed.email,
            parsed.offre,
            parsed.commentaire,
          ]
            .filter(Boolean)
            .join("\n"),
        );
      }
    } catch {
      // fall through and read emails/phones in the blob
    }
  }
  const emailMatch = extractEmailFromBlob(raw);
  const phoneMatch = raw.match(
    /(?<!\d)(?:\+33|0033|0)\s*[1-9](?:[\s.-]*\d{2}){4}(?!\d)/,
  );
  let leftover = raw;
  if (emailMatch) {
    leftover = leftover.replace(emailMatch, "\n");
  }
  if (phoneMatch) {
    leftover = leftover.replace(phoneMatch[0], "\n");
  }
  const lines = leftover
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const names = [];
  const offers = [];
  for (const line of lines) {
    if (looksLikeJsonBlob(line)) {
      continue;
    }
    const split = splitNameAndOffer(line);
    if (split.name && !looksLikeJsonBlob(split.name)) {
      names.push(split.name);
    }
    if (split.offer && !looksLikeJsonBlob(split.offer)) {
      offers.push(split.offer);
    }
  }
  return {
    full_name: names[0] || "",
    phone: phoneMatch ? phoneMatch[0] : "",
    email: emailMatch || "",
    offre: offers.join(" ").trim(),
  };
}

function looksLikeOfferText(value) {
  return /\b(offert|offre|bilan|laser|epilation|épilation|seance|séance|hydrafacial|minceur|cryolipolyse)\b/i.test(
    String(value || ""),
  );
}

function splitNameAndOffer(line) {
  const text = String(line || "").trim();
  if (!text) {
    return { name: "", offer: "" };
  }
  const match = text.match(
    /^(.*?)(?=\b(?:bilan|laser|offert|offre|epilation|épilation|hydrafacial|minceur|cryolipolyse)\b)/i,
  );
  const maybeName = String(match?.[1] || "").trim();
  if (maybeName && maybeName.split(/\s+/).length >= 2) {
    return { name: maybeName, offer: text.slice(maybeName.length).trim() };
  }
  if (looksLikeOfferText(text)) {
    return { name: "", offer: text };
  }
  return { name: text, offer: "" };
}

function extractEmailFromBlob(text) {
  const found = [];
  const raw = String(text || "");
  const pattern =
    /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.(?:com|fr|net|org|io|co|uk|eu|be|ch|info|app)/gi;
  let match;
  while ((match = pattern.exec(raw))) {
    found.push(match[0]);
    const [local, domain] = match[0].split("@");
    const splitOnPhone = String(local || "").match(/0[1-9]\d{8}([A-Z0-9._%+-]+)$/i);
    if (splitOnPhone?.[1] && domain) {
      found.push(`${splitOnPhone[1]}@${domain}`);
    }
  }
  const clean = found.filter((email) => {
    const local = email.split("@")[0] || "";
    return local.length >= 2 && local.length <= 64 && !/(?:0[1-9]\d{8})/.test(local);
  });
  return [...clean].sort((a, b) => a.length - b.length)[0] || "";
}

function payloadFromBody(body) {
  const parsed = unwrapLeadPayload(parsePayload(body));
  const loose = extractLooseContact(stringifyBody(body));
  if (!loose.phone && !loose.email) {
    return parsed;
  }
  return {
    ...loose,
    ...parsed,
    full_name: firstNonEmpty(
      skipPlaceholder(parsed.full_name),
      skipPlaceholder(parsed.fullname),
      skipPlaceholder(parsed.name),
      looksLikeJsonBlob(loose.full_name) ? "" : skipPlaceholder(loose.full_name),
    ),
    phone: firstNonEmpty(
      skipPlaceholder(parsed.phone),
      skipPlaceholder(parsed.phone_number),
      skipPlaceholder(parsed.telephone),
      skipPlaceholder(parsed.number),
      skipPlaceholder(parsed.tel),
      loose.phone,
    ),
    email: firstNonEmpty(skipPlaceholder(parsed.email), loose.email),
    offre: firstNonEmpty(
      skipPlaceholder(parsed.offre),
      skipPlaceholder(parsed.offer),
      looksLikeJsonBlob(loose.offre) ? "" : loose.offre,
    ),
  };
}

async function readRawBody(req) {
  if (typeof req.body === "string" && req.body.trim()) {
    return req.body;
  }
  if (Buffer.isBuffer(req.body) && req.body.length) {
    return req.body.toString("utf8");
  }
  if (req.rawBody) {
    return String(req.rawBody);
  }
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return "";
  }
  const chunks = [];
  try {
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
  } catch {
    chunks.length = 0;
  }
  if (chunks.length) {
    return Buffer.concat(chunks).toString("utf8");
  }
  return "";
}

async function readRequestPayload(req) {
  const parsedObject =
    req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)
      ? req.body
      : null;
  const raw = await readRawBody(req);
  const fromRaw = raw ? payloadFromBody(raw) : {};
  const fromParsed = parsedObject ? payloadFromBody(parsedObject) : {};
  return unwrapLeadPayload({ ...fromRaw, ...fromParsed });
}

function unwrapLeadPayload(payload) {
  if (Array.isArray(payload)) {
    return unwrapLeadPayload(payload[0] || {});
  }
  if (!payload || typeof payload !== "object") {
    return payload || {};
  }
  const nestedKeys = [
    "data",
    "payload",
    "body",
    "bundle",
    "lead",
    "contact",
    "item",
    "webhook",
  ];
  for (const key of nestedKeys) {
    const nested = payload[key];
    if (Array.isArray(nested)) {
      const rest = { ...payload };
      delete rest[key];
      return unwrapLeadPayload({ ...rest, ...(nested[0] || {}) });
    }
    if (nested && typeof nested === "object") {
      const rest = { ...payload };
      delete rest[key];
      return unwrapLeadPayload({ ...rest, ...nested });
    }
    if (typeof nested === "string" && nested.trim().startsWith("{")) {
      try {
        const parsed = JSON.parse(nested);
        if (parsed && typeof parsed === "object") {
          const rest = { ...payload };
          delete rest[key];
          return unwrapLeadPayload({ ...rest, ...parsed });
        }
      } catch {
        // keep going
      }
    }
  }
  return payload;
}

function skipPlaceholder(value) {
  return isPlaceholderValue(value) ? "" : String(value ?? "").trim();
}

function pickExact(fields, names) {
  for (const name of names) {
    if (fields[name]) {
      const text = String(fields[name]).trim();
      if (!text || looksLikeJsonBlob(text) || isPlaceholderValue(text)) {
        continue;
      }
      return text;
    }
  }
  return "";
}

function incomingLeadFields(payload, query) {
  return {
    ...flattenFields(queryFields(query)),
    ...flattenFields(payload),
  };
}

function mapIncomingLead(payload, query) {
  const fields = incomingLeadFields(payload, query);
  const person = resolvePersonName(
    {
      ...fields,
      ...pickedField(fields, "first_name", [
        "member_first_name",
        "contact_first_name",
        "first_name",
        "prenom",
        "firstname",
      ]),
      ...pickedField(fields, "last_name", [
        "member_last_name",
        "contact_last_name",
        "last_name",
        "lastname",
        "surname",
      ]),
      ...pickedField(fields, "full_name", [
        "member_name",
        "contact_name",
        "full_name",
        "fullname",
        "nom_complet",
        "prenom_nom",
        "name",
      ]),
    },
    pickExact,
  );
  const formName = pickUseful(fields, [
    "form_name",
    "form",
    "campaign",
    "campagne",
    "campaign_name",
  ]);
  const pageName = pickUseful(fields, ["page_name", "page"]);
  const adName = pickUseful(fields, ["ad_name", "ad", "adset_name", "publicite"]);
  const offer = pickOffer(fields);
  const treatment = axisFromOffer(offer) || cleanIncomingTreatment(
    pickUseful(fields, [
      "treatment",
      "service",
      "soin",
      "prestation",
      "interet",
      "interesse",
      "interest",
    ]) ||
      formName ||
      adName,
    fields,
  );

  const mapped = {
    firstName: person.firstName || "Prospect",
    lastName: person.lastName,
    email: pickLeadEmail(fields),
    phone: pickLeadValue(fields, [
      "contact_phone_number",
      "phone",
      "phone_number",
      "phonenumber",
      "work_phone_number",
      "mobile_phone",
      "telephone",
      "tel",
      "mobile",
      "numero",
      "number",
      "numero_de_telephone",
    ]),
    postalCode: pickPostalCode(fields),
    comment: pickLeadComment(fields),
    callConsent: consentAnswerFromFields(fields),
    treatment,
    campaign:
      offer ||
      treatment ||
      formName ||
      adName ||
      pageName ||
      "Meta Lead Ads",
    formName,
    pageName,
    offer,
  };
  const submittedAt = explicitZonedInstant(
    pickUseful(fields, [
      "registeredat",
      "registered_at",
      "submitted_at",
      "submittedat",
      "date_inscription",
    ]),
  );
  return recoverIncomingLead(
    submittedAt ? { ...mapped, submittedAt } : mapped,
    fields,
  );
}

function isPlaceholderValue(value) {
  return /^(nom|tel|mail|email|offre|ici[1-4])$/i.test(String(value || "").trim());
}

function isJunkLeadName(value) {
  const text = String(value || "").trim();
  return isPlaceholderValue(value) || looksLikeJsonBlob(text);
}

function stripPlaceholderTokens(text) {
  return String(text || "")
    .replace(/^(OFFRE|NOM|TEL|MAIL)+/i, "")
    .replace(/\b(NOM|TEL|MAIL|OFFRE|ICI[1-4])\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function recoverIncomingLead(mapped, fields) {
  const phone = isPlaceholderValue(mapped.phone) ? "" : mapped.phone;
  const email = isPlaceholderValue(mapped.email) ? "" : mapped.email;
  const firstName = isJunkLeadName(mapped.firstName) ? "" : mapped.firstName;
  const campaign = isPlaceholderValue(mapped.campaign)
    ? ""
    : String(mapped.campaign || "").startsWith("OFFRE")
      ? ""
      : mapped.campaign;
  const needsRecovery =
    !firstName ||
    firstName === "Prospect" ||
    !phone ||
    !email ||
    /^OFFRE/i.test(String(mapped.campaign || ""));

  if (!needsRecovery) {
    const person = sanitizePersonName(firstName, mapped.lastName);
    return {
      ...mapped,
      phone,
      email,
      firstName: person.firstName,
      lastName: person.lastName,
    };
  }

  const blob = stripPlaceholderTokens(
    [
      mapped.campaign,
      mapped.treatment,
      mapped.offer,
      fields?.offre,
      fields?.offer,
      mapped.firstName,
      mapped.lastName,
      mapped.phone,
      mapped.email,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  const loose = extractLooseContact(blob);
  const recovered = resolvePersonName(
    { full_name: loose.full_name, first_name: firstName },
    pickExact,
  );
  const person = sanitizePersonName(
    firstName && firstName !== "Prospect" ? firstName : recovered.firstName || firstName,
    mapped.lastName || recovered.lastName,
  );

  return {
    ...mapped,
    firstName: person.firstName || "Prospect",
    lastName: person.lastName,
    phone: phone || loose.phone,
    email: email || loose.email,
    campaign: campaign || loose.offre || mapped.campaign,
    treatment:
      mapped.treatment &&
      !isPlaceholderValue(mapped.treatment) &&
      !String(mapped.treatment).startsWith("OFFRE")
        ? mapped.treatment
        : loose.offre || mapped.treatment,
  };
}

function isJunkIncoming(value) {
  const needle = String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return (
    !needle ||
    /lead meta|meta lead|webhook|a preciser|facebook|systeme/.test(needle)
  );
}

function inferTreatmentFromBlob(text) {
  return careLabelForFamily(inferCareFamily(text));
}

function axisFromOffer(offer) {
  return offer ? inferTreatmentFromBlob(offer) : "";
}

function looksLikeSystemeIo(fields) {
  return (
    Object.keys(fields || {}).some((key) =>
      /^payload_(member|affiliate|offer|contact)_|funnel|^fields_fieldname$|^registeredat$/.test(key),
    ) || /systeme\.io/i.test(String(fields?.sourceurl || fields?.source_url || ""))
  );
}

function leadOrigin(sourceLabel, fields, explicit = true) {
  if (sourceLabel === "SaveMyLeads") {
    return {
      source: looksLikeSystemeIo(fields) ? "Systeme.io" : "Facebook",
      importTool: "SaveMyLeads",
    };
  }
  if (!explicit && sourceLabel === "Facebook" && looksLikeSystemeIo(fields)) {
    return { source: "Systeme.io", importTool: "" };
  }
  return { source: sourceLabel, importTool: "" };
}

const FUNNEL_FIELD =
  /(^|_)(funnel|tunnel|page|step|landing|url|sourceurl|form_id|offer_id|offer_reference|offer_title)(_|$)/;

function funnelRefs(fields) {
  const refs = [];
  for (const [key, value] of Object.entries(fields || {})) {
    if (!FUNNEL_FIELD.test(key)) {
      continue;
    }
    const text = String(value ?? "").trim();
    if (!text || text.length > 300 || text.includes("@") || looksLikeJsonBlob(text)) {
      continue;
    }
    if (!refs.some((ref) => ref.value === text)) {
      refs.push({ key, value: text });
    }
  }
  return refs;
}

function routeKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .replace(/\s+/g, " ");
}

function routeCandidates(value) {
  const key = routeKey(value);
  const last = key.split("/").filter(Boolean).pop() || "";
  return [...new Set([key, last].filter(Boolean))];
}

function centerOfferRoutes(settings) {
  const routes =
    settings && typeof settings === "object" ? settings.leadOfferRoutes : null;
  return (Array.isArray(routes) ? routes : [])
    .map((item) => ({
      match: routeKey(item?.match),
      offer: String(item?.offer || "").trim(),
    }))
    .filter((item) => item.match && item.offer);
}

function routedOffer(settings, fields) {
  const routes = centerOfferRoutes(settings);
  if (!routes.length) {
    return "";
  }
  const offers = new Set();
  for (const ref of funnelRefs(fields)) {
    const candidates = routeCandidates(ref.value);
    for (const route of routes) {
      if (candidates.includes(route.match)) {
        offers.add(route.offer);
      }
    }
  }
  return offers.size === 1 ? [...offers][0] : "";
}

function withSystemeIoAxis(mapped, sourceName) {
  if (!/systeme/i.test(String(sourceName || ""))) {
    return mapped;
  }
  const family = inferCareFamily(
    `${mapped?.treatment || ""} ${mapped?.offer || ""} ${mapped?.campaign || ""}`,
  );
  if (family === "epilation" || family === "visage") {
    return mapped;
  }
  if (family === "minceur" && mapped?.treatment && !isJunkIncoming(mapped.treatment)) {
    return mapped;
  }
  return { ...mapped, treatment: "Soin minceur" };
}

function applyCenterOfferRoute(mapped, fields, settings) {
  if (pickUseful(fields, ["offre"])) {
    return mapped;
  }
  const offer = routedOffer(settings, fields);
  if (!offer) {
    return mapped;
  }
  return {
    ...mapped,
    offer,
    campaign: offer,
    treatment: axisFromOffer(offer) || mapped.treatment,
  };
}

function cleanIncomingTreatment(value, fields) {
  if (!isJunkIncoming(value)) {
    return inferTreatmentFromBlob(value) || String(value).trim();
  }
  return inferTreatmentFromBlob(Object.values(fields || {}).join(" ")) || "";
}

async function importPostedLead(supabase, centerId, mapped, options = {}) {
  const sourceName = options.sourceName || "Facebook";
  const importTool = options.importTool || "";
  const [sourceId, campaignId, serviceId] = await Promise.all([
    ensureLeadSource(supabase, centerId, sourceName),
    ensureCampaign(supabase, centerId, mapped.campaign),
    ensureService(supabase, centerId, mapped.treatment),
  ]);

  const clientId = await createClientRecord(
    supabase,
    centerId,
    mapped,
    sourceId,
    campaignId,
  );
  const times = leadWriteTimes({
    now: new Date().toISOString(),
    submittedAt: mapped.submittedAt,
  });
  const now = times.receivedAt;
  const importComment = mapped.pageName
    ? `Lead importé depuis ${mapped.pageName}.`
    : `Lead importé depuis ${mapped.formName || sourceName}${importTool ? ` via ${importTool}` : ""}.`;
  const comment = String(mapped.comment || "").trim() || importComment;

  const { data: crmLead, error: leadError } = await supabase
    .from("leads")
    .insert({
      center_id: centerId,
      client_id: clientId,
      source_id: sourceId,
      campaign_id: campaignId,
      service_id: serviceId,
      status: "Nouveau",
      next_action: mapped.pageName
        ? `Lead ${sourceName} — ${mapped.pageName}`
        : "À contacter",
      latest_comment: comment,
      amount_cure_ttc: 0,
      created_at: now,
      updated_at: now,
      last_activity_at: now,
    })
    .select("id")
    .single();

  if (leadError) {
    throw new Error(leadError.message);
  }

  const events = [
    {
      center_id: centerId,
      lead_id: crmLead.id,
      event_type: "system",
      note: options.possibleDuplicate
        ? `${buildLeadNote(mapped, options)} Possible doublon : un prospect avec le même téléphone existe déjà.`
        : buildLeadNote(mapped, options),
    },
  ];
  if (String(mapped.comment || "").trim()) {
    events.push({
      center_id: centerId,
      lead_id: crmLead.id,
      event_type: "comment",
      note: String(mapped.comment).trim(),
    });
  }
  if (mapped.callConsent === "oui" || mapped.callConsent === "non") {
    events.push({
      center_id: centerId,
      lead_id: crmLead.id,
      event_type: "call_consent",
      to_value: mapped.callConsent,
      note: `Consentement téléphone : ${mapped.callConsent}`,
    });
  }
  if (options.fileImport) {
    events.push({
      center_id: centerId,
      lead_id: crmLead.id,
      event_type: "import_origin",
      to_value: "import",
      note: "Origine : import de fichier.",
    });
  }
  if (mapped.treatment || mapped.campaign) {
    events.push({
      center_id: centerId,
      lead_id: crmLead.id,
      event_type: "offer",
      from_value: mapped.campaign || null,
      to_value: mapped.treatment || mapped.campaign || null,
      note: `Inscription : ${mapped.campaign || mapped.treatment}.`,
    });
  }
  await supabase.from("lead_events").insert(events);

  return crmLead.id;
}

async function findCenter(supabase, slug) {
  return findCenterBySlug(
    supabase,
    slug,
    "id,name,slug,settings,email,owner_profile_id",
  );
}

const SAME_SUBMISSION_MINUTES = 30;

// Un même formulaire relayé par deux webhooks (Systeme.io + Make…) : même email, même centre, quelques minutes d’écart.
async function rememberCallConsent(supabase, centerId, leadId, consent) {
  if ((consent !== "oui" && consent !== "non") || !leadId) {
    return;
  }
  const { error } = await supabase.from("lead_events").insert({
    center_id: centerId,
    lead_id: leadId,
    event_type: "call_consent",
    to_value: consent,
    note: `Consentement téléphone : ${consent}`,
  });
  if (error) {
    throw new Error(error.message);
  }
}

async function findRecentSameSubmission(supabase, centerId, incoming, now = new Date()) {
  const email = String(incoming?.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return null;
  }
  const since = new Date(now.getTime() - SAME_SUBMISSION_MINUTES * 60 * 1000).toISOString();
  const { data: clients, error } = await supabase
    .from("clients")
    .select("id,email")
    .eq("center_id", centerId)
    .eq("email", email)
    .gte("created_at", since)
    .limit(5);
  if (error || !clients?.length) {
    return null;
  }
  const { data: lead } = await supabase
    .from("leads")
    .select("id")
    .eq("center_id", centerId)
    .in("client_id", clients.map((client) => client.id))
    .gte("created_at", since)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  return lead?.id ?? null;
}

function normalizedOffer(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function sameOffer(left, right) {
  const a = normalizedOffer(left);
  const b = normalizedOffer(right);
  return Boolean(a && b && a === b);
}

function incomingHasNewOffer(incoming, existing) {
  const next = String(incoming?.campaign || incoming?.treatment || "").trim();
  if (!normalizedOffer(next)) {
    return false;
  }
  if (!existing) {
    return true;
  }
  return !(
    sameOffer(incoming.treatment, existing.treatment) ||
    sameOffer(incoming.campaign, existing.campaign) ||
    sameOffer(next, existing.treatment) ||
    sameOffer(next, existing.campaign)
  );
}

function relationName(value) {
  const row = Array.isArray(value) ? value[0] : value;
  return String(row?.name || "").trim();
}

async function loadExistingLeadOffer(supabase, leadId) {
  const { data, error } = await supabase
    .from("leads")
    .select("id,client_id,campaigns(name),services(name),clients(first_name,last_name,email,phone)")
    .eq("id", leadId)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  if (!data) {
    return null;
  }
  const client = Array.isArray(data.clients) ? data.clients[0] : data.clients;
  return {
    id: data.id,
    clientId: data.client_id,
    campaign: relationName(data.campaigns),
    treatment: relationName(data.services),
    client,
  };
}

async function attachOfferToExistingLead(supabase, centerId, existing, mapped) {
  const leadId = existing?.id;
  if (!leadId) {
    return;
  }
  const [campaignId, serviceId] = await Promise.all([
    ensureCampaign(supabase, centerId, mapped.campaign),
    ensureService(supabase, centerId, mapped.treatment),
  ]);
  const now = new Date().toISOString();
  const { error: leadError } = await supabase
    .from("leads")
    .update({
      campaign_id: campaignId,
      service_id: serviceId,
      updated_at: now,
      last_activity_at: now,
    })
    .eq("id", leadId);
  if (leadError) {
    throw new Error(leadError.message);
  }

  const label = mapped.campaign || mapped.treatment || "nouvelle offre";
  const { error: eventError } = await supabase.from("lead_events").insert({
    center_id: centerId,
    lead_id: leadId,
    event_type: "offer",
    from_value: mapped.campaign || null,
    to_value: mapped.treatment || mapped.campaign || null,
    note: `Inscription : ${label}.`,
  });
  if (eventError) {
    throw new Error(eventError.message);
  }

  if (existing.clientId) {
    const patch = {};
    if (!existing.client?.email && mapped.email) {
      patch.email = mapped.email;
    }
    if (!existing.client?.phone && mapped.phone) {
      patch.phone = mapped.phone;
    }
    if (!existing.client?.last_name && mapped.lastName) {
      patch.last_name = mapped.lastName;
    }
    if (Object.keys(patch).length > 0) {
      const { error: clientError } = await supabase
        .from("clients")
        .update({ ...patch, updated_at: now })
        .eq("id", existing.clientId);
      if (clientError) {
        throw new Error(clientError.message);
      }
    }
  }
}

async function findExistingLeadByPhone(supabase, centerId, phone) {
  const last9 = String(phone || "").replace(/[^\d]/g, "").slice(-9);

  if (!last9) {
    return null;
  }

  const { data, error } = await supabase
    .from("clients")
    .select("id,phone")
    .eq("center_id", centerId)
    .order("created_at", { ascending: false })
    .limit(400);

  if (error) {
    throw new Error(error.message);
  }

  const client = (data ?? []).find(
    (row) => String(row.phone || "").replace(/[^\d]/g, "").slice(-9) === last9,
  );

  if (!client?.id) {
    return null;
  }

  const { data: lead, error: leadError } = await supabase
    .from("leads")
    .select("id")
    .eq("center_id", centerId)
    .eq("client_id", client.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (leadError) {
    throw new Error(leadError.message);
  }

  return lead?.id ?? null;
}

function createServiceClient() {
  const { wrapCenterSettingsClient } = require("../seya/guard-center-update");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    throw new Error("Missing Supabase service configuration");
  }

  return wrapCenterSettingsClient(createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  }));
}

async function createClientRecord(supabase, centerId, lead, sourceId, campaignId) {
  const { data, error } = await supabase
    .from("clients")
    .insert({
      center_id: centerId,
      first_name: lead.firstName || "Prospect",
      last_name: lead.lastName || "",
      phone: lead.phone || null,
      email: lead.email || null,
      postal_code: lead.postalCode || null,
      source_id: sourceId,
      campaign_id: campaignId,
      status: "prospect",
    })
    .select("id")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return data.id;
}

async function ensureLeadSource(supabase, centerId, name) {
  const slug = slugify(name);
  const { data: existing, error: existingError } = await supabase
    .from("lead_sources")
    .select("id")
    .eq("center_id", centerId)
    .eq("slug", slug)
    .maybeSingle();

  if (existingError) {
    throw new Error(existingError.message);
  }

  if (existing?.id) {
    return existing.id;
  }

  const { data, error } = await supabase
    .from("lead_sources")
    .insert({ center_id: centerId, name, slug, is_organic: false })
    .select("id")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return data.id;
}

async function ensureCampaign(supabase, centerId, name) {
  const normalizedName = name?.trim() || "Meta Lead Ads";
  const { data: existing, error: existingError } = await supabase
    .from("campaigns")
    .select("id")
    .eq("center_id", centerId)
    .eq("name", normalizedName)
    .maybeSingle();

  if (existingError) {
    throw new Error(existingError.message);
  }

  if (existing?.id) {
    return existing.id;
  }

  const { data, error } = await supabase
    .from("campaigns")
    .insert({ center_id: centerId, name: normalizedName, is_active: true })
    .select("id")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return data.id;
}

async function ensureService(supabase, centerId, name) {
  const normalizedName = name?.trim() || "Soin à préciser";
  const { data: existing, error: existingError } = await supabase
    .from("services")
    .select("id")
    .eq("center_id", centerId)
    .eq("name", normalizedName)
    .maybeSingle();

  if (existingError) {
    throw new Error(existingError.message);
  }

  if (existing?.id) {
    return existing.id;
  }

  const { data, error } = await supabase
    .from("services")
    .insert({
      center_id: centerId,
      name: normalizedName,
      duration_minutes: 60,
      price_ttc: 0,
      is_public: false,
      requires_room: false,
    })
    .select("id")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return data.id;
}

function flattenFields(raw, prefix = "") {
  const result = {};

  if (raw == null) {
    return result;
  }

  if (typeof raw === "string") {
    const text = skipPlaceholder(raw.trim());
    if (!text) {
      return result;
    }
    if (prefix) {
      result[normalizeFieldName(prefix)] = text;
    }
    if (
      (text.startsWith("{") && text.endsWith("}")) ||
      (text.startsWith("[") && text.endsWith("]"))
    ) {
      try {
        Object.assign(result, flattenFields(JSON.parse(text), prefix));
      } catch {
        // keep the raw string
      }
    }
    return result;
  }

  if (typeof raw === "number" || typeof raw === "boolean") {
    if (prefix) {
      result[normalizeFieldName(prefix)] = String(raw).trim();
    }
    return result;
  }

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (isFieldPair(item)) {
        const name = fieldPairName(item);
        const value = fieldPairValue(item);
        Object.assign(result, flattenFields(value, name));
        if (prefix) {
          Object.assign(result, flattenFields(value, `${prefix}.${name}`));
        }
        continue;
      }

      Object.assign(result, flattenFields(item, prefix));
    }
    return result;
  }

  if (typeof raw === "object") {
    if (isFieldPair(raw)) {
      const name = fieldPairName(raw);
      const value = fieldPairValue(raw);
      Object.assign(result, flattenFields(value, name));
      if (prefix) {
        Object.assign(result, flattenFields(value, `${prefix}.${name}`));
      }
      return result;
    }

    for (const [key, value] of Object.entries(raw)) {
      // Tags Systeme.io { id, name } : jamais lus comme nom du prospect.
      if (normalizeFieldName(key) === "tags" && Array.isArray(value)) {
        const tags = value
          .map((tag) => (tag && typeof tag === "object" ? tag.name : tag))
          .filter((tag) => tag != null && String(tag).trim())
          .join(", ");
        if (tags) {
          result[normalizeFieldName(prefix ? `${prefix}.tags` : "tags")] = tags;
        }
        continue;
      }
      Object.assign(result, flattenFields(value, prefix ? `${prefix}.${key}` : key));
      if (value != null && (typeof value === "string" || typeof value === "number")) {
        const text = skipPlaceholder(value);
        if (!text) {
          continue;
        }
        const short = normalizeFieldName(key);
        if (!prefix) {
          result[short] = text;
        } else if (shouldPromoteNestedField(prefix, short) && !result[short]) {
          result[short] = text;
        }
      }
    }
  }

  return result;
}

/** Non au téléphone : Seya n'envoie pas son message d'accueil. */
function seyaWelcomeSkip(lead, welcomeOff) {
  if (!lead?.phone) {
    return "no_phone";
  }
  if (welcomeOff) {
    return "welcome_disabled";
  }
  if (lead.callConsent === "non") {
    return "call_refused";
  }
  return "";
}

// ?welcome=0 : aucun WhatsApp d'accueil Seya (ajout manuel d'anciens prospects).
function isNoFlag(value) {
  return ["0", "false", "non", "no", "off"].includes(String(value ?? "").trim().toLowerCase());
}

// ?doublon=ignorer : un numéro déjà présent dans le centre ne crée pas de nouvelle fiche.
function isYesFlag(value) {
  return ["1", "true", "oui", "yes", "ignorer", "ignore", "skip"].includes(
    String(value ?? "").trim().toLowerCase(),
  );
}

function isFileImport(payload, query) {
  const flag = String(firstValue(query?.import, payload?.import) || "").trim().toLowerCase();
  if (["1", "true", "oui", "fichier", "file"].includes(flag)) {
    return true;
  }
  const raw = String(
    firstValue(query?.source, query?.origin, payload?.source, payload?.origin) || "",
  )
    .trim()
    .toLowerCase();
  return /^import\b/.test(raw);
}

function resolveIncomingSource(payload, query, fallback = "Facebook", req) {
  const raw = firstValue(
    query?.source,
    query?.origin,
    payload?.source,
    payload?.origin,
    payload?.via,
  );
  const needle = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (/systeme/.test(needle)) {
    return "Systeme.io";
  }
  if (/landing|vercel/.test(needle)) {
    return "Landing";
  }
  if (/bookea/.test(needle)) {
    return "Bookea";
  }
  if (/make/.test(needle)) {
    return "Make";
  }
  if (/savemyleads|save.?my.?leads/.test(needle)) {
    return "SaveMyLeads";
  }
  if (/facebook|meta/.test(needle)) {
    return "Facebook";
  }

  const ua = String(
    req?.headers?.["user-agent"] ||
      req?.headers?.["User-Agent"] ||
      payload?.user_agent ||
      "",
  );
  if (/savemyleads|save.?my.?leads/i.test(ua)) {
    return "SaveMyLeads";
  }

  const label = String(raw || fallback || "Facebook").trim();
  return label || "Facebook";
}

function buildLeadNote(lead, options = {}) {
  return [
    "Lead reçu via webhook Bookea.",
    options.sourceName ? `Source : ${options.sourceName}.` : null,
    options.importTool ? `Import : ${options.importTool}.` : null,
    lead.offer ? `Offre : ${lead.offer}.` : null,
    lead.treatment ? `Axe : ${lead.treatment}.` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

function isAffiliateField(key) {
  return /affiliate/.test(String(key || "").toLowerCase());
}

function isOwnerEmailField(key) {
  const needle = String(key || "").toLowerCase();
  if (!/email|mail/.test(needle)) {
    return false;
  }
  return /affiliate|account|owner|from_email|connected|workspace/.test(needle);
}

function looksLikeEmail(value) {
  const text = skipPlaceholder(value);
  if (!text) {
    return "";
  }
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? text : "";
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function affiliateEmailsFrom(fields) {
  return new Set(
    Object.entries(fields || {})
      .filter(([key, value]) => isAffiliateField(key) && /email/.test(key) && value)
      .map(([, value]) => normalizeEmail(value)),
  );
}

function ownerEmailsFromPayload(fields) {
  return new Set(
    Object.entries(fields || {})
      .filter(([key, value]) => isOwnerEmailField(key) && value)
      .map(([, value]) => normalizeEmail(value))
      .filter(Boolean),
  );
}

function ownerEmailsFromCenter(center) {
  const settings =
    center?.settings && typeof center.settings === "object" ? center.settings : {};
  return new Set(
    [
      center?.email,
      settings.email,
      settings.center?.email,
      settings.centerProfile?.supportEmail,
      settings.seya?.centerProfile?.supportEmail,
    ]
      .map((value) => normalizeEmail(value))
      .filter(Boolean),
  );
}

function rejectOwnerEmail(email, blocked) {
  const value = String(email || "").trim();
  if (!value) {
    return "";
  }
  if (blocked && typeof blocked.has === "function" && blocked.has(normalizeEmail(value))) {
    return "";
  }
  return value;
}

async function staffEmailsForCenter(supabase, center) {
  const emails = ownerEmailsFromCenter(center);
  if (center?.owner_profile_id) {
    const { data: owner } = await supabase
      .from("profiles")
      .select("email")
      .eq("id", center.owner_profile_id)
      .maybeSingle();
    const email = normalizeEmail(owner?.email);
    if (email) {
      emails.add(email);
    }
  }
  const { data: members } = await supabase
    .from("center_members")
    .select("profiles(email)")
    .eq("center_id", center.id)
    .eq("is_active", true);
  for (const row of members || []) {
    const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
    const email = normalizeEmail(profile?.email);
    if (email) {
      emails.add(email);
    }
  }
  return emails;
}

async function ownerEmailsForCenter(supabase, center, fields) {
  const emails = new Set([
    ...ownerEmailsFromPayload(fields),
    ...(await staffEmailsForCenter(supabase, center)),
  ]);
  return emails;
}

function pickLeadEmail(fields, extraBlocked) {
  const blocked = new Set([
    ...affiliateEmailsFrom(fields),
    ...ownerEmailsFromPayload(fields),
    ...(extraBlocked || []),
  ]);
  const candidates = [
    pickExact(fields, ["contact_email", "payload_contact_email"]),
    pickExact(fields, [
      "email",
      "email_address",
      "mail",
      "e_mail",
      "courriel",
      "adresse_email",
    ]),
    pickExact(fields, ["user_email"]),
    pickLeadValue(fields, ["member_email"]),
    pickLeadValue(fields, ["email", "email_address", "mail"]),
  ];

  for (const candidate of candidates) {
    const email = rejectOwnerEmail(looksLikeEmail(candidate), blocked);
    if (email) {
      return email;
    }
  }

  return "";
}

function pick(fields, names) {
  return pickLeadValue(fields, names);
}

function pickLeadValue(fields, names) {
  const keys = Object.keys(fields || {}).filter(
    (key) => !isAffiliateField(key) && !isPhysicalAddressKey(key),
  );
  const preferred = keys.filter((key) => /(?:^|_)(member|contact)(?:_|$)/.test(key));
  const blockedNames = affiliateNamesFrom(fields);

  for (const name of names) {
    for (const group of [preferred, keys]) {
      if (fields[name] && group.includes(name)) {
        const value = skipPlaceholder(fields[name]);
        if (
          value &&
          !looksLikeJsonBlob(value) &&
          !blockedNames.has(normalizeNameValue(value))
        ) {
          return value;
        }
      }
      const matches = group.filter(
        (key) =>
          key === name || key.endsWith(`_${name}`) || key.endsWith(`.${name}`),
      );
      for (const match of matches) {
        if (isAccountEmailLookup(name) && isOwnerEmailField(match)) {
          continue;
        }
        const value = skipPlaceholder(fields[match]);
        if (
          value &&
          !looksLikeJsonBlob(value) &&
          !blockedNames.has(normalizeNameValue(value))
        ) {
          return value;
        }
      }
    }
  }

  return "";
}

function pickedField(fields, key, names) {
  const value = pickLeadValue(fields, names);
  return value ? { [key]: value } : {};
}

function normalizeNameValue(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function affiliateNamesFrom(fields) {
  return new Set(
    Object.entries(fields || {})
      .filter(([key, value]) => isAffiliateField(key) && /name/.test(key) && value)
      .map(([, value]) => normalizeNameValue(value)),
  );
}

function pickUseful(fields, names) {
  const keys = Object.keys(fields || {});
  for (const name of names) {
    const direct = fields[name];
    if (direct && !isJunkIncoming(direct) && !isPlaceholderValue(direct)) {
      return String(direct).trim();
    }
    const match = keys.find(
      (key) => key === name || key.endsWith(`_${name}`) || key.endsWith(`.${name}`),
    );
    if (
      match &&
      fields[match] &&
      !isJunkIncoming(fields[match]) &&
      !isPlaceholderValue(fields[match])
    ) {
      return String(fields[match]).trim();
    }
  }

  return "";
}

function isPhysicalAddressKey(key) {
  const name = String(key || "");
  if (/(email|mail|e_mail)/.test(name)) {
    return false;
  }
  return /(^|_)(adresse|address|street|rue|zipcode|postcode|country)(_|$)/.test(name);
}

function pickPostalCode(fields) {
  const code =
    pickUseful(fields, [
      "postal_code",
      "post_code",
      "postcode",
      "code_postal",
      "zip",
      "zipcode",
      "cp",
    ]) ||
    peelPostalCode(
      pickUseful(fields, [
        "commentaire",
        "comment",
        "note",
        "notes",
        "message",
        "infos",
      ]),
    ).postalCode;
  const text = String(code || "").trim();
  if (!text || looksLikeConsentValue(text)) {
    return "";
  }
  return text;
}

function peelPostalCode(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/^(.*?)[\s,_-]*(\d{5})$/);
  if (!match || !String(match[1] || "").trim()) {
    return { text: raw, postalCode: "" };
  }
  return { text: String(match[1]).trim(), postalCode: match[2] };
}

function consentNeedle(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[.,;:!?]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** OUI / NON / OUI/NON : le champ Adresse Systeme.io sert au consentement, pas à une rue. */
function looksLikeConsentValue(value) {
  const needle = consentNeedle(value);
  if (!needle || needle.length > 40) {
    return false;
  }
  return /^(oui|non|yes|no|ok)([ /_.-]*(oui|non|yes|no))?$/.test(needle);
}

function consentAnswerLabel(value) {
  const needle = consentNeedle(value);
  if (!needle || needle.length > 80) {
    return "";
  }
  if (
    /^oui\s*\/\s*non$/.test(needle) ||
    /^oui[ /_.-]+non$/.test(needle) ||
    /^non[ /_.-]+oui$/.test(needle)
  ) {
    return "OUI/NON";
  }
  if (
    /^(oui|yes|ok|true|1|on)\b/.test(needle) ||
    /^(j accepte|jaccepte|accepte)\b/.test(needle)
  ) {
    return "oui";
  }
  if (
    /^(non|no|false|0|off)\b/.test(needle) ||
    /^(je refuse|refuse|pas d accord)\b/.test(needle)
  ) {
    return "non";
  }
  return "";
}

function exactYesNo(value) {
  const needle = consentNeedle(value);
  if (/^(oui|yes)$/.test(needle)) {
    return "oui";
  }
  if (/^(non|no)$/.test(needle)) {
    return "non";
  }
  return "";
}

function isConsentFieldKey(key) {
  const name = String(key || "").toLowerCase();
  return /(^|[._])(adresse|address|street|rue|consent\w*|opt_?in|optin|recontact\w*|rappel\w*|accepte\w*|appel\w*|message_opt\w*|oui_ou_non|oui_non)([._]|$)/.test(
    name,
  );
}

function isConsentCarrierKey(key) {
  const name = String(key || "").toLowerCase();
  if (isConsentFieldKey(name)) {
    return false;
  }
  return /(email|e_mail|mail|phone|telephone|tel|mobile|prenom|nom|name|first|last|surname|fullname|ville|city|zip|postal|postcode|country|pays|offre|offer|campaign|campagne|source|form|page|comment|note|message|zone|tag|url|date)/.test(
    name,
  );
}

function consentAnswerFromFields(fields) {
  let exactOnOtherField = "";
  for (const [key, value] of Object.entries(fields || {})) {
    const label = consentAnswerLabel(value);
    if (label !== "oui" && label !== "non") {
      continue;
    }
    if (isConsentFieldKey(key)) {
      return label;
    }
    if (!exactOnOtherField && !isConsentCarrierKey(key)) {
      exactOnOtherField = exactYesNo(value);
    }
  }
  return exactOnOtherField;
}

function humanizeLeadText(value) {
  return String(value || "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pickLeadComment(fields) {
  const direct = pickUseful(fields, [
    "commentaire",
    "comment",
    "note",
    "notes",
    "message",
    "infos",
    "information",
    "details",
  ]);
  const zone = pickUseful(fields, [
    "zone",
    "zone_prioritaire",
    "quelle_zone",
  ]);
  const postalCode = pickUseful(fields, [
    "postal_code",
    "post_code",
    "postcode",
    "code_postal",
    "zip",
    "zipcode",
    "cp",
  ]);
  const peeled = peelPostalCode(direct);
  const commentWord = looksLikeConsentValue(direct) ? humanizeLeadText(direct) : "";
  const zoneSource = zone || (commentWord ? "" : peeled.text);
  const zoneText = looksLikeConsentValue(zoneSource) ? "" : humanizeLeadText(zoneSource);
  const code =
    looksLikeConsentValue(postalCode || peeled.postalCode)
      ? ""
      : postalCode || peeled.postalCode;
  const parts = [];
  if (commentWord) {
    parts.push(commentWord);
  }
  if (zoneText) {
    parts.push(/^zone\s*:/i.test(zoneText) ? zoneText : `Zone : ${zoneText}`);
  }
  if (code && !parts.join(" ").includes(code)) {
    parts.push(`Code postal : ${code}`);
  }
  return parts.join("\n").trim();
}

function pickOffer(fields) {
  const preferred = pickUseful(fields, [
    "offre",
    "offer_title",
    "payload_offer_title",
    "offer_name",
    "titre_offre",
    "offer",
    "ad_offer",
  ]);
  if (preferred) {
    return preferred;
  }

  const keys = Object.keys(fields || {});
  const match = keys.find((key) =>
    /(^|_)(offre|offer_title|payload_offer_title|titre_offre|offer_name)(_|$)/.test(
      key,
    ),
  );
  if (match && fields[match] && !isJunkIncoming(fields[match])) {
    return String(fields[match]).trim();
  }

  return "";
}

function queryFields(query) {
  if (!query || typeof query !== "object") {
    return {};
  }

  const result = {};
  for (const [key, value] of Object.entries(query)) {
    if (
      key === "center" ||
      key === "center_slug" ||
      key === "welcome" ||
      key === "doublon" ||
      key === "notify"
    ) {
      continue;
    }
    const text = Array.isArray(value) ? value[0] : value;
    if (isPlaceholderValue(text)) {
      continue;
    }
    result[key] = text;
  }
  return result;
}

function isAccountEmailLookup(name) {
  return /^(email|email_address|mail)$/.test(String(name || ""));
}

function shouldPromoteNestedField(prefix, short) {
  const root = String(prefix || "")
    .split(/[._]/)
    .filter(Boolean)[0];
  if (/^(account|owner|affiliate|workspace)$/i.test(root || "")) {
    return false;
  }
  if (short !== "name") {
    return true;
  }
  const last = String(prefix || "")
    .split(/[._]/)
    .filter(Boolean)
    .pop();
  return /^\d+$/.test(last || "");
}

function isFieldPair(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return false;
  }
  const name = fieldPairName(item);
  return Boolean(name) && fieldPairValue(item) != null;
}

function fieldPairName(item) {
  const name =
    item.slug ?? item.name ?? item.key ?? item.label ?? item.question ?? item.field ?? item.fieldName;
  return name == null ? "" : String(name).trim();
}

function fieldPairValue(item) {
  if ("value" in item) return item.value;
  if ("values" in item) return item.values;
  if ("answer" in item) return item.answer;
  if ("title" in item) return item.title;
  return null;
}

function normalizeFieldName(name) {
  return String(name)
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function splitName(fullName) {
  const parts = String(fullName).trim().split(/\s+/).filter(Boolean);

  if (parts.length <= 1) {
    return { firstName: parts[0] || "Prospect", lastName: "Meta" };
  }

  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(" "),
  };
}

function slugify(value) {
  return String(value)
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function firstValue(...values) {
  for (const value of values) {
    const resolved = Array.isArray(value) ? value[0] : value;
    if (resolved != null && String(resolved).trim()) {
      return String(resolved).trim().toLowerCase();
    }
  }

  return "";
}

module.exports.seyaWelcomeSkip = seyaWelcomeSkip;
module.exports.mapIncomingLead = mapIncomingLead;
module.exports.resolveIncomingSource = resolveIncomingSource;
module.exports.leadOrigin = leadOrigin;
module.exports.applyCenterOfferRoute = applyCenterOfferRoute;
module.exports.withSystemeIoAxis = withSystemeIoAxis;
module.exports.importPostedLead = importPostedLead;
module.exports.incomingLeadFields = incomingLeadFields;
module.exports.extractLooseContact = extractLooseContact;
module.exports.payloadFromBody = payloadFromBody;
module.exports.findRecentSameSubmission = findRecentSameSubmission;
module.exports.unwrapLeadPayload = unwrapLeadPayload;
module.exports.rejectOwnerEmail = rejectOwnerEmail;
module.exports.ownerEmailsFromCenter = ownerEmailsFromCenter;
module.exports.ownerEmailsFromPayload = ownerEmailsFromPayload;
module.exports.isFileImport = isFileImport;
module.exports.incomingHasNewOffer = incomingHasNewOffer;
