const { createClient } = require("@supabase/supabase-js");
const {
  agentSettings,
  lastLeadAt,
  lastSeyaAt,
  message,
  persistableConversations,
  relanceCopy,
} = require("./agent");
const { isWelcomeDue, sendDueWelcomes } = require("./welcome");
const { backfillCenterConversations } = require("./conversation-mirror");
const { recoverPendingCrm, sendSharedWhatsApp } = require("./whatsapp");
const { graphAlertNote } = require("./graph-error");
const { isNearDuplicate } = require("./price");
const {
  closeConversationForCrmStatus,
  conversationHasStaffBooking,
  conversationMatchesBookedVisit,
  bookedVisitKeysFromAppointments,
  sealConfirmedConversation,
} = require("./booking-close");
const {
  isOutOfZone,
  isWillCallBack,
  isWillComeBack,
  isThreadComplaint,
  isCentrePause,
  threadIsPaused,
  threadHasConfirmedVisit,
  closesAfterOffer,
  refusedInThread,
  parseLaterIso,
} = require("./conversation");
const { isSeyaOff, readCenterSeya, writeSeyaConversations } = require("./store");
const { ensureSeyaQuotaProtection } = require("./protect-quota-install");
const { acquireRuntimeLock, releaseRuntimeLock, startLockHeartbeat } = require("./runtime-lock");
const { utf8Bytes } = require("./due-queue");
const { clockHour, timezoneForCenter } = require("../../lib/center-timezone");
const { isSameSeyaConversation } = require("./conversation-key");
const { activeLeadPause, withLeadPause } = require("./lead-pause");
const { sendCallbackHandoff, teamHandoffRetryDue } = require("./center-notify");
const gaillard = require("./gaillard");
const {
  conversationOnRelanceHold,
  crmRecallDayFor,
  loadRelanceHoldKeys,
  markMessagedNouveauLeads,
  markSeyaBookedLeads,
  syncCrmFromConversation,
  withCrmSnapshot,
} = require("./crm-sync");

const MIN_RELANCE_GAP_HOURS = 12;
const RELANCE_QUIET_START_HOUR = 20;
const RELANCE_QUIET_END_HOUR = 7;
const DEFAULT_RELANCE_DAYS = [1, 5, 14];

