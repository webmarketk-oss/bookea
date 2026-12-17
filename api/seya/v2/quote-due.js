const {
  QUOTE_EVENT,
  advanceQuoteSheet,
  latestDueQuotes,
  quoteRights,
  serializeQuoteSheet,
} = require("./quote-sheet");

function parisToday(now) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(
    now instanceof Date ? now : new Date(),
  );
}

function clientOf(lead) {
  const client = Array.isArray(lead?.clients) ? lead.clients[0] : lead?.clients;
  return {
    phone: String(client?.phone || "").trim(),
    firstName: String(client?.first_name || "").trim(),
  };
}

async function sendDueQuoteFollowUps({ supabase, now, isQuiet, deliver }) {
  const { data: centers, error } = await supabase
    .from("centers")
    .select("id,name,modules:settings->seya->modules,negotiation:settings->seya->negotiation");
  if (error || !Array.isArray(centers) || centers.length === 0) {
    return [];
  }
  const eligible = centers.filter((row) => {
    const rights = quoteRights({ modules: row.modules, negotiation: row.negotiation });
    return rights.quotes === true && rights.followEnabled === true;
  });
  if (!eligible.length) {
    return [];
  }
  const today = parisToday(now);
  const sent = [];
  for (const center of eligible) {
    if (typeof isQuiet === "function" && isQuiet(center)) {
      continue;
    }
    const { data: rows, error: readError } = await supabase
      .from("lead_events")
      .select("id,center_id,lead_id,note,to_value,created_at")
      .eq("center_id", center.id)
      .eq("event_type", QUOTE_EVENT)
      .lte("to_value", today)
      .order("created_at", { ascending: false })
      .limit(20);
    if (readError || !Array.isArray(rows) || rows.length === 0) {
      continue;
    }
    const rights = quoteRights({ modules: center.modules, negotiation: center.negotiation });
    for (const item of latestDueQuotes(rows, today)) {
      const step = Math.max(0, Math.floor(Number(item.sheet.sentCount) || 0));
      const live = rights.followups[step] || {};
      const templateName = String(live.template || "").trim();
      const liveMessage = String(live.message || "").trim();
      const message = String(item.sheet.nextMessage || liveMessage).trim();
      // Hors fenêtre de 24 h, Meta n'accepte qu'un modèle approuvé choisi pour CE palier.
      // Sans ce modèle, on n'appelle pas WhatsApp : la fiche reste à échéance.
      if (!message || !templateName) {
        continue;
      }
      const next = advanceQuoteSheet({ ...item.sheet, nextMessage: message });
      const patch = {
        to_value: next.nextDueOn || null,
        note: serializeQuoteSheet(next),
      };
      const { data: lead, error: leadError } = await supabase
        .from("leads")
        .select("id,clients(first_name,phone)")
        .eq("id", item.leadId)
        .eq("center_id", center.id)
        .maybeSingle();
      const person = clientOf(lead);
      if (leadError || !person.phone) {
        continue;
      }
      const result = await deliver({
        centerId: center.id,
        centerName: center.name || "",
        leadId: item.leadId,
        phone: person.phone,
        firstName: person.firstName,
        care: item.sheet.care || "",
        message,
        template: templateName,
        step: item.sheet.sentCount || 0,
        dueOn: item.sheet.nextDueOn,
      });
      if (result?.sent || result?.alreadyStored) {
        await supabase.from("lead_events").update(patch).eq("id", item.id).eq("center_id", center.id);
        sent.push({ centerId: center.id, leadId: item.leadId, kind: "quote" });
      }
    }
  }
  return sent;
}

module.exports = {
  sendDueQuoteFollowUps,
};
