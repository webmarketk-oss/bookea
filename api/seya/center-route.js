const { last9Phone, persistableConversations, mergeSeyaConversationLists } = require("./conversation-key");
const { patchCenterSeya } = require("./settings-write");
const {
  centersWithPhoneThread,
  removeMovedThreads,
  withConversationSource,
} = require("./conversation-source");

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function exactPhoneRows(rows, last9) {
  const wanted = String(last9 || "");
  if (wanted.length < 9) {
    return [];
  }
  return (rows || []).filter((row) => last9Phone(row?.phone) === wanted);
}

function phoneQuery(phone, last9) {
  return `phone.eq.${phone},phone.eq.0${last9},phone.eq.33${last9},phone.ilike.%${last9}%`;
}

function addHome(index, last9, home) {
  const key = String(last9 || "");
  if (key.length < 9 || !home?.centerId) {
    return;
  }
  const list = index.get(key) || [];
  const existing = list.find((item) => item.centerId === home.centerId);
  if (existing) {
    if (String(home.at || "") > String(existing.at || "")) {
      existing.at = home.at;
    }
    existing.clientId = existing.clientId || home.clientId;
    if (!existing.leadId && home.leadId) {
      existing.leadId = home.leadId;
      existing.arrivalRow = home.row || existing.arrivalRow;
    }
    existing.row = home.row || existing.row;
    return;
  }
  list.push(home.leadId ? { ...home, arrivalRow: home.row } : home);
  index.set(key, list);
}

function pickPhoneHome(homes, { preferCenterId } = {}) {
  const list = (homes || []).filter((item) => item?.centerId);
  if (!list.length) {
    return null;
  }
  if (preferCenterId && list.some((item) => item.centerId === preferCenterId)) {
    return list.find((item) => item.centerId === preferCenterId);
  }
  return [...list].sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")))[0];
}

function stampCenter(conversation, centerId) {
  if (!conversation || typeof conversation !== "object") {
    return conversation;
  }
  return { ...conversation, centerId };
}

function conversationsForCenter(list, centerId) {
  const id = String(centerId || "");
  return (Array.isArray(list) ? list : [])
    .filter((item) => {
      const cid = String(item?.centerId || "").trim();
      return !cid || cid === id;
    })
    .map((item) => stampCenter(item, id));
}

function filterOwnedConversations(list, centerId, ownedPhones) {
  const owned = ownedPhones instanceof Set ? ownedPhones : new Set();
  const scoped = conversationsForCenter(list, centerId);
  if (owned.size === 0) {
    return scoped;
  }
  return scoped.filter((item) => {
    const key = last9Phone(item.phone);
    if (key.length < 9) {
      return true;
    }
    return owned.has(key);
  });
}

const OWNED_PHONE_PAGE = 1000;

// PostgREST ne renvoie que 1000 lignes sans pagination : au-delà, un vrai prospect
// du centre disparaissait de Seya alors que sa fiche et son WhatsApp étaient là.
async function readAllRows(makeQuery) {
  const rows = [];
  for (let from = 0; ; from += OWNED_PHONE_PAGE) {
    const query = makeQuery();
    if (!query) {
      return null;
    }
    const paged = typeof query.range === "function" && typeof query.order === "function";
    const { data, error } = await (paged
      ? query.order("id").range(from, from + OWNED_PHONE_PAGE - 1)
      : query);
    if (error) {
      return null;
    }
    const page = data || [];
    rows.push(...page);
    if (!paged || page.length < OWNED_PHONE_PAGE) {
      return rows;
    }
  }
}

async function loadOwnedPhones(supabase, centerId) {
  const [clients, leads] = await Promise.all([
    readAllRows(() =>
      supabase
        .from("clients")
        .select("id,phone")
        .eq("center_id", centerId)
        .is("merged_into_client_id", null),
    ),
    readAllRows(() =>
      supabase
        .from("leads")
        .select("id,client_id,clients(phone)")
        .eq("center_id", centerId),
    ),
  ]);
  const owned = new Set();
  for (const row of [...(clients || []), ...withClientPhone(leads, [])]) {
    const key = last9Phone(row.phone);
    if (key.length >= 9) {
      owned.add(key);
    }
  }
  return owned;
}