module.exports = async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!isAuthorized(req)) {
    return res.status(401).json({ error: "unauthorized" });
  }

  let lock = null;
  let stopHeartbeat = () => {};
  try {
    const supabase = createServiceClient();
    lock = await acquireRuntimeLock(supabase, "seya_relance");
    lock.supabase = supabase;
    if (!lock.acquired) {
      return res.status(200).json({ ok: true, skipped: "busy" });
    }
    if (!lock.skipped) {
      stopHeartbeat = startLockHeartbeat(supabase, "seya_relance", lock.owner);
    }
    await ensureSeyaQuotaProtection();
    const { data: centers, error } = await supabase
      .from("centers")
      .select("id,name,slug,email,egress:settings->seya->egress");
    if (error) {
      throw new Error(error.message);
    }

    const now = new Date();
    const fullPass = isFullRelancePass(now, req);
    let bytesRead = utf8Bytes(centers);
    const startedAt = Date.now();
    const sent = [];
    let uncertain = 0;
    let pending = 0;
    const { centersOnLegacy, pilotIdsForAxis } = require("./egress-flags");
    const { preparePilotCenters, recordJobMetric, runPilotDuePass } = require("./due-queue");
    const flagged = (centers || []).map((row) => ({
      ...row,
      settings: { seya: { egress: row.egress } },
    }));
    const duePilots = pilotIdsForAxis(flagged, "dueQueue");
    let pilotIds = [];
    let pilotRows = 0;
    let pilotFailed = 0;
    let pilotGraph = "";
    let pilotBytes = 0;
    let pilotNote = duePilots.refused ? "refused_too_many_pilots" : "";
    if (!duePilots.refused && duePilots.ids.length) {
      const pilotCenters = flagged.filter((row) => duePilots.ids.includes(String(row.id)));
      const prepared = await preparePilotCenters(supabase, pilotCenters, now);
      if (!prepared.columns) {
        pilotNote = "columns_missing";
      } else {
        pilotIds = prepared.ready;
        const readyCenters = pilotCenters.filter((row) => pilotIds.includes(String(row.id)));
        if (readyCenters.length) {
          try {
            const dueResult = await runPilotDuePass(supabase, readyCenters, now, req);
            if (!dueResult.handled) {
              pilotIds = [];
              pilotNote = "due_unavailable";
            } else {
              uncertain += dueResult.uncertain || 0;
              pending += dueResult.pending || 0;
              sent.push(...dueResult.sent);
              pilotRows = dueResult.rowsRead;
              pilotFailed = dueResult.failed;
              pilotGraph = dueResult.graph || "";
              pilotBytes = Number(dueResult.bytesRead) || 0;
            }
          } catch (pilotError) {
            pilotFailed += 1;
            pilotNote = "pilot_error";
            console.error(
              "[seya/relance] pilot",
              pilotError instanceof Error ? pilotError.message : pilotError,
            );
          }
        }
      }
    }
    let legacyRows = 0;
    let graphFailed = pilotFailed;
    let graphNote = pilotGraph;
    bytesRead += pilotBytes;
    const absorbSend = (batch) => {
      graphFailed += Number(batch?.failed) || 0;
      if (!graphNote && batch?.graph) graphNote = batch.graph;
    };
    const legacyCenters = centersOnLegacy(centers || [], pilotIds);
    for (const row of legacyCenters) {
      const latest = await readCenterSeya(supabase, row.id);
      bytesRead += utf8Bytes(latest.settings);
      const embedded = latest.settings?.seya?.conversations;
      if (Array.isArray(latest.seya?.conversations) && latest.seya.conversations !== embedded) {
        bytesRead += utf8Bytes(latest.seya.conversations);
      }
      const conversations = Array.isArray(latest.seya.conversations)
        ? latest.seya.conversations
        : [];
      legacyRows += conversations.length;
      if (conversations.length === 0) {
        continue;
      }
      await backfillCenterConversations(supabase, row.id, conversations);
      const center = { ...row, settings: latest.settings };
      const welcomeDue = conversations.some((item) => isWelcomeDue(item, now));
      const welcomed = welcomeDue
        ? await sendDueWelcomes(supabase, center, undefined, now, latest)
        : [];
      uncertain += welcomed.uncertain || 0;
      pending += welcomed.pending || 0;
      absorbSend(welcomed);
      sent.push(...welcomed.map((item) => ({ ...item, kind: "welcome" })));
      if (!fullPass) {
        continue;
      }
      // Les messages d’accueil ont pu réécrire les conversations : relecture seulement dans ce cas.
      const result = await relanceCenter(supabase, center, now, welcomeDue ? null : latest);
      uncertain += result.uncertain || 0;
      pending += result.pending || 0;
      absorbSend(result);
      sent.push(...result);
    }

    if (fullPass) {
      try {
        const { sendDueQuoteFollowUps } = require("./v2/quote-due");
        const { deliverOnce } = require("./outbound-receipt");
        const quoteSent = await sendDueQuoteFollowUps({
          supabase,
          now,
          isQuiet: (center) => isRelanceQuietHours(now, timezoneForCenter(center)),
          deliver: (item) =>
            deliverOnce({
              supabase,
              centerId: item.centerId,
              dedupeKey: `quote:${item.leadId}:${item.step}:${item.dueOn}`,
              purpose: "quote",
              now,
              send: () =>
                sendSharedWhatsApp(item.phone, item.message, {
                  firstName: item.firstName,
                  centerName: item.centerName,
                  treatment: item.care,
                }),
            }),
        });
        sent.push(...quoteSent);
      } catch (quoteError) {
        console.error(
          "[seya/quote]",
          quoteError instanceof Error ? quoteError.message : quoteError,
        );
      }
    }

    const metric = {
      job: "seya_relance",
      path: pilotIds.length ? "pilot+legacy" : "legacy",
      centers: (centers || []).length,
      rowsRead: legacyRows + pilotRows,
      bytesRead,
      sent: sent.length,
      failed: graphFailed,
      note: [
        pilotNote,
        graphNote,
        `legacy_rows=${legacyRows}`,
        `pilot_rows=${pilotRows}`,
        `pilots=${pilotIds.length}`,
        `uncertain=${uncertain}`,
        `pending=${pending}`,
        `errors=${graphFailed}`,
        `bytes=${bytesRead}`,
        `ms=${Date.now() - startedAt}`,
      ]
        .filter(Boolean)
        .join(" "),
    };
    await recordJobMetric(supabase, metric);
    try {
      const { maybeWatchMail } = require("./watch-mail");
      await maybeWatchMail(supabase, { now, centers: centers || [], metric });
    } catch (watchError) {
      console.error(
        "[seya/watch]",
        watchError instanceof Error ? watchError.message : "watch_failed",
      );
    }

    try {
      const { drainQueuedInbound } = require("./whatsapp");
      await drainQueuedInbound(supabase);
    } catch (queueError) {
      console.error(
        "[seya/inbound-queue]",
        queueError instanceof Error ? queueError.message : "queue_failed",
      );
    }

    return res
      .status(200)
      .json({ ok: true, fullPass, sent: sent.length, results: sent });
  } catch (error) {
    console.error("[seya/relance]", error);
    try {
      const failed = {
        job: "seya_relance",
        path: "legacy",
        failed: 1,
        note: "pilot_error relance_failed",
      };
      const client = createServiceClient();
      const { recordJobMetric } = require("./due-queue");
      await recordJobMetric(client, failed);
      const { maybeWatchMail } = require("./watch-mail");
      await maybeWatchMail(client, { now: new Date(), centers: [], metric: failed });
    } catch {
      // L'alerte ne doit pas masquer l'échec du cron.
    }
    return res.status(500).json({ error: "relance_failed" });
  } finally {
    stopHeartbeat();
    if (lock?.acquired && !lock.skipped && lock.supabase) {
      await releaseRuntimeLock(lock.supabase, "seya_relance", lock.owner);
    }
  }
};

