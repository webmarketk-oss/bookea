const { isSlotBusy, suggestAvailableSlots, inferCareFamily, centerTechnologies, concernSummary, technologyStatus } = require("../agent");
const { resolveSearchWindow } = require("../slot-window");
const { chosenAcceptedSlot, slotChoiceAmbiguous } = require("./booking");
const { refusesSlots } = require("../conversation");
const { classifyHealthMessage } = require("../health");
const { decideConfirmation, isStop } = require("./confirmation");
const { decideCommercial, installmentPlan, netAmount, quoteFollowUpActive } = require("./negotiation");
const { decideRecovery } = require("./recovery");
const { planCrmChange } = require("./crm-plan");
const { guardReply } = require("./guard");
const { applyMemoryPatch, knownSummary } = require("./memory");
const { leadContext, offerForTurn, recordedDurationLine, recordedDurationMinutes, selectPriceLines } = require("./price-talk");
const { coverageSentence, practicalInfo } = require("../center-facts");
const { briefForOffer, hoursLine, serviceForOffer } = require("./policy");
const {
  authorizedRooms,
  bookingDuration,
  pickBookingAssignment,
} = require("../catalog-booking");
function technologyFacts(policy, offer, text, brief) {
  const sources = [
    brief?.name,
    brief?.brief,
    ...(policy?.briefs || []).map((item) => `${item.name} ${item.brief}`),
    ...(policy?.services || []).map((item) => item.name),
    policy?.centerInstructions || "",
    ...(policy?.offerMaps || []).map((item) => `${item.match || ""} ${item.label || ""}`),
    offer || "",
  ].filter(Boolean);
  const family = inferCareFamily(`${offer || ""} ${text || ""}`);
  const status = technologyStatus(text, sources, family);
  return {
    asked: (status.asked || []).map((item) => item.key),
    status: status.status || "",
    recorded: centerTechnologies(sources, family).map((item) => item.key),
    concern: concernSummary(text, ""),
    family,
  };
}

function knownCare(policy, offer) {
  const needle = String(offer || "").trim().toLowerCase();
  if (!needle) {
    return false;
  }
  return [...(policy?.briefs || []), ...(policy?.services || [])].some((item) => {
    const name = String(item?.name || "").trim().toLowerCase();
    return name && (name === needle || name.includes(needle) || needle.includes(name));
  });
}
const { normalizeAutomationServices } = require("./automation-services");

function slotId(slot) {
  return `${String(slot?.date || "").slice(0, 10)}|${String(slot?.time || "").slice(0, 5)}`;
}

function slotMinutes(slot) {
  const [hour, minute] = String(slot?.time || "").slice(0, 5).split(":");
  return Number(hour) * 60 + Number(minute || 0);
}

function varySlots(list, limit = 3) {
  const slots = Array.isArray(list) ? list : [];
  if (slots.length <= limit) {
    return slots;
  }
  const picked = [];
  const take = (slot) => {
    if (slot && picked.length < limit && !picked.some((item) => slotId(item) === slotId(slot))) {
      picked.push(slot);
    }
  };
  take(slots[0]);
  take(slots.find((slot) => slot.date !== slots[0].date));
  take(slots.find((slot) => slot.date === slots[0].date && slotMinutes(slot) >= slotMinutes(slots[0]) + 90));
  take(slots.find((slot) => !picked.some((item) => slotId(item) === slotId(slot)) && slot.date !== slots[0].date));
  for (const slot of slots) {
    take(slot);
  }
  return picked.sort((left, right) => `${left.date} ${left.time}`.localeCompare(`${right.date} ${right.time}`));
}

function depositFact(link, simulator) {
  const message = String(link?.message || "").trim();
  const url = String(link?.url || "").trim();
  const looksLikeLink = /^https?:\/\//i.test(message) || /^https?:\/\//i.test(url);
  if (simulator && looksLikeLink) {
    return `${link.name || "Acompte"} : montant indiqué sur la fiche. Aucun lien de paiement n'est envoyé depuis le simulateur.`;
  }
  return `${link.name || "Acompte"} : ${message || url}`;
}