function planRehome(centerLists, ownership) {
  const kept = new Map();
  const moved = [];

  for (const [centerId] of centerLists) {
    kept.set(centerId, []);
  }

  for (const [centerId, conversations] of centerLists) {
    for (const item of conversations || []) {
      if (!item || typeof item !== "object") {
        continue;
      }
      const last9 = last9Phone(item.phone);
      const homes = last9 ? ownership.get(last9) || [] : [];
      const dest = pickPhoneHome(homes, { preferCenterId: centerId });
      const target = dest?.centerId || centerId;
      const stamped = stampCenter(item, target);
      if (!kept.has(target)) {
        kept.set(target, []);
      }
      kept.get(target).push(stamped);
      if (target !== centerId) {
        moved.push({
          phone: last9,
          from: centerId,
          to: target,
          name: [item.firstName, item.lastName].filter(Boolean).join(" "),
        });
      }
    }
  }

  const involved = new Set();
  for (const item of moved) {
    involved.add(item.from);
    involved.add(item.to);
  }

  const updates = [];
  for (const [centerId, conversations] of kept) {
    const original = centerLists.get(centerId) || [];
    const next = persistableConversations(
      mergeSeyaConversationLists(conversations),
    );
    const stampNeeded = (original || []).some(
      (item) => String(item?.centerId || "") !== String(centerId),
    );
    if (involved.has(centerId) || stampNeeded || original.length !== next.length) {
      updates.push({ centerId, conversations: next });
    }
  }

  return { updates, moved };
}

// Une cliente peut avoir plusieurs fiches : on garde la fiche en cours (hors Doublon, la plus récente).
function currentLeadFirst(a, b) {
  const doublon = (row) => (/^doublon$/i.test(String(row?.status || "").trim()) ? 1 : 0);
  if (doublon(a) !== doublon(b)) {
    return doublon(a) - doublon(b);
  }
  return String(b?.created_at || "").localeCompare(String(a?.created_at || ""));
}

function ownershipFromRows({ clients, leads } = {}) {
  const index = new Map();
  for (const row of clients || []) {
    const last9 = last9Phone(row.phone);
    addHome(index, last9, {
      centerId: row.center_id,
      clientId: row.id,
      leadId: null,
      at: row.updated_at || "",
      row,
    });
  }
  for (const row of [...(leads || [])].sort(currentLeadFirst)) {
    const last9 = last9Phone(row.phone);
    addHome(index, last9, {
      centerId: row.center_id,
      clientId: row.client_id || null,
      leadId: row.id,
      at: row.last_activity_at || row.updated_at || "",
      row,
    });
  }
  return index;
}

async function loadPhoneHomes(supabase, phone) {
  const last9 = last9Phone(phone);
  if (last9.length < 9) {
    return [];
  }
  const { data: clients, error: clientError } = await supabase
    .from("clients")
    .select("id,center_id,first_name,last_name,phone,updated_at")
    .is("merged_into_client_id", null)
    .or(phoneQuery(phone, last9))
    .limit(40);
  if (clientError) {
    throw new Error(clientError.message);
  }
  const matched = exactPhoneRows(clients, last9);
  if (!matched.length) {
    return [];
  }
  const { data: leads, error: leadError } = await supabase
    .from("leads")
    .select(
      "id,center_id,client_id,status,next_action,recall_date,service_id,created_at,updated_at,last_activity_at,campaigns(name)",
    )
    .in(
      "client_id",
      matched.map((row) => row.id),
    )
    .limit(40);
  if (leadError) {
    throw new Error(leadError.message);
  }
  const index = ownershipFromRows({
    clients: matched,
    leads: withClientPhone(leads, matched),
  });
  return index.get(last9) || [];
}

// leads n’a pas de colonne phone : le numéro vit sur la fiche client.
function withClientPhone(leads, clients) {
  const phoneByClient = new Map(
    (clients || []).map((row) => [String(row.id), row.phone || ""]),
  );
  return (leads || []).map((row) => ({
    ...row,
    phone:
      phoneByClient.get(String(row.client_id || "")) ||
      (Array.isArray(row.clients) ? row.clients[0]?.phone : row.clients?.phone) ||
      "",
  }));
}

