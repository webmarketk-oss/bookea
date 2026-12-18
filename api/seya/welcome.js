const { familyFromTreatment, inferFamily, persistableConversations, startConversation } = require("./agent");
const { findOfferMap } = require("./care-family");
const { isSameSeyaConversation } = require("./conversation-key");
const {
  isNewSeyaConversationBlocked,
  isSeyaOff,
  isSeyaWelcomeOff,
  readCenterSeya,
  writeSeyaConversations,
} = require("./store");
const { previewWelcomeTemplateText, sendSharedWhatsApp } = require("./whatsapp");
const { graphAlertNote } = require("./graph-error");
const {
  conversationOnRelanceHold,
  crmHoldUnreadable,
  loadRelanceHoldKeys,
  markLeadWhatsAppSent,
  markMessagedNouveauLeads,
  withCrmSnapshot,
} = require("./crm-sync");

const ACTIVE_THREAD_HOURS = 24;
const WELCOME_DELAY_MS = 4 * 60 * 1000;

async function welcomeNewLead(
  supabase,
  center,
  context,
  now = new Date(),
  previewTemplate = previewWelcomeTemplateText,
) {
  if (!center?.id || !context?.phone) {
    return { sent: false, skipped: "no_phone" };
  }

  let latest = null;
  let periodCount;
  let pilotWrite = false;
  if (await require("./due-queue").centerIndexReady(supabase, center.id)) {
    const { countPeriodConversations, loadCenterThread } = require("./conversation-source");
    const loaded = await loadCenterThread(supabase, center.id, {
      leadId: context.leadId,
      phone: context.phone,
    });
    periodCount = await countPeriodConversations(supabase, center.id, center.settings);
    if (!loaded.failed && periodCount != null && center.settings) {
      latest = {
        settings: center.settings,
        seya: {
          ...(center.settings.seya || {}),
          conversations: loaded.conversation ? [loaded.conversation] : [],
        },
      };
      pilotWrite = true;
    }
  }
  if (!latest) {
    latest = await readCenterSeya(supabase, center.id);
    periodCount = undefined;
    pilotWrite = false;
  }
  const seya = latest.seya;
  if (isSeyaWelcomeOff(seya, center?.name, latest.settings)) {
    return {
      sent: false,
      skipped: isSeyaOff(seya, center?.name, latest.settings) ? "disabled" : "auto_off",
    };
  }

  const conversations = Array.isArray(seya.conversations) ? seya.conversations : [];
  const phoneKey = last9(context.phone);
  const existing = conversations.find(
    (item) =>
      item.leadId === context.leadId ||
      (phoneKey && last9(item.phone) === phoneKey),
  );
  if (existing && isActiveWhatsAppThread(existing) && !isPendingWelcome(existing)) {
    return { sent: false, skipped: "already_messaged" };
  }
  if (isPendingWelcome(existing)) {
    return {
      sent: false,
      skipped: "scheduled",
      sendAt: existing.welcomeSendAt,
    };
  }
  if (isNewSeyaConversationBlocked(latest.settings, conversations, existing, center?.name, periodCount)) {
    return { sent: false, skipped: "conversation_cap" };
  }

  const started = startConversation(
    {
      leadId: context.leadId || existing?.leadId,
      firstName: context.firstName || existing?.firstName,
      lastName: context.lastName || existing?.lastName,
      phone: context.phone,
      treatment: context.treatment || existing?.treatment,
      campaign: context.campaign || existing?.campaign,
      centerId: center.id,
    },
    center.name,
    seya,
  );
  const draft = [...(started.messages || [])]
    .reverse()
    .find((item) => item.author === "seya")?.text;
  const preview = draft
    ? await Promise.resolve(
        previewTemplate(welcomeTemplateExtras(seya, started, center)),
      ).catch(() => "")
    : "";
  if (preview) {
    started.messages = replaceLastSeyaText(started.messages, draft, preview);
  }
  const sendAt = new Date(now.getTime() + WELCOME_DELAY_MS).toISOString();
  const next = {
    ...started,
    ...(existing || {}),
    ...started,
    leadId: context.leadId || existing?.leadId,
    phone: context.phone,
    messages: existing
      ? [...(existing.messages || []), ...(started.messages || [])]
      : started.messages,
    status: "À envoyer",
    welcomeSendAt: sendAt,
    sendError: null,
    sentVia: null,
    relanceCount: 0,
    lastRelanceAt: null,
    updatedAt: now.toISOString(),
  };

  if (pilotWrite) {
    await require("./due-queue").writePilotConversations(supabase, center, [next], now);
  } else {
    await writeSeyaConversations(
      supabase,
      center.id,
      persistableConversations([
        next,
        ...conversations.filter((item) => !isSameSeyaConversation(item, next)),
      ]),
    );
  }

  return {
    sent: false,
    skipped: "scheduled",
    sendAt,
  };
}

