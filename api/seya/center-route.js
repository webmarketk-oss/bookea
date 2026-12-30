const { last9Phone, persistableConversations, mergeSeyaConversationLists } = require("./conversation-key");
const { patchCenterSeya } = require("./settings-write");
const {
  centersWithPhoneThread,
  loadPhoneThreads,
  readsFromTable,
  removeMovedThreads,
} = require("./conversation-source");
const { mirrorConversationKey, writeConversationRows } = require("./conversation-mirror");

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
  let updatedAt = "";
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
        "id,center_id,client_id,status,recall_date,latest_comment,service_id,updated_at,campaigns(name),clients(phone)",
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
      updatedAt = String(lead.updated_at || "");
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
    updatedAt,
  };
}

// Formats saisis courants : 0672675888, +33672675888, 06 72 67 58 88, 06.72.67.58.88, 06-72-67-58-88.
function phoneTextPatterns(last9) {
  const digits = String(last9 || "");
  const parts = [digits[0], ...(digits.slice(1).match(/.{2}/g) || [])];
  return [digits, parts.join(" "), parts.join("."), parts.join("-")];
}

function phoneThreadFilter(last9, targetCenterId, extraCenterIds = []) {
  const ids = [targetCenterId, ...extraCenterIds]
    .map((id) => String(id || "").trim())
    .filter(Boolean);
  return [
    ...ids.map((id) => `id.eq.${id}`),
    ...phoneTextPatterns(last9).map(
      (pattern) => `settings->seya->>conversations.ilike."*${pattern}*"`,
    ),
  ].join(",");
}

function phoneConversations(list, last9) {
  return (Array.isArray(list) ? list : []).filter(
    (item) => last9Phone(item?.phone) === last9,
  );
}

function mergePhoneConversations(fullList, last9, nextPhoneList) {
  const others = (Array.isArray(fullList) ? fullList : []).filter(
    (item) => last9Phone(item?.phone) !== last9,
  );
  return persistableConversations(
    mergeSeyaConversationLists([...others, ...(nextPhoneList || [])]),
  );
}

async function loadCenterConversationLists(
  supabase,
  { last9, targetCenterId, extraCenterIds = [] } = {},
) {
  if (!last9 || !targetCenterId) {
    throw new Error("rehome_scope_required");
  }
  const tableCenters = await centersWithPhoneThread(supabase, last9);
  const knownIds = [
    ...new Set(
      [targetCenterId, ...extraCenterIds, ...tableCenters]
        .map((id) => String(id || "").trim())
        .filter(Boolean),
    ),
  ];
  const filter = [
    phoneThreadFilter(last9, targetCenterId, extraCenterIds),
    ...tableCenters.map((id) => `id.eq.${id}`),
  ].join(",");
  let { data: centers, error } = await supabase
    .from("centers")
    .select("id,settings")
    .or(filter);
  if (error) {
    const fallback = await supabase
      .from("centers")
      .select("id,settings")
      .in("id", knownIds);
    if (fallback.error) {
      throw new Error(fallback.error.message);
    }
    centers = fallback.data;
  }
  const lists = new Map();
  const settingsById = new Map();
  for (const center of centers || []) {
    const settings = asRecord(center.settings);
    const seya = asRecord(settings.seya);
    lists.set(center.id, Array.isArray(seya.conversations) ? seya.conversations : []);
    settingsById.set(center.id, { settings, seya });
  }
  if (!lists.has(targetCenterId)) {
    lists.set(targetCenterId, []);
  }
  return { lists, settingsById };
}

function mergeLivePhoneConversation(currentList, plannedList, last9, centerId) {
  const live = phoneConversations(currentList, last9).map((item) => stampCenter(item, centerId));
  const plannedPhone = phoneConversations(plannedList, last9).map((item) =>
    stampCenter(item, centerId),
  );
  return mergeSeyaConversationLists(plannedPhone, live);
}

async function loadLiveSettingsPhone(supabase, centerId, last9) {
  const { data, error } = await supabase
    .from("centers")
    .select("id,settings")
    .or(`id.eq.${centerId}`);
  if (error) {
    throw new Error(error.message);
  }
  const row = (Array.isArray(data) ? data : []).find((item) => item.id === centerId);
  const seya = asRecord(asRecord(row?.settings).seya);
  return phoneConversations(seya.conversations, last9);
}

