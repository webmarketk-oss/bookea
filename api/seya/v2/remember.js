const { askedZones } = require("./price-talk");
const { applyMemoryPatch } = require("./memory");

function plain(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "'")
    .replace(/[^a-z0-9' ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function shortYes(text) {
  return /^(oui|ouais|ok|okay|d'accord|dac|yes|tout|toutes|les trois|les 3|les trois zones|toutes les zones|oui les trois|oui toutes)( merci)?$/.test(
    plain(text),
  );
}

function shortNo(text) {
  return /^(non|nan|pas encore|jamais|non jamais)( merci)?$/.test(plain(text));
}

function asksPriorLaser(text) {
  const value = plain(text);
  return /deja (fait|realise|essaye).{0,40}(laser|epilation)|(?:laser|epilation).{0,40}(deja|auparavant|avant)|premiere (fois|seance).{0,20}(laser|epilation)/.test(
    value,
  );
}

function offeredZonesIn(text) {
  return askedZones(text);
}

function rememberConversation({ memory, history, text }) {
  const rows = [...(Array.isArray(history) ? history : []), { author: "lead", text }];
  const patch = { zones: [], factsTold: [], questionsAsked: [] };
  const leadBlob = rows.filter((item) => item?.author === "lead").map((item) => item.text).join(" ");
  patch.zones.push(...askedZones(leadBlob));
  let previous = "";
  for (const item of rows) {
    if (item?.author && item.author !== "lead") {
      previous = String(item.text || "");
      continue;
    }
    if (item?.author !== "lead") {
      continue;
    }
    const answer = String(item.text || "");
    const previousZones = offeredZonesIn(previous);
    if (previousZones.length && (shortYes(answer) || /les trois|toutes|les 3|tout ca|tout cela/.test(plain(answer)))) {
      patch.zones.push(...previousZones);
      patch.factsTold.push(`Zones retenues : ${previousZones.join(", ")}`);
    }
    if (asksPriorLaser(previous) && shortYes(answer)) {
      patch.factsTold.push("A déjà réalisé une épilation laser");
      patch.questionsAsked.push("antécédent laser");
    }
    if (asksPriorLaser(previous) && shortNo(answer)) {
      patch.factsTold.push("N'a pas encore réalisé d'épilation laser");
      patch.questionsAsked.push("antécédent laser");
    }
    const said = plain(answer);
    if (/trop cher|c'est cher|moins cher|une remise|paiement en plusieurs/.test(said)) {
      patch.objections = [...(patch.objections || []), "prix"];
    }
    if (/rappel|appelez[- ]moi|telephonez|vous pouvez m'appeler/.test(said)) {
      patch.factsTold.push("A demandé un rappel");
    }
  }
  return applyMemoryPatch(memory, patch);
}

module.exports = {
  asksPriorLaser,
  rememberConversation,
};