async function sendDueWelcomes(
  supabase,
  center,
  sendWhatsApp = sendSharedWhatsApp,
  now = new Date(),
  preloaded = null,
) {
  if (!center?.id) {
    return [];
  }

  const latest = preloaded || (await readCenterSeya(supabase, center.id));
  if (isSeyaWelcomeOff(latest.seya, center?.name, latest.settings)) {
    return [];
  }
  const { moduleAllowed } = require("./v2/modules");
  if (!moduleAllowed(latest.seya, "welcome")) {
    return [];
  }

  const conversations = Array.isArray(latest.seya.conversations)
    ? latest.seya.conversations
    : [];
  const sent = [];
  const nextConversations = [];
  let uncertain = 0;
  let pending = 0;
  let failed = 0;
  let changed = false;
  let crmHold = null;

  for (const conversation of conversations) {
    let updated = { ...conversation };
    if (!isWelcomeDue(updated, now)) {
      nextConversations.push(updated);
      continue;
    }
    if ((updated.messages || []).some((item) => item.author === "lead")) {
      updated.welcomeSendAt = null;
      nextConversations.push(updated);
      changed = true;
      continue;
    }
    crmHold = crmHold || (await loadRelanceHoldKeys(supabase, center.id, now));
    if (crmHoldUnreadable(crmHold)) {
      uncertain += 1;
      nextConversations.push(updated);
      continue;
    }
    if (conversationOnRelanceHold(updated, crmHold)) {
      updated = { ...withCrmSnapshot(updated, crmHold), welcomeSendAt: null };
      nextConversations.push(updated);
      changed = true;
      continue;
    }

    let again = preloaded?.pilot
      ? { settings: preloaded.settings, seya: preloaded.seya }
      : await readCenterSeya(supabase, center.id);
    if (preloaded?.pilot) {
      const fresh = await refreshPilotWelcome(supabase, center, updated, now);
      if (fresh.head) {
        again = fresh.head;
      }
      if (fresh.stop) {
        updated = fresh.conversation;
        nextConversations.push(updated);
        changed = changed || fresh.changed;
        continue;
      }
    }
    if (isSeyaWelcomeOff(again.seya, center?.name, again.settings)) {
      nextConversations.push(updated);
      continue;
    }

    const opening =
      [...(updated.messages || [])]
        .reverse()
        .find((item) => item.author === "seya")?.text || "";
    if (!opening) {
      nextConversations.push(updated);
      continue;
    }

    const { confirmOutboundText, deliverOnce, PARK_MS } = require("./outbound-receipt");
    const { mirrorConversationKey } = require("./conversation-mirror");
    const conversationKey =
      mirrorConversationKey(updated) || String(updated.leadId || updated.phone || "");
    const result = await deliverOnce({
      supabase,
      centerId: center.id,
      dedupeKey: `welcome:${conversationKey}`,
      purpose: "welcome",
      now,
      confirm: () => confirmOutboundText(supabase, center.id, updated, opening),
      send: () =>
        sendWhatsApp(updated.phone, opening, {
          ...welcomeTemplateExtras(again.seya, updated, center),
          preferTemplate: true,
        }),
    });
    if (result?.needsCorrection) {
      if (updated.sendError !== "needs_correction") {
        updated.sendError = "needs_correction";
        updated.correctionHoldUntil = null;
        changed = true;
        failed += 1;
        if (result.code && !sent.graph) {
          Object.defineProperty(sent, "graph", {
            value: graphAlertNote(result),
          });
        }
        console.error("[seya/whatsapp] refus", {
          centerId: center.id,
          purpose: "welcome",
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
      if (result.via === "template" && String(result.text || "").trim()) {
        updated.messages = replaceLastSeyaText(
          updated.messages,
          opening,
          String(result.text).trim(),
        );
      }
      updated.status = "En cours";
      updated.welcomeSendAt = null;
      updated.sendError = null;
      updated.sentVia = result.via || "whatsapp";
      updated.updatedAt = now.toISOString();
      sent.push({
        centerId: center.id,
        leadId: updated.leadId,
        via: result.via || "whatsapp",
      });
      changed = true;
      if (updated.leadId) {
        await markLeadWhatsAppSent(supabase, center.id, updated.leadId);
        await supabase.from("lead_events").insert({
          center_id: center.id,
          lead_id: updated.leadId,
          event_type: "system",
          note: `Seya a envoyé le premier WhatsApp (${result.template ? `modèle ${result.template}` : result.via || "whatsapp"}), 4 min après l’inscription.`,
        });
      }
    } else {
      updated.sendError = result.error || result.reason || "échec WhatsApp";
      if (result.permanent) {
        updated.correctionHoldUntil = new Date(now.getTime() + PARK_MS).toISOString();
      }
      changed = true;
      failed += 1;
      if (result?.code && !sent.graph) {
        Object.defineProperty(sent, "graph", {
          value: graphAlertNote(result),
        });
      }
      console.error("[seya/whatsapp] refus", {
        centerId: center.id,
        purpose: "welcome",
        code: result?.code || null,
        cause: result?.cause || "meta",
        template: result?.template || "",
      });
    }
    nextConversations.push(updated);
  }

  if (preloaded?.pilot) {
    preloaded.seya.conversations = nextConversations;
    const { touchSchedule, writePilotConversations } = require("./due-queue");
    if (changed) {
      await writePilotConversations(supabase, center, nextConversations, now);
    } else if (nextConversations.length) {
      await touchSchedule(supabase, center, nextConversations, now);
    }
  } else if (changed) {
    await writeSeyaConversations(
      supabase,
      center.id,
      persistableConversations(nextConversations),
    );
  }
  await markMessagedNouveauLeads(supabase, center.id, nextConversations);

  Object.defineProperty(sent, "uncertain", { value: uncertain });
  Object.defineProperty(sent, "pending", { value: pending });
  Object.defineProperty(sent, "failed", { value: failed });
  return sent;
}

function welcomeTemplateExtras(seya, conversation, center) {
  const offerMap = findOfferMap(
    seya,
    conversation.campaign,
    conversation.treatment,
    conversation.offerLabel,
  );
  const family =
    inferFamily(seya, conversation.campaign, conversation.treatment) ||
    familyFromTreatment(
      `${conversation.campaign || ""} ${conversation.treatment || ""} ${offerMap?.label || ""} ${conversation.offerLabel || ""}`,
    );
  const offerText = String(
    offerMap?.label || conversation.offerLabel || conversation.treatment || "",
  ).trim();
  return {
    firstName: conversation.firstName,
    centerName: center.name,
    treatment: offerText,
    campaign: conversation.campaign || "",
    offerLabel: offerText,
    family,
    templateName: offerMap?.template || "",
  };
}

function replaceLastSeyaText(messages, previousText, text) {
  const list = [...(messages || [])];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (list[index]?.author === "seya" && list[index].text === previousText) {
      list[index] = { ...list[index], text };
      break;
    }
  }
  return list;
}

async function refreshPilotWelcome(supabase, center, conversation, now) {
  let head = null;
  try {
    const { readCenterSeyaHead } = require("./center-schedule");
    const loadedHead = await readCenterSeyaHead(supabase, center?.id);
    if (loadedHead?.seya) {
      head = { settings: loadedHead.settings, seya: loadedHead.seya };
    }
  } catch {
    head = null;
  }
  try {
    const { loadCenterThread } = require("./conversation-source");
    const loaded = await loadCenterThread(supabase, center?.id, {
      leadId: conversation?.leadId,
      phone: conversation?.phone,
    });
    const thread = loaded && !loaded.failed ? loaded.conversation : null;
    if (!thread) {
      return { head, stop: false, changed: false, conversation };
    }
    const leadReplied = (thread.messages || []).some((item) => item.author === "lead");
    if (leadReplied) {
      return {
        head,
        stop: true,
        changed: true,
        conversation: { ...conversation, welcomeSendAt: null },
      };
    }
    if (!isWelcomeDue(thread, now)) {
      const leftQueue = thread.status !== "À envoyer";
      return {
        head,
        stop: true,
        changed: leftQueue,
        conversation: leftQueue
          ? { ...conversation, status: thread.status, welcomeSendAt: null }
          : conversation,
      };
    }
  } catch {
    return { head, stop: false, changed: false, conversation };
  }
  return { head, stop: false, changed: false, conversation };
}

function isPendingWelcome(conversation) {
  return Boolean(
    conversation &&
      conversation.status === "À envoyer" &&
      conversation.welcomeSendAt,
  );
}

function isWelcomeDue(conversation, now = new Date()) {
  if (!isPendingWelcome(conversation)) {
    return false;
  }
  const at = Date.parse(conversation.welcomeSendAt);
  return Number.isFinite(at) && now.getTime() >= at;
}

function isActiveWhatsAppThread(conversation) {
  const last = [...(conversation?.messages || [])].reverse()[0];
  const at = last?.at || conversation?.updatedAt;
  if (!at) {
    return false;
  }
  const hours = (Date.now() - new Date(at).getTime()) / 3600000;
  if (!Number.isFinite(hours) || hours >= ACTIVE_THREAD_HOURS) {
    return false;
  }
  const closed = /pas int[eé]ress|terminé|termine/i.test(
    String(conversation?.status || ""),
  );
  return !closed;
}

function last9(value) {
  return String(value || "").replace(/\D/g, "").slice(-9);
}

module.exports = {
  WELCOME_DELAY_MS,
  welcomeNewLead,
  sendDueWelcomes,
  isActiveWhatsAppThread,
  isPendingWelcome,
  isWelcomeDue,
};