async function mergeLiveSettingsSourceIntoDest(
  supabase,
  last9,
  fromCenterId,
  toCenterId,
  destIsTable,
) {
  const live = (await loadLiveSettingsPhone(supabase, fromCenterId, last9)).map((item) =>
    stampCenter(item, toCenterId),
  );
  if (!live.length) {
    return;
  }
  if (destIsTable) {
    const latest = await loadPhoneThreads(supabase, last9);
    if (latest.failed) {
      throw new Error("rehome_source_reread_failed");
    }
    const dest = latest.rows.find((row) => row.centerId === toCenterId);
    const merged = mergeSeyaConversationLists(
      dest ? [stampCenter(dest.conversation, toCenterId)] : [],
      live,
    );
    const versions = new Map();
    if (dest?.key && dest.updatedAt) {
      versions.set(dest.key, dest.updatedAt);
    }
    const wrote = await writeConversationRows(supabase, toCenterId, versions, merged);
    if (wrote?.conflict) {
      const error = new Error("rehome_write_conflict");
      error.conflict = true;
      throw error;
    }
    if (!wrote?.ok) {
      throw new Error(wrote?.error?.message || "rehome_write_failed");
    }
    return;
  }
  await patchCenterSeya(supabase, toCenterId, (seya) => ({
    ...seya,
    conversations: mergePhoneConversations(
      seya.conversations,
      last9,
      mergeLivePhoneConversation(seya.conversations, live, last9, toCenterId),
    ),
  }));
}

async function reconcileMovedTableThreads(supabase, last9, moved) {
  const latest = await loadPhoneThreads(supabase, last9);
  if (latest.failed) {
    return;
  }
  for (const item of moved || []) {
    const source = latest.rows.find((row) => row.centerId === item.from);
    const settingsLive = (await loadLiveSettingsPhone(supabase, item.from, last9)).map(
      (conversation) => stampCenter(conversation, item.to),
    );
    if (!source && !settingsLive.length) {
      continue;
    }
    const dest = latest.rows.find((row) => row.centerId === item.to);
    const merged = mergeSeyaConversationLists(
      dest ? [stampCenter(dest.conversation, item.to)] : [],
      [
        ...(source ? [stampCenter(source.conversation, item.to)] : []),
        ...settingsLive,
      ],
    );
    const versions = new Map();
    if (dest?.key && dest.updatedAt) {
      versions.set(dest.key, dest.updatedAt);
    }
    const wrote = await writeConversationRows(supabase, item.to, versions, merged);
    if (wrote?.conflict) {
      const error = new Error("rehome_write_conflict");
      error.conflict = true;
      throw error;
    }
    if (!wrote?.ok) {
      throw new Error(wrote?.error?.message || "rehome_write_failed");
    }
    const again = await loadPhoneThreads(supabase, last9);
    if (again.failed) {
      throw new Error("rehome_source_reread_failed");
    }
    const sourceAgain = again.rows.find((row) => row.centerId === item.from);
    if (source && sourceAgain && sourceAgain.updatedAt !== source.updatedAt) {
      const error = new Error("rehome_write_conflict");
      error.conflict = true;
      throw error;
    }
    if (sourceAgain?.updatedAt) {
      item.updatedAt = sourceAgain.updatedAt;
    } else if (source?.updatedAt) {
      item.updatedAt = source.updatedAt;
    }
  }
}

