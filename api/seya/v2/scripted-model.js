const { asksPrice, speakPrices } = require("./price-talk");
const { CHECKING_REPLY, explicitSlotAccept } = require("./booking");
const AVAILABILITY_ASK = "Quelles sont vos disponibilités pour ce rappel ?";
const CALLBACK_OFFER =
  "Souhaitez-vous que notre experte vous rappelle afin d'échanger avec vous et de vous présenter les solutions adaptées à vos attentes ?";

function qualifyPlain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function offersCallbackAsk(text) {
  return /souhaitez-vous .{0,90}rappelle|notre experte vous rappelle afin|du centre vous rappelle pour/.test(qualifyPlain(text));
}

function refusedCallback(text) {
  const value = qualifyPlain(text);
  return /^(non|non merci|pas maintenant|pas pour l'instant|pas pour le moment)\b/.test(value)
    || /ne (me )?rappelez pas|pas de rappel|je ne veux pas (etre|qu'on me) rappel/.test(value);
}

function hasAvailability(text) {
  const value = qualifyPlain(text);
  return /\b(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|demain|matin|apres-midi|soir|semaine)\b/.test(value)
    || /\b\d{1,2}\s*h/.test(value)
    || /\b\d{1,2}\/\d{1,2}\b/.test(value);
}

function needKnown({ text, history } = {}) {
  const leads = (history || [])
    .filter((item) => !item?.author || item.author === "lead")
    .map((item) => item?.text || "")
    .filter(Boolean);
  const current = String(text || "").trim();
  if (current && leads.at(-1) !== current) {
    leads.push(current);
  }
  const blob = qualifyPlain(leads.join(" "));
  const hasNeed = /ventre|hanche|cuisse|visage|ride|ovale|relachement|minceur|cellulite|kilo|laser|epil|aisselle|maillot|poil|tache|rafferm|silhouette/.test(blob);
  if (!hasNeed) {
    return false;
  }
  return leads.length >= 2 || /jamais|deja (?:fait|essaye)|premiere (?:fois|seance)|objectif|depuis|seance/.test(blob);
}

function plain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function outputsOf(input) {
  const found = {};
  for (const item of input || []) {
    if (item.type === "function_call_output" && item.name) {
      try {
        found[item.name] = JSON.parse(item.output || "{}");
      } catch {
        found[item.name] = {};
      }
    }
  }
  return found;
}

function latestProspect(input) {
  const users = (input || []).filter((item) => item.role === "user").map((item) => item.content);
  const last = users[users.length - 1] || "";
  const match = String(last).match(/Dernier message :\s*([\s\S]*)$/);
  return match ? match[1].trim() : String(last);
}

function constraintsFrom(text) {
  const value = plain(text);
  const weekdays = [];
  const names = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
  names.forEach((name, index) => {
    if (value.includes(name) && !value.includes(`sauf ${name}`) && !value.includes(`pas ${name}`)) {
      weekdays.push(index);
    }
  });
  const excludedWeekdays = [];
  names.forEach((name, index) => {
    if (value.includes(`sauf ${name}`) || value.includes(`pas le ${name}`) || value.includes(`pas ${name}`)) {
      excludedWeekdays.push(index);
    }
  });
  let afterHour = -1;
  const after = value.match(/apres\s+(\d{1,2})\s*h/);
  if (after) {
    afterHour = Number(after[1]);
  } else {
    const clock = value.match(/(\d{1,2})\s*h/);
    const hour = Number(clock?.[1]);
    if (hour >= 7 && hour <= 21) {
      afterHour = hour;
    }
  }
  let dayPart = "";
  if (afterHour >= 17 || /fin de journee|soir/.test(value)) {
    dayPart = "evening";
  } else if (/matin/.test(value)) {
    dayPart = "morning";
  } else if (/apres-midi|apres midi/.test(value)) {
    dayPart = "afternoon";
  }
  return {
    weekdays: weekdays.filter((day) => !excludedWeekdays.includes(day)),
    excludedWeekdays,
    excludedDates: [],
    dayPart,
    afterHour,
    beforeHour: -1,
    date: "",
  };
}

function seededFacts(input) {
  const blob = (input || [])
    .filter((item) => item.role === "user")
    .map((item) => String(item.content || ""))
    .join("\n");
  const line = blob.split("\n").find((item) => item.startsWith("Lecture déjà faite : "));
  if (!line) {
    return null;
  }
  try {
    return JSON.parse(line.slice("Lecture déjà faite : ".length));
  } catch {
    return null;
  }
}

function crmAlreadyDecided(input) {
  return (input || []).some(
    (item) => item.role === "user" && String(item.content || "").includes("Statut CRM déjà décidé :"),
  );
}

function scriptedComplete({ input }) {
  const text = latestProspect(input);
  const value = plain(text);
  const done = outputsOf(input);
  const call = (name, args) => ({ calls: [{ name, arguments: args, callId: name }] });
  const seeded = seededFacts(input);
  if (!done.read_facts && !seeded) {
    return call("read_facts", { offer: "" });
  }
  if (!done.sync_crm && !crmAlreadyDecided(input)) {
    return call("sync_crm", { status: "" });
  }
  const facts = done.read_facts || seeded;
  const confirmCue = /confirme ma presence|je confirme(?! que)\b|je serai la|oui je viens|je viendrai|deplacer mon rendez|decaler mon rendez|annuler mon rendez|annuler le rendez/;
  if (confirmCue.test(value) && !done.confirm_appointment) {
    if (/deplacer|decaler/.test(value) && facts.missionCanBook && !done.search_slots) {
      return call("search_slots", { offer: "", ...constraintsFrom(text) });
    }
    return call("confirm_appointment", {});
  }
  if (done.confirm_appointment) {
    return call("commit", {
      action: "reply",
      reply: done.confirm_appointment.replyHint || "C'est noté.",
      memoryPatch: { stage: "confirm" },
    });
  }
  const recoveryCue = /annul|no show|no-show|pas venue|absente|absent/;
  if (recoveryCue.test(value) && !done.recover) {
    if (facts.missionCanBook && !done.search_slots) {
      return call("search_slots", { offer: "", ...constraintsFrom(text) });
    }
    return call("recover", { kind: /no show|no-show|pas venue|absente|absent/.test(value) ? "no_show" : "cancel" });
  }
  const commercialCue = /combien|prix|tarif|cher|plusieurs fois|paiement|seance offerte/;
  const quotesOpen = facts.negotiation?.quotesGranted === true || facts.negotiation?.commercialGranted === true || facts.negotiation?.enabled === true;
  if (commercialCue.test(value) && !done.negotiate && quotesOpen) {
    const kind = /seance offerte/.test(value) ? "sessions" : /plusieurs fois|paiement/.test(value) ? "payment" : /cher/.test(value) ? "discount" : "none";
    return call("negotiate", { kind, percent: kind === "discount" ? 50 : 0, sessions: 1 });
  }
  const stop =
    facts.stopped ||
    /ne m.ecrivez plus|ne plus m.ecrire|ne me contactez plus|ne m.envoyez plus|arretez|stop\b|plus de messages|plus rien/.test(value);
  if (stop) {
    return call("commit", {
      action: "stop",
      reply: "C'est noté. Je n'enverrai plus de message.",
      memoryPatch: { stopped: true, stage: "stop" },
    });
  }
  if (facts.health?.personal) {
    return call("commit", {
      action: "handoff",
      reply: "Je transmets votre situation à l'équipe du centre. Elle pourra vous dire si le soin est adapté.",
      memoryPatch: { stage: "handoff", hesitations: ["santé"] },
    });
  }
  const accepting = /d['’]?accord|je prends|je reserve|ok pour|oui pour|parfait pour/.test(value);
  const namesWhen = /\b(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/.test(value) || /\d{1,2}\s*h/.test(value);
  const wantsTime = /dispo|creneau|apres \d{1,2}|venir|reserv|rendez-vous|\brdv\b/.test(value) || (accepting && namesWhen);
  if (wantsTime && facts.missionCanBook && !done.search_slots) {
    return call("search_slots", { offer: "", ...constraintsFrom(text) });
  }
  if (wantsTime && !facts.missionCanBook) {
    return call("commit", {
      action: "handoff",
      reply: "Je note votre préférence et je la transmets à l'équipe, pour qu'une experte du centre vous rappelle.",
      memoryPatch: {
        stage: "callback",
        constraints: {
          preferredWeekdays: constraintsFrom(text).weekdays.map(String),
          dayPart: constraintsFrom(text).dayPart,
          afterHour: constraintsFrom(text).afterHour >= 0 ? constraintsFrom(text).afterHour : null,
        },
      },
    });
  }
  if (done.hold_slot?.ok === true) {
    return call("commit", {
      action: "book",
      reply: CHECKING_REPLY,
      memoryPatch: { stage: "book" },
    });
  }
  const accepted = explicitSlotAccept(text, done.search_slots?.slots || []);
  if (accepted && facts.missionCanBook) {
    return call("hold_slot", { slotId: accepted.id });
  }
  const parts = [];
  const patch = { questionsAsked: [], factsTold: [], objections: [], hesitations: [], cares: [] };
  const historyBlob = (input || [])
    .filter((item) => item.role === "user")
    .map((item) => String(item.content || ""))
    .join("\n");
  const previousSeya = [...historyBlob.matchAll(/Seya : ([^\n]+)/g)].map((item) => item[1]).at(-1) || "";
  const prospectHistory = [...historyBlob.matchAll(/Prospect : ([^\n]+)/g)].map((item) => item[1]).join(" ");
  const callbackAsk = /rappel|rappeler|m'appeler|me contacter|par telephone|experte peut/.test(value);
  const callbackYes = /^(oui|oui merci|avec plaisir|d'accord|je veux bien|ok|volontiers)\b/.test(value)
    && /rappel|rappelle|experte|vous appeler|vous contacter/.test(plain(previousSeya));
  const prequal = facts.mission === "qualify_callback";
  if (prequal && refusedCallback(text) && offersCallbackAsk(previousSeya)) {
    return call("commit", {
      action: "reply",
      reply: "D'accord, je reste disponible si vous souhaitez en reparler.",
      memoryPatch: { stage: "qualify" },
    });
  }
  if (prequal && (callbackAsk || callbackYes) && !hasAvailability(text) && !hasAvailability(prospectHistory)) {
    return call("commit", {
      action: "handoff",
      reply: `Parfait. Je transmets votre demande à notre équipe. ${AVAILABILITY_ASK}`,
      memoryPatch: { stage: "callback", handoff: true },
    });
  }
  if (callbackAsk || callbackYes || (offersCallbackAsk(previousSeya) && hasAvailability(text))) {
    return call("commit", {
      action: "handoff",
      reply: "Très bien. Une experte du centre prendra contact avec vous prochainement pour faire le point ensemble et convenir d'un rendez-vous.",
      memoryPatch: { stage: "callback", handoff: true },
    });
  }
  const asksTariff = asksPrice(text) || /cher/.test(value);
  if (asksTariff) {
    parts.push(speakPrices(facts.prices));
    patch.questionsAsked.push("tarif");
  }
  if (/samedi/.test(value)) {
    parts.push(facts.saturdayOpen ? "Le samedi, le centre est ouvert selon les horaires enregistrés." : "Le samedi, le centre est fermé.");
    patch.questionsAsked.push("samedi");
  }
  if (/cher/.test(value)) {
    parts.push("Je comprends que le budget compte.");
    patch.objections.push("prix");
  }
  if (done.recover?.reason === "stop" || done.recover?.reason === "rdv_pris") {
    return call("commit", {
      action: "stop",
      reply: done.recover.replyHint,
      memoryPatch: { stopped: done.recover.reason === "stop", stage: "stop" },
    });
  }
  if (done.recover?.replyHint) {
    parts.push(done.recover.replyHint);
  }
  if (done.negotiate?.replyHint) {
    parts.push(done.negotiate.replyHint);
  } else if (done.negotiate?.reason === "paiement" && done.negotiate.quote?.payment) {
    parts.push(`Pour le règlement : ${done.negotiate.quote.payment}`);
  }
  const granted = done.negotiate?.reason === "remise" || done.negotiate?.reason === "paiement";
  if (granted && done.negotiate?.enabled && done.negotiate?.net != null && Number(done.negotiate.net) > 0) {
    parts.push(`Le montant net est de ${String(done.negotiate.net).replace(".", ",")} €.`);
  }
  if (granted && done.negotiate?.installments?.label) {
    parts.push(done.negotiate.installments.label);
  }
  if (/peur|douloureux|fait mal|j'ai peur|jai peur/.test(value)) {
    parts.push("Je ne peux pas vous garantir ce que vous ressentirez. L'équipe du centre pourra vous l'expliquer.");
    patch.hesitations.push("appréhension");
  }
  if (/visage/.test(value)) {
    patch.cares = ["visage"];
  }
  if (/laser/.test(value)) {
    patch.cares = ["laser"];
  }
  const slot = done.search_slots?.slots?.[0];
  if (slot) {
    parts.push(`Je peux vous proposer ${slot.label}. Ce créneau n'est pas encore enregistré.`);
    patch.stage = "offer_slots";
  }
  if (asksTariff && !slot && !/samedi/.test(value) && facts.nextQuestion) {
    parts.push(facts.nextQuestion);
  }
  if (asksTariff && facts.missionCanBook === false && /regarde un créneau/.test(parts.join(" "))) {
    return call("commit", {
      action: "reply",
      reply: speakPrices(facts.prices),
      memoryPatch: patch,
    });
  }
  if (
    facts.mission === "qualify_callback" &&
    needKnown({ text, history: [...historyBlob.matchAll(/Prospect : ([^\n]+)/g)].map((item) => ({ author: "lead", text: item[1] })) }) &&
    !/\?/.test(text) &&
    !offersCallbackAsk(previousSeya) &&
    !refusedCallback(text)
  ) {
    parts.push(CALLBACK_OFFER);
  }
  if (!parts.length) {
    parts.push(facts.known ? "Je reprends là où nous en étions." : "Dites-moi ce que vous souhaitez éclaircir.");
  }
  return call("commit", {
    action: slot ? "offer_slots" : "reply",
    reply: parts.join(" "),
    memoryPatch: patch,
  });
}

module.exports = {
  scriptedComplete,
};
