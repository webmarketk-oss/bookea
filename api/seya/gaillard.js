const { findFacts } = require("./brief-facts");
const knowledge = require("./center-knowledge");

const GAILLARD_NAME = "JFG Clinic Gaillard";
const GAILLARD_VISIT_MINUTES = { minceur: 90 };

function normalize(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "'");
}

function isGaillardCenter(centerName) {
  return /\bgaillard\b/.test(normalize(centerName));
}

function specialtyLabel(family) {
  if (family === "minceur") return "minceur";
  if (family === "epilation") return "en épilation";
  if (family === "visage") return "en soins visage";
  return "";
}

function expertLabel(family) {
  const specialty = specialtyLabel(family);
  return specialty
    ? `un expert ou une experte ${specialty} du centre`
    : "un expert ou une experte du centre";
}

function openingForFamily(family, mission) {
  if (mission === "welcome_relance") {
    return "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Je suis là si vous avez une question.";
  }
  if (family === "minceur") {
    return "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Sur quelle zone souhaitez-vous que l’on regarde ?";
  }
  if (family === "visage") {
    return "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Qu’est-ce qui vous préoccupe au niveau de votre peau ?";
  }
  if (family === "epilation") {
    return "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande pour {offre}. Quelles zones souhaitez-vous traiter ?";
  }
  return "Bonjour {prenom}, c’est Seya du {centre}. On vient de recevoir votre demande. Dites-moi ce que je peux faire pour vous.";
}

function closingReply(family) {
  const specialty = specialtyLabel(family);
  const who = specialty
    ? `Un expert ou une experte ${specialty} du centre`
    : "Un expert ou une experte du centre";
  return `Merci pour ces précisions 😊 ${who} vous rappellera pour échanger sur votre besoin et convenir de votre rendez-vous.`;
}

function preferenceReply() {
  return "Merci, je transmets votre préférence à l’équipe 😊 Un expert ou une experte du centre vous rappellera pour organiser votre rendez-vous.";
}

function preferenceNotedPrefix() {
  return "Merci, je note votre préférence pour l’équipe 😊";
}

function afterHandoffReply() {
  return "C’est bien noté, je le transmets à l’équipe 😊 Un expert ou une experte du centre vous rappellera.";
}

/** Après transmission : on garde le fil ouvert, sans refermer la conversation. */
function keepConversationReply(family) {
  if (family === "minceur") {
    return "Avec plaisir 😊 Je reste disponible si vous souhaitez une précision sur le parcours minceur, les appareils, l’alimentation ou le bilan.";
  }
  return "Avec plaisir 😊 Je reste disponible si vous souhaitez une précision sur le soin.";
}

/** Acceptation explicite du bilan / rappel — pas un simple intérêt (« ça peut faire du bien »). */
function acceptsContinue(text) {
  const value = normalize(text);
  if (!value || value.length > 180) {
    return false;
  }
  return (
    /^(oui+|ok+|okay|oki+|ouo+|ouai+s?|yes|yep|dac|d'accord|volontiers|avec plaisir|je veux|je suis interes|pourquoi pas)\b/.test(
      value,
    ) ||
    /\b(continuer|la suite|le bilan|ca m'interesse|ça m'intéresse|je continue|go)\b/.test(value) ||
    /je (vais|veux) (bien )?(faire |venir )?(pour )?(le |la |l')?(bilan|seance|decouverte)/.test(
      value,
    ) ||
    /(seance|bilan) (gratuit|offert)/.test(value)
  );
}

/** Intérêt soft, sans accord de rappel. */
function expressesInterest(text) {
  const value = normalize(text);
  return (
    /ca (peut|pourrait) (me )?faire du bien|faire du bien (autre chose|aussi)|peut[- ]etre que ca (peut|pourrait)|pourquoi pas (essayer|venir)/.test(
      value,
    ) && !acceptsContinue(text)
  );
}

function lastSeyaAskedPath(conversation) {
  return /bilan minceur|bilan (minceur )?offert|souhaitez-vous que je (fasse remonter|transmette)|ca vous parle|ça vous parle|organiser un bilan/i.test(
    lastSeyaQuestion(conversation),
  );
}

const CALLBACK_OFFER =
  /souhaitez-vous que je (fasse remonter|transmette)|ça vous parle|ca vous parle|organiser un bilan/i;

/** Le prospect a déjà dit oui au bilan / au rappel, après la proposition. */
function acceptedCallbackInThread(conversation) {
  if (conversation?.qualification?.declined) {
    return false;
  }
  let offered = false;
  let accepted = false;
  for (const item of conversation?.messages || []) {
    const text = String(item?.text || "");
    if (item?.author === "seya" && CALLBACK_OFFER.test(text)) {
      offered = true;
      accepted = false;
    }
    if (!offered || item?.author !== "lead") {
      continue;
    }
    if (declinesOffer(text)) {
      accepted = false;
      offered = false;
    } else if (acceptsContinue(text)) {
      accepted = true;
    }
  }
  return accepted;
}

function lastSeyaOfferedCallback(conversation) {
  return CALLBACK_OFFER.test(lastSeyaQuestion(conversation));
}

function alreadyPromisedCallback(conversation) {
  return (conversation?.messages || []).some(
    (item) =>
      item?.author === "seya" &&
      /vous rappellera pour (échanger|organiser)|c’est bien noté, je le transmets|je transmets votre (demande|préférence)/i.test(
        String(item.text || ""),
      ),
  );
}

/** Oui déjà donné, mais la transmission à l’équipe n’a pas été enregistrée. */
function missedCallbackHandoff(conversation) {
  if (
    conversation?.teamNotes?.handedOffAt ||
    conversation?.teamHandoff?.status === "sent" ||
    conversation?.qualification?.declined
  ) {
    return false;
  }
  return acceptedCallbackInThread(conversation);
}

function isRecordedFree(value) {
  return /offert|gratuit|^0\s*€?$/i.test(String(value || "").trim());
}

function spokenRecordedTariff(label, value) {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }
  return `${label} : ${text}.`;
}

function spokenPricingBits(pricing = {}) {
  return [
    spokenRecordedTariff("Le bilan", pricing?.bilan),
    spokenRecordedTariff("La séance découverte", pricing?.discovery),
  ]
    .filter(Boolean)
    .join(" ");
}

function pathQuestion(pricing = {}) {
  const bilan = String(pricing?.bilan || "").trim();
  if (isRecordedFree(bilan)) {
    return "Souhaitez-vous que je fasse remonter votre demande pour un bilan minceur offert avec un expert du centre ?";
  }
  return "Souhaitez-vous que je fasse remonter votre demande pour un bilan minceur avec un expert du centre ?";
}

const SUPPORT_TOPICS = [
  /appli|application/,
  /complement|physio/,
  /reequilibrage|aliment|nutrition|regime|coaching/,
];

const PATH_FLUFF = /approche globale|technologies avancees|selon vos besoins/;

/** Accompagnement minceur de la fiche (rééquilibrage, application), une phrase, sans consigne. */
function minceurPathFacts(sources = [], pricing = {}) {
  const support = findFacts(
    sources,
    /reequilibrage|application|appli/,
    1,
  ).filter((fact) => !leaksInternalBrief(fact) && !PATH_FLUFF.test(normalize(fact)));
  if (support.length) {
    return support[0];
  }
  return spokenPricingBits(pricing);
}