// Accueils chaque minute (délai de 4 min) ; relances et synchro CRM, à l’échelle du jour, toutes les 5 min.
const FULL_PASS_EVERY_MINUTES = 5;

function isFullRelancePass(now, req) {
  const forced = String(req?.query?.full || "") === "1";
  return forced || now.getUTCMinutes() % FULL_PASS_EVERY_MINUTES === 0;
}

function isAuthorized(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return true;
  }
  return String(req.headers.authorization || "") === `Bearer ${secret}`;
}

function createServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Missing Supabase service configuration");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function relanceCenter(supabase, center, now = new Date(), preloaded = null) {
  const latest = preloaded || (await readCenterSeya(supabase, center.id));
  const seya = latest.seya;
  const agent = agentSettings(seya);
  const retried = await retryTeamHandoffs(
    center,
    seya,
    Array.isArray(seya.conversations) ? seya.conversations : [],
    now,
  );
  const recovered = await recoverGaillardCallbacks(
    center,
    seya,
    retried.conversations,
    now,
  );
  const conversations = recovered.conversations;
  await recoverPendingCrm(
    supabase,
    { ...center, settings: latest.settings },
    seya,
    conversations,
    now,
  );
  const { moduleAllowed } = require("./v2/modules");
  if (!agent.relanceEnabled || !moduleAllowed(seya, "relance") || isSeyaOff(seya, center?.name, latest.settings)) {
    await syncCrmStatusOnly(supabase, center.id, conversations, now, retried.changed || recovered.changed);
    return [];
  }

  await markMessagedNouveauLeads(supabase, center.id, conversations);
  const nextConversations = [];
  const sent = [];
  let uncertain = 0;
  let pending = 0;
  let failed = 0;
  const bookedKeys = await loadBookedVisitKeys(supabase, center.id);
  const leadIds = conversations.map((item) => item?.leadId).filter(Boolean);
  const crmHold =
    preloaded?.pilot && leadIds.length === conversations.length
      ? await loadRelanceHoldKeys(supabase, center.id, now, leadIds)
      : await loadRelanceHoldKeys(supabase, center.id, now);
  await markSeyaBookedLeads(supabase, center.id, crmHold, now);
  let closed = retried.changed || recovered.changed;

  for (const conversation of conversations) {
    const synced = await syncCrmFromConversation(
      supabase,
      center.id,
      conversation,
      crmHold,
    );
    let updated = { ...synced };
    if (
      updated.status !== conversation.status ||
      crmSnapshotChanged(updated, conversation)
    ) {
      closed = true;
    }
    const pause = activeLeadPause(conversation);
    if (pause && !conversation.leadPause) {
      updated = withLeadPause(updated, pause);
      closed = true;
    }
    const bookedVisit = conversationMatchesBookedVisit(conversation, bookedKeys);
    if (conversationHasStaffBooking(conversation) || bookedVisit) {
      const shouldSeal =
        bookedVisit ||
        threadHasConfirmedVisit(conversation) ||
        conversation?.bookingState?.appointmentStatus === "confirmed" ||
        Boolean(conversation?.bookedSlot);
      const sealed = withCrmSnapshot(
        shouldSeal ? sealConfirmedConversation(conversation) : updated,
        crmHold,
      );
      if (sealed !== conversation) {
        closed = true;
      }
      nextConversations.push(sealed);
      continue;
    }
    const roundPreview = pickRelanceRound(conversation, now, {
      crmHold,
      relances: agent.relances,
      timeZone: timezoneForCenter(center),
    });
    if (!roundPreview) {
      nextConversations.push(updated);
      continue;
    }

    const current = await readSendContext(supabase, center, conversation, preloaded);
    const listed = Array.isArray(current.seya?.conversations) ? current.seya.conversations : [];
    const matched = listed.find((item) => isSameSeyaConversation(item, conversation));
    const decision = currentRelanceDecision({
      center,
      seya: current.seya,
      settings: current.settings,
      queued: conversation,
      fresh: matched || conversation,
      now,
      crmHold,
    });
    if (!decision.send) {
      nextConversations.push(updated);
      continue;
    }
    const text = decision.text;
    const round = decision.round;
    const { confirmOutboundText, deliverOnce, PARK_MS } = require("./outbound-receipt");
    const { mirrorConversationKey } = require("./conversation-mirror");
    const conversationKey =
      mirrorConversationKey(conversation) || String(conversation.leadId || conversation.phone || "");
    const result = await deliverOnce({
      supabase,
      centerId: center.id,
      dedupeKey: `relance:${conversationKey}:${round}`,
      purpose: "relance",
      now,
      confirm: () => confirmOutboundText(supabase, center.id, conversation, text),
      send: () => sendSharedWhatsApp(conversation.phone, text, {
      firstName: conversation.firstName,
      centerName: center.name,
      treatment:
        conversation.offerLabel ||
        conversation.qualification?.need ||
        conversation.treatment ||
        "",
      campaign: conversation.campaign || "",
      offerLabel: conversation.offerLabel || "",
    }),
    });
    if (result?.needsCorrection) {
      if (updated.sendError !== "needs_correction") {
        updated.sendError = "needs_correction";
        updated.correctionHoldUntil = null;
        closed = true;
        failed += 1;
        if (result.code && !sent.graph) {
          Object.defineProperty(sent, "graph", {
            value: graphAlertNote(result),
          });
        }
        console.error("[seya/whatsapp] refus", {
          centerId: center.id,
          purpose: "relance",
          code: result.code || null,
          cause: "needs_correction",
          template: result.template || "",
        });
      }
      nextConversations.push(updated);
      continue;
    }
    if (result?.pending || result?.uncertain) {
      if (result.uncertain) {
        uncertain += 1;
      } else {
        pending += 1;
      }
      nextConversations.push(updated);
      continue;
    }
    if (result?.alreadyStored) {
      nextConversations.push(updated);
      continue;
    }

    if (result.sent) {
      updated.messages = [...(updated.messages || []), message("seya", text)];
      updated.lastRelanceAt = now.toISOString();
      updated.relanceCount = round;
      updated.updatedAt = updated.lastRelanceAt;
      const keepOffered = /horaire vu ensemble|convient toujours/.test(text);
      if (!keepOffered) {
        updated.proposedSlots = [];
        updated.bookingState = {
          ...(updated.bookingState || {}),
          lastOfferedSlots: [],
          weekHalf: null,
          dayPart: null,
          requestedDate: null,
          requestedWeekday: null,
          pendingQuestion: "offer_slots",
        };
      }
      sent.push({
        centerId: center.id,
        leadId: conversation.leadId,
        round,
        via: result.via || "whatsapp",
      });
    } else if (result) {
      if (result.permanent) {
        updated.correctionHoldUntil = new Date(now.getTime() + PARK_MS).toISOString();
        closed = true;
      }
      failed += 1;
      if (result.code && !sent.graph) {
        Object.defineProperty(sent, "graph", {
          value: graphAlertNote(result),
        });
      }
      console.error("[seya/whatsapp] refus", {
        centerId: center.id,
        purpose: "relance",
        code: result.code || null,
        cause: result.cause || "meta",
        template: result.template || "",
      });
    }

    nextConversations.push(updated);
  }

  if (preloaded?.pilot) {
    const { touchSchedule, writePilotConversations } = require("./due-queue");
    if (sent.length > 0 || closed) {
      await writePilotConversations(supabase, center, nextConversations, now);
    } else {
      await touchSchedule(supabase, center, nextConversations, now);
    }
  } else if (sent.length > 0 || closed) {
    await writeSeyaConversations(
      supabase,
      center.id,
      persistableConversations(nextConversations),
    );
  }

  Object.defineProperty(sent, "uncertain", { value: uncertain });
  Object.defineProperty(sent, "pending", { value: pending });
  Object.defineProperty(sent, "failed", { value: failed });
  return sent;
}