function pickArrivalHome(homes) {
  const list = (homes || []).filter((item) => item?.centerId);
  if (!list.length) {
    return null;
  }
  return [...list].sort((a, b) =>
    currentLeadFirst(a.arrivalRow || a.row, b.arrivalRow || b.row),
  )[0];
}

async function resolveCenterFromPhone(supabase, phone, { preferCenterId } = {}) {
  const last9 = last9Phone(phone);
  if (last9.length < 9) {
    return null;
  }
  const homes = await loadPhoneHomes(supabase, phone);
  const preferred =
    preferCenterId && homes.some((item) => item.centerId === preferCenterId)
      ? pickPhoneHome(homes, { preferCenterId })
      : null;
  // Sans fil déjà en cours dans un centre qui possède le numéro, l'arrivée
  // suit le lead de CE centre (Doublon déjà écarté), pas la fiche jumelle
  // mise à jour le plus récemment.
  const home = preferred || pickArrivalHome(homes);
  if (!home) {
    return null;
  }

  const { sanitizePersonName } = require("../../lib/seya-person-name");
  let firstName = "bonjour";
  let lastName = "";
  let clientPhone = phone;
  let clientId = home.clientId || null;
  let treatment = "";
  let campaign = "";
  let status = "Nouveau";
  let recall_date = "";
  let latestComment = "";
  let crmLoaded = false;
  let serviceId = null;

  if (home.clientId) {
    const { data: client } = await supabase
      .from("clients")
      .select("id,center_id,first_name,last_name,phone")
      .eq("id", home.clientId)
      .maybeSingle();
    if (client) {
      const person = sanitizePersonName(client.first_name, client.last_name);
      firstName = person.firstName || firstName;
      lastName = person.lastName;
      clientPhone = client.phone || clientPhone;
      clientId = client.id;
    }
  }

  const leadId = home.leadId;
  if (leadId) {
    const { data: lead, error: leadError } = await supabase
      .from("leads")
      .select(
        "id,center_id,client_id,status,recall_date,latest_comment,service_id,campaigns(name),clients(phone)",
      )
      .eq("id", leadId)
      .eq("center_id", home.centerId)
      .maybeSingle();
    if (leadError) {
      console.error("[seya/center-route] lead", leadId, leadError.message);
    }
    if (lead) {
      crmLoaded = true;
      status = lead.status || status;
      recall_date = lead.recall_date || "";
      latestComment = String(lead.latest_comment || "").trim();
      serviceId = lead.service_id || null;
      campaign = Array.isArray(lead.campaigns)
        ? lead.campaigns[0]?.name || ""
        : lead.campaigns?.name || "";
      clientId = lead.client_id || clientId;
      clientPhone =
        (Array.isArray(lead.clients) ? lead.clients[0]?.phone : lead.clients?.phone) ||
        clientPhone;
    }
  }

  if (serviceId) {
    const { data: service } = await supabase
      .from("services")
      .select("name")
      .eq("id", serviceId)
      .maybeSingle();
    treatment = service?.name || "";
  }

  return {
    centerId: home.centerId,
    clientId,
    leadId: leadId || clientId,
    firstName,
    lastName,
    phone: clientPhone,
    treatment,
    campaign,
    status,
    recall_date,
    latestComment,
    crmLoaded,
  };
}

async function loadOwnershipIndex(supabase) {
  const [{ data: clients, error: clientError }, { data: leads, error: leadError }] =
    await Promise.all([
      supabase
        .from("clients")
        .select("id,center_id,phone,updated_at")
        .is("merged_into_client_id", null),
      supabase
        .from("leads")
        .select("id,center_id,client_id,status,created_at,last_activity_at,updated_at,clients(phone)"),
    ]);
  if (clientError) {
    throw new Error(clientError.message);
  }
  if (leadError) {
    throw new Error(leadError.message);
  }
  return ownershipFromRows({ clients, leads: withClientPhone(leads, clients) });
}