/** Faits de la fiche sur le sujet précis de la question (application, compléments, alimentation). */
function supportTopicFacts(text, sources = []) {
  const value = normalize(text);
  const topic = SUPPORT_TOPICS.find((pattern) => pattern.test(value));
  return topic
    ? findFacts(sources, topic, 2)
        .filter((fact) => !leaksInternalBrief(fact))
        .join(" ")
    : "";
}

/** Après la question régimes : une phrase courte, jamais la fiche ni les consignes. */
function minceurPathReply(pricing = {}) {
  return [spokenPricingBits(pricing), pathQuestion(pricing)].filter(Boolean).join(" ");
}

/** Refus explicite de poursuivre l’échange, quelle que soit la question posée. */
function refusesToContinue(text) {
  const value = normalize(text);
  return (
    value.length <= 140 &&
    /je ne (veux|souhaite) pas (continuer|aller plus loin|repondre|de bilan|le bilan|etre rappelee?|etre appelee?)|pas envie de (continuer|repondre)|je ne suis pas interess|je prefere (en rester la|arreter)|ne (me )?(rappelez|appelez) pas|ne pas (me )?(rappeler|appeler)|pas (de|d') ?(rappel|appel)/.test(
      value,
    )
  );
}

/** Réponse négative à la proposition de bilan. */
function declinesOffer(text) {
  const value = normalize(text);
  return (
    refusesToContinue(text) ||
    (value.length <= 140 &&
      /^(non|nan|bof|pas (pour )?(le moment|maintenant|tout de suite|besoin|interess)|ca ira|je prefere (pas|ne pas)|plus tard)\b/.test(
        value,
      ))
  );
}

function declinedReply(family, pricing = {}) {
  if (family === "minceur" && isRecordedFree(pricing?.bilan)) {
    return "Très bien, je n’insiste pas 😊 Si vous avez une question sur le parcours minceur, ou si vous changez d’avis pour le bilan offert, je suis là.";
  }
  return family === "minceur"
    ? "Très bien, je n’insiste pas 😊 Si vous avez une question sur le parcours minceur, ou si vous changez d’avis pour le bilan, je suis là."
    : "Très bien, je n’insiste pas 😊 Si vous avez une question sur le soin, je suis là.";
}

function modalityReply() {
  return knowledge.TEAM_QUESTION_REPLY;
}

function identityReply() {
  return `Je suis Seya, l’assistante virtuelle du centre ${GAILLARD_NAME} 😊 Je recueille les informations sur votre demande, puis un expert ou une experte du centre vous rappelle pour vous accompagner.`;
}

function promoSentence() {
  return "";
}

function missingPriceReply() {
  return "Je n’ai pas encore le tarif de cette zone : l’équipe pourra vous le confirmer.";
}

function asksSessionCount(text) {
  return /combien de seances|nombre de seances|nb de seances|faut[- ]il .{0,20}seances|ca (prend|fait) combien de seances/.test(
    normalize(text),
  );
}

function asksPermanence(text) {
  const value = normalize(text);
  return (
    /a vie|c[' ]est (pour )?(la vie|toujours)|les poils (reviennent|repartent)|resultat (permanent|definitif)|c[' ]est definitif/.test(
      value,
    )
  );
}

function sessionCountReply(family, sources = []) {
  const hay = normalize(sources.filter(Boolean).join(" "));
  if (family === "epilation" && /8 seances/.test(hay)) {
    return "Le forfait comprend 8 séances : 6 séances + 2 séances d’entretien.";
  }
  if (family === "epilation") {
    return "Le nombre de séances se précise au bilan pilaire, selon la zone et la pilosité.";
  }
  if (family === "minceur") {
    return "Le nombre de séances se précise au bilan, selon les zones et l’objectif.";
  }
  return "";
}

function permanenceReply(family, pricing = {}) {
  if (family !== "epilation") {
    return "";
  }
  const bits = ["C’est une épilation définitive : le protocole se précise au bilan pilaire."];
  if (pricing?.bilan) {
    bits.push(spokenRecordedTariff("Le bilan pilaire", pricing.bilan));
  }
  if (pricing?.discovery) {
    bits.push(spokenRecordedTariff("Le test laser", pricing.discovery));
  }
  return bits.join(" ");
}

function healthNotedReply() {
  return "Je note cette information pour l’équipe. Une validation médicale est nécessaire avant toute séance : l’équipe vérifiera si le soin est adapté à votre situation.";
}

function durationReply(family, text = "") {
  const minutes = GAILLARD_VISIT_MINUTES[family];
  if (!minutes) {
    return "";
  }
  const value = normalize(text);
  if (/decouverte|seance decouverte|test/.test(value) && !/bilan/.test(value)) {
    return "La séance découverte dure environ 20 minutes.";
  }
  if (/bilan/.test(value) && !/decouverte|ensemble|total/.test(value)) {
    return "Le bilan et la séance découverte durent environ 1 h 30 au total. La séance découverte seule dure environ 20 minutes.";
  }
  return "Le bilan et la séance découverte durent environ 1 h 30 au total. La séance découverte seule dure environ 20 minutes.";
}

function bookingCapabilityReply(handedOff = false) {
  return handedOff
    ? "Je ne peux pas bloquer un créneau moi-même : votre demande est déjà chez l’équipe, un expert ou une experte du centre vous rappellera pour convenir de votre rendez-vous."
    : "Je ne peux pas bloquer un créneau moi-même : c’est l’équipe qui organise le rendez-vous, après un court échange avec vous.";
}

function countryReply(address, centerName) {
  const raw = String(address || "").trim();
  const hay = normalize(`${raw} ${centerName || ""}`);
  if (!hay) {
    return "";
  }
  if (/\bsuisse\b|\bswitzerland\b|\bch-\d{4}\b/.test(hay)) {
    return "Nous sommes en Suisse.";
  }
  if (/\bfrance\b/.test(hay) || /\b\d{5}\b/.test(raw) || /\bgaillard\b/.test(hay)) {
    if (/\bgaillard\b/.test(hay)) {
      return "Nous sommes en France, à Gaillard (Haute-Savoie), près de la frontière suisse.";
    }
    return "Nous sommes en France.";
  }
  return "";
}