function createToolbelt({ policy, memory, agenda, now, holds, simulator, text, history, previousSlots }) {
  const offered = (Array.isArray(previousSlots) ? previousSlots : [])
    .filter((slot) => slot && slot.date && slot.time)
    .map((slot) => ({
      id: slot.id || slotId(slot),
      date: String(slot.date || "").slice(0, 10),
      time: String(slot.time || "").slice(0, 5),
      label: String(slot.label || `${slot.date} ${slot.time}`),
    }));
  const sharedHolds = holds || new Set();
  let hold = null;
  let facts = [];
  const health = { personal: false, general: false };
  const state = { memory: applyMemoryPatch(memory, {}), plan: null, commercial: null, recovery: null, confirmation: null };
  state.offer = String(state.memory?.offer || memory?.offer || "").trim();
  const thread = Array.isArray(history) ? history : [];
  const turnText = String(text || "");

  function currentOffer(args = {}) {
    return String(args.offer || state.offer || state.memory?.offer || "").trim();
  }

  function rememberCrm(plan) {
    if (plan?.applied && plan.lead) {
      state.memory = { ...state.memory, crm: plan.lead };
      state.plan = plan;
    } else if (!state.plan) {
      state.plan = plan;
    }
    return plan;
  }

  function syncCrm(proposal) {
    return rememberCrm(planCrmChange({
      text: turnText,
      now,
      lead: state.memory.crm,
      proposal,
      evidence: null,
      recipients: policy?.notifyEmails || [],
      person: "Prospect",
      phone: "",
      centerName: policy?.centerName || "",
      history: thread,
      confirmationGranted: policy?.confirmation?.granted === true,
      messageAt: (now instanceof Date ? now : new Date(now || Date.now())).toISOString(),
    }));
  }

  function searchSlots(args = {}) {
    if (!policy.canBook) {
      return { slots: [], reason: "mission" };
    }
    const offerName = currentOffer(args);
    const offer = serviceForOffer(policy, offerName);
    if ((policy.services || []).length && !offer) {
      return { slots: [], reason: "unknown_offer" };
    }
    const bilan = (policy.services || []).find((item) => /bilan/i.test(item.name || ""));
    const wantsBilan = /bilan/i.test(`${offerName} ${turnText}`);
    const brief = briefForOffer(policy, offerName);
    const duration = offer?.duration || recordedDurationMinutes(brief) || (wantsBilan && bilan?.duration) || 45;
    const afterHour = Number(args.afterHour);
    const beforeHour = Number(args.beforeHour);
    const weekdays = Array.isArray(args.weekdays) ? args.weekdays.map(Number).filter((item) => item >= 0 && item <= 6) : [];
    const excludedWeekdays = Array.isArray(args.excludedWeekdays)
      ? args.excludedWeekdays.map(Number)
      : [];
    const bounds = {};
    if (Number.isFinite(afterHour) && afterHour >= 0) {
      bounds.afterMinutes = afterHour * 60;
    }
    if (Number.isFinite(beforeHour) && beforeHour >= 0 && beforeHour <= 23) {
      bounds.beforeMinutes = beforeHour * 60;
    }
    const window = resolveSearchWindow({
      date: args.date,
      fromDate: args.fromDate,
      untilDate: args.untilDate,
      month: args.month,
      text: turnText,
      now: now instanceof Date ? now : new Date(),
      horizonDays: policy.bookingHorizonDays || 93,
    });
    const cabinId = String(args.cabinId || "");
    const rooms = authorizedRooms(Array.isArray(agenda?.rooms) ? agenda.rooms : [], offer);
    const searchDuration = bookingDuration(offer, duration);
    const searchBase = {
      count: 48,
      duration: searchDuration,
      now: now instanceof Date ? now : new Date(),
      weekdays,
      excludeWeekdays: excludedWeekdays,
      excludeDates: [
        ...(Array.isArray(args.excludedDates) ? args.excludedDates : []),
        ...(Array.isArray(policy.closedDates) ? policy.closedDates : []),
      ],
      excludeSlots: [
        ...[...sharedHolds].map((id) => {
          const [date, time] = String(id).split("|");
          return { date, time };
        }),
        ...(refusesSlots(turnText) || /autre (creneau|horaire|jour)|pas (ce|ces) (creneau|horaire)|aucun de ces|ca ne me va pas|ça ne me va pas/.test(String(turnText || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""))
          ? offered.map((slot) => ({ date: slot.date, time: slot.time }))
          : []),
      ],
      dayPart: String(args.dayPart || ""),
      cabinId,
      rooms,
      planning: policy.planning || null,
      practitioners: offer?.practitioners || "",
      ...bounds,
    };
    const found = suggestAvailableSlots(agenda?.appointments || [], policy.hours, {
      ...searchBase,
      days: window.constrained ? window.spanDays : (policy.bookingHorizonDays || 93),
      date: window.onlyDate || "",
      fromDate: window.fromDate || "",
      untilDate: window.untilDate || (window.constrained ? "" : window.horizon),
    });
    const keep = (slot, limitHours) => {
      const [hour, minute] = String(slot.time || "").slice(0, 5).split(":");
      const value = Number(hour) * 60 + Number(minute || 0);
      if (limitHours && Number.isFinite(afterHour) && afterHour >= 0 && value < afterHour * 60) {
        return false;
      }
      if (limitHours && Number.isFinite(beforeHour) && beforeHour >= 0 && beforeHour <= 23 && value > beforeHour * 60) {
        return false;
      }
      if (sharedHolds.has(slotId(slot))) {
        return false;
      }
      return Boolean(pickBookingAssignment({
        policy,
        offer: offerName,
        rooms: agenda?.rooms || [],
        practitioners: agenda?.practitioners || [],
        appointments: agenda?.appointments || [],
        date: slot.date,
        time: slot.time,
        duration: searchDuration,
      }));
    };
    const pack = (list, limitHours) =>
      varySlots(list.filter((slot) => keep(slot, limitHours)), 3).map((slot) => ({
        id: slotId(slot),
        date: String(slot.date || "").slice(0, 10),
        time: String(slot.time || "").slice(0, 5),
        label: String(slot.label || `${slot.date} ${slot.time}`),
      }));
    let slots = pack(found, true).filter((slot) => !window.fromDate || slot.date >= window.fromDate);
    let requestedUnavailable = false;
    const constrained = Boolean(window.constrained || args.dayPart || weekdays.length || Number.isFinite(afterHour) || Number.isFinite(beforeHour));
    if (!slots.length && constrained && window.reason !== "beyond_horizon") {
      const laterFrom = window.onlyDate || window.fromDate || window.today;
      const wider = suggestAvailableSlots(agenda?.appointments || [], policy.hours, {
        ...searchBase,
        afterMinutes: undefined,
        beforeMinutes: undefined,
        days: Math.max(window.spanDays, 21),
        date: "",
        fromDate: laterFrom,
        untilDate: window.horizon,
        weekdays: [],
        dayPart: "",
      });
      slots = pack(wider, false).filter((slot) => slot.date >= laterFrom);
      requestedUnavailable = true;
    }
    offered.splice(0, offered.length, ...slots);
    const coverage = {
      searchedFrom: window.fromDate || window.today,
      searchedUntil: window.untilDate || window.horizon,
      covered: window.covered !== false,
    };
    if (!slots.length) {
      return {
        slots: [],
        requestedUnavailable: constrained,
        ...coverage,
        note: constrained
          ? "Aucun créneau réel sur la période demandée. Ne pas proposer de date antérieure à cette période."
          : "",
      };
    }
    return requestedUnavailable
      ? {
          slots,
          requestedUnavailable: true,
          ...coverage,
          note: "La période demandée n'a pas de créneau. Voici des disponibilités réelles à partir de cette période, jamais avant.",
        }
      : { slots, ...coverage };
  }

  function readFacts() {
    const offer = String(state.offer || "");
    const plan = selectPriceLines({
      policy,
      offer,
      text: turnText,
      context: leadContext(thread),
      history: thread,
    });
    const lines = plan.lines;
    const brief = briefForOffer(policy, offer);
    const service = serviceForOffer(policy, offer);
    const deposits = [];
    if (service?.depositEnabled && service.depositAmount != null) {
      deposits.push({ name: service.name, amount: `${service.depositAmount} €` });
    }
    for (const link of policy.depositLinks || []) {
      deposits.push({ name: link.name, amount: depositFact(link, simulator) });
    }
    const practical = practicalInfo(policy);
    const coverage = coverageSentence(policy);
    const quote = state.memory.quote && typeof state.memory.quote === "object" ? state.memory.quote : null;
    const quoteNet = quote ? netAmount(quote) : null;
    const quotePlan = quote ? installmentPlan(quoteNet, quote.payment) : null;
    const durationLine = recordedDurationLine(brief);
    facts = [
      ...lines,
      durationLine,
      ...deposits.map((item) => `${item.name} : ${item.amount}`),
      policy.address || "",
      policy.phone ? `Téléphone : ${policy.phone}` : "",
      policy.email ? `E-mail : ${policy.email}` : "",
      practical ? `Infos pratiques : ${practical}` : "",
      coverage ? `Prise en charge : ${coverage}` : "",
      quote?.amount != null ? `Montant du devis : ${quote.amount} €` : "",
      quoteNet != null ? `Montant net : ${quoteNet} €` : "",
      quotePlan?.label || "",
    ].filter(Boolean);
    const saturday = (policy.hours || []).find((item) => Number(item.weekday) === 6);
    return {
      center: policy.centerName,
      mission: policy.mission,
      missionCanBook: policy.canBook,
      stopped: Boolean(state.memory.stopped),
      prices: lines,
      duration: durationLine,
      withheldPrices: plan.withheld,
      missingPrices: plan.missing || [],
      priceCares: plan.cares || [],
      priceMode: plan.mode,
      nextQuestion: plan.nextQuestion,
      address: policy.address || "",
      phone: policy.phone || "",
      email: policy.email || "",
      practical,
      coverage,
      hours: hoursLine(policy),
      saturdayOpen: Boolean(saturday && !saturday.closed),
      deposits,
      brief: brief?.brief || "",
      technology: technologyFacts(policy, offer, turnText, brief),
      healthNotes: brief?.health || {},
      offers: (policy.offerMaps || []).map((item) => ({
        match: item.match,
        label: item.label,
        template: item.template,
      })),
      known: knownSummary(state.memory),
      instructions: policy.centerInstructions || "",
      health,
      recovery: policy.recovery
        ? {
            cancelEnabled: policy.recovery.cancelEnabled,
            noShowEnabled: policy.recovery.noShowEnabled,
            cancelDelays: (policy.recovery.cancelFollowups || []).map((item) => item.afterDays),
            noShowDelays: (policy.recovery.noShowFollowups || []).map((item) => item.afterDays),
            cancelTemplates: (policy.recovery.cancelFollowups || []).map((item) => item.template || policy.recovery.cancelTemplate),
            noShowTemplates: (policy.recovery.noShowFollowups || []).map((item) => item.template || policy.recovery.noShowTemplate),
            cancelInstructions: policy.recovery.cancelInstructions,
            noShowInstructions: policy.recovery.noShowInstructions,
            depositRequired: policy.recovery.depositRequired,
            advantagesAllowed: policy.recovery.advantagesAllowed,
          }
        : null,
      confirmation: policy.confirmation
        ? {
            enabled: policy.confirmation.enabled === true && policy.confirmation.granted === true,
            delayHours: policy.confirmation.delayHours,
            secondReminder: policy.confirmation.secondReminder,
            allowReschedule: policy.confirmation.allowReschedule,
            allowCancel: policy.confirmation.allowCancel,
            template: policy.confirmation.template,
            instructions: policy.confirmation.instructions,
          }
        : null,
      negotiation: policy.negotiation
        ? {
            enabled: policy.negotiation.enabled,
            quotesGranted: policy.negotiation.quotesGranted === true,
            commercialGranted: policy.negotiation.commercialGranted === true,
            maxDiscountPercent: policy.negotiation.maxDiscountPercent,
            freeSessions: policy.negotiation.freeSessions,
            stackAdvantages: policy.negotiation.stackAdvantages,
            perks: policy.negotiation.perks,
            paymentOptions: policy.negotiation.paymentOptions,
            firstSession: policy.negotiation.firstSession,
            instructions: policy.negotiation.instructions,
          }
        : null,
    };
  }

  function negotiate(args = {}) {
    const plan = decideCommercial({
      negotiation: policy?.negotiation,
      quote: state.memory.quote,
      text: turnText,
      proposal: args,
      now,
      origin: "seya",
      service: serviceForOffer(policy, args.offer || state.offer || ""),
      quoteFollowUp: state.memory.quoteSheet
        ? quoteFollowUpActive(state.memory.quoteSheet)
        : state.memory.quoteFollowUp === true,
    });
    state.memory = { ...state.memory, quote: plan.quote };
    state.commercial = plan;
    const extras = plan.enabled
      ? [
          plan.quote?.amount != null ? `Montant du devis : ${plan.quote.amount} €` : "",
          plan.net != null ? `Montant net : ${plan.net} €` : "",
          plan.installments?.label || "",
        ].filter(Boolean)
      : [];
    if (extras.length) {
      facts = [...facts, ...extras];
    }
    return plan;
  }

  function holdSlot(args = {}) {
    if (!policy.canBook) {
      return { ok: false, reason: "mission" };
    }
    const id = String(args.slotId || "");
    const slot = offered.find((item) => item.id === id);
    if (!slot) {
      return { ok: false, reason: "unknown_slot" };
    }
    if (offered.length > 1) {
      const view = { messages: thread, proposedSlots: offered };
      const chosen = chosenAcceptedSlot(turnText, view, offered);
      if (!chosen || slotId(chosen) !== slot.id || slotChoiceAmbiguous(turnText, view, offered)) {
        return { ok: false, reason: "ambiguous" };
      }
    }
    const offerName = currentOffer(args);
    const service = serviceForOffer(policy, offerName);
    const brief = briefForOffer(policy, offerName);
    const duration = bookingDuration(service, recordedDurationMinutes(brief) || 45);
    const assigned = pickBookingAssignment({
      policy,
      offer: offerName,
      rooms: agenda?.rooms || [],
      practitioners: agenda?.practitioners || [],
      appointments: agenda?.appointments || [],
      date: slot.date,
      time: slot.time,
      duration,
      preferredCabinId: args.cabinId || "",
    });
    if (sharedHolds.has(id) || !assigned) {
      return { ok: false, reason: "taken" };
    }
    sharedHolds.add(id);
    hold = {
      ...slot,
      duration: assigned.duration,
      cabinId: assigned.cabinId,
      cabinName: assigned.cabinName,
      practitionerId: assigned.practitionerId,
      practitionerName: assigned.practitionerName,
      serviceName: assigned.serviceName,
      dryRun: true,
      recorded: false,
    };
    return { ok: true, dryRun: true, recorded: false, slot: hold };
  }

  function rememberedAppointment() {
    const listed = Array.isArray(agenda?.appointments) ? agenda.appointments : [];
    let remembered = state.memory.appointment && typeof state.memory.appointment === "object"
      ? state.memory.appointment
      : null;
    if (!remembered && state.memory.bookedSlot?.date) {
      remembered = {
        date: state.memory.bookedSlot.date,
        time: state.memory.bookedSlot.time,
        status: state.memory.bookedSlot.status || "",
        id: state.memory.bookedSlot.id || state.memory.bookedSlot.appointmentId || "",
      };
    }
    if (!remembered && listed.length === 1) {
      const only = listed[0];
      remembered = {
        id: only.id || only.appointmentId || "",
        date: only.date || only.appointment_date || "",
        time: only.time || only.start || only.starts_at || "",
        status: only.status || "",
        serviceId: only.serviceId || only.service_id || "",
      };
    }
    if (!remembered) {
      return null;
    }
    const id = String(remembered.id || remembered.appointmentId || "");
    const match = listed.find((item) => id && String(item?.id || "") === id)
      || listed.find((item) => {
        const date = String(item?.date || item?.appointment_date || "").slice(0, 10);
        const time = String(item?.time || item?.start || item?.starts_at || "").slice(0, 5);
        return date && date === String(remembered.date || "").slice(0, 10)
          && time && time === String(remembered.time || "").slice(0, 5);
      });
    const serviceId = String(
      remembered.serviceId || remembered.service_id || match?.serviceId || match?.service_id || "",
    ).trim();
    const merged = match
      ? {
        ...remembered,
        id: remembered.id || match.id || "",
        date: remembered.date || match.date || match.appointment_date || "",
        time: remembered.time || match.time || match.start || match.starts_at || "",
        status: remembered.status || match.status || "",
      }
      : remembered;
    return serviceId ? { ...merged, serviceId } : merged;
  }

  const SCENE_SERVICE = "00000000-0000-4000-8000-000000000001";

  // Le simulateur n’a pas de prestation réelle. Cet identifiant d’aperçu
  // ne sert qu’au tour en cours et n’est jamais enregistré.
  function sceneServices() {
    if (simulator !== true) {
      return null;
    }
    const lists = normalizeAutomationServices(policy?.automationServices);
    const configured = Object.values(lists).some((ids) => ids.length > 0);
    if (configured) {
      return null;
    }
    return {
      confirmation: [SCENE_SERVICE],
      recoveryCancel: [SCENE_SERVICE],
      recoveryNoShow: [SCENE_SERVICE],
    };
  }

  function confirmAppointment() {
    const scene = sceneServices();
    let appointment = rememberedAppointment();
    if (scene && appointment && !appointment.serviceId) {
      appointment = { ...appointment, serviceId: SCENE_SERVICE };
    }
    const shared = {
      confirmation: policy?.confirmation,
      granted: policy?.confirmation?.granted === true,
      automationServices: scene || policy?.automationServices,
      text: turnText,
      history: thread,
      appointment,
      slots: offered,
      notices: state.memory.confirmationNotices,
      receipts: state.memory.confirmationReceipts,
      sms: policy?.sms,
      sentCount: Number(state.memory.confirmation?.sent || 0),
      confirmationState: state.memory.confirmation?.state || "",
      now,
    };
    let plan = decideConfirmation({ ...shared, slotHeld: false });
    if (plan.reason === "creneau_non_securise" && offered[0]) {
      const held = holdSlot({ slotId: offered[0].id });
      if (held.ok === true) {
        plan = decideConfirmation({ ...shared, slotHeld: true, slotId: offered[0].id });
      }
    }
    plan = { ...plan, sent: false, wrote: false, recorded: false };
    state.confirmation = plan;
    if ((plan.confirmed || plan.moved) && plan.appointment?.date) {
      const crm = planCrmChange({
        text: turnText,
        now,
        lead: state.memory.crm,
        evidence: {
          presenceConfirmed: true,
          appointmentDate: plan.appointment.date,
          appointmentTime: plan.appointment.time,
        },
        confirmationGranted: policy?.confirmation?.granted === true,
        messageAt: (now instanceof Date ? now : new Date(now || Date.now())).toISOString(),
      });
      state.plan = { ...crm, wrote: false, recorded: false };
      if (crm.applied && crm.lead) {
        state.memory = { ...state.memory, crm: crm.lead };
      }
    }
    if (plan.confirmed || plan.moved || plan.cancelled) {
      state.memory = {
        ...state.memory,
        appointment: plan.appointment || appointment,
        confirmation: {
          sent: Number(state.memory.confirmation?.sent || 0),
          state: plan.moved ? "rescheduled" : plan.cancelled ? "cancelled" : "confirmed",
          confirmed: plan.confirmed === true,
          rescheduled: plan.moved === true,
        },
      };
    }
    return plan;
  }

  function recover(args = {}) {
    const kind = args.kind === "no_show" || /no show|no-show|pas venue|absente|absent/.test(turnText) ? "no_show" : "cancel";
    const scene = sceneServices();
    const appointment = rememberedAppointment();
    const plan = decideRecovery({
      recovery: policy?.recovery,
      automationServices: scene || policy?.automationServices,
      serviceId: appointment?.serviceId || (scene ? SCENE_SERVICE : ""),
      text: turnText,
      history: [
        ...thread,
        { author: "lead", text: turnText, at: (now instanceof Date ? now : new Date()).toISOString() },
      ],
      kind,
      sentCount: Number(state.memory.recoveryCount || 0),
      newAppointmentRecorded: state.memory.appointmentRecorded === true,
      refused: state.memory.recoveryRefused === true,
      slots: offered,
      depositConfirmed: false,
      now,
      duplicate: state.memory.recoveryKey === `recovery:${kind}:${Number(state.memory.recoveryCount || 0) + 1}`,
    });
    state.recovery = plan;
    if (plan.reason === "stop") {
      state.memory = { ...state.memory, recoveryRefused: true, recoveryOpen: false };
    } else if (plan.reason === "rdv_pris") {
      state.memory = { ...state.memory, appointmentRecorded: true, recoveryOpen: false };
    } else if (plan.dueAt) {
      state.memory = {
        ...state.memory,
        recoveryOpen: true,
        recoveryKey: plan.dedupeKey,
        recoveryCount: Number(state.memory.recoveryCount || 0),
      };
    }
    return plan;
  }

  function commit(args = {}) {
    const askedStop = state.memory.stopped === true || isStop(turnText);
    const action = askedStop ? "stop" : String(args.action || "reply");
    const reply = String(args.reply || "").trim();
    const pricePlan = selectPriceLines({
      policy,
      offer: String(state.offer || ""),
      text: turnText,
      context: leadContext(thread),
    });
    const verdict = guardReply({
      reply,
      policy,
      facts,
      slots: offered,
      action,
      stopped: state.memory.stopped || action === "stop",
      health,
      advantages: [
        ...(state.memory.quote?.advantages || []),
        ...(state.recovery?.advantage ? [state.recovery.advantage] : []),
      ],
      offer: String(state.offer || ""),
      prospectText: turnText,
      history: thread,
      selectedLines: pricePlan.lines,
      appointmentRecorded: state.memory.appointmentRecorded === true,
      holdRecorded: hold?.recorded === true,
    });
    if (!verdict.ok) {
      return { accepted: false, errors: verdict.errors };
    }
    state.memory = applyMemoryPatch(state.memory, {
      ...(args.memoryPatch || {}),
      stopped: action === "stop" ? true : undefined,
      factsTold: [reply, ...(args.memoryPatch?.factsTold || [])],
      stage: args.memoryPatch?.stage || action,
    });
    if (hold) {
      state.memory = applyMemoryPatch(state.memory, {
        appointments: [{ ...hold, recorded: false }],
        promises: [`Créneau proposé, non enregistré : ${hold.label}`],
      });
    }
    if (action === "handoff") {
      state.memory = { ...state.memory, handoff: true };
    }
    return { accepted: true, reply, action, memory: state.memory };
  }

  const seenCalls = new Map();

  function execute(name, args = {}) {
    const replayable = name === "read_facts" || name === "search_slots";
    const replayKey = replayable ? `${name}:${JSON.stringify(args || {})}` : "";
    if (replayKey && seenCalls.has(replayKey)) {
      return seenCalls.get(replayKey);
    }
    if (args?.offer && (knownCare(policy, args.offer) || name === "search_slots" || name === "hold_slot")) {
      const incoming = String(args.offer);
      const resolved = offerForTurn(policy, state.offer || incoming, turnText);
      state.offer = resolved || state.offer || incoming;
    }
    const output = runTool(name, args);
    if (replayKey) {
      seenCalls.set(replayKey, output);
    }
    return output;
  }

  function runTool(name, args) {
    if (name === "read_facts") {
      return readFacts(args);
    }
    if (name === "search_slots") {
      return searchSlots(args);
    }
    if (name === "hold_slot") {
      return holdSlot(args);
    }
    if (name === "sync_crm") {
      return syncCrm(args);
    }
    if (name === "negotiate") {
      return negotiate(args);
    }
    if (name === "recover") {
      return recover(args);
    }
    if (name === "confirm_appointment") {
      return confirmAppointment();
    }
    if (name === "commit") {
      return commit(args);
    }
    return { error: "unknown_tool" };
  }

  return {
    definitions() {
      return definitionsFor(policy);
    },
    execute,
    noteHealth(text) {
      const classified = classifyHealthMessage(text);
      health.personal = classified.personal;
      health.general = classified.general;
      return classified;
    },
    slotsOffered: () => offered.slice(),
    hold: () => hold,
    memory: () => state.memory,
    sync: () => syncCrm({}),
    crm: () => state.plan,
    commercial: () => state.commercial,
    recovery: () => state.recovery,
    confirmation: () => state.confirmation,
    setOffer(offer) {
      state.offer = offer;
    },
  };
}