async function applySettingsPhoneRehome(supabase, settingsById, planned, last9) {
  const destIds = new Set((planned.moved || []).map((item) => item.to).filter(Boolean));
  const ordered = [...planned.updates].sort((left, right) => {
    const leftDest = destIds.has(left.centerId) ? 0 : 1;
    const rightDest = destIds.has(right.centerId) ? 0 : 1;
    return leftDest - rightDest;
  });
  const writtenDest = new Set();
  for (const update of ordered) {
    const stored = settingsById.get(update.centerId);
    if (!stored) {
      continue;
    }
    const movingAway = (planned.moved || []).some((item) => item.from === update.centerId);
    let mergedFingerprint = "";
    if (movingAway) {
      for (const item of planned.moved.filter((entry) => entry.from === update.centerId)) {
        await mergeLiveSettingsSourceIntoDest(
          supabase,
          last9,
          update.centerId,
          item.to,
          false,
        );
      }
      mergedFingerprint = phoneMessagesFingerprint(
        await loadLiveSettingsPhone(supabase, update.centerId, last9),
        last9,
      );
    }
    await patchCenterSeya(supabase, update.centerId, (seya) => {
      if (movingAway && phoneMessagesFingerprint(seya.conversations, last9) !== mergedFingerprint) {
        const error = new Error("rehome_write_conflict");
        error.conflict = true;
        throw error;
      }
      return {
        ...seya,
        conversations: mergePhoneConversations(
          seya.conversations,
          last9,
          movingAway
            ? []
            : mergeLivePhoneConversation(
                seya.conversations,
                update.conversations,
                last9,
                update.centerId,
              ),
        ),
      };
    });
    if (destIds.has(update.centerId)) {
      writtenDest.add(update.centerId);
    }
  }
  for (const destId of destIds) {
    if (!planned.updates.some((update) => update.centerId === destId)) {
      writtenDest.add(destId);
    }
  }
  const moved = (planned.moved || []).filter((item) => writtenDest.has(item.to));
  if (moved.length) {
    await reconcileMovedTableThreads(supabase, last9, moved);
    const cleaned = await removeMovedThreads(supabase, moved);
    if (cleaned === false) {
      throw new Error("rehome_source_cleanup_failed");
    }
  }
  return planned;
}

function phoneMessagesFingerprint(list, last9) {
  return JSON.stringify(
    phoneConversations(list, last9).flatMap((item) =>
      (Array.isArray(item.messages) ? item.messages : []).map((message) => [
        message?.author || "",
        message?.text || "",
        message?.at || "",
      ]),
    ),
  );
}

async function rehomeMisplacedConversations() {
  throw new Error("rehome_global_scan_disabled");
}

function listsFromPhoneRows(rows, targetCenterId) {
  const lists = new Map();
  const versions = new Map();
  for (const row of rows || []) {
    const centerId = String(row.centerId || "");
    if (!centerId) {
      continue;
    }
    const current = lists.get(centerId) || [];
    current.push(row.conversation);
    lists.set(centerId, current);
    const key = row.key || mirrorConversationKey(row.conversation);
    if (key) {
      versions.set(`${centerId}:${key}`, row.updatedAt);
    }
  }
  if (targetCenterId && !lists.has(String(targetCenterId))) {
    lists.set(String(targetCenterId), []);
  }
  return { lists, versions };
}

function versionsForCenter(versions, centerId) {
  const centerVersions = new Map();
  const prefix = `${centerId}:`;
  for (const [key, updatedAt] of versions) {
    if (key.startsWith(prefix)) {
      centerVersions.set(key.slice(prefix.length), updatedAt);
    }
  }
  return centerVersions;
}

async function writeCenterPhoneThreads(supabase, centerId, conversations, versions) {
  if (!conversations.length) {
    return { ok: true, conflict: false, written: 0 };
  }
  return writeConversationRows(
    supabase,
    centerId,
    versionsForCenter(versions, centerId),
    conversations,
  );
}

