/**
 * Confirmation et reprises, à partir d'un changement de statut déjà écrit.
 * La file se date à ce moment-là. Juste avant l'envoi, le parcours relit
 * le statut du prospect et l'horaire réel du rendez-vous. Une fiche ancienne
 * n'est pas rattrapée.
 */
const { timezoneForCenter } = require("../../../lib/center-timezone");
const { scheduleColumns } = require("../due-schedule");
const { mirrorConversationKey, nextConversationUpdatedAt } = require("../conversation-mirror");
const { serviceAllowed } = require("./automation-services");
const { confirmationDueAt, secondReminderDueAt } = require("./confirmation");
const { moduleAllowed } = require("./modules");
const { dueAfter, normalizeRecovery } = require("./recovery");

const FRESH_MS = 15 * 60 * 1000;
const CLIENT_CONFIRMED = "confirmed par le client";
const LEAD_SAFE = new Set([
  "",
  "En cours",
  "Qualifié",
  "RDV proposé",
  "RDV pris",
  "RDV confirmé",
  "Nouveau",
  "Annulation",
  "No show",
]);

function plain(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function statusKind(status) {
  const value = plain(status);
  if (!value) {
    return "";
  }
  if (/no[_ -]?show|pas venu/.test(value)) {
    return "no_show";
  }
  if (/annul|cancel/.test(value)) {
    return "cancel";
  }
  if (value === "done" || /termine|effectue/.test(value)) {
    return "done";
  }
  if (value === "present" || value === "rdv confirme") {
    return "presence";
  }
  return "booked";
}

function isFresh(updatedAt, now) {
  const at = Date.parse(updatedAt || "");
  if (!Number.isFinite(at)) {
    return false;
  }
  const age = now.getTime() - at;
  return age <= FRESH_MS && age >= -60 * 1000;
}

function clockOf(row) {
  const date = String(row?.appointment_date || row?.date || "").slice(0, 10);
  const time = String(row?.starts_at || row?.time || "").slice(0, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    return null;
  }
  return { date, time, slot: `${date}|${time}` };
}

function matchAppointment(candidates, appointmentId, kind) {
  const rows = (Array.isArray(candidates) ? candidates : []).filter((row) => row?.id);
  if (appointmentId) {
    return {
      appointment: rows.find((row) => String(row.id) === String(appointmentId)) || { id: appointmentId },
      ambiguous: false,
    };
  }
  const wanted = rows.filter((row) => statusKind(row.status) === kind);
  const pool = wanted.length ? wanted : rows.filter((row) => statusKind(row.status) === "booked");
  if (pool.length === 1) {
    return { appointment: pool[0], ambiguous: false };
  }
  if (pool.length > 1) {
    return { appointment: null, ambiguous: true };
  }
  return { appointment: null, ambiguous: false };
}

function jobs(list) {
  return (Array.isArray(list) ? list : []).filter((item) => item && item.key);
}

function upsertJob(list, job) {
  const next = jobs(list).filter((item) => {
    if (item.key === job.key) {
      return false;
    }
    return !job.appointmentId || item.appointmentId !== job.appointmentId;
  });
  next.push(job);
  return next;
}

function withoutAppointment(list, appointmentId) {
  const id = String(appointmentId || "");
  return jobs(list).filter((item) => !id || String(item.appointmentId || "") !== id);
}

function clientAlreadyConfirmed(row) {
  return String(row?.client_response || "") === CLIENT_CONFIRMED;
}

function leadLabel(kind) {
  if (kind === "cancel") {
    return "Annulation";
  }
  if (kind === "no_show") {
    return "No show";
  }
  return "";
}

function agendaStatus(kind) {
  if (kind === "cancel") {
    return "cancelled";
  }
  if (kind === "no_show") {
    return "no_show";
  }
  return "";
}

function emptyPlan(reason) {
  return {
    reason,
    appointmentPatch: null,
    leadStatus: "",
    confirmationJobs: null,
    recoveryJobs: null,
  };
}

function planCenterAutomation({ now = new Date(), seya = {}, event = {}, candidates = [], conversation = {} }) {
  const moment = now instanceof Date ? now : new Date(now);
  if (!isFresh(event.updatedAt, moment)) {
    return emptyPlan("ancien");
  }
  const kind = event.kind || statusKind(event.toStatus);
  if (!kind || kind === "done") {
    return emptyPlan("ignore");
  }
  const confirmationJobs = jobs(conversation.confirmationJobs);
  const recoveryJobs = jobs(conversation.recoveryJobs);
  const found = matchAppointment(candidates, event.appointmentId, kind);
  if (found.ambiguous) {
    if (kind === "presence") {
      const ids = [...new Set(confirmationJobs.map((item) => item.appointmentId).filter(Boolean))];
      if (ids.length === 1) {
        return {
          ...emptyPlan("presence"),
          confirmationJobs: withoutAppointment(confirmationJobs, ids[0]),
          recoveryJobs,
        };
      }
    }
    return emptyPlan("ambigu");
  }
  const appointment = found.appointment;
  const serviceId = appointment?.service_id || event.serviceId || "";
  const zone = event.timeZone || "Europe/Paris";

    if (kind === "booked" || kind === "presence") {
    let nextRecovery = recoveryJobs;
    if (kind === "booked") {
      const leadId = String(event.leadId || appointment?.lead_id || "");
      nextRecovery = recoveryJobs.filter((item) => {
        const jobLead = String(item.leadId || "");
        if (!jobLead) {
          return false;
        }
        return !leadId || jobLead !== leadId;
      });
    }
    if (kind === "presence" || clientAlreadyConfirmed(appointment)) {
      return {
        ...emptyPlan("presence"),
        confirmationJobs: withoutAppointment(confirmationJobs, appointment?.id),
        recoveryJobs,
      };
    }
    const granted = moduleAllowed(seya, "confirmation");
    const enabled = seya?.confirmation?.enabled === true;
    const allowed = granted && enabled && serviceAllowed(seya.automationServices, "confirmation", serviceId);
    if (!allowed || !appointment?.id) {
      return {
        ...emptyPlan(allowed ? "sans_rendez_vous" : "ferme"),
        recoveryJobs: nextRecovery,
        confirmationJobs,
      };
    }
    const clock = clockOf(appointment);
    if (!clock) {
      return { ...emptyPlan("horaire"), recoveryJobs: nextRecovery, confirmationJobs };
    }
    const same = confirmationJobs.find((item) => item.appointmentId === appointment.id && item.slot === clock.slot);
    if (same) {
      return { ...emptyPlan("deja"), confirmationJobs, recoveryJobs: nextRecovery };
    }
    const instant = require("../../../lib/center-timezone").wallTimeToUtcIso(`${clock.date}T${clock.time}:00`, zone);
    const dueAt = confirmationDueAt(instant, seya.confirmation, zone);
    if (!dueAt) {
      return { ...emptyPlan("hors_delai"), confirmationJobs: withoutAppointment(confirmationJobs, appointment.id), recoveryJobs: nextRecovery };
    }
    return {
      reason: "confirmation",
      appointmentPatch: null,
      leadStatus: "",
      confirmationJobs: upsertJob(confirmationJobs, {
        key: `confirmation:${appointment.id}`,
        appointmentId: appointment.id,
        leadId: String(event.leadId || appointment.lead_id || ""),
        dueAt,
        slot: clock.slot,
        step: 0,
      }),
      recoveryJobs: nextRecovery,
    };
  }

  if (kind !== "cancel" && kind !== "no_show") {
    return emptyPlan("ignore");
  }
  const moduleId = kind === "no_show" ? "recovery_noshow" : "recovery_cancel";
  const channel = kind === "no_show" ? "recovery_noshow" : "recovery_cancel";
  const rules = normalizeRecovery(seya.recovery);
  const enabled = kind === "no_show" ? rules.noShowEnabled : rules.cancelEnabled;
  const granted = moduleAllowed(seya, moduleId);
  const allowed = granted && enabled && serviceAllowed(seya.automationServices, channel, serviceId);
  const appointmentId = String(appointment?.id || "");
  const leadId = String(event.leadId || appointment?.lead_id || "");
  const key = appointmentId ? `recovery:${kind}:${appointmentId}` : `recovery:${kind}:lead:${leadId}`;
  const unattached = appointmentId
    ? recoveryJobs.find((item) => item.kind === kind && !item.appointmentId && item.leadId === leadId)
    : null;
  const existing = recoveryJobs.find((item) => item.key === key || (appointmentId && item.appointmentId === appointmentId && item.kind === kind)) || unattached;
  const label = leadLabel(kind);
  const currentLead = String(event.leadStatus || "");
  const currentAgenda = statusKind(appointment?.status);
  const canLead = LEAD_SAFE.has(currentLead) && currentLead !== label;
  const canAgenda = Boolean(appointmentId) && currentAgenda !== kind;
  if (!allowed) {
    return emptyPlan(granted && enabled ? "prestation_non_eligible" : "ferme");
  }
  if (!appointmentId && !leadId) {
    return emptyPlan("sans_cible");
  }
  if (existing) {
    const attached = existing === unattached
      ? recoveryJobs.map((item) => (item === unattached ? { ...item, appointmentId, key } : item))
      : recoveryJobs;
    return {
      reason: "deja",
      appointmentPatch: canAgenda ? { id: appointmentId, status: agendaStatus(kind) } : null,
      leadStatus: canLead ? label : "",
      confirmationJobs: withoutAppointment(confirmationJobs, appointmentId),
      recoveryJobs: attached,
    };
  }
  const sequence = kind === "no_show" ? rules.noShowFollowups : rules.cancelFollowups;
  const first = sequence[0];
  if (!first) {
    return emptyPlan("sans_relance");
  }
  return {
    reason: "reprise",
    appointmentPatch: canAgenda ? { id: appointmentId, status: agendaStatus(kind) } : null,
    leadStatus: canLead ? label : "",
    confirmationJobs: withoutAppointment(confirmationJobs, appointmentId),
    recoveryJobs: upsertJob(recoveryJobs, {
      key,
      kind,
      appointmentId,
      leadId,
      dueAt: dueAfter(moment, first.afterDays, zone),
      step: 0,
    }),
  };
}

function applyPlanToConversation(conversation, plan) {
  const next = { ...(conversation || {}) };
  if (Array.isArray(plan?.confirmationJobs)) {
    next.confirmationJobs = plan.confirmationJobs;
    delete next.confirmationReminder;
    delete next.confirmationDueAt;
  }
  if (Array.isArray(plan?.recoveryJobs)) {
    next.recoveryJobs = plan.recoveryJobs;
    delete next.recoveryReminder;
    next.recoveryOpen = plan.recoveryJobs.length > 0;
  }
  return next;
}

function outboundStop(leadStatus, conversation) {
  const value = plain(leadStatus);
  if (/discussion avec ?le centre/.test(value)) {
    return "discussion";
  }
  if (/pas interesse|prospect perdu|client perdu|intraitable|hors[- ]?zone|doublon|numero invalide|contre[- ]?indication/.test(value)) {
    return "arret";
  }
  if (conversation?.leadPause?.at || conversation?.recoveryRefused === true || conversation?.v2Memory?.recoveryRefused === true) {
    return "arret";
  }
  return "";
}

function prepareAutomationSend({ now = new Date(), seya = {}, conversation = {}, appointment = null, lead = null, timeZone = "Europe/Paris" }) {
  const moment = now instanceof Date ? now : new Date(now);
  const zone = timeZone || "Europe/Paris";
  const confirmationJobs = jobs(conversation.confirmationJobs);
  const recoveryJobs = jobs(conversation.recoveryJobs);
  const refused = outboundStop(lead?.status, conversation);
  const dueConfirmation = confirmationJobs.find((item) => Date.parse(item.dueAt || "") <= moment.getTime());
  const dueRecovery = recoveryJobs.find((item) => Date.parse(item.dueAt || "") <= moment.getTime());
  if (refused === "discussion" && (dueConfirmation || dueRecovery)) {
    return {
      send: false,
      reason: "discussion",
      confirmationJobs,
      recoveryJobs,
    };
  }
  if (refused && (dueConfirmation || dueRecovery)) {
    return {
      send: false,
      reason: "arret",
      confirmationJobs: [],
      recoveryJobs: [],
    };
  }
  if (dueConfirmation) {
    const kind = statusKind(appointment?.status);
    const clock = clockOf(appointment);
    if (!appointment?.id || kind === "cancel" || kind === "no_show" || kind === "done" || kind === "presence" || clientAlreadyConfirmed(appointment) || !clock) {
      return {
        send: false,
        reason: "caduc",
        confirmationJobs: withoutAppointment(confirmationJobs, dueConfirmation.appointmentId),
        recoveryJobs,
      };
    }
    const rules = seya.confirmation || {};
    if (dueConfirmation.slot && clock.slot !== dueConfirmation.slot) {
      const movedAt = require("../../../lib/center-timezone").wallTimeToUtcIso(`${clock.date}T${clock.time}:00`, zone);
      const movedDue = confirmationDueAt(movedAt, rules, zone);
      const nextJobs = withoutAppointment(confirmationJobs, dueConfirmation.appointmentId);
      if (movedDue && Date.parse(movedDue) > moment.getTime()) {
        nextJobs.push({ ...dueConfirmation, slot: clock.slot, dueAt: movedDue, step: 0 });
      }
      return {
        send: false,
        reason: "deplace",
        confirmationJobs: nextJobs,
        recoveryJobs,
      };
    }
    const template = String(rules.template || "").trim();
    if (!template) {
      return {
        send: false,
        reason: "template_requis",
        confirmationJobs: withoutAppointment(confirmationJobs, dueConfirmation.appointmentId),
        recoveryJobs,
      };
    }
    const instant = require("../../../lib/center-timezone").wallTimeToUtcIso(`${clock.date}T${clock.time}:00`, zone);
    const second = rules.secondReminder === true ? secondReminderDueAt(instant, rules, zone) : "";
    const nextJobs = withoutAppointment(confirmationJobs, dueConfirmation.appointmentId);
    if (dueConfirmation.step === 0 && second) {
      nextJobs.push({ ...dueConfirmation, step: 1, dueAt: second, slot: clock.slot });
    }
    return {
      send: true,
      purpose: "confirmation",
      template,
      appointmentId: dueConfirmation.appointmentId,
      confirmationJobs: nextJobs,
      recoveryJobs,
    };
  }
  if (dueRecovery) {
    const visit = appointment?.id ? statusKind(appointment.status) : "";
    if (visit === "booked" || visit === "presence") {
      return {
        send: false,
        reason: "rdv_pris",
        confirmationJobs,
        recoveryJobs: recoveryJobs.filter((item) => item.key !== dueRecovery.key),
      };
    }
    const rules = normalizeRecovery(seya.recovery);
    const sequence = dueRecovery.kind === "no_show" ? rules.noShowFollowups : rules.cancelFollowups;
    const step = sequence[dueRecovery.step] || null;
    const template = String(step?.template || (dueRecovery.kind === "no_show" ? rules.noShowTemplate : rules.cancelTemplate) || "").trim();
    if (!step || !template) {
      return {
        send: false,
        reason: template ? "plafond" : "template_requis",
        confirmationJobs,
        recoveryJobs: recoveryJobs.filter((item) => item.key !== dueRecovery.key),
      };
    }
    const next = recoveryJobs.filter((item) => item.key !== dueRecovery.key);
    const following = sequence[dueRecovery.step + 1];
    if (following) {
      next.push({
        ...dueRecovery,
        step: dueRecovery.step + 1,
        dueAt: dueAfter(moment, following.afterDays, zone),
      });
    }
    return {
      send: true,
      purpose: "recovery",
      template,
      text: step.message || (dueRecovery.kind === "no_show" ? rules.noShowInstructions : rules.cancelInstructions),
      appointmentId: dueRecovery.appointmentId,
      confirmationJobs,
      recoveryJobs: next,
    };
  }
  return { send: false, reason: "rien", confirmationJobs, recoveryJobs };
}

async function loadOwnedAppointment(supabase, centerId, appointmentId) {
  if (!appointmentId) {
    return null;
  }
  const { data, error } = await supabase
    .from("appointments")
    .select("id,center_id,lead_id,client_id,service_id,appointment_date,starts_at,status,client_response,updated_at")
    .eq("id", appointmentId)
    .eq("center_id", centerId)
    .maybeSingle();
  if (error || !data) {
    return null;
  }
  return data;
}

async function loadLeadAppointments(supabase, centerId, leadId) {
  if (!leadId) {
    return [];
  }
  const { data, error } = await supabase
    .from("appointments")
    .select("id,center_id,lead_id,client_id,service_id,appointment_date,starts_at,status,client_response,updated_at")
    .eq("center_id", centerId)
    .eq("lead_id", leadId)
    .order("appointment_date", { ascending: false })
    .limit(8);
  if (error) {
    return [];
  }
  return data || [];
}

async function loadConversation(supabase, centerId, leadId, phone) {
  const rows = [];
  if (leadId) {
    const { data, error } = await supabase
      .from("seya_conversations")
      .select("id,center_id,conversation_key,lead_id,data,updated_at")
      .eq("center_id", centerId)
      .eq("lead_id", leadId)
      .limit(5);
    if (!error && Array.isArray(data)) {
      rows.push(...data);
    }
  }
  const last9 = String(phone || "").replace(/\D/g, "").slice(-9);
  if (last9.length >= 9) {
    const { data, error } = await supabase
      .from("seya_conversations")
      .select("id,center_id,conversation_key,lead_id,data,updated_at")
      .eq("center_id", centerId)
      .eq("phone_last9", last9)
      .limit(5);
    if (!error && Array.isArray(data)) {
      rows.push(...data);
    }
  }
  return rows.find((row) => jobs(row?.data?.recoveryJobs).length || jobs(row?.data?.confirmationJobs).length) || rows[0] || null;
}

async function saveConversation(supabase, centerId, lead, conversation, plan, stored) {
  const next = applyPlanToConversation(conversation || { leadId: lead?.id, phone: lead?.phone, firstName: lead?.first_name }, plan);
  next.leadId = next.leadId || lead?.id || "";
  next.phone = next.phone || lead?.phone || "";
  next.firstName = next.firstName || lead?.first_name || "";
  next.centerId = centerId;
  const key = stored?.conversation_key || mirrorConversationKey(next);
  if (!key) {
    return next;
  }
  const previous = stored?.updated_at ? String(stored.updated_at) : "";
  const row = {
    center_id: centerId,
    conversation_key: key,
    lead_id: String(next.leadId || "").trim() || null,
    phone_last9: String(next.phone || "").replace(/\D/g, "").slice(-9) || null,
    data: next,
    updated_at: nextConversationUpdatedAt(previous),
    ...scheduleColumns(next, new Date(), {}),
  };
  if (previous) {
    const saved = await supabase
      .from("seya_conversations")
      .update(row)
      .eq("center_id", centerId)
      .eq("conversation_key", key)
      .eq("updated_at", previous)
      .select("id");
    if (saved?.error || !Array.isArray(saved?.data) || saved.data.length === 0) {
      return conversation;
    }
    return next;
  }
  await supabase.from("seya_conversations").upsert(row, { onConflict: "center_id,conversation_key" });
  return next;
}

async function applyAutomationEvent(supabase, input = {}) {
  const centerId = String(input.centerId || "").trim();
  const leadId = String(input.leadId || "").trim();
  const appointmentId = String(input.appointmentId || "").trim();
  if (!centerId || (!leadId && !appointmentId)) {
    return emptyPlan("sans_cible");
  }
  const { data: center, error } = await supabase
    .from("centers")
    .select("id,name,slug,settings")
    .eq("id", centerId)
    .maybeSingle();
  if (error || !center) {
    return emptyPlan("centre");
  }
  const seya = center.settings?.seya || {};
  const owned = await loadOwnedAppointment(supabase, centerId, appointmentId);
  const leadAppointments = appointmentId
    ? (owned ? [owned] : [])
    : await loadLeadAppointments(supabase, centerId, leadId);
  const leadKey = leadId || owned?.lead_id || "";
  const leadResult = leadKey
    ? await supabase.from("leads").select("id,status,phone,first_name,service_id,center_id,updated_at").eq("id", leadKey).eq("center_id", centerId).maybeSingle()
    : { data: null, error: null };
  if (leadResult.error) {
    return emptyPlan("crm_illisible");
  }
  const lead = leadResult.data;
  if (lead && String(lead.center_id) !== centerId) {
    return emptyPlan("centre");
  }
  let phone = lead?.phone || input.phone || "";
  let firstName = lead?.first_name || input.firstName || "";
  if (!phone && owned?.client_id) {
    const { data: client } = await supabase
      .from("clients")
      .select("phone,first_name")
      .eq("id", owned.client_id)
      .eq("center_id", centerId)
      .maybeSingle();
    phone = client?.phone || "";
    firstName = firstName || client?.first_name || "";
  }
  const updatedAt = owned?.updated_at || lead?.updated_at || "";
  const stored = await loadConversation(supabase, centerId, leadKey, phone);
  const observed = statusKind(owned?.status || lead?.status);
  const kind = input.kind === "presence" ? "presence" : observed;
  const plan = planCenterAutomation({
    now: input.now || new Date(),
    seya,
    event: {
      updatedAt,
      kind,
      appointmentId: owned?.id || "",
      leadId: leadKey,
      leadStatus: lead?.status || "",
      serviceId: owned?.service_id || lead?.service_id || "",
      timeZone: timezoneForCenter(center) || "Europe/Paris",
    },
    candidates: leadAppointments,
    conversation: stored?.data || { phone, firstName, leadId: leadKey },
  });
  if (plan.appointmentPatch?.id) {
    await supabase
      .from("appointments")
      .update({ status: plan.appointmentPatch.status, updated_at: new Date().toISOString() })
      .eq("id", plan.appointmentPatch.id)
      .eq("center_id", centerId);
  }
  if (plan.leadStatus && leadKey) {
    await supabase
      .from("leads")
      .update({ status: plan.leadStatus, updated_at: new Date().toISOString() })
      .eq("id", leadKey)
      .eq("center_id", centerId);
  }
  const before = stored?.data || {};
  const confirmChanged = Array.isArray(plan.confirmationJobs)
    && JSON.stringify(plan.confirmationJobs) !== JSON.stringify(jobs(before.confirmationJobs));
  const recoveryChanged = Array.isArray(plan.recoveryJobs)
    && JSON.stringify(plan.recoveryJobs) !== JSON.stringify(jobs(before.recoveryJobs));
  if (confirmChanged || recoveryChanged) {
    await saveConversation(
      supabase,
      centerId,
      { id: leadKey, phone, first_name: firstName },
      stored?.data || { phone, firstName, leadId: leadKey },
      plan,
      stored,
    );
  }
  return plan;
}

async function stampConversationAutomation(supabase, conversation, input = {}) {
  const centerId = String(input.centerId || conversation?.centerId || "").trim();
  const appointment = input.appointment || await loadOwnedAppointment(supabase, centerId, input.appointmentId);
  if (!appointment?.id) {
    return conversation;
  }
  const plan = planCenterAutomation({
    now: input.now || new Date(),
    seya: input.seya || {},
    event: {
      updatedAt: input.kind === "presence" ? new Date().toISOString() : (appointment.updated_at || ""),
      kind: input.kind || statusKind(appointment.status),
      appointmentId: appointment.id,
      leadId: appointment.lead_id || conversation?.leadId || "",
      leadStatus: input.leadStatus || "",
      serviceId: appointment.service_id || "",
      timeZone: input.timeZone || "Europe/Paris",
    },
    candidates: [appointment],
    conversation,
  });
  if (!Array.isArray(plan.confirmationJobs) && !Array.isArray(plan.recoveryJobs)) {
    return conversation;
  }
  const next = applyPlanToConversation(conversation, plan);
  if (Array.isArray(plan.confirmationJobs)) {
    delete conversation.confirmationReminder;
    delete conversation.confirmationDueAt;
  }
  if (Array.isArray(plan.recoveryJobs)) {
    delete conversation.recoveryReminder;
  }
  Object.assign(conversation, next);
  return conversation;
}

module.exports = {
  FRESH_MS,
  applyAutomationEvent,
  applyPlanToConversation,
  isFresh,
  matchAppointment,
  planCenterAutomation,
  prepareAutomationSend,
  stampConversationAutomation,
  statusKind,
};