function currentRelanceDecision({ center, seya, settings, queued, fresh, now, crmHold }) {
  const agent = agentSettings(seya);
  const conversation = fresh || queued;
  const { moduleAllowed } = require("./v2/modules");
  if (!agent.relanceEnabled || !moduleAllowed(seya, "relance") || isSeyaOff(seya, center?.name, settings)) {
    return { send: false, reason: "off" };
  }
  if (leadMessageCount(conversation) !== leadMessageCount(queued)) {
    return { send: false, reason: "replied" };
  }
  if (shouldSkipRelance(conversation, { crmHold })) {
    return { send: false, reason: "skip" };
  }
  const round = pickRelanceRound(conversation, now, {
    crmHold,
    relances: agent.relances,
    timeZone: timezoneForCenter(center),
  });
  if (!round) {
    return { send: false, reason: "not_due" };
  }
  const text = relanceCopy(conversation, round, center?.name, seya);
  const lastSeya = [...(conversation.messages || [])]
    .reverse()
    .find((item) => item.author === "seya")?.text;
  if (!text || isNearDuplicate(text, lastSeya || "")) {
    return { send: false, reason: "duplicate" };
  }
  return { send: true, round, text };
}

async function readSendContext(supabase, center, conversation, preloaded) {
  if (!preloaded?.pilot) {
    return readCenterSeya(supabase, center.id);
  }
  const thread = await readPilotFresh(supabase, center.id, conversation, preloaded);
  try {
    const { readCenterSeyaHead } = require("./center-schedule");
    const head = await readCenterSeyaHead(supabase, center.id);
    if (!head?.seya) {
      return thread;
    }
    return {
      settings: head.settings || thread.settings,
      seya: {
        ...head.seya,
        conversations: thread.seya?.conversations || [],
      },
    };
  } catch {
    return thread;
  }
}