async function applyMixedPhoneRehome(
  supabase,
  last9,
  planned,
  { versions, settingsById, tableCenters },
) {
  const destIds = new Set((planned.moved || []).map((item) => item.to).filter(Boolean));
  const ordered = [...planned.updates].sort((left, right) => {
    const leftDest = destIds.has(left.centerId) ? 0 : 1;
    const rightDest = destIds.has(right.centerId) ? 0 : 1;
    return leftDest - rightDest;
  });
  const writtenDest = new Set();
  for (const update of ordered) {
    const nextPhone = phoneConversations(update.conversations, last9);
    if (tableCenters.has(update.centerId)) {
      const wrote = await writeCenterPhoneThreads(
        supabase,
        update.centerId,
        nextPhone,
        versions,
      );
      if (wrote?.conflict) {
        const error = new Error("rehome_write_conflict");
        error.conflict = true;
        throw error;
      }
      if (!wrote?.ok) {
        throw new Error(wrote?.error?.message || "rehome_write_failed");
      }
    } else {
      const stored = settingsById.get(update.centerId);
      if (!stored) {
        continue;
      }
      const movingAway = (planned.moved || []).some((item) => item.from === update.centerId);
      let mergedFingerprint = "";
      if (movingAway) {
        for (const item of planned.moved.filter((entry) => entry.from === update.centerId)) {
          await mergeLiveSettingsSourceIntoDest(
            supabase,
            last9,
            update.centerId,
            item.to,
            tableCenters.has(item.to),
          );
        }
        mergedFingerprint = phoneMessagesFingerprint(
          await loadLiveSettingsPhone(supabase, update.centerId, last9),
          last9,
        );
      }
      await patchCenterSeya(supabase, update.centerId, (seya) => {
        if (movingAway && phoneMessagesFingerprint(seya.conversations, last9) !== mergedFingerprint) {
          const error = new Error("rehome_write_conflict");
          error.conflict = true;
          throw error;
        }
        return {
          ...seya,
          conversations: mergePhoneConversations(
            seya.conversations,
            last9,
            movingAway
              ? []
              : mergeLivePhoneConversation(
                  seya.conversations,
                  nextPhone,
                  last9,
                  update.centerId,
                ),
          ),
        };
      });
    }
    if (destIds.has(update.centerId)) {
      writtenDest.add(update.centerId);
    }
  }
  for (const destId of destIds) {
    if (!planned.updates.some((update) => update.centerId === destId)) {
      writtenDest.add(destId);
    }
  }
  const moved = (planned.moved || []).filter((item) => writtenDest.has(item.to));
  if (moved.length) {
    await reconcileMovedTableThreads(supabase, last9, moved);
    const cleaned = await removeMovedThreads(supabase, moved);
    if (cleaned === false) {
      throw new Error("rehome_source_cleanup_failed");
    }
  }
  return planned;
}

async function collectPhoneRehomeState(supabase, last9, targetCenterId, homes) {
  const extraCenterIds = [
    ...new Set((homes || []).map((home) => home.centerId).filter(Boolean)),
  ];
  const table = await loadPhoneThreads(supabase, last9);
  let settingsLists = new Map();
  let settingsById = new Map();
  try {
    ({ lists: settingsLists, settingsById } = await loadCenterConversationLists(
      supabase,
      { last9, targetCenterId, extraCenterIds },
    ));
  } catch (error) {
    if (table.failed) {
      throw error;
    }
  }
  const tableCenters = new Set();
  const lists = new Map();
  let versions = new Map();

  if (!table.failed) {
    const fromTable = listsFromPhoneRows(table.rows, targetCenterId);
    versions = fromTable.versions;
    for (const [centerId, conversations] of fromTable.lists) {
      lists.set(centerId, conversations);
    }
  }

  for (const [centerId, conversations] of settingsLists) {
    const tableMode = !table.failed && (await readsFromTable(supabase, centerId));
    if (tableMode) {
      tableCenters.add(centerId);
      if (!lists.has(centerId)) {
        lists.set(centerId, []);
      }
      continue;
    }
    const fromSettings = phoneConversations(conversations, last9);
    lists.set(
      centerId,
      mergeSeyaConversationLists(lists.get(centerId) || [], fromSettings),
    );
  }

  if (!lists.has(targetCenterId)) {
    lists.set(targetCenterId, []);
  }
  if (!table.failed && (await readsFromTable(supabase, targetCenterId))) {
    tableCenters.add(targetCenterId);
  }

  return { lists, versions, settingsById, tableCenters, tableFailed: table.failed };
}

async function rehomePhoneThread(supabase, phone, targetCenterId) {
  const last9 = last9Phone(phone);
  if (last9.length < 9 || !targetCenterId) {
    return { moved: [] };
  }
  const homes = await loadPhoneHomes(supabase, phone);
  const ownership = new Map();
  for (const home of homes) {
    addHome(ownership, last9, home);
  }

  let lastConflict = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const state = await collectPhoneRehomeState(
      supabase,
      last9,
      targetCenterId,
      homes,
    );
    const planned = planRehome(state.lists, ownership);
    planned.updates = planned.updates.map((update) => ({
      ...update,
      conversations: phoneConversations(update.conversations, last9),
    }));
    if (!planned.moved.length && !planned.updates.length) {
      return planned;
    }
    try {
      if (state.tableFailed) {
        return await applySettingsPhoneRehome(
          supabase,
          state.settingsById,
          planned,
          last9,
        );
      }
      return await applyMixedPhoneRehome(supabase, last9, planned, state);
    } catch (error) {
      if (error?.conflict && attempt < 2) {
        lastConflict = error;
        continue;
      }
      throw error;
    }
  }
  throw lastConflict || new Error("rehome_write_conflict");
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
