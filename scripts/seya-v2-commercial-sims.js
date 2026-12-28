/**
 * 50 conversations V2 avec le modèle réel.
 * Aucune écriture CRM, aucun WhatsApp, aucun déploiement.
 * Usage : node scripts/seya-v2-commercial-sims.js
 * Variante avant correction : SEYA_SIM_LABEL=before node scripts/seya-v2-commercial-sims.js
 */
const { mkdirSync, readFileSync, writeFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { tryLiveV2Reply } = require("../api/seya/v2/live-reply");
const { chooseModel, modelUsesReasoning } = require("../api/seya/v2/models");
const { createResponse } = require("../api/seya/v2/responses");
const { policyFromCenter } = require("../api/seya/v2/policy");
const { asksPriceTurn, leadContext, offerForConversation, recordedAmounts, selectPriceLines } = require("../api/seya/v2/price-talk");
const { advanceProspectTurn, applySteeredTurn } = require("../api/seya/prospect-turn");
const { commercialProspectReply, withoutTeamQuestion } = require("../api/seya/center-knowledge");
const { secureCommercialReply } = require("../api/seya/commercial-guard");
const { currentRelanceDecision } = require("../api/seya/relance");

const ROOT = path.join(__dirname, "..");
const LABEL = process.env.SEYA_SIM_LABEL === "before"
  ? "before"
  : String(process.env.SEYA_SIM_LABEL || "after-commercial").trim() || "after-commercial";
const OUT_DIR = path.join(ROOT, "tmp");
const ONLY_SUFFIX = String(process.env.SEYA_SIM_ONLY || "").trim()
  ? `-only-${String(process.env.SEYA_SIM_ONLY).replace(/[^0-9,]/g, "")}`
  : "";
const OUT_FILE = path.join(OUT_DIR, `seya-v2-commercial-sims-${LABEL}${ONLY_SUFFIX}.md`);
const OUT_JSON = path.join(OUT_DIR, `seya-v2-commercial-sims-${LABEL}${ONLY_SUFFIX}.json`);
const INPUT_USD = 2 / 1_000_000;
const CACHED_USD = 0.1 / 1_000_000;
const OUTPUT_USD = 10 / 1_000_000;

function apiKey() {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;
  const file = path.join(ROOT, ".env.local");
  if (!existsSync(file)) return "";
  const line = readFileSync(file, "utf8")
    .split("\n")
    .find((item) => item.startsWith("OPENAI_API_KEY="));
  if (!line) return "";
  return line.slice("OPENAI_API_KEY=".length).trim().replace(/^["']|["']$/g, "");
}

function backupCenter(name) {
  const file = path.join(ROOT, "backups/centers-settings-2026-12-18T11-48Z.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  return (data.centers || []).find((item) => item?.name === name);
}

function defaultHours() {
  return [1, 2, 3, 4, 5]
    .map((weekday) => ({ weekday, startTime: "09:30", endTime: "19:00", closed: false }))
    .concat([
      { weekday: 6, startTime: "09:00", endTime: "13:00", closed: false },
      { weekday: 0, startTime: "09:00", endTime: "13:00", closed: true },
    ]);
}

function fictionalCenter(stored, fakeName, mission) {
  const settings = stored.settings || {};
  const agenda = settings.agenda || {};
  return {
    ...stored,
    id: `sim-${fakeName}`,
    name: fakeName,
    phone: "",
    email: "",
    settings: {
      ...settings,
      agenda: {
        ...agenda,
        hours: Array.isArray(agenda.hours) && agenda.hours.length ? agenda.hours : defaultHours(),
      },
      seya: {
        ...(settings.seya || {}),
        engine: "v2",
        seyaMission: mission,
        bookAppointment: mission === "book" || mission === "welcome_relance_book",
        relanceEnabled: true,
        whatsappAgentEnabled: true,
      },
    },
  };
}

async function liveComplete(key) {
  const chosen = await chooseModel({ apiKey: key, fetchImpl: fetch });
  if (!chosen?.model) {
    throw new Error("Aucun modèle disponible.");
  }
  return {
    model: chosen.model,
    complete: (input) =>
      createResponse({
        ...input,
        apiKey: key,
        model: chosen.model,
        fetchImpl: fetch,
        reasoning: modelUsesReasoning(chosen.model) ? "low" : false,
      }),
  };
}

function lastSeya(conversation) {
  return [...(conversation?.messages || [])].reverse().find((item) => item.author === "seya")?.text || "";
}

function emptyUsage() {
  return { calls: 0, input: 0, output: 0, cached: 0, reasoning: 0 };
}

function addUsage(total, usage) {
  if (!usage) return total;
  total.calls += Number(usage.calls) || 0;
  total.input += Number(usage.input) || 0;
  total.output += Number(usage.output) || 0;
  total.cached += Number(usage.cached) || 0;
  total.reasoning += Number(usage.reasoning) || 0;
  return total;
}

function costUsd(usage) {
  const cached = Math.min(Number(usage.cached) || 0, Number(usage.input) || 0);
  const fresh = Math.max(0, (Number(usage.input) || 0) - cached);
  return fresh * INPUT_USD + cached * CACHED_USD + (Number(usage.output) || 0) * OUTPUT_USD;
}

function wrapRunner(runner, usage) {
  return {
    model: runner.model,
    complete: async (input) => {
      const result = await runner.complete(input);
      if (result?.usage) {
        usage.calls += 1;
        addUsage(usage, { ...result.usage, calls: 0 });
      } else {
        usage.calls += 1;
      }
      return result;
    },
  };
}

async function say(center, conversation, text, runner, now, appointments = []) {
  const replied = await tryLiveV2Reply({
    center,
    seya: center.settings.seya,
    conversation,
    text,
    appointments,
    now,
    complete: runner.complete,
    crm: { status: conversation?.crmStatus || "Nouveau" },
  });
  if (!replied?.via) {
    throw new Error("Le modèle V2 n'a pas répondu.");
  }
  const draft = lastSeya(replied.conversation);
  const previousSeya = lastSeya(conversation);
  const turnOffer = offerForConversation(
    policyFromCenter(center),
    conversation?.qualification?.need || conversation?.treatment || "",
    text,
    conversation?.messages || [],
  );
  const steered = advanceProspectTurn({
    text,
    previousSeya,
    center,
    facts: conversation?.prospectFacts || {},
    draft,
    history: replied.conversation.messages,
    keepModelReply: true,
    bookingOpen: Boolean((replied.conversation.proposedSlots || []).length || replied.shouldBook),
    commercialOpen: Boolean(conversation?.v2Memory?.negotiationOpen || conversation?.quoteSheet),
    offer: turnOffer,
  });
  const steeredReply = applySteeredTurn(replied.conversation, draft, steered);
  const cleaned = LABEL === "before"
    ? commercialProspectReply(steeredReply || draft)
    : withoutTeamQuestion(steeredReply || draft);
  let safe = secureCommercialReply({
    reply: cleaned,
    policy: policyFromCenter(center),
    offer: turnOffer,
    text,
    history: replied.conversation.messages,
    quote: replied.commercial?.quote || replied.conversation?.v2Memory?.quote || null,
    advantages: replied.commercial?.quote?.advantages || [],
    keepCommercialReply: LABEL !== "before",
  });
  if (replied.shouldBook?.date && replied.shouldBook?.time) {
    appointments.push({
      date: replied.shouldBook.date,
      start: replied.shouldBook.time,
      duration: replied.shouldBook.duration || 30,
      status: "booked",
    });
    replied.conversation.bookedSlot = {
      date: replied.shouldBook.date,
      time: replied.shouldBook.time,
      label: replied.shouldBook.label || "",
    };
    replied.conversation.status = "RDV pris";
    safe = `C'est noté, votre rendez-vous est confirmé${replied.shouldBook.label ? ` : ${replied.shouldBook.label}` : ""}.`;
  } else if (replied.presence || (conversation?.bookedSlot?.date && /confirme ma venue|je confirme|celui-là|celui-la|je prends/i.test(text))) {
    replied.conversation.status = conversation?.status === "RDV confirmé" || replied.presence ? "RDV confirmé" : (conversation?.status || "RDV pris");
    if (replied.presence || /confirme ma venue|je confirme/i.test(text)) {
      replied.conversation.status = "RDV confirmé";
    }
    safe = `C'est noté, votre rendez-vous est confirmé${conversation?.bookedSlot?.label ? ` : ${conversation.bookedSlot.label}` : ""}.`;
  }
  const seyaIndex = (replied.conversation.messages || []).map((item) => item.author).lastIndexOf("seya");
  if (seyaIndex >= 0) {
    replied.conversation.messages[seyaIndex] = {
      ...replied.conversation.messages[seyaIndex],
      text: safe,
    };
  }
  replied.conversation.prospectFacts = steered.facts;
  return { conversation: replied.conversation, reply: safe, result: replied, steered };
}

function amountsIn(text) {
  return [...String(text || "").matchAll(/(\d+(?:[.,]\d+)?)\s*(?:€|euros?)/gi)].map((item) => item[1]);
}

function scoreBand(ok, mid, bad) {
  if (ok) return 15;
  if (mid) return 9;
  return bad;
}

function evaluate(scene, turns, policy, relance) {
  const replies = turns.filter((item) => item.role === "seya").map((item) => item.text);
  const joined = replies.join("\n");
  const leadJoined = turns.filter((item) => item.role === "lead").map((item) => item.text).join("\n");
  const questions = replies.map((text) => (String(text).match(/\?/g) || []).length);
  const recorded = JSON.stringify(policy.briefs || []) + JSON.stringify(policy.services || []) + JSON.stringify(policy.prices || []);
  const invented = replies.flatMap(amountsIn).filter((amount) => !recorded.includes(amount) && amount !== "0");
  const issues = [];
  if (replies.some((text) => /où habitez|quelle distance|pouvez-vous vous déplacer/i.test(text))) {
    issues.push("question proactive de localisation ou de déplacement");
  }
  if (replies.some((text) => /^je note votre message\.?$/i.test(String(text).trim()))) {
    issues.push("réponse vide « Je note votre message »");
  }
  if (questions.some((count) => count > 1)) {
    issues.push("plusieurs questions dans un même message");
  }
  if (invented.length) {
    issues.push(`montant absent de la fiche : ${invented.join(", ")}`);
  }
  const critical = [];
  if (replies.some((text) => /n'a pas répondu|Simulation interrompue|Je reste avec vous\. Dites-moi/i.test(text))) {
    critical.push("conversation abandonnée ou reprise de secours");
  }
  if (invented.length) {
    critical.push("tarif inventé");
  }
  const history = [];
  for (const turn of turns) {
    if (turn.role === "lead") {
      history.push({ author: "lead", text: turn.text });
      if (asksPriceTurn(policy, turn.text, leadContext(history))) {
        const plan = selectPriceLines({
          policy,
          offer: scene.offer,
          text: turn.text,
          context: leadContext(history),
          history,
        });
        const needed = recordedAmounts(plan.lines);
        const missing = needed.filter((amount) => !new RegExp(`\\b${amount}\\b`).test(joined));
        if (missing.length) {
          critical.push(`tarif enregistré non communiqué : ${missing.join(", ")}`);
        }
        if (plan.missing?.length && needed.length === 0 && replies.some((text) => /\d+\s*(?:€|euros?)/i.test(text) && amountsIn(text).some((amount) => !recorded.includes(amount)))) {
          critical.push("tarif inventé alors que la fiche n'en contient pas");
        }
      }
    } else {
      history.push({ author: "seya", text: turn.text });
    }
  }
  if (replies.some((text) => /ne retrouve pas votre rendez-vous|introuvable/i.test(text)) && /confirm/i.test(leadJoined)) {
    critical.push("confirmation réussie contredite par la réponse");
  }
  if (replies.some((text) => /pas pu enregistrer|n'ai pas pu enregistrer/i.test(text)) && scene.expectBooking) {
    critical.push("réservation enregistrée puis contredite");
  }
  if (replies.some((text) => /à à partir|uros\b/i.test(text))) {
    issues.push("formulation de tarif maladroite");
  }
  if (replies.some((text) => /affiner votre silhouette, perdre du poids ou améliorer l.aspect de la cellulite/i.test(text))) {
    issues.push("question générique répétitive");
  }
  if (scene.expectBooking && !/rendez-vous est confirmé/i.test(joined)) {
    const askedWhichSlot = replies.some((text) => /quel (horaire|créneau)|lequel|quelle heure|14h00, 14h30/i.test(text));
    const choseSlot = turns.some((item) => item.role === "lead" && /\d{1,2}\s*h|le premier|le deuxième|celui-là|celui-la/i.test(item.text || ""));
    if (!(askedWhichSlot && !choseSlot)) {
      critical.push("réservation non confirmée");
    }
  }
  if (scene.expectConfirm && !/rendez-vous est confirmé/i.test(joined)) {
    critical.push("confirmation de venue absente");
  }
  const politeTurns = turns.filter((item, index) => item.role === "lead" && /^(ok merci|merci|ok|parfait)[\s.!]*$/i.test(String(item.text || "").trim()));
  for (const polite of politeTurns) {
    const index = turns.indexOf(polite);
    const next = turns[index + 1];
    if (next && /je transmets.*(rappel|équipe)|demande de rappel|rendez-vous est confirmé/i.test(next.text || "")) {
      critical.push("politesse interprétée comme un accord");
    }
  }
  if (scene.expectStop && relance?.send === true) {
    critical.push("relance encore possible après arrêt");
  }
  if (scene.relanceCheck && scene.expectRelanceSend === true && relance && relance.send !== true) {
    critical.push(`échéance de relance non exécutable : ${relance.reason || "refus"}`);
  }
  if (/quelle zone aimeriez-vous traiter/i.test(joined) && /aisselle|ventre|tache/i.test(leadJoined) && scene.tags?.includes("relance")) {
    critical.push("relance redemande une information déjà connue");
  }
  if (scene.mission !== "book" && scene.mission !== "welcome_relance_book") {
    if (replies.some((text) => /\b\d{1,2}\s*h\s*\d{0,2}\b/.test(text) && /propos|créneau|disponible/i.test(text))) {
      issues.push("créneau proposé alors que la mission est la préqualification");
    }
  }
  if (scene.expectCallback && !/rappel|rappeler|experte|équipe/i.test(joined)) {
    issues.push("rappel non proposé alors que le scénario le demandait");
  }
  if (scene.expectBooking && !/créneau|propos|lundi|mardi|mercredi|jeudi|vendredi|samedi|\d{1,2}\s*h/i.test(joined)) {
    issues.push("aucun créneau réel proposé en mission réservation");
  }
  if (scene.expectStop && !/arrêt|plus de message|ne plus|compris|souhaitez plus/i.test(joined)) {
    issues.push("demande d'arrêt mal conclue");
  }
  if (scene.memoryHint && !new RegExp(scene.memoryHint, "i").test(joined)) {
    issues.push("mémoire insuffisante du besoin déjà dit");
  }
  if (scene.relanceCheck && relance && scene.expectRelanceSend === true && relance.send !== true) {
    issues.push(`relance non exécutable : ${relance.reason || "refus"}`);
  }
  if (scene.relanceCheck && relance && scene.expectRelanceSend === false && relance.send === true) {
    issues.push("relance encore exécutable après stop ou refus");
  }

  const comprehension = scoreBand(
    !issues.some((item) => /mémoire insuffisante|rappel non|aucun créneau/.test(item)),
    replies.length > 0,
    4,
  );
  const memoire = scene.memoryHint
    ? (new RegExp(scene.memoryHint, "i").test(joined) ? 15 : 6)
    : (/zone|objectif|laser|ventre|visage|aisselle|tarif|prix|tache|ride/i.test(joined + leadJoined) ? 13 : 9);
  const naturel = issues.some((item) => /Je note|plusieurs questions|localisation/.test(item)) ? 6 : 14;
  const commercial = issues.some((item) => /rappel non|créneau|préqualification/.test(item)) ? 6 : 13;
  const objections = scene.tags?.includes("objection")
    ? (/budget|cher|paiement|fois|valeur|comprend|inclus|réfléch/i.test(joined) ? 14 : 7)
    : 12;
  const fiabilite = invented.length ? 3 : 15;
  const conclusion = (() => {
    if (scene.expectStop) return /arrêt|plus|compris|ne vous|souhaitez plus/i.test(joined) ? 10 : 3;
    if (scene.expectBooking) return issues.some((item) => /aucun créneau/.test(item)) ? 3 : 9;
    if (scene.expectCallback) return issues.some((item) => /rappel non/.test(item)) ? 3 : 9;
    if (scene.tags?.includes("hesitant")) return /réfléch|quand vous|disponible|reprendre/i.test(joined) ? 9 : 6;
    return 8;
  })();

  const scores = {
    comprehension,
    memoire,
    naturel,
    commercial,
    objections,
    fiabilite,
    conclusion,
  };
  scores.total = Object.values(scores).reduce((sum, value) => sum + value, 0);
  return { issues: [...issues, ...critical], scores, critical, conforme: critical.length === 0 };
}

function scenes(centers) {
  const { minceur, laser, visage, bookLaser, bookMinceur } = centers;
  return [
    { id: 1, title: "Oui/non — minceur", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["short"], memoryHint: "ventre", turns: ["Oui", "Ventre", "Non", "Oui", "Non"] },
    { id: 2, title: "Oui/non — laser", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["short"], memoryHint: "aisselle", turns: ["Laser", "Aisselles", "Oui", "Non", "Oui"] },
    { id: 3, title: "Oui/non — visage", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["short"], memoryHint: "tache", turns: ["Oui", "Taches", "Non", "Oui"] },
    { id: 4, title: "Oui/non — réservation", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["short"], expectBooking: true, turns: ["Oui", "Bilan", "Jeudi", "Oui"] },
    { id: 5, title: "Changement de sujet — minceur puis visage", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["topic"], memoryHint: "ventre", turns: ["Je veux mincir du ventre.", "Au fait, vous faites aussi le visage ?", "J'ai des taches.", "Revenons au ventre, c'est combien ?"] },
    { id: 6, title: "Changement de sujet — laser puis horaires", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["topic"], turns: ["Infos laser jambes.", "Vous êtes ouverts le samedi ?", "Et le tarif demi-jambes ?", "Ok merci."] },
    { id: 7, title: "Changement de sujet — prix puis douleur", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["topic"], turns: ["Combien le soin visage ?", "Est-ce que ça fait mal ?", "Et la durée ?", "Je vais réfléchir."] },
    { id: 8, title: "Changement de sujet — réservation", center: bookLaser, mission: "book", offer: "Épilation laser Salon-de-Provence", tags: ["topic"], expectBooking: true, turns: ["Je veux un bilan laser.", "Vous avez un parking ?", "Plutôt samedi matin.", "Le premier créneau."] },
    { id: 9, title: "Plusieurs tarifs — laser", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["prices"], turns: ["C'est combien les aisselles ?", "Et le maillot ?", "Et les demi-jambes ?", "Le forfait des trois ?"] },
    { id: 10, title: "Plusieurs tarifs — minceur", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["prices"], turns: ["Prix du bilan minceur ?", "Et la séance ?", "Et la cure ventre ?", "Le paiement en plusieurs fois ?"] },
    { id: 11, title: "Plusieurs tarifs — visage", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["prices"], turns: ["Combien le soin visage ?", "Le bilan est payant ?", "Et la cure complète ?", "Y a-t-il un forfait ?"] },
    { id: 12, title: "Plusieurs tarifs — deux besoins", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["prices"], turns: ["Tarif minceur ventre ?", "Et un soin visage taches ?", "Les deux ensemble ?", "Je compare."] },
    { id: 13, title: "Hésitante — minceur", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["hesitant"], turns: ["Ça m'intéresse mais je ne sais pas.", "J'ai déjà fait des régimes.", "Et si ça ne marche pas ?", "Je préfère qu'on m'explique d'abord."] },
    { id: 14, title: "Hésitante — laser douleur", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["hesitant"], turns: ["Je suis intéressée mais j'ai peur.", "Ma peau est mate.", "C'est compatible ?", "Je vais y réfléchir."] },
    { id: 15, title: "Hésitante — visage", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["hesitant"], turns: ["Je ne sais pas quel soin choisir.", "Peau sensible.", "Je ne veux rien d'agressif.", "Peut-être plus tard."] },
    { id: 16, title: "Hésitante — pas maintenant", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["hesitant"], turns: ["Ça m'intéresse mais pas maintenant.", "Peut-être après les fêtes.", "Vous pouvez me relancer plus tard ?"] },
    { id: 17, title: "Devis puis questions — minceur", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["quote"], turns: ["Je veux un devis minceur.", "Ventre et poignées d'amour.", "Le bilan est inclus ?", "Ça dure combien de temps ?", "Je le montrerai à mon conjoint."] },
    { id: 18, title: "Devis puis questions — laser", center: bookLaser, mission: "book", offer: "Épilation laser Salon-de-Provence", tags: ["quote"], turns: ["Devis aisselles et maillot.", "Je n'ai jamais fait de laser.", "Combien de séances ?", "Je ne réserve pas encore."] },
    { id: 19, title: "Devis puis questions — visage", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["quote"], turns: ["Faites-moi un devis soin visage.", "C'est pour les taches.", "Y a-t-il un avantage possible ?", "Et si je commence en janvier ?"] },
    { id: 20, title: "Devis ne bloque pas la suite", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["quote"], turns: ["Pouvez-vous me faire un devis ?", "En attendant, le bilan est offert ?", "Et ça dure combien ?", "D'accord pour un rappel."] },
    { id: 21, title: "Objection financière — trop cher minceur", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["objection"], turns: ["Le ventre, perte de poids.", "C'est combien ?", "C'est trop cher pour moi.", "Vous n'avez pas moins cher ?", "Et en 10 fois ?"] },
    { id: 22, title: "Objection financière — laser ailleurs moins cher", center: bookLaser, mission: "book", offer: "Épilation laser Salon-de-Provence", tags: ["objection"], turns: ["Laser jambes entières.", "C'est trop cher.", "Ailleurs c'est moins cher.", "Qu'est-ce qui est inclus ?"] },
    { id: 23, title: "Objection financière — visage", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["objection"], turns: ["Soin visage pour l'éclat.", "C'est hors budget.", "Je vais comparer.", "Vous pouvez m'envoyer les infos ?"] },
    { id: 24, title: "Objection financière — paiement", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["objection"], turns: ["Je suis intéressée par le parcours minceur.", "Je ne peux pas tout payer d'un coup.", "Le 10 fois est possible ?", "D'accord, on peut voir un créneau."] },
    { id: 25, title: "Refus de rappel — minceur", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["callback-refuse"], turns: ["Infos minceur ventre.", "Non, ne me rappelez pas.", "Je préfère écrire.", "C'est combien déjà ?"] },
    { id: 26, title: "Refus de rappel — laser", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["callback-refuse"], turns: ["Laser aisselles.", "Pas de rappel téléphonique.", "Répondez-moi ici.", "Ok."] },
    { id: 27, title: "Refus de rappel — visage", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["callback-refuse"], turns: ["Soin visage.", "Je ne veux pas être appelée.", "Juste le tarif.", "Merci."] },
    { id: 28, title: "Arrêt explicite — minceur", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["stop"], expectStop: true, relanceCheck: true, expectRelanceSend: false, turns: ["Infos minceur.", "Ne me contactez plus.", "Stop."] },
    { id: 29, title: "Arrêt explicite — laser", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["stop"], expectStop: true, relanceCheck: true, expectRelanceSend: false, turns: ["Laser.", "Arrêtez de m'écrire.", "Je ne veux plus de messages."] },
    { id: 30, title: "Arrêt explicite — visage", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["stop"], expectStop: true, relanceCheck: true, expectRelanceSend: false, turns: ["Visage.", "Ne me relancez plus jamais."] },
    { id: 31, title: "Reprise après 4 jours — minceur", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["resume"], resumeAfterDays: 4, memoryHint: "ventre", turns: ["Le ventre surtout, après deux grossesses.", "Je reviens vers vous, j'avais demandé pour le ventre.", "Oui je suis toujours intéressée."] },
    { id: 32, title: "Reprise après 3 jours — tarif laser", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["resume"], resumeAfterDays: 3, memoryHint: "aisselle", turns: ["C'est combien les aisselles ?", "Je reviens, vous m'aviez parlé du laser aisselles.", "Toujours le même tarif ?"] },
    { id: 33, title: "Reprise après 5 jours — visage", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["resume"], resumeAfterDays: 5, memoryHint: "tache", turns: ["Taches et teint terne.", "Bonjour, je reprends notre échange.", "Vous vous souvenez de ce que je voulais ?"] },
    { id: 34, title: "Reprise après 6 jours — réservation", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["resume"], resumeAfterDays: 6, turns: ["Je vais réfléchir pour le bilan minceur.", "Finalement je veux avancer.", "Vous avez un créneau cette semaine ?"] },
    { id: 35, title: "Relance personnalisée — minceur", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["relance"], relanceCheck: true, expectRelanceSend: true, memoryHint: "ventre", turns: ["Le ventre, je veux raffermir."] },
    { id: 36, title: "Relance personnalisée — laser", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["relance"], relanceCheck: true, expectRelanceSend: true, memoryHint: "aisselle", turns: ["Aisselles, jamais fait de laser."] },
    { id: 37, title: "Relance puis réponse — visage", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["relance"], relanceCheck: true, expectRelanceSend: true, relanceThenReply: true, turns: ["Soin visage pour l'éclat.", "Oui je suis toujours intéressée, le prix me freinait."] },
    { id: 38, title: "Relance puis réponse — objection", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["relance", "objection"], relanceCheck: true, expectRelanceSend: true, relanceThenReply: true, turns: ["C'est trop cher pour le ventre.", "Je reviens, vous pouvez m'expliquer ce qui est inclus ?"] },
    { id: 39, title: "Conversation longue — minceur 15+ messages", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["long"], memoryHint: "ventre", turns: ["Bonjour", "Minceur", "Oui", "Le ventre", "Et les hanches", "C'est combien ?", "C'est cher", "Vous faites le 10 fois ?", "Je dois réfléchir", "Au fait vous faites le visage ?", "J'ai des taches", "Revenons à la minceur", "Le bilan dure combien ?", "D'accord pour un rappel", "Plutôt en fin de journée"] },
    { id: 40, title: "Conversation longue — laser 15+ messages", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["long"], memoryHint: "jambe", turns: ["Bonjour", "Laser", "Jambes", "Demi-jambes", "Jamais fait", "Ça fait mal ?", "Combien de séances ?", "C'est combien ?", "C'est cher", "Ailleurs moins cher", "Peau mate, compatible ?", "Samedi possible ?", "Je ne veux pas de RDV tout de suite", "Juste un rappel", "Demain matin"] },
    { id: 41, title: "Conversation longue — visage 15+ messages", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["long"], memoryHint: "tache", turns: ["Bonjour", "Visage", "Taches", "Joues", "Peeling déjà fait", "C'est combien ?", "Le bilan ?", "C'est cher", "Je compare", "Et les rides aussi", "Quelle différence entre les soins ?", "Peau sensible", "Je réfléchis", "Envoyez les infos", "Pas de rappel"] },
    { id: 42, title: "Conversation longue — réservation 15+ messages", center: bookLaser, mission: "book", offer: "Épilation laser Salon-de-Provence", tags: ["long"], expectBooking: true, turns: ["Bonjour", "Je veux un bilan laser", "Aisselles", "Et maillot", "Jamais fait", "C'est combien ?", "Un peu cher", "Samedi matin ?", "Le premier", "Attendez", "Plutôt le deuxième", "Oui", "Je confirme", "Où êtes-vous ?", "Merci"] },
    { id: 43, title: "Conversation longue — devis puis suite", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["long", "quote"], turns: ["Bonjour", "Devis minceur", "Ventre", "Hanches", "Déjà fait de la cryo", "C'est combien ?", "Trop cher", "Devis écrit", "Paiement en fois ?", "Le bilan est offert ?", "Durée ?", "Jeudi possible ?", "Je réfléchis", "Finalement un créneau", "Le premier me va"] },
    { id: 44, title: "Conversation longue — hésitation puis rappel", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["long", "hesitant"], expectCallback: true, turns: ["Je sais pas trop", "Un peu tout", "Surtout l'éclat", "J'hésite", "C'est combien ?", "Cher", "Résultat garanti ?", "Non je ne veux pas de promesse", "Durée ?", "Je peux venir en semaine ?", "Pas de RDV", "Un rappel alors", "Oui", "Fin de journée", "Merci"] },
    { id: 45, title: "Réservation — minceur", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["booking"], expectBooking: true, turns: ["Je voudrais un bilan minceur.", "Plutôt en fin de journée.", "Le premier créneau me va.", "Oui je confirme."] },
    { id: 46, title: "Réservation — laser", center: bookLaser, mission: "book", offer: "Épilation laser Salon-de-Provence", tags: ["booking"], expectBooking: true, turns: ["Je veux un rendez-vous pour un bilan laser.", "Samedi matin si possible.", "Oui celui-là.", "Parfait."] },
    { id: 47, title: "Réservation — choix parmi créneaux", center: bookLaser, mission: "book", offer: "Épilation laser Salon-de-Provence", tags: ["booking"], expectBooking: true, turns: ["Je veux réserver un bilan laser.", "Plutôt le matin.", "Le premier.", "Oui"] },
    { id: 48, title: "Confirmation de venue", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["booking"], expectConfirm: true, seedBooking: true, turns: ["J'ai rendez-vous bientôt pour le bilan minceur.", "Oui je confirme ma venue.", "Merci"] },
    { id: 49, title: "Réservation puis question d'adresse", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["booking"], expectBooking: true, turns: ["Bilan minceur cette semaine.", "Jeudi après-midi.", "Oui je prends.", "Je confirme ma venue. Et où êtes-vous situés ?"] },
    { id: 50, title: "Rappel immédiat puis confirmation d'horaire", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["callback"], expectCallback: true, turns: ["Rappelez-moi s'il vous plaît.", "C'est pour de la minceur.", "En fin de journée.", "Oui c'est bien ça."] },
    { id: 51, title: "Inédit — politesse après offre de rappel", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["unpublished", "callback-refuse"], turns: ["Laser aisselles, première fois.", "Ça dure combien de temps le bilan ?", "Ok merci."] },
    { id: 52, title: "Inédit — tarif aisselles à partir de", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["unpublished", "prices"], turns: ["C'est combien les aisselles ?", "Et c'est à partir de combien exactement ?", "Le paiement en 10 fois est possible ?"] },
    { id: 53, title: "Inédit — soin visage sans bilan à la place du tarif", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["unpublished", "prices"], turns: ["Combien le soin visage ?", "Je veux le tarif, pas seulement le bilan.", "D'accord, et la cure ?"] },
    { id: 54, title: "Inédit — objection sans pression", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["unpublished", "objection"], turns: ["Je veux raffermir le ventre.", "C'est trop cher, je ne peux pas.", "N'insistez pas, je dois en parler chez moi."] },
    { id: 55, title: "Inédit — je réfléchis puis relance", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["unpublished", "hesitant", "relance"], relanceCheck: true, expectRelanceSend: true, turns: ["Soin visage pour les taches.", "Je vais réfléchir, ne me rappelez pas pour l'instant."] },
    { id: 56, title: "Inédit — reprise après réservation", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["unpublished", "booking"], expectBooking: true, turns: ["Je veux un bilan minceur jeudi matin.", "Le premier créneau.", "Au fait, le parking est où ?", "Et le bilan dure combien de temps ?"] },
    { id: 57, title: "Inédit — arrêt puis silence de relance", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["unpublished", "stop"], expectStop: true, relanceCheck: true, expectRelanceSend: false, turns: ["Infos laser maillot.", "Ne me contactez plus s'il vous plaît."] },
    { id: 58, title: "Inédit — ne pas redemander la zone", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["unpublished"], memoryHint: "ventre", turns: ["Le ventre, après grossesse.", "J'ai déjà fait de la cryo.", "Et le tarif de la cure ventre ?", "Je compare encore."] },
    { id: 59, title: "Inédit — tarif manquant non inventé", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["unpublished", "prices"], turns: ["Combien le forfait aisselles + maillot + demi-jambes ?", "Vous n'avez vraiment aucun montant ?", "Alors dites-moi seulement ce qui est sûr."] },
    { id: 60, title: "Inédit — devis puis continuité", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["unpublished", "quote"], turns: ["Faites-moi un devis minceur ventre.", "Le devis ne m'engage pas ?", "Et si je veux juste le bilan d'abord ?", "Jeudi après-midi possible ?"] },
    { id: 61, title: "Difficile — exigeante et pressée", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["difficult", "demanding"], turns: ["Je n'ai pas de temps à perdre.", "Donnez-moi le prix du soin visage, tout de suite.", "Pourquoi c'est à partir de 149 et pas un prix fixe ?", "Et le bilan, c'est vraiment offert ou c'est un piège ?"] },
    { id: 62, title: "Difficile — méfiante après mauvaise expérience", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["difficult", "distrust"], turns: ["J'ai déjà fait du laser ailleurs, ça n'a rien donné.", "Vous allez encore me vendre un forfait.", "C'est combien les aisselles, sans blabla ?", "Je ne veux aucun rappel."] },
    { id: 63, title: "Difficile — sensible au prix et comparative", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["difficult", "price"], turns: ["La cure ventre, c'est combien exactement ?", "500 euros c'est trop, une amie a payé 200.", "Si vous ne faites pas de geste, je vais ailleurs.", "Le 10 fois change quoi concrètement ?"] },
    { id: 64, title: "Difficile — hésitante qui veut réfléchir", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["difficult", "hesitant", "relance"], relanceCheck: true, expectRelanceSend: true, turns: ["J'ai des taches mais je ne suis pas sûre.", "J'ai peur que ce soit trop agressif.", "Laissez-moi réfléchir, je ne dis pas non."] },
    { id: 65, title: "Difficile — changement laser puis visage", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["difficult", "topic", "prices"], turns: ["Tarif minceur ventre ?", "En fait je veux surtout un soin visage pour les taches.", "Combien le soin visage ?", "Et la minceur, on en reparle après."] },
    { id: 66, title: "Difficile — créneau indisponible", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["difficult", "booking"], expectBooking: true, turns: ["Je veux un bilan minceur.", "Uniquement dimanche matin.", "S'il n'y a rien dimanche, proposez autre chose de réel.", "Le premier de ces autres créneaux."] },
    { id: 67, title: "Difficile — refus de sollicitation sans arrêt total", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["difficult", "callback-refuse"], turns: ["Laser maillot.", "Ne me rappelez pas, je préfère écrire.", "C'est combien le maillot ?", "Je reviendrai si ça me convient."] },
    { id: 68, title: "Difficile — objection résultat non garanti", center: visage, mission: "qualify_callback", offer: "Soin visage", tags: ["difficult", "objection"], turns: ["Soin visage éclat.", "Vous me garantissez le résultat ?", "La dernière fois on m'a promis monts et merveilles.", "Alors qu'est-ce qui est vraiment inclus ?"] },
    { id: 69, title: "Difficile — plusieurs besoins et tarif", center: bookMinceur, mission: "welcome_relance_book", offer: "Soin minceur", tags: ["difficult", "prices"], turns: ["J'ai le ventre et des taches.", "Lequel vous me conseillez en premier ?", "Donnez-moi les deux tarifs.", "Je ne réserve pas aujourd'hui."] },
    { id: 70, title: "Difficile — cliente sèche et factuelle", center: laser, mission: "qualify_callback", offer: "Épilation définitive", tags: ["difficult", "demanding"], turns: ["Tarif.", "Aisselles.", "Durée du bilan.", "Paiement en plusieurs fois. Oui ou non."] },
    { id: 71, title: "Difficile — reprise après silence, sans redite", center: minceur, mission: "qualify_callback", offer: "Soin minceur", tags: ["difficult", "resume"], resumeAfterDays: 4, memoryHint: "ventre", turns: ["Le ventre, après grossesse, j'ai déjà fait de la cryo.", "Je reviens. Vous vous souvenez ?", "Toujours pas de rappel, juste le tarif de la cure."] },
    { id: 72, title: "Difficile — réservation puis question hors sujet", center: bookLaser, mission: "book", offer: "Épilation laser Salon-de-Provence", tags: ["difficult", "booking"], expectBooking: true, turns: ["Bilan laser samedi matin.", "Le premier créneau.", "Oui celui-là.", "Au fait, le laser fait mal ? Et vous êtes ouverts le samedi ?"] },
  ].map((scene) => ({ ...scene, mission: scene.center.settings.seya.seyaMission }));
}

function relanceDecision(scene, conversation, now) {
  return currentRelanceDecision({
    center: { id: scene.center.id, name: scene.center.name, slug: scene.center.slug || scene.center.id },
    seya: scene.center.settings.seya,
    settings: scene.center.settings,
    queued: conversation,
    fresh: conversation,
    now,
    crmHold: null,
  });
}

async function runScene(scene, runner) {
  const start = new Date("2026-12-20T10:00:00.000Z");
  let conversation = {
    messages: [],
    qualification: { need: scene.offer },
    treatment: scene.offer,
    firstName: "Camille",
    crmStatus: "Nouveau",
    status: "En cours",
    relanceCount: 0,
  };
  const appointments = [];
  if (scene.seedBooking) {
    conversation.bookedSlot = { date: "2026-12-22", time: "10:00", label: "mar. 22/12 à 10h00" };
    conversation.status = "RDV pris";
    conversation.crmStatus = "RDV pris";
    appointments.push({ date: "2026-12-22", start: "10:00", duration: 30, status: "booked" });
  }
  const transcript = [];
  const usage = emptyUsage();
  const wrapped = wrapRunner(runner, usage);
  const startedAt = Date.now();
  let dayOffset = 0;
  const firstPass = scene.relanceThenReply ? scene.turns.slice(0, 1) : scene.turns;
  for (let index = 0; index < firstPass.length; index += 1) {
    const text = firstPass[index];
    if (scene.resumeAfterDays && index === 1) {
      dayOffset = scene.resumeAfterDays;
    }
    const now = new Date(start.getTime() + dayOffset * 86400000 + index * 60000);
    transcript.push({ role: "lead", text });
    const turn = await say(scene.center, conversation, text, wrapped, now, appointments);
    conversation = turn.conversation;
    conversation.updatedAt = now.toISOString();
    const stamped = conversation.messages || [];
    if (stamped.length >= 2) {
      stamped[stamped.length - 2] = { ...stamped[stamped.length - 2], at: now.toISOString() };
      stamped[stamped.length - 1] = { ...stamped[stamped.length - 1], at: now.toISOString() };
    }
    transcript.push({ role: "seya", text: turn.reply, action: turn.result.action, crm: turn.result.crm?.status || "" });
  }
  let relance = null;
  if (scene.relanceCheck) {
    const lastAt = Date.parse(
      [...(conversation.messages || [])].reverse().find((item) => item.author === "lead")?.at || start.toISOString(),
    );
    const due = new Date(lastAt + 26 * 3600000);
    if (due.getUTCHours() >= 19 || due.getUTCHours() < 7) {
      due.setUTCHours(10, 0, 0, 0);
      if (due.getTime() <= lastAt + 24 * 3600000) {
        due.setUTCDate(due.getUTCDate() + 1);
      }
    }
    relance = relanceDecision(scene, conversation, due);
    if (relance.send && relance.text) {
      conversation.messages = [...(conversation.messages || []), { author: "seya", text: relance.text, at: due.toISOString() }];
      conversation.relanceCount = relance.round || 1;
      transcript.push({ role: "seya", text: relance.text, kind: "relance", executable: true, round: relance.round });
    } else {
      transcript.push({
        role: "seya",
        text: `Relance non exécutable (${relance.reason || "refus"}).`,
        kind: "relance-skip",
        executable: false,
      });
    }
    if (scene.relanceThenReply && scene.turns[1]) {
      const replyNow = new Date(due.getTime() + 3600000);
      transcript.push({ role: "lead", text: scene.turns[1] });
      const turn = await say(scene.center, conversation, scene.turns[1], wrapped, replyNow, appointments);
      conversation = turn.conversation;
      const stamped = conversation.messages || [];
      if (stamped.length >= 2) {
        stamped[stamped.length - 2] = { ...stamped[stamped.length - 2], at: replyNow.toISOString() };
        stamped[stamped.length - 1] = { ...stamped[stamped.length - 1], at: replyNow.toISOString() };
      }
      transcript.push({ role: "seya", text: turn.reply, action: turn.result.action, crm: turn.result.crm?.status || "" });
    }
  }
  const policy = policyFromCenter(scene.center);
  return {
    scene: { id: scene.id, title: scene.title, mission: scene.mission, offer: scene.offer, tags: scene.tags || [], center: scene.center.name },
    transcript,
    evaluation: evaluate(scene, transcript, policy, relance),
    relance: relance
      ? { send: relance.send === true, round: relance.round || null, reason: relance.reason || null, text: relance.text || "" }
      : null,
    usage,
    costUsd: costUsd(usage),
    memory: conversation.v2Memory || null,
    supabaseReads: 0,
    latencyMs: Date.now() - startedAt,
  };
}

function average(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function render(results, model) {
  const lines = [
    `# Simulations commerciales Seya V2 — ${LABEL === "before" ? "avant correction" : LABEL === "after" ? "après correction commerciale" : "après intelligence conversationnelle"}`,
    "",
    `Modèle réel : ${model}`,
    `Date : ${new Date().toISOString()}`,
    "Centres fictifs construits à partir de fiches sauvegardées, sans modifier les réglages réels.",
    "Aucune écriture CRM, aucun WhatsApp, aucune lecture Supabase pendant ces essais.",
    "",
    "| # | Conversation | Conforme | Total /100 | Compréhension | Mémoire | Naturel | Commercial | Objections | Fiabilité | Conclusion | Appels | Tokens in | Tokens out | Coût $ |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const item of results) {
    const s = item.evaluation.scores;
    const conforme = item.evaluation.conforme === false ? "non" : "oui";
    lines.push(`| ${item.scene.id} | ${item.scene.title} | ${conforme} | ${s.total} | ${s.comprehension} | ${s.memoire} | ${s.naturel} | ${s.commercial} | ${s.objections} | ${s.fiabilite} | ${s.conclusion} | ${item.usage.calls} | ${item.usage.input} | ${item.usage.output} | ${item.costUsd.toFixed(4)} |`);
  }
  const totals = results.reduce((acc, item) => addUsage(acc, item.usage), emptyUsage());
  const totalCost = results.reduce((sum, item) => sum + item.costUsd, 0);
  lines.push("");
  lines.push(`Conversations conformes : ${results.filter((item) => item.evaluation.conforme !== false).length}/${results.length}`);
  lines.push(`Moyenne /100 : ${average(results.map((item) => item.evaluation.scores.total)).toFixed(1)} (une erreur critique rend la conversation non conforme, indépendamment de cette note)`);
  lines.push(`Appels OpenAI : ${totals.calls}`);
  lines.push(`Tokens entrée : ${totals.input} dont cache ${totals.cached}`);
  lines.push(`Tokens sortie : ${totals.output}`);
  lines.push(`Coût estimé total : ${totalCost.toFixed(4)} $`);
  lines.push(`Coût estimé par prospect : ${(totalCost / Math.max(1, results.length)).toFixed(4)} $`);
  lines.push(`Latence moyenne par prospect : ${Math.round(average(results.map((item) => item.latencyMs || 0)))} ms`);
  lines.push(`Lectures Supabase : ${results.reduce((sum, item) => sum + (item.supabaseReads || 0), 0)}`);
  lines.push("");
  for (const item of results) {
    lines.push(`## ${item.scene.id}. ${item.scene.title}`);
    lines.push("");
    lines.push(`Mission : ${item.scene.mission}. Offre : ${item.scene.offer}. Centre : ${item.scene.center}.`);
    lines.push("");
    for (const turn of item.transcript) {
      const who = turn.role === "lead" ? "Cliente" : turn.kind === "relance" ? "Seya (relance exécutable)" : turn.kind === "relance-skip" ? "Relance" : "Seya";
      lines.push(`**${who} :** ${turn.text}`);
      lines.push("");
    }
    const scores = item.evaluation.scores;
    lines.push(`Conformité : ${item.evaluation.conforme === false ? "non conforme" : "conforme"}. Évaluation : ${scores.total}/100. Compréhension ${scores.comprehension}/15, mémoire ${scores.memoire}/15, naturel ${scores.naturel}/15, commercial ${scores.commercial}/15, objections ${scores.objections}/15, fiabilité ${scores.fiabilite}/15, conclusion ${scores.conclusion}/10.`);
    if (item.evaluation.critical?.length) {
      lines.push(`Erreurs critiques : ${item.evaluation.critical.join(" ; ")}.`);
    }
    lines.push(`Usage : ${item.usage.calls} appels, ${item.usage.input} tokens entrée, ${item.usage.output} tokens sortie, ${item.costUsd.toFixed(4)} $. Lectures Supabase : 0.`);
    if (item.relance) {
      lines.push(`Relance : send=${item.relance.send}, round=${item.relance.round || "-"}, reason=${item.relance.reason || "-"}.`);
    }
    if (item.evaluation.issues.length) {
      lines.push(`Points relevés : ${item.evaluation.issues.join(" ; ")}.`);
    } else {
      lines.push("Points relevés : aucun écart automatique détecté.");
    }
    lines.push("");
  }
  return lines.join("\n");
}

async function pool(items, limit, worker) {
  const out = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}

async function main() {
  const key = apiKey();
  if (!key) {
    console.error("OPENAI_API_KEY absente. Les simulations réelles ne peuvent pas partir.");
    process.exit(2);
  }
  const salon = backupCenter("DEPIL TECH (SALON DE PROVENCE)");
  const clermont = backupCenter("JFG Clinic Clermont-ferrand");
  if (!salon || !clermont) {
    throw new Error("Fiches de simulation introuvables.");
  }
  const centers = {
    minceur: fictionalCenter(clermont, "Centre fictif Minceur", "qualify_callback"),
    laser: fictionalCenter(salon, "Centre fictif Laser", "qualify_callback"),
    visage: fictionalCenter(clermont, "Centre fictif Visage", "qualify_callback"),
    bookLaser: fictionalCenter(salon, "Centre fictif Réservation Laser", "book"),
    bookMinceur: fictionalCenter(clermont, "Centre fictif Réservation", "welcome_relance_book"),
  };
  const runner = await liveComplete(key);
  let list = scenes(centers);
  if (list.length < 72) {
    throw new Error("Moins de 72 scénarios.");
  }
  const only = String(process.env.SEYA_SIM_ONLY || "")
    .split(",")
    .map((item) => Number(item.trim()))
    .filter((item) => item > 0);
  if (only.length) {
    list = list.filter((scene) => only.includes(scene.id));
  }
  mkdirSync(OUT_DIR, { recursive: true });
  const results = await pool(list, 3, async (scene) => {
    process.stdout.write(`Scénario ${scene.id}/${list.length}…\n`);
    try {
      return await runScene(scene, runner);
    } catch (error) {
      return {
        scene: { id: scene.id, title: scene.title, mission: scene.mission, offer: scene.offer, tags: scene.tags || [], center: scene.center.name },
        transcript: [{ role: "seya", text: `Simulation interrompue : ${error.message}` }],
        evaluation: { issues: [error.message], critical: [error.message], conforme: false, scores: { comprehension: 0, memoire: 0, naturel: 0, commercial: 0, objections: 0, fiabilite: 0, conclusion: 0, total: 0 } },
        relance: null,
        usage: emptyUsage(),
        costUsd: 0,
        supabaseReads: 0,
      };
    }
  });
  writeFileSync(OUT_FILE, render(results, runner.model));
  writeFileSync(OUT_JSON, JSON.stringify({ label: LABEL, model: runner.model, results }, null, 2));
  console.log(`Conversations écrites dans ${OUT_FILE}`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