function definitionsFor(policy = {}) {
  const allowed = new Set(["read_facts", "sync_crm", "commit"]);
  if (policy.canBook === true) {
    allowed.add("search_slots");
    allowed.add("hold_slot");
  }
  if (policy.negotiation?.quotesGranted === true || policy.negotiation?.commercialGranted === true) {
    allowed.add("negotiate");
  }
  if (policy.recovery?.cancelGranted === true || policy.recovery?.noShowGranted === true) {
    allowed.add("recover");
  }
  if (policy.confirmation?.granted === true) {
    allowed.add("confirm_appointment");
  }
  return toolCatalog().filter((item) => allowed.has(item.name));
}

function toolCatalog() {
  return [
    {
      name: "read_facts",
      description: "Lit uniquement la fiche, les tarifs, les horaires, les acomptes et les consignes de CE centre.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: { offer: { type: "string" } },
        required: ["offer"],
      },
    },
    {
      name: "search_slots",
      description: "Cherche des créneaux réels sur la période demandée, y compris un mois entier ou une date à partir de. N'invente rien. Les jours vont de 0 dimanche à 6 samedi. Ne renvoie jamais une date antérieure à la disponibilité exprimée. N'affirme une période vérifiée que si searchedFrom et searchedUntil la couvrent.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          offer: { type: "string" },
          date: { type: "string" },
          fromDate: { type: "string" },
          untilDate: { type: "string" },
          month: { type: "string" },
          dayPart: { type: "string" },
          weekdays: { type: "array", items: { type: "integer" } },
          excludedWeekdays: { type: "array", items: { type: "integer" } },
          excludedDates: { type: "array", items: { type: "string" } },
          afterHour: { type: "integer" },
          beforeHour: { type: "integer" },
        },
        required: ["offer"],
      },
    },
    {
      name: "hold_slot",
      description: "Réserve un créneau déjà proposé, y compris au message précédent, sans l'enregistrer dans l'agenda.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: { slotId: { type: "string" } },
        required: ["slotId"],
      },
    },
    {
      name: "sync_crm",
      description: "Propose un statut CRM. L'outil applique les règles du centre et peut refuser. Il n'écrit pas dans le CRM.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: { status: { type: "string" } },
        required: ["status"],
      },
    },
    {
      name: "recover",
      description: "Décide une relance d'annulation ou de No show. Le serveur choisit l'échéance, les créneaux réels et les limites du centre. Aucun message n'est envoyé.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: { kind: { type: "string" } },
        required: [],
      },
    },
    {
      name: "negotiate",
      description: "Décide un devis ou un avantage. Le serveur applique les plafonds du centre et peut refuser. N'annonce que ce que l'outil accorde.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          kind: { type: "string" },
          percent: { type: "integer" },
          sessions: { type: "integer" },
          sessionsCount: { type: "integer" },
          perkId: { type: "string" },
          comment: { type: "string" },
          offer: { type: "string" },
        },
        required: [],
      },
    },
    {
      name: "confirm_appointment",
      description: "Confirme, déplace ou annule un rendez-vous déjà pris, y compris s'il a été posé par l'équipe. Le serveur consulte les créneaux réels, refuse un envoi en double et n'écrit ni dans le CRM ni dans l'agenda.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {},
        required: [],
      },
    },
    {
      name: "commit",
      description: "Valide la réponse. Refusée si un fait n'est pas sorti d'un outil. memoryPatch.profile.firstName garde le prénom.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          reply: { type: "string" },
          action: { type: "string" },
          memoryPatch: { type: "object" },
        },
        required: ["reply", "action"],
      },
    },
  ];
}

module.exports = {
  createToolbelt,
  slotId,
};