async function readPilotFresh(supabase, centerId, conversation, fallback) {
  const { loadCenterThread } = require("./conversation-source");
  const loaded = await loadCenterThread(supabase, centerId, {
    leadId: conversation?.leadId,
    phone: conversation?.phone,
  });
  if (!loaded || loaded.failed) {
    return readCenterSeya(supabase, centerId);
  }
  return {
    settings: fallback.settings,
    seya: {
      ...fallback.seya,
      conversations: loaded.conversation ? [loaded.conversation] : fallback.seya.conversations,
    },
  };
}

function crmSnapshotChanged(next, previous) {
  return (
    next.crmStatus !== previous.crmStatus ||
    (next.crmRecallDate || null) !== (previous.crmRecallDate || null)
  );
}

async function retryTeamHandoffs(center, seya, conversations, now = new Date()) {
  let changed = false;
  const next = [];
  for (const conversation of conversations) {
    if (!teamHandoffRetryDue(conversation, now)) {
      next.push(conversation);
      continue;
    }
    next.push(await sendCallbackHandoff({ center, seya, conversation, now }));
    changed = true;
  }
  return { conversations: next, changed };
}

async function syncCrmStatusOnly(supabase, centerId, conversations, now = new Date(), force = false) {
  const crmHold = await loadRelanceHoldKeys(supabase, centerId, now);
  await markSeyaBookedLeads(supabase, centerId, crmHold, now);
  if (!conversations.length) {
    return;
  }
  let changed = force;
  const next = conversations.map((conversation) => {
    const stamped = withCrmSnapshot(conversation, crmHold);
    const closed = closeConversationForCrmStatus(stamped, stamped?.crmStatus);
    if (closed !== conversation) {
      changed = true;
    }
    return closed;
  });
  if (changed) {
    await writeSeyaConversations(supabase, centerId, persistableConversations(next));
  }
}

