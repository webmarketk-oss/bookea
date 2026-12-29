const { mirrorConversationKey, nextConversationUpdatedAt } = require("./conversation-mirror");
const { prepareAutomationSend } = require("./v2/automation-event");
const { timezoneForCenter } = require("../../lib/center-timezone");

async function oneLead(supabase, centerId, leadId) {
  if (!leadId) {
    return null;
  }
  const { data, error } = await supabase
    .from("leads")
    .select("id,status")
    .eq("id", leadId)
    .eq("center_id", centerId)
    .maybeSingle();
  if (error) {
    return { error: true };
  }
  return data;
}

async function oneAppointment(supabase, centerId, appointmentId) {
  if (!appointmentId) {
    return null;
  }
  const { data, error } = await supabase
    .from("appointments")
    .select("id,center_id,service_id,appointment_date,starts_at,status,client_response")
    .eq("id", appointmentId)
    .eq("center_id", centerId)
    .maybeSingle();
  if (error) {
    return null;
  }
  return data;
}

async function deliverDueAutomations(supabase, center, conversations, now = new Date()) {
  const seya = center?.settings?.seya || {};
  const zone = timezoneForCenter(center) || "Europe/Paris";
  const { sendSharedWhatsApp } = require("./whatsapp");
  let sent = 0;
  for (const conversation of conversations || []) {
    const due = [...(conversation.confirmationJobs || []), ...(conversation.recoveryJobs || [])].find((item) => {
      const at = Date.parse(item?.dueAt || "");
      return Number.isFinite(at) && at <= now.getTime();
    });
    if (!due) {
      continue;
    }
    const appointment = due.appointmentId ? await oneAppointment(supabase, center.id, due.appointmentId) : null;
    const leadId = due.leadId || conversation.leadId || appointment?.lead_id || "";
    const lead = await oneLead(supabase, center.id, leadId);
    if (lead?.error) {
      continue;
    }
    const ready = prepareAutomationSend({ now, seya, conversation, appointment, lead, timeZone: zone });
    if (!ready.send && ready.reason === "rien") {
      continue;
    }
    let deliveredText = "";
    if (ready.send) {
      if (!conversation.phone) {
        continue;
      }
      const result = await sendSharedWhatsApp(conversation.phone, ready.text || "Votre rendez-vous", {
        supabase,
        centerId: center.id,
        appointmentId: ready.appointmentId,
        templateName: ready.template,
        purpose: ready.purpose,
        firstName: conversation.firstName || "",
        centerName: center.name || "",
        preferTemplate: ready.purpose === "confirmation",
      }).catch(() => ({ sent: false }));
      if (!result?.sent) {
        continue;
      }
      sent += 1;
      deliveredText = String(result.text || ready.text || "").trim();
    }
    const next = { ...conversation };
    if (Array.isArray(ready.confirmationJobs)) {
      next.confirmationJobs = ready.confirmationJobs;
      delete next.confirmationReminder;
      delete next.confirmationDueAt;
    }
    if (Array.isArray(ready.recoveryJobs)) {
      next.recoveryJobs = ready.recoveryJobs;
      delete next.recoveryReminder;
      next.recoveryOpen = ready.recoveryJobs.length > 0;
    }
    if (deliveredText) {
      next.messages = [...(next.messages || []), { author: "seya", text: deliveredText, at: now.toISOString() }];
    }
    const key = next.conversationKey || mirrorConversationKey(next);
    delete next.conversationKey;
    if (key) {
      const current = await supabase
        .from("seya_conversations")
        .select("updated_at")
        .eq("center_id", center.id)
        .eq("conversation_key", key)
        .maybeSingle();
      if (current?.error) {
        continue;
      }
      const previous = current?.data?.updated_at ? String(current.data.updated_at) : "";
      let write = supabase
        .from("seya_conversations")
        .update({ data: next, updated_at: nextConversationUpdatedAt(previous) })
        .eq("center_id", center.id)
        .eq("conversation_key", key);
      if (previous) {
        write = write.eq("updated_at", previous);
      }
      const saved =
        typeof write?.select === "function" ? await write.select("id") : await write;
      if (saved?.error || (previous && Array.isArray(saved?.data) && saved.data.length === 0)) {
        continue;
      }
    }
    Object.assign(conversation, next);
  }
  return { sent };
}

module.exports = { deliverDueAutomations };