// Formats saisis courants : 0672675888, +33672675888, 06 72 67 58 88, 06.72.67.58.88, 06-72-67-58-88.
function phoneTextPatterns(last9) {
  const digits = String(last9 || "");
  const parts = [digits[0], ...(digits.slice(1).match(/.{2}/g) || [])];
  return [digits, parts.join(" "), parts.join("."), parts.join("-")];
}

function phoneThreadFilter(last9, targetCenterId) {
  return [
    `id.eq.${targetCenterId}`,
    ...phoneTextPatterns(last9).map(
      (pattern) => `settings->seya->>conversations.ilike."*${pattern}*"`,
    ),
  ].join(",");
}

async function loadCenterConversationLists(supabase, { last9, targetCenterId } = {}) {
  let query = supabase.from("centers").select("id,settings");
  if (last9 && targetCenterId) {
    // Centres basculés sur la table : le numéro n'apparaît plus dans le bloc des réglages.
    const tableCenters = await centersWithPhoneThread(supabase, last9);
    const filter = [
      phoneThreadFilter(last9, targetCenterId),
      ...tableCenters.map((id) => `id.eq.${id}`),
    ].join(",");
    query = query.or(filter);
  }
  const { data: centers, error } = await query;
  if (error) {
    if (last9 && targetCenterId) {
      console.error("[seya/center-route] phone prefilter", error.message);
      return loadCenterConversationLists(supabase);
    }
    throw new Error(error.message);
  }
  const lists = new Map();
  const settingsById = new Map();
  for (const center of centers || []) {
    const settings = asRecord(center.settings);
    const seya = asRecord(
      await withConversationSource(supabase, center.id, asRecord(settings.seya)),
    );
    lists.set(center.id, Array.isArray(seya.conversations) ? seya.conversations : []);
    settingsById.set(center.id, { settings, seya });
  }
  return { lists, settingsById };
}

async function applyRehomeUpdates(supabase, settingsById, planned) {
  for (const update of planned.updates) {
    if (!settingsById.get(update.centerId)) {
      continue;
    }
    await patchCenterSeya(supabase, update.centerId, (seya) => ({
      ...seya,
      conversations: update.conversations,
    }));
  }
  if (planned.moved.length) {
    await removeMovedThreads(supabase, planned.moved);
  }
  return planned;
}

async function rehomeMisplacedConversations(supabase) {
  const { lists, settingsById } = await loadCenterConversationLists(supabase);
  const ownership = await loadOwnershipIndex(supabase);
  const planned = planRehome(lists, ownership);
  return applyRehomeUpdates(supabase, settingsById, planned);
}

async function rehomePhoneThread(supabase, phone, targetCenterId) {
  const last9 = last9Phone(phone);
  if (last9.length < 9 || !targetCenterId) {
    return { moved: [] };
  }
  // Seuls les centres où ce numéro apparaît (et le centre visé) peuvent être concernés par le déplacement.
  const { lists, settingsById } = await loadCenterConversationLists(supabase, {
    last9,
    targetCenterId,
  });
  // Propriété réelle (client ou lead). Un fil qui vit dans un centre qui possède
  // le numéro n'est jamais déplacé vers l'autre, même si la cible est forcée.
  // Un fil orphelin (le centre où il est assis ne possède pas le numéro) peut
  // encore rejoindre le centre qui, lui, possède le numéro.
  const homes = await loadPhoneHomes(supabase, phone);
  const ownership = new Map();
  for (const home of homes) {
    addHome(ownership, last9, home);
  }
  const planned = planRehome(lists, ownership);
  if (!planned.moved.length && !planned.updates.length) {
    return planned;
  }
  return applyRehomeUpdates(supabase, settingsById, planned);
}

module.exports = {
  conversationsForCenter,
  exactPhoneRows,
  filterOwnedConversations,
  loadOwnedPhones,
  loadPhoneHomes,
  ownershipFromRows,
  phoneThreadFilter,
  pickArrivalHome,
  pickPhoneHome,
  planRehome,
  rehomeMisplacedConversations,
  rehomePhoneThread,
  resolveCenterFromPhone,
  stampCenter,
};