function leadMessageCount(conversation) {
  return (conversation?.messages || []).filter((item) => item.author === "lead").length;
}

/** Gaillard : un oui au bilan déjà donné, sans transmission, part à l’équipe au prochain passage. */
async function recoverGaillardCallbacks(center, seya, conversations, now) {
  if (!gaillard.isGaillardCenter(center?.name)) {
    return { conversations, changed: false };
  }
  let changed = false;
  const next = [];
  for (const conversation of conversations) {
    const missed = gaillard.missedCallbackHandoff(conversation);
    const confirmDue = Boolean(conversation?.teamNotes?.callbackConfirmDue);
    if (!missed && !confirmDue) {
      next.push(conversation);
      continue;
    }
    let current = conversation;
    if (missed) {
      const family = recoveryFamily(conversation);
      const qualification = conversation.qualification || {};
      current = {
        ...conversation,
        status: "À recontacter",
        teamNotes: {
          ...(conversation.teamNotes || {}),
          family,
          need: [
            qualification.zone,
            qualification.detail,
            qualification.objectif && qualification.objectif !== qualification.detail
              ? `objectif : ${qualification.objectif}`
              : "",
            qualification.kilos ? `kilos : ${qualification.kilos}` : "",
            conversation.teamNotes?.need,
          ]
            .filter(Boolean)
            .join(" · "),
          tried: qualification.tried || conversation.teamNotes?.tried || "",
          handedOffAt: now.toISOString(),
          callbackConfirmDue: !gaillard.alreadyPromisedCallback(conversation),
        },
        bookingState: {
          ...(conversation.bookingState || {}),
          pendingQuestion: "callback",
          appointmentStatus: "none",
          lastOfferedSlots: [],
        },
      };
      current = await sendCallbackHandoff({ center, seya, conversation: current, now });
      changed = true;
    }
    if (current.teamNotes?.callbackConfirmDue && !isRelanceQuietHours(now)) {
      const text = gaillard.closingReply(current.teamNotes?.family || recoveryFamily(current));
      const phone = String(current.phone || "").trim();
      const result = phone
        ? await sendSharedWhatsApp(phone, text, {
            firstName: current.firstName,
            centerName: center.name,
            treatment: current.offerLabel || current.qualification?.need || current.treatment || "",
            campaign: current.campaign || "",
            offerLabel: current.offerLabel || "",
          })
        : { sent: false };
      current = {
        ...current,
        messages: result.sent
          ? [...(current.messages || []), message("seya", text)]
          : current.messages,
        teamNotes: { ...(current.teamNotes || {}), callbackConfirmDue: false },
        updatedAt: now.toISOString(),
      };
      changed = true;
    }
    next.push(current);
  }
  return { conversations: next, changed };
}

function recoveryFamily(conversation) {
  const stored = String(conversation?.teamNotes?.family || "").trim();
  if (stored) {
    return stored;
  }
  const blob = `${conversation?.treatment || ""} ${conversation?.qualification?.need || ""} ${conversation?.offerLabel || ""}`
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (/epil|laser|poil/.test(blob)) {
    return "epilation";
  }
  if (/visage|peau/.test(blob)) {
    return "visage";
  }
  return "minceur";
}