function asksCountry(text) {
  const value = normalize(text);
  return (
    /\b(france|suisse|switzerland|pays)\b/.test(value) &&
    (/\?|ou |etes|êtes|c[' ]est/.test(value) || /france.*suisse|suisse.*france/.test(value))
  );
}

function asksBookingNow(text) {
  const value = normalize(text);
  // « maintenant » seul (ex. « maintenant j'aimerais bien ») n'est pas une demande de créneau.
  return (
    /prendre (un )?rdv|prendre (un )?rendez|reserver|je (peux|puis) (pas )?(prendre|venir)|tout de suite|bloquer (un )?(creneau|rdv)/.test(
      value,
    ) &&
    (/rdv|rendez|creneau|venir|reserver|bloquer/.test(value) || /\?/.test(String(text || "")))
  );
}

function asksDiscoveryFree(text) {
  const value = normalize(text);
  if (/ensuite|apres|suivant|forfait|cure|pack/.test(value)) {
    return false;
  }
  return (
    /(1[eè]?re|premiere|1ere|1iere) seance/.test(value) ||
    ((/seance|essai|decouverte|bilan/.test(value)) && /gratuit|offert/.test(value))
  );
}

function asksTrialWhen(text) {
  const value = normalize(text);
  return (
    /(essai|essaie|essayer|decouverte).{0,28}(\bquand\b|\bqd\b|dispo|disponible)/.test(value) ||
    /(\bquand\b|\bqd\b).{0,28}(essai|essayer|decouverte|venir|seance)/.test(value)
  );
}

function discoveryOfferedReply(pricing = {}) {
  return spokenPricingBits(pricing);
}

function trialWhenReply(pricing = {}) {
  const known = discoveryOfferedReply(pricing);
  const timing = "Je ne fixe pas les horaires : un expert ou une experte du centre vous rappelle pour organiser l’essai.";
  return [known, timing].filter(Boolean).join(" ");
}

function asksWhiteHairLaser(text) {
  const value = normalize(text);
  return (
    /(cheveux|poils?) (blancs?|gris|blonds?|roux)/.test(value) ||
    /(blancs?|gris|blonds?|roux).{0,40}(cheveux|poils?|laser)/.test(value)
  );
}

/** Si la cliente dit « cheveux » : clarifier avant d’expliquer (souvent des poils de la zone). */
function whiteHairLaserReply(text = "", zone = "") {
  const value = normalize(text);
  if (/\bcheveux\b/.test(value) && !/\bpoils?\b/.test(value)) {
    const where = String(zone || "").trim();
    return where
      ? `Vous parlez des poils blancs sur la zone ${where} que vous souhaitez traiter ?`
      : "Vous parlez des poils blancs sur la zone que vous souhaitez traiter ?";
  }
  return "Le laser agit sur la mélanine du poil : il est peu ou pas efficace sur les poils blancs, gris, blonds très clairs ou roux. L’équipe pourra vous confirmer la meilleure option lors du bilan.";
}

function asksLanguageHelp(text) {
  const value = normalize(text);
  return (
    /ne (comprends?|parle) pas (beaucoup |tres |très |bien )?(le )?francais/.test(value) ||
    /i (don't|do not) (speak|understand) (much |good )?french/.test(value) ||
    /speak (in )?english|parler (en )?anglais/.test(value)
  );
}

function languageBarrierReply() {
  return "D’accord 😊 Quelle langue préférez-vous ?";
}

function isIndecisive(text) {
  const value = normalize(text);
  return (
    /me decider|m'en decider|j'hesite|je (suis|reste) (encore )?hesitan|pas (trop |vraiment )?(decide|sure|certain)|n'arrive pas (trop )?a (me )?decid/.test(
      value,
    )
  );
}

function noteAfterHandoffReply(text = "", conversation = {}) {
  const value = normalize(text);
  const known = normalize(
    `${conversation?.teamNotes?.need || ""} ${conversation?.qualification?.detail || ""} ${conversation?.qualification?.zone || ""}`,
  );
  if (/ferme|fermete|rafferm/.test(value) && /ovale/.test(known)) {
    return "C’est noté 😊 Vous souhaitez surtout raffermir l’ovale de votre visage. Je complète les informations pour l’équipe.";
  }
  if (/ferme|fermete|rafferm/.test(value)) {
    return "C’est noté 😊 Je note la fermeté pour l’équipe.";
  }
  return "C’est noté pour l’équipe 😊 Elle en tiendra compte lors de votre échange.";
}

/** Hésitation : clarifier, sans pousser au rappel ni inventer « sans engagement ». */
function hesitationClarifyReply() {
  return "Qu’est-ce qui vous fait hésiter le plus : le choix du soin, les résultats attendus ou le budget ?";
}

/** RDV dans une autre clinique pour comparer — pas une demande Gaillard. */
function mentionsOtherClinicVisit(text) {
  const value = normalize(text);
  return (
    /rendez[- ]?vous dans (un[e]? )*(autre )?(clinique|centre|institut)/.test(value) ||
    /j['’ ]ai rendez[- ]?vous (dans|chez|a) (un[e]? )*(clinique|centre|institut)/.test(value) ||
    /(clinique|institut).{0,60}(soins? esthetiques?|voir ce que|comparer)/.test(value)
  );
}

function otherClinicCompareReply() {
  return "Je comprends, vous souhaitez comparer les possibilités avant de choisir.";
}

function describesBloating(text) {
  return /gonfl|ballonn/.test(normalize(text));
}

function bloatingNotedReply(text = "", zoneLabel = "") {
  const spoken = normalize(text);
  const where = normalize(zoneLabel);
  const deniesBelly = /pas (?:le |du |de |au |sur le )?ventre/.test(`${spoken} ${where}`);
  const belly = !deniesBelly && /\bventre\b/.test(spoken);
  const lower = /cuisse|fesse|culotte|hanche|jambe|bas du corps|partie basse|banana|banane/.test(
    `${spoken} ${where}`,
  );
  const caution =
    "Les soins minceur ne permettent pas de déterminer la cause de ce gonflement ; il faudra le signaler lors du bilan.";
  if (belly && !lower) {
    return `Vous décrivez surtout un ventre gonflé. ${caution}`;
  }
  if (where && !/ventre/.test(where)) {
    return `Vous parlez d’un gonflement sur ${zoneLabel}. Ce n’est pas le ventre. ${caution}`;
  }
  if (lower) {
    return `Vous parlez d’un gonflement sur le bas du corps. Ce n’est pas le ventre. ${caution}`;
  }
  return `Vous décrivez une zone qui gonfle. ${caution}`;
}

function asksCarePackage(text) {
  const value = normalize(text);
  if (/prix|tarif|coute|cout|combien|€|euros?/.test(value)) {
    return false;
  }
  return /\b(paquets?|packs?|forfaits?|formules?)\b/.test(value);
}

function carePackageReply() {
  return "Les associations de soins se choisissent au bilan, selon les zones et l’objectif. On ne fige pas un protocole avant.";
}

function correctsBodyZone(text) {
  const value = normalize(text);
  return /pas (?:le |du |de |au |sur le )?ventre|partie basse|bas du corps/.test(value);
}

function zoneCorrectionReply() {
  return "C’est noté : la partie basse du corps, pas le ventre. Je le précise pour l’équipe.";
}

function asksDeviceCompare(text) {
  const value = normalize(text).replace(/\blgp\b/g, "lpg");
  return (
    /difference.*(lpg|cryo|cryolipolyse|cryotherap|radiofrequ)/.test(value) ||
    /(lpg|cryo|cryolipolyse|cryotherap).{0,50}(lpg|cryo|cryolipolyse|cryotherap|radiofrequ)/.test(value) ||
    /je regarde la difference|comparer (le |la |l')?(lpg|cryo)/.test(value)
  );
}

function deviceCompareReply(text, sources = []) {
  const value = normalize(text).replace(/\blgp\b/g, "lpg");
  const hay = normalize(sources.filter(Boolean).join(" "));
  const hasCryo = /cryo|cryolipolyse|cryotherap/.test(hay);
  const hasLpg = /\blpg\b|endermolog/.test(hay);
  if (/lpg/.test(value) && /cryo|cryolipolyse|cryotherap/.test(value)) {
    const cryoBit =
      "La cryo, c’est une bio-destruction des graisses locales par le froid.";
    if (hasCryo && !hasLpg) {
      return `${cryoBit} Au centre, la cryo figure parmi les technologies proposées ; le LPG n’est pas renseigné dans la fiche. Le bilan permet de voir ce qui convient à votre cas. Vous souhaitez surtout comparer pour le ventre, c’est bien cela ?`;
    }
    if (hasCryo && hasLpg) {
      return `${cryoBit} Les deux figurent parmi les approches du centre ; le bilan précise ce qui convient à votre objectif. Vous souhaitez surtout comparer pour le ventre, c’est bien cela ?`;
    }
    return `${cryoBit} Vous souhaitez comparer le LPG et la cryo pour le ventre, c’est bien cela ?`;
  }
  return "";
}

function cryoPriceUnknownReply(pricing = {}) {
  return [
    "Je n’ai pas le tarif précis d’une séance de cryolipolyse dans les informations du centre.",
    spokenPricingBits(pricing),
    "Le prix du protocole est précisé après le bilan.",
  ]
    .filter(Boolean)
    .join(" ");
}

function triedObjectifAckReply(family) {
  if (family === "minceur") {
    return "Oui, vous souhaitez réduire la graisse sur ces zones 😊 Avez-vous déjà essayé des soins pour cela ?";
  }
  if (family === "visage") {
    return "D’accord, je note cet objectif 😊 Avez-vous déjà testé des soins pour votre peau ?";
  }
  return "D’accord, je note 😊 Avez-vous déjà testé une solution d’épilation définitive, comme le laser ou la lumière pulsée ?";
}

function noteTriedMethodsReply(text) {
  const value = normalize(text);
  const bits = [];
  if (/reequilibrage|aliment|nutrition|regime/.test(value)) {
    bits.push("le rééquilibrage alimentaire");
  }
  if (/drainage/.test(value)) {
    const sessions = value.match(/(\d+)\s*seances?/);
    bits.push(
      sessions ? `les ${sessions[1]} séances de drainage` : "le drainage lymphatique",
    );
  }
  if (!bits.length) {
    return "";
  }
  return `D’accord, je note ${bits.join(" et ")}.`;
}

function asksProcess(text) {
  const value = normalize(text);
  return /comment (se )?deroule|c[' ]est quoi (un |le )?bilan|en quoi consiste|deroulement|comment ca se passe/.test(
    value,
  );
}

function asksTechnology(text) {
  const value = normalize(text);
  return (
    /technologie|technique|machines?|appareils?|equipements?|materiel|cryolipolyse|cryo|radiofrequ|ultrasons?|lumiere pulsee|c[' ]est (du |de la )?laser/.test(
      value,
    ) &&
    (/\?|quoi|quelles|avez|utilisez|utilises|presentes|faisiez|faites|proposez|offrez|connaitre|pour (la |le )?minceur|pour (l[' ]|la )?epilation|graisse/.test(
      value,
    ) ||
      /lumiere pulsee|cryolipolyse|radiofrequ/.test(value))
  );
}

function asksFatRemoval(text) {
  const value = normalize(text);
  const aboutFat = /graisse|minceur|ventre|dos|cuisse|jambe/.test(value);
  return (
    aboutFat &&
    (/technique/.test(value) ||
      /elimine|eliminer/.test(value) ||
      (/centimetre/.test(value) && /temporaire|graisse/.test(value)))
  );
}

function fatRemovalReply() {
  return "Nous avons plusieurs techniques au centre. Le bilan sert justement à déterminer laquelle correspond à votre silhouette. Oui, ces techniques éliminent réellement les graisses, de manière irréversible.";
}

function emailAddress(text) {
  const match = String(text || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return match ? match[0] : "";
}

function appointmentWhen(text) {
  const value = normalize(text);
  const day = value.match(/\b(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/);
  const time = value.match(/\b(\d{1,2})\s*h\s*(\d{2})?\b/);
  if (!day && !time) {
    return "";
  }
  const hour = time ? `${time[1]}h${time[2] || ""}` : "";
  return [day?.[0], hour].filter(Boolean).join(" ");
}

function alreadyHasAppointment(text) {
  const value = normalize(text);
  return (
    /rendez|rdv/.test(value) &&
    /collegue|m[' ]a fixe|deja (pris|fixe|reserve)|rendez[- ]vous pour/.test(value)
  );
}

/** Demande d’envoi ou de correction d’e-mail pour un rendez-vous. "" sinon. */
function appointmentMailReply(text) {
  const email = emailAddress(text);
  const value = normalize(text);
  const aboutAppointment = /rendez|rdv|confirmation/.test(value);
  const aboutMail = Boolean(email) || /e[- ]?mail|courriel|\bmail\b/.test(value);
  if (!aboutMail || !aboutAppointment) {
    return "";
  }
  if (alreadyHasAppointment(text)) {
    const when = appointmentWhen(text);
    const whenBit = when ? ` de ${when}` : "";
    const mailBit = email
      ? ` Je transmets ${email} à l’équipe pour la confirmation.`
      : " Je transmets la bonne adresse e-mail à l’équipe.";
    return `C’est noté, votre rendez-vous${whenBit} est bien pris.${mailBit}`;
  }
  if (!email) {
    return "";
  }
  return `C’est noté. Je transmets ${email} à l’équipe pour vous envoyer le rendez-vous.`;
}

function withMailNote(conversation, text) {
  const email = emailAddress(text);
  const when = alreadyHasAppointment(text) ? appointmentWhen(text) : "";
  const extra = [email ? `e-mail : ${email}` : "", when ? `rendez-vous déjà fixé : ${when}` : ""]
    .filter(Boolean)
    .join(" · ");
  if (!extra) {
    return conversation;
  }
  const notes = conversation?.teamNotes || {};
  return {
    ...conversation,
    teamNotes: {
      ...notes,
      need: [notes.need, extra].filter(Boolean).join(" · "),
    },
  };
}
function asksChildCompanion(text) {
  const value = normalize(text);
  return /enfant|bebe|nourrisson|avec mon fils|avec ma fille/.test(value);
}

function joinFrench(items) {
  if (items.length <= 1) {
    return items[0] || "";
  }
  return `${items.slice(0, -1).join(", ")} et ${items.at(-1)}`;
}

function visageConcernsOf(text) {
  const value = normalize(text);
  const hits = [];
  if (/ovale/.test(value)) {
    hits.push("l’ovale");
  }
  if (/bajoue/.test(value)) {
    hits.push("les bajoues");
  }
  if (/jawline|jaw[- ]?line/.test(value)) {
    hits.push("la jawline");
  }
  if (/plis du sourire/.test(value) && hits.length < 3) {
    hits.push("les plis du sourire");
  }
  if (/\beclat\b/.test(value) && hits.length < 3) {
    hits.push("l’éclat");
  }
  return hits;
}

function visageNeedAck(text) {
  const value = normalize(text);
  const hits = visageConcernsOf(text);
  if (!hits.length) {
    if (/fermete|rafferm/.test(value)) {
      return "C’est noté, vous souhaitez raffermir la peau 😊";
    }
    if (/ride|terne|tache|acne|pore/.test(value)) {
      return "C’est noté 😊";
    }
    return "";
  }
  if (/fermete|rafferm/.test(value) && hits.some((item) => item !== "l’éclat")) {
    const firm = hits.filter((item) => item !== "l’éclat");
    const glow = hits.includes("l’éclat") ? ", et retrouver plus d’éclat" : "";
    return `C’est noté pour raffermir ${joinFrench(firm)}${glow} 😊`;
  }
  return `C’est noté pour ${joinFrench(hits)} 😊`;
}

function visageDiscoveryBit(pricing) {
  if (pricing?.discovery) {
    return ` ${spokenRecordedTariff("Le soin découverte", pricing.discovery)}`;
  }
  return "";
}

const MINCEUR_ZONE_LABELS = [
  [/culotte de cheval/, "la culotte de cheval"],
  [/poignees? d[' ]amour/, "les poignées d’amour"],
  [/\bventre\b/, "le ventre"],
  [/cuisses?/, "les cuisses"],
  [/hanches?/, "les hanches"],
  [/fesses?/, "les fesses"],
  [/\bbras\b/, "les bras"],
  [/\bdos\b/, "le dos"],
  [/jambes?/, "les jambes"],
];

function minceurNeedAck(text) {
  const value = normalize(text);
  const zones = [];
  for (const [pattern, label] of MINCEUR_ZONE_LABELS) {
    if (pattern.test(value) && !zones.includes(label)) {
      zones.push(label);
    }
    if (zones.length >= 3) {
      break;
    }
  }
  const kilos = value.match(/(\d+)\s*(kg|kilos?)\b/);
  const kilosBit = kilos ? `, environ ${kilos[1]} kilos` : "";
  if (!zones.length) {
    return "";
  }
  return `C’est noté pour ${joinFrench(zones)}${kilosBit} 😊`;
}

function minceurDiscoveryBit(pricing) {
  const spoken = spokenPricingBits(pricing);
  return spoken ? ` ${spoken}` : "";
}

function processReply(family, sources = []) {
  const found = findFacts(sources, /deroule|consiste|bilan|analyse|decouverte|protocole|etape/, 2);
  if (found.length) {
    return found.join(" ");
  }
  if (family === "minceur") {
    return "Le bilan commence par une analyse corporelle, puis une séance découverte. On vous explique ensuite le protocole adapté à vos objectifs et un devis personnalisé.";
  }
  if (family === "epilation") {
    return "Le bilan pilaire permet d’analyser la pilosité et la peau, puis de vous proposer un protocole et un devis pour la zone.";
  }
  if (family === "visage") {
    return "Le diagnostic visage permet de faire le point sur la peau, puis de vous proposer un protocole adapté.";
  }
  return knowledge.TEAM_QUESTION_REPLY;
}

function technologyReply(text, sources = [], { family, zone, pricing } = {}) {
  if (family === "minceur" && asksFatRemoval(text)) {
    return fatRemovalReply();
  }
  if (/lumiere pulsee|\bipl\b/.test(normalize(text))) {
    const pulsed = findFacts(sources, /lumiere pulsee|\bipl\b/, 1)[0];
    if (pulsed) {
      return pulsed;
    }
    const missing = knowledge.technologyReply({ text, family: family || "epilation", zone, sources });
    if (missing) {
      return missing;
    }
    const lasers =
      knowledge.technologyNames(sources, "epilation") ||
      (findFacts(sources, /epilation[^.]*\blaser\b|\blaser\b[^.]*epilation/, 1).length ? "le laser" : "");
    return lasers
      ? `La lumière pulsée n’est pas renseignée ici. L’épilation se fait avec ${lasers}. Qu’est-ce que vous aimeriez traiter en priorité ?`
      : "Je n’ai pas la confirmation des appareils d’épilation pour ce point. Quelles zones souhaitez-vous traiter ?";
  }
  const fromFiche = knowledge.technologyReply({ text, family, zone, sources });
  if (fromFiche) {
    return fromFiche;
  }
  if (family === "visage") {
    const ack = visageNeedAck(text);
    const body = processReply("visage", sources);
    const offer = /decouverte/.test(normalize(`${body} ${ack}`))
      ? ""
      : visageDiscoveryBit(pricing);
    if (ack) {
      return `${ack} ${body}${offer}`;
    }
    return `Oui, nous proposons des soins visage. ${body}${offer}`;
  }
  if (family === "minceur") {
    if (/appareils?|machines?|equipements?|materiel/.test(normalize(text))) {
      return "Je n’ai pas le détail des technologies pour ce point. L’experte pourra le confirmer. Qu’est-ce que vous aimeriez améliorer en priorité ?";
    }
    const ack = minceurNeedAck(text);
    const body = processReply("minceur", sources);
    const offer = /bilan|decouverte/.test(normalize(`${body} ${ack}`))
      ? ""
      : minceurDiscoveryBit(pricing);
    if (ack) {
      return `${ack} ${body}${offer}`;
    }
    return `Oui, nous proposons des soins minceur. ${body}${offer}`;
  }
  return knowledge.TEAM_QUESTION_REPLY;
}

function childCompanionReply(sources = []) {
  return findFacts(sources, /enfant|bebe/, 1)[0] || knowledge.TEAM_QUESTION_REPLY;
}

function serviceOfferedReply(offered, askedLabel) {
  const label = String(askedLabel || "cette prestation").trim();
  if (offered) {
    return `Oui, nous proposons ${label}.`;
  }
  return `Non, nous ne faisons pas ${label}.`;
}

function missingPracticalReply() {
  return knowledge.TEAM_QUESTION_REPLY;
}

function needQuestion(family, missing = "", zoneLabel = "") {
  if (family === "minceur") {
    if (missing === "objectif") {
      return zoneLabel
        ? `Pour ${zoneLabel}, quel est votre objectif : perdre du poids, des centimètres, affiner ou raffermir ?`
        : "Quel est votre objectif pour ce soin minceur ?";
    }
    if (missing === "zones") {
      return "Quelles zones aimeriez-vous travailler ?";
    }
    return "Quel est votre objectif, et quelles zones aimeriez-vous travailler ?";
  }
  if (family === "epilation") {
    return "Quelles zones souhaitez-vous traiter ?";
  }
  if (family === "visage") {
    if (missing === "ovale") {
      return "Que souhaitez-vous surtout pour l’ovale : le raffermir, le redessiner ?";
    }
    return "Qu’est-ce qui vous préoccupe au niveau de votre peau, et qu’attendez-vous du soin ?";
  }
  return "Vous cherchez plutôt un soin minceur, un soin visage ou une épilation ?";
}

const QUESTION_REPHRASED = {
  "Quel est votre objectif pour ce soin minceur ?":
    "Et pour ces zones, que recherchez-vous surtout : perdre du poids, affiner, raffermir ?",
  "Quelles zones aimeriez-vous travailler ?": "Sur quelles zones aimeriez-vous agir en priorité ?",
  "Quel est votre objectif, et quelles zones aimeriez-vous travailler ?":
    "Que recherchez-vous surtout, et sur quelles zones ?",
  "Quelles zones souhaitez-vous traiter ?": "Quelles autres zones aimeriez-vous traiter, le cas échéant ?",
  "Que souhaitez-vous surtout pour l’ovale : le raffermir, le redessiner ?":
    "Pour l’ovale, vous cherchez plutôt à raffermir ou à redessiner ?",
};

/** Si la question objectif (avec zones) se répète, reformuler sans coller au même texte. */
function rephraseObjectifQuestion(question) {
  const asked = String(question || "").trim();
  if (QUESTION_REPHRASED[asked]) {
    return QUESTION_REPHRASED[asked];
  }
  if (/quel est votre objectif\s*:/i.test(asked)) {
    return asked
      .replace(/quel est votre objectif\s*:/i, "que recherchez-vous surtout :")
      .replace(/^Pour /, "Et pour ");
  }
  return asked;
}

/** Évite d’envoyer deux fois de suite exactement la même question. */
function varyQuestion(question, previousSeyaText) {
  const asked = String(question || "").trim();
  if (normalize(asked) !== normalize(previousSeyaText)) {
    return asked;
  }
  return rephraseObjectifQuestion(asked);
}

function triedQuestion(family) {
  if (family === "epilation") {
    return "Avez-vous déjà testé une solution d’épilation définitive, comme le laser ou la lumière pulsée ?";
  }
  if (family === "visage") {
    return "Avez-vous déjà testé des soins pour votre peau ?";
  }
  return "Avez-vous déjà testé une solution pour cela (rééquilibrage, soins, appareils…) ?";
}

function lastSeyaQuestion(conversation) {
  return (
    [...(conversation?.messages || [])]
      .reverse()
      .find((item) => item.author === "seya" && String(item.text || "").includes("?"))?.text || ""
  );
}

function lastSeyaAskedNeed(conversation) {
  return /quel est votre objectif|que recherchez-vous|quelles? zones?|qu['’]est-ce qui vous pr[ée]occupe|aimeriez-vous am[eé]liorer au niveau de votre peau|souhaitez-vous surtout pour l['’ ]ovale|raffermir, le redessiner/i.test(
    lastSeyaQuestion(conversation),
  );
}

/** Question objectif seule (pas la question combinée objectif + zones). */
function lastSeyaAskedObjectif(conversation) {
  const question = lastSeyaQuestion(conversation);
  return (
    /quel est votre objectif|que recherchez-vous/i.test(question) &&
    !/quelles zones|sur quelles zones/i.test(question)
  );
}

function lastSeyaAskedTried(conversation) {
  return /d[ée]j[àa] (test[ée]|essay[ée])/i.test(lastSeyaQuestion(conversation));
}

const STEP_QUESTIONS = [
  /quel est votre objectif|quelles? zones?|qu['’]est-ce qui vous pr[ée]occupe|souhaitez-vous surtout pour l['’ ]ovale|raffermir, le redessiner/i,
  /d[ée]j[àa] (test|essay)/i,
  /combien de kilos/i,
  /bilan minceur|bilan (minceur )?offert|souhaitez-vous que je (fasse remonter|transmette)/i,
];

function looksLikeHandoffClose(text) {
  return /rappellera|transmets (votre |sa )?preference|transmets (votre demande )?a l['’ ]equipe|c['’ ]est bien note, je le transmets/i.test(
    normalize(text),
  );
}

function changesStep(draft, polished) {
  const asked = String(polished || "");
  const previous = String(draft || "");
  // Une conclusion « expert rappellera » ne doit jamais remplacer une question encore ouverte.
  if (previous.includes("?") && looksLikeHandoffClose(asked) && !asked.includes("?")) {
    return true;
  }
  if (!asked.includes("?")) {
    return false;
  }
  return STEP_QUESTIONS.some(
    (pattern) => pattern.test(asked) && !pattern.test(previous),
  );
}

function kilosQuestion() {
  return "Combien de kilos aimeriez-vous perdre ?";
}

function declinesWeightLoss(text) {
  const value = normalize(text);
  return /pas a perdre (du |de |des )?(poids|kilos?|kg)|sans perdre (du |de )?(poids|kilos?|kg)|pas (de |la )?perte de poids|sans perte de poids|pas envie de maigrir|ne (veux|souhaite|cherche|voudrais) pas (a |de )?maigrir|ne (cherche|souhaite|veux|voudrais) pas\b.{0,80}\b(perdre (du |de |des )?(poids|kilos?|kg)|maigrir|perte de poids)/.test(
    value,
  );
}

/** Objectif local sans perte de poids : on reformule ce qu’elle a dit, on ne demande pas les kilos. */
function shapeWithoutWeightReply(text) {
  const value = normalize(text);
  const slim = /plutot mince|je suis mince|assez mince/.test(value);
  let what = "cette zone";
  if (/sous le nombril/.test(value)) {
    what = "ce petit amas sous le nombril";
  } else if (/bas du ventre/.test(value)) {
    what = "le bas du ventre";
  } else if (/amas/.test(value) && /ventre/.test(value)) {
    what = "cet amas sur le ventre";
  } else if (/ventre/.test(value)) {
    what = "le ventre";
  }
  const flat = /plat/.test(value) ? ", pour un ventre plus plat" : "";
  const who = slim
    ? "Vous êtes plutôt mince, et ce qui vous gêne, c’est "
    : "Ce qui vous gêne, c’est ";
  return `Je comprends. ${who}${what}${flat}, pas une perte de poids. Vous avez déjà essayé quelque chose pour ça ?`;
}

function lastSeyaAskedKilos(conversation) {
  return /combien de kilos/i.test(lastSeyaQuestion(conversation));
}

function isAnswerLike(text) {
  const value = normalize(text)
    .replace(/[!.,;:?…)(-]+/g, " ")
    .replace(/\b(bonjour|bonsoir|salut|hello|coucou|oui|ok|okay|d'accord|daccord|merci|super|parfait|tres bien|bien sur)\b/g, " ")
    .trim();
  if (!value) {
    return false;
  }
  return !/\?|j'habite|je suis (a|de|sur|pres)|je viens de|domicili|loin|distance/.test(normalize(text));
}

const QUESTION_CUE =
  /\?|est[- ]ce que|faut[- ]il|dois[- ]je|je dois|doit[- ]on|peut[- ]on|on peut|je peux|puis[- ]je|il faut|comment/;

const MODALITY_TOPICS = [
  ["tenue", /pantalon|jupe|robe|\bshort\b|legging|jogging|tenue|vetement|habill|sous[- ]vetement|culotte|slip|string|soutien[- ]gorge|brassiere|maillot de bain|deshabill/],
  ["rasage", /\brase|raser|rasage|rasoir|tondeuse|poils? (long|pousse)|epiler avant|cire avant/],
  ["jeun", /a jeun|manger avant|repas avant|boire avant/],
  ["peau", /douche|creme|maquillage|deodorant|parfum|autobronz/],
  ["soleil", /bronz|soleil|\buv\b|exposition/],
  ["apres", /sport apres|apres la seance|apres le soin|apres une seance/],
  ["apporter", /apporter|prevoir|ramener/],
];

function modalityTopic(text) {
  const value = normalize(text);
  if (!QUESTION_CUE.test(value)) {
    return "";
  }
  const hit = MODALITY_TOPICS.find(([, pattern]) => pattern.test(value));
  return hit ? hit[0] : "";
}

function validatedModality(text, sources) {
  const topic = modalityTopic(text);
  if (!topic) {
    return "";
  }
  const pattern = MODALITY_TOPICS.find(([name]) => name === topic)[1];
  return findFacts(sources, pattern, 1)[0] || "";
}

function asksIfAi(text, isIdentityQuestion) {
  const value = normalize(text);
  if (isIdentityQuestion(text)) {
    return true;
  }
  return (
    /\?|est[- ]ce|c[' ]est|vous etes|tu es|etes[- ]vous|es[- ]tu/.test(value) &&
    /\brobot\b|\bbot\b|\bia\b|vraie personne|un humain|une humaine|personne reelle|reponse automatique|message automatique/.test(value)
  );
}

function courtesyWishText(text) {
  return normalize(text)
    .replace(/[!.,;:…]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** « Bonne soirée », « je vous remercie et vous souhaite une bonne soirée » : pas un horaire. */
function isCourtesyWish(text) {
  const value = courtesyWishText(text);
  if (!value || value.length > 140) {
    return false;
  }
  if (
    /\b(dispo|disponible|plutot|vers|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|demain|aujourd'hui|ce soir|matin|matinee|\d{1,2}\s*h)\b/.test(
      value,
    )
  ) {
    return false;
  }
  return /^(je vous (en )?remercie( beaucoup)?( et)?|merci( beaucoup)?( a vous)?( et)?)?( ?(?:je )?vous souhaite| ?passez)? ?(une |un )?(tres )?(bonne|bon|belle|bel) (soiree|journee|nuit|apres[- ]?midi|fin de journee)( a vous| egalement| aussi)?$/.test(
    value,
  );
}

function courtesyWishReply(text) {
  const value = courtesyWishText(text);
  if (/\bnuit\b/.test(value)) {
    return "Merci, je vous souhaite également une très bonne nuit.";
  }
  if (/apres[- ]?midi/.test(value)) {
    return "Merci, je vous souhaite également un très bel après-midi.";
  }
  if (/journee/.test(value)) {
    return "Merci, je vous souhaite également une très belle journée.";
  }
  return "Merci, je vous souhaite également une très belle soirée.";
}

function availabilityMention(text) {
  const value = normalize(text);
  if (isCourtesyWish(text)) {
    return false;
  }
  if (
    /^(merci( beaucoup)?[, ]*)?(et )?(passez une )?(tres )?(bonne|bon) apres[- ]?midi( a vous| a toute)?[.! ]*$/.test(
      value,
    )
  ) {
    return false;
  }
  return /\b(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|demain|apres[- ]demain|aujourd'hui|ce soir|matin|matinee|apres[- ]midi|soir|soiree|fin de journee|debut de semaine|fin de semaine|week[- ]?end|midi|dispo|disponible|disponibilites?)\b|\b\d{1,2}\s*h\b|\b\d{1,2}\s*h\s*\d{2}\b|\b\d{1,2}\/\d{1,2}\b/.test(
    value,
  );
}

function availabilityContext(text) {
  const value = normalize(text);
  if (/appel|rappel|joindre|joignable|telephon|\btel\b/.test(value)) {
    return "pour être rappelé(e)";
  }
  if (/venir|passer|rdv|rendez|seance|bilan|centre|sur place/.test(value)) {
    return "pour venir au centre";
  }
  return "contexte non précisé";
}

const AVAILABILITY_WORDS =
  /lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|matin|apres[- ]?midi|soir|semaine|disponible|dispo|\d{1,2}\s*h|travaille?|horaire/;

/** Dans un long message, la note équipe garde le passage sur les disponibilités, pas le début. */
function availabilityExcerpt(text) {
  const raw = String(text || "").trim();
  if (raw.length <= 200) {
    return raw;
  }
  const value = normalize(raw);
  const match = value.match(AVAILABILITY_WORDS);
  if (!match || match.index == null) {
    return raw.slice(0, 200);
  }
  const before = raw.slice(0, match.index);
  const cut = Math.max(before.lastIndexOf(","), before.lastIndexOf("."), before.lastIndexOf("\n"));
  const start = cut >= 0 && match.index - cut < 120 ? cut + 1 : Math.max(0, match.index - 40);
  return raw.slice(start, start + 200).trim();
}

function withPreference(conversation, text, at, context) {
  const notes = conversation?.teamNotes || {};
  const preferences = Array.isArray(notes.preferences) ? notes.preferences : [];
  const spoken = availabilityContext(text);
  const entry = {
    text: availabilityExcerpt(text),
    context: spoken === "contexte non précisé" && context ? context : spoken,
    at,
  };
  if (preferences.some((item) => item.text === entry.text)) {
    return conversation;
  }
  return {
    ...conversation,
    teamNotes: { ...notes, preferences: [...preferences, entry] },
  };
}

const RULE_BREAK =
  /disponibilit|quand seriez|quand etes|quel jour|quels jours|quelle heure|a quelle heure|dites-moi un (ou deux )?jours?|debut de semaine|fin de semaine|un creneau|des creneaux|ce creneau|je regarde (le planning|un creneau|les creneaux)|je (peux )?vous propose|lequel vous irait|quelle distance|habitez|loin de|pres de chez|annemasse|operatrice/;

const BRIEF_LEAK =
  /ne prescris|prescris pas|explique[rz]? que|rappelle[rz]? que|interdit de|objectif calorique|restriction alimentaire|\bconsignes?\b|(^|[.!?]\s)(tu |toi )|ne (lui|leur) (applique|donne|propose|change|conserve)|applique pas l['']offre|conserve son besoin|besoin minceur initial|\*\*[^*]+\*\*/;

const GLUED_FRENCH =
  /quelest|votreobjectif|pource |leparcours|comprendun|accompagnementau|alimentaireavec|unsuivi|surune|expliquieque|neprescris/i;

function leaksInternalBrief(text) {
  return BRIEF_LEAK.test(normalize(text));
}

function looksGarbledFrench(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value) {
    return false;
  }
  if (GLUED_FRENCH.test(value)) {
    return true;
  }
  const letters = (value.match(/[A-Za-zÀ-ÿ]/g) || []).length;
  const spaces = (value.match(/ /g) || []).length;
  return letters > 80 && spaces < letters / 14;
}

function breaksGaillardRules(text) {
  return RULE_BREAK.test(normalize(text)) || leaksInternalBrief(text) || looksGarbledFrench(text);
}

function safeGaillardText(text, family) {
  const replaced = String(text || "")
    .replace(/\bune op[ée]ratrice\b/gi, expertLabel(family))
    .replace(/\bUne op[ée]ratrice\b/g, () => {
      const label = expertLabel(family);
      return label.charAt(0).toUpperCase() + label.slice(1);
    });
  const sentences = replaced
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((item) => item.trim())
    .filter(Boolean);
  return sentences
    .filter((sentence) => !breaksGaillardRules(sentence))
    .join(" ")
    .trim();
}

function threadAlreadyHasNeed(conversation) {
  const qualification = conversation?.qualification || {};
  if (
    String(
      qualification.need ||
        qualification.detail ||
        qualification.objectif ||
        qualification.zone ||
        "",
    ).trim()
  ) {
    return true;
  }
  const blob = (conversation?.messages || [])
    .filter((item) => item.author === "lead")
    .map((item) => normalize(item.text))
    .join(" ");
  return /fermete|rafferm|ovale|bajoue|jawline|ride|minceur|ventre|graisse|cuisse|hanche|fesse|epil|laser|visage|peau|plis du sourire/.test(
    blob,
  );
}

function relanceText(round, firstName, care, custom, conversation, pricing = {}) {
  const about = care ? `votre demande pour ${care}` : "votre demande";
  const hello = firstName ? `Bonjour ${firstName}` : "Bonjour";
  if (
    acceptedCallbackInThread(conversation) ||
    conversation?.teamNotes?.handedOffAt ||
    conversation?.bookingState?.pendingQuestion === "callback"
  ) {
    return `${hello}, je reviens vers vous au sujet de ${about}. C’est bien noté : un expert ou une experte du centre vous rappellera 😊`;
  }
  const usableCustom =
    custom &&
    !/quel jour|quelle heure|disponib|op[ée]ratrice|creneau/.test(
      normalize(custom),
    );
  if (usableCustom) {
    return custom;
  }
  if (threadAlreadyHasNeed(conversation) && Number(round) === 1) {
    return `${hello}, je reviens vers vous au sujet de ${about}. Si vous le souhaitez, un expert ou une experte du centre peut vous rappeler pour en parler 😊`;
  }
  if (conversation?.qualification?.pathOffered && Number(round) === 1) {
    return `${hello}, je reviens vers vous au sujet de ${about}. ${pathQuestion(pricing)}`;
  }
  if (Number(round) >= 3) {
    const hello = firstName ? `Bonjour ${firstName} 😊` : "Bonjour 😊";
    return `${hello} Je reviens une dernière fois vers vous au sujet de ${about}. Si vous le souhaitez, un expert ou une experte du centre peut vous rappeler pour en parler.`;
  }
  if (Number(round) === 2) {
    const who = firstName ? `${firstName}, je` : "Je";
    return `${who} ne veux pas vous relancer inutilement. Si ${about} est toujours d’actualité, répondez simplement à ce message : un expert ou une experte du centre vous rappellera.`;
  }
  return `${hello}, je reviens vers vous au sujet de ${about}. Dites-moi en quelques mots ce que vous recherchez, un expert ou une experte du centre vous rappellera ensuite 😊`;
}

function promptRules(family) {
  return [
    `Mission de ${GAILLARD_NAME} : accueillir chaleureusement, comprendre le besoin, s’appuyer sur la fiche du soin, puis transmettre à l’équipe quand le prospect est prêt. Un expert ou une experte du centre rappelle ensuite.`,
    "Interdit de demander des disponibilités (ni pour venir au centre, ni pour un rappel), de proposer un créneau, de prendre ou confirmer un rendez-vous.",
    family === "minceur"
      ? "Parcours minceur : 1) accueil, 2) besoin (objectif + zones ; kilos si perte de poids sans montant), 3) question régimes / solutions déjà testées, 4) proposer le bilan avec les tarifs réellement enregistrés, 5) question ouverte. Interdit de recopier la fiche, les compléments, les appareils ou une consigne interne. Une seule question à la fois. Interdit de clôturer juste après les zones ou juste après « déjà testé »."
      : "Parcours : 1) comprendre le besoin (épilation : zones ; visage : préoccupations), 2) demander s’il a déjà testé une solution, 3) conclure. Une seule question à la fois.",
    `Conclusion, seulement quand le prospect confirme qu’il veut être rappelé / le bilan : « ${closingReply(family)} » Interdit d’annoncer cette conclusion tant que la qualification minceur n’est pas allée jusqu’à la proposition de bilan.`,
    "Si le prospect accepte le bilan ou le rappel, tu transmets tout de suite, même s’il demande aussi un tarif : tu réponds au tarif, puis tu annonces le rappel dans le même message. Interdit de redemander l’objectif, les zones ou ce qu’il a déjà testé.",
    "Si le prospect donne spontanément un jour ou une heure, tu dis seulement que tu transmets sa préférence à l’équipe. Tu ne promets aucun rappel à cette heure, tu ne confirmes aucun rendez-vous, tu ne transformes pas une disponibilité pour venir en disponibilité pour un appel.",
    "Tu dis « un expert ou une experte du centre », jamais « une opératrice ».",
    "Interdit de demander où habite le prospect ou à quelle distance il se trouve, et interdit de proposer un autre centre (Annemasse ou autre). Si on te demande où est le centre, tu donnes uniquement l’adresse fournie plus bas.",
    "Modalités pratiques (tenue, rasage, préparation…) : seulement ce qui est écrit dans la fiche du soin. Sinon, tu dis simplement que tu n’as pas cette précision. Interdit d’inventer, par exemple, qu’on peut garder son pantalon.",
    "Tarifs : seulement si le prospect les demande, avec les tarifs de la fiche. Jamais de remise précise sans offre active renseignée.",
    "Après la transmission à l’équipe, tu réponds encore aux questions documentées dans la fiche. Tu ne poses plus aucune question de planning.",
  ].join("\n");
}

module.exports = {
  GAILLARD_VISIT_MINUTES,
  acceptedCallbackInThread,
  acceptsContinue,
  alreadyPromisedCallback,
  afterHandoffReply,
  alreadyHasAppointment,
  appointmentMailReply,
  asksBookingNow,
  asksCarePackage,
  asksChildCompanion,
  asksCountry,
  asksDeviceCompare,
  asksDiscoveryFree,
  asksFatRemoval,
  asksIfAi,
  asksLanguageHelp,
  asksPermanence,
  asksProcess,
  asksSessionCount,
  asksTechnology,
  asksTrialWhen,
  asksWhiteHairLaser,
  availabilityContext,
  availabilityMention,
  bloatingNotedReply,
  correctsBodyZone,
  bookingCapabilityReply,
  carePackageReply,
  breaksGaillardRules,
  changesStep,
  childCompanionReply,
  closingReply,
  countryReply,
  courtesyWishReply,
  declinesWeightLoss,
  cryoPriceUnknownReply,
  declinedReply,
  declinesOffer,
  discoveryOfferedReply,
  describesBloating,
  deviceCompareReply,
  durationReply,
  expertLabel,
  expressesInterest,
  fatRemovalReply,
  healthNotedReply,
  hesitationClarifyReply,
  identityReply,
  isAnswerLike,
  isGaillardCenter,
  isCourtesyWish,
  isIndecisive,
  keepConversationReply,
  kilosQuestion,
  languageBarrierReply,
  lastSeyaAskedKilos,
  lastSeyaAskedNeed,
  lastSeyaAskedObjectif,
  lastSeyaAskedPath,
  lastSeyaAskedTried,
  lastSeyaOfferedCallback,
  leaksInternalBrief,
  looksGarbledFrench,
  looksLikeHandoffClose,
  mentionsOtherClinicVisit,
  minceurPathFacts,
  missedCallbackHandoff,
  minceurPathReply,
  missingPracticalReply,
  missingPriceReply,
  modalityReply,
  modalityTopic,
  needQuestion,
  openingForFamily,
  noteAfterHandoffReply,
  noteTriedMethodsReply,
  otherClinicCompareReply,
  pathQuestion,
  permanenceReply,
  preferenceNotedPrefix,
  preferenceReply,
  processReply,
  promoSentence,
  promptRules,
  refusesToContinue,
  relanceText,
  safeGaillardText,
  serviceOfferedReply,
  sessionCountReply,
  shapeWithoutWeightReply,
  supportTopicFacts,
  technologyReply,
  trialWhenReply,
  triedObjectifAckReply,
  triedQuestion,
  minceurNeedAck,
  visageNeedAck,
  validatedModality,
  varyQuestion,
  whiteHairLaserReply,
  withMailNote,
  zoneCorrectionReply,
  withPreference,
};