function stillDueForRelance(seya, conversation, crmHold) {
  const fresh = (Array.isArray(seya?.conversations) ? seya.conversations : []).find((item) =>
    isSameSeyaConversation(item, conversation),
  );
  if (!fresh) {
    return true;
  }
  return (
    leadMessageCount(fresh) === leadMessageCount(conversation) &&
    !shouldSkipRelance(fresh, { crmHold })
  );
}

const HEALTH_REVIEWED_NOTE = /^Vérification santé faite\. Seya peut reprendre la conversation\.$/;

function shouldSkipRelance(conversation, extras = {}) {
  const status = String(conversation?.status || "");
  if (conversation?.v2Memory?.stopped === true || conversation?.stopped === true) {
    return true;
  }
  if (activeLeadPause(conversation)) {
    return true;
  }
  if (conversation?.teamHandoff?.status === "failed") {
    return true;
  }
  if (conversationOnRelanceHold(conversation, extras.crmHold)) {
    return true;
  }
  const messages = conversation?.messages || [];
  const lastHuman = [...messages]
    .reverse()
    .find(
      (item) =>
        item.author === "lead" ||
        (item.author === "centre" && !HEALTH_REVIEWED_NOTE.test(String(item.text || ""))),
    );
  if (lastHuman?.author === "centre") {
    return true;
  }
  if (threadIsPaused(conversation) || isCentrePause(lastHuman?.text || "")) {
    return true;
  }
  const lastLeadIndex = messages.lastIndexOf(lastHuman);
  if (
    lastHuman?.author === "lead" &&
    (closesAfterOffer(lastHuman.text || "", { messages: messages.slice(0, lastLeadIndex) }) ||
      isWillComeBack(lastHuman.text || "") ||
      isWillCallBack(lastHuman.text || "") ||
      isOutOfZone(lastHuman.text || "") ||
      isThreadComplaint(lastHuman.text || ""))
  ) {
    return true;
  }
  const leadTexts = messages.filter((item) => item.author === "lead");
  if (refusedInThread(conversation) || leadTexts.some((item) => isOutOfZone(item.text || ""))) {
    return true;
  }
  if (
    conversation?.bookingState?.pendingQuestion === "callback" ||
    conversation?.teamNotes?.handedOffAt ||
    conversation?.teamHandoff?.status === "sent"
  ) {
    return true;
  }
  const seyaTexts = (conversation?.messages || [])
    .filter((item) => item.author === "seya")
    .map((item) => String(item.text || ""));
  if (
    seyaTexts.length >= 2 &&
    isNearDuplicate(seyaTexts[seyaTexts.length - 1], seyaTexts[seyaTexts.length - 2])
  ) {
    return true;
  }
  if (conversationHasStaffBooking(conversation)) {
    return true;
  }
  return (
    conversation?.healthReview?.status === "awaiting_human_health_review" ||
    conversation?.bookingState?.pendingQuestion === "no_slots" ||
    /rdv pris|rdv confirm|terminé|termine|ferm[eé]|pas int[eé]ress|hors[- ]?zone|reviendra vers nous|intraitable|contre[- ]?indication|recontacter|revue santé/i.test(
      status,
    )
  );
}

async function loadBookedVisitKeys(supabase, centerId) {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const { data, error } = await supabase
      .from("appointments")
      .select("lead_id,status,appointment_date,clients(phone)")
      .eq("center_id", centerId)
      .gte("appointment_date", today);
    if (error) {
      throw new Error(error.message);
    }
    return bookedVisitKeysFromAppointments(data);
  } catch (error) {
    console.error("[seya/relance] booked visits lookup skipped", error);
    return new Set();
  }
}

function firstSeyaAt(conversation) {
  const first = (conversation?.messages || []).find((item) => item.author === "seya");
  return first?.at || conversation?.updatedAt || null;
}

function hoursSince(iso, now = new Date()) {
  if (!iso) {
    return 9999;
  }
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) {
    return 9999;
  }
  return (now.getTime() - then) / 3600000;
}

function relanceAfterDays(extras = {}) {
  const rows = Array.isArray(extras.relances) ? extras.relances : [];
  return [0, 1, 2].map((index) => {
    const day = Math.floor(Number(rows[index]?.afterDays));
    return Number.isFinite(day) && day > 0 ? Math.min(365, day) : DEFAULT_RELANCE_DAYS[index];
  });
}

function parisHour(now = new Date()) {
  return clockHour(now, "Europe/Paris");
}

function isRelanceQuietHours(now = new Date(), timeZone = "") {
  const hour = clockHour(now, timeZone || "Europe/Paris");
  return hour >= RELANCE_QUIET_START_HOUR || hour < RELANCE_QUIET_END_HOUR;
}

function roundAfterRecall(conversation, now, recallStart, days) {
  const lastRelance = Date.parse(conversation.lastRelanceAt || "");
  const sentAfter =
    Number.isFinite(lastRelance) && lastRelance >= recallStart
      ? Number(conversation.relanceCount || 0)
      : 0;
  const sinceRecall = (now.getTime() - recallStart) / 86400000;
  const due = days.filter((day) => sinceRecall >= day).length;
  return due === sentAfter + 1 ? due : 0;
}

function laterHoldStart(conversation) {
  const lastLead = [...(conversation?.messages || [])]
    .reverse()
    .find((item) => item.author === "lead");
  if (!lastLead?.text) {
    return NaN;
  }
  const spoken = Date.parse(lastLead.at || "");
  const base = Number.isFinite(spoken) ? new Date(spoken) : new Date();
  const iso = parseLaterIso(lastLead.text, base);
  return iso ? Date.parse(`${iso}T00:00:00Z`) : NaN;
}

function pickRelanceRound(conversation, now = new Date(), extras = {}) {
  if (isRelanceQuietHours(now, extras.timeZone) || shouldSkipRelance(conversation, extras)) {
    return 0;
  }

  const lastLead = lastLeadAt(conversation);
  const lastRelance = conversation.lastRelanceAt;
  const repliedAfterRelance =
    lastLead && lastRelance && new Date(lastLead).getTime() > new Date(lastRelance).getTime();
  const already = repliedAfterRelance ? 0 : Number(conversation.relanceCount || 0);
  const origin = lastLead || firstSeyaAt(conversation) || lastSeyaAt(conversation);
  const idleDays = hoursSince(origin, now) / 24;
  const sinceRelance = hoursSince(lastRelance, now);
  const days = relanceAfterDays(extras);

  if (!repliedAfterRelance && lastRelance && sinceRelance < MIN_RELANCE_GAP_HOURS) {
    return 0;
  }

  const recall = crmRecallDayFor(conversation, extras.crmHold);
  const recallStart = recall ? Date.parse(`${recall}T00:00:00Z`) : NaN;
  const laterStart = laterHoldStart(conversation);
  const holdStart = Number.isFinite(recallStart) ? recallStart : laterStart;
  if (Number.isFinite(holdStart) && !(lastLead && Date.parse(lastLead) >= holdStart)) {
    return roundAfterRecall(conversation, now, holdStart, days);
  }

  if (already >= 3) {
    return 0;
  }

  // J+1, J+15, J+30 : le message est celui du palier atteint, pas le premier
  // message dès que J+1 est dépassé. Un palier manqué ne décale pas les suivants.
  let due = 0;
  for (let index = 0; index < days.length; index += 1) {
    if (idleDays < days[index]) {
      break;
    }
    due = index + 1;
  }
  return due > already ? due : 0;
}

module.exports.isFullRelancePass = isFullRelancePass;
module.exports.shouldSkipRelance = shouldSkipRelance;
module.exports.relanceCenter = relanceCenter;
module.exports.stillDueForRelance = stillDueForRelance;
module.exports.currentRelanceDecision = currentRelanceDecision;
module.exports.pickRelanceRound = pickRelanceRound;
module.exports.relanceAfterDays = relanceAfterDays;
module.exports.firstSeyaAt = firstSeyaAt;
module.exports.hoursSince = hoursSince;
module.exports.isRelanceQuietHours = isRelanceQuietHours;
module.exports.parisHour = parisHour;
