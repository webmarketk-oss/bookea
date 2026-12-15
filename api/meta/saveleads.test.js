const test = require("node:test");
const assert = require("node:assert/strict");

const { mapIncomingLead, payloadFromBody, seyaWelcomeSkip } = require("./saveleads");
const { callConsentByLead, callConsentFromNotes } = require("../../lib/call-consent");

test("une landing avec un seul mot et une offre de décembre ne colle pas l’offre au nom", () => {
  const mapped = mapIncomingLead({
    first_name: "Camille",
    last_name: "",
    email: "camille@example.fr",
    phone: "0611111111",
    offre: "Offre de décembre -40",
    axe: "Laser",
    commentaire:
      "Offre de décembre jusqu'à -40 % sur nos forfaits laser + bilan et séance test offerts",
  });
  assert.equal(mapped.firstName, "Camille");
  assert.equal(mapped.lastName, "");
  assert.equal(mapped.treatment, "Épilation définitive");
  assert.equal(mapped.campaign, "Offre de décembre -40");
});

test("une landing avec prénom et nom garde les deux", () => {
  const mapped = mapIncomingLead({
    first_name: "Camille",
    last_name: "Martin",
    email: "camille.martin@example.fr",
    phone: "0611111111",
    offre: "Offre de décembre -40",
    axe: "Laser",
    commentaire: "Offre de décembre jusqu'à -40 % sur nos forfaits laser",
  });
  assert.equal(mapped.firstName, "Camille");
  assert.equal(mapped.lastName, "Martin");
});

test("la campagne prend le champ offre plutôt que Meta Lead Ads", () => {
  const mapped = mapIncomingLead({
    email: "marie@test.fr",
    prénom: "Marie",
    nom: "Dupont",
    téléphone: "06 12 34 56 78",
    offre: "Bilan minceur + séance découverte offerte",
    campaign: "Meta Lead Ads",
    campaign_name: "Meta Lead Ads",
  });

  assert.equal(mapped.campaign, "Bilan minceur + séance découverte offerte");
  assert.match(mapped.phone.replace(/\D/g, ""), /612345678/);
});

test("l’offre fonctionne aussi dans une liste name/value SaveMyLeads", () => {
  const mapped = mapIncomingLead({
    email: "lea@test.fr",
    options: [
      { name: "prénom", value: "Léa" },
      { name: "offre", value: "Cryolipolyse ventre" },
    ],
  });

  assert.equal(mapped.campaign, "Cryolipolyse ventre");
  assert.equal(mapped.firstName, "Léa");
});

test("l’offre fonctionne avec key/value", () => {
  const mapped = mapIncomingLead({
    email: "sam@test.fr",
    custom: [{ key: "offre", value: "Hydrafacial" }],
  });

  assert.equal(mapped.campaign, "Hydrafacial");
});

test("Systeme.io : un prénom de formulaire n’est pas écrasé par un member_first_name vide", () => {
  const mapped = mapIncomingLead({
    first_name: "Clara",
    last_name: "Martin",
    payload_member_first_name: "",
    payload_member_last_name: "",
    payload_member_email: "clara@test.fr",
    payload_contact_phone_number: "0611111111",
  });

  assert.equal(mapped.firstName, "Clara");
  assert.equal(mapped.lastName, "Martin");
});

test("Systeme.io : le nom complet du membre suffit", () => {
  const mapped = mapIncomingLead({
    payload_member_name: "Léa Bernard",
    payload_member_email: "lea@test.fr",
    payload_contact_phone_number: "0622222222",
  });

  assert.equal(mapped.firstName, "Léa");
  assert.equal(mapped.lastName, "Bernard");
});

test("Systeme.io : même si email = mail affilié, on garde le mail du membre", () => {
  const mapped = mapIncomingLead({
    email: "webmarket.k@gmail.com",
    payload_affiliate_user_email: "webmarket.k@gmail.com",
    payload_member_email: "cliente.test@outlook.com",
    payload_member_first_name: "Clara",
    payload_contact_phone_number: "0611111111",
  });

  assert.equal(mapped.email, "cliente.test@outlook.com");
});

test("le mail contact gagne sur le mail du membre / du compte", () => {
  const mapped = mapIncomingLead({
    email: "webmarket.k@gmail.com",
    payload_member_email: "webmarket.k@gmail.com",
    payload_contact_email: "nathalie.ramos@outlook.fr",
    payload_member_first_name: "Nathalie",
    payload_member_last_name: "Ramos",
    payload_contact_phone_number: "33679836461",
    offre: "Soin minceur",
  });
  assert.equal(mapped.email, "nathalie.ramos@outlook.fr");
});

test("le mail du centre n’est pas collé sur le prospect Facebook", () => {
  const { rejectOwnerEmail, ownerEmailsFromCenter } = require("./saveleads");
  const blocked = ownerEmailsFromCenter({
    email: "webmarket.k@gmail.com",
    settings: { center: { email: "webmarket.k@gmail.com" } },
  });
  assert.equal(rejectOwnerEmail("webmarket.k@gmail.com", blocked), "");
  assert.equal(rejectOwnerEmail("nathalie@cliente.fr", blocked), "nathalie@cliente.fr");
});

test("Make : email mappé sur payload_member_email du compte → ignoré s’il est affilié", () => {
  const mapped = mapIncomingLead({
    email: "webmarket.k@gmail.com",
    payload_affiliate_user_email: "webmarket.k@gmail.com",
    payload_member_email: "webmarket.k@gmail.com",
    prénom: "Nathalie",
    nom: "Ramos",
    téléphone: "33679836461",
    offre: "Soin minceur",
  });
  assert.equal(mapped.email, "");
  assert.equal(mapped.firstName, "Nathalie");
});

test("Systeme.io : un mail affilié tout seul n’est pas collé sur le lead", () => {
  const mapped = mapIncomingLead({
    email: "webmarket.k@gmail.com",
    payload_affiliate_user_email: "webmarket.k@gmail.com",
    payload_contact_phone_number: "0611111111",
  });

  assert.equal(mapped.email, "");
});

test("Systeme.io : le mail du membre, pas celui de l’affilié", () => {
  const mapped = mapIncomingLead({
    payload_affiliate_user_email: "sami@bookea.fr",
    payload_affiliate_user_name: "Sami",
    payload_member_email: "marie@cliente.fr",
    payload_member_first_name: "Marie",
    payload_member_last_name: "Dupont",
    payload_contact_phone_number: "06 12 34 56 78",
    payload_offer_title: "Laser jumelles",
  });

  assert.equal(mapped.email, "marie@cliente.fr");
  assert.equal(mapped.firstName, "Marie");
  assert.equal(mapped.lastName, "Dupont");
  assert.match(mapped.phone.replace(/\D/g, ""), /612345678/);
  assert.equal(mapped.campaign, "Laser jumelles");
});

test("payload_offer_title est lu comme campagne", () => {
  const mapped = mapIncomingLead({
    email: "a@b.fr",
    payload_offer_title: "Laser jumelles",
    form_name: "Meta Lead Ads",
  });

  assert.equal(mapped.campaign, "Laser jumelles");
});

test("Make : NOM/TEL collés dans l’offre sont recollés en vrai contact", () => {
  const mapped = mapIncomingLead(
    {},
    {
      center: "depil-tech-vichy",
      full_name: "NOM",
      phone: "TEL",
      email: "MAIL",
      offre:
        "OFFRERéseau Beauté Exclusive0613277582reseaubeauteexclusive@gmail.comBilan laser offert",
    },
  );
  assert.equal(mapped.firstName, "Réseau");
  assert.match(mapped.lastName, /Beaut/);
  assert.equal(mapped.email, "reseaubeauteexclusive@gmail.com");
  assert.match(mapped.phone.replace(/\D/g, ""), /613277582/);
  assert.match(mapped.campaign, /Bilan laser/);
});

test("Make : 4 lignes collées (nom, tel, email, offre) suffisent", () => {
  const { payloadFromBody, mapIncomingLead } = require("./saveleads");
  const payload = payloadFromBody(
    "Marie Dupont\n06 12 34 56 78\nmarie@cliente.fr\nÉpilation laser",
  );
  const mapped = mapIncomingLead(payload, {});
  assert.equal(mapped.firstName, "Marie");
  assert.equal(mapped.lastName, "Dupont");
  assert.equal(mapped.email, "marie@cliente.fr");
  assert.match(mapped.phone.replace(/\D/g, ""), /612345678/);
  assert.equal(mapped.campaign, "Épilation laser");
});

test("Make : un bundle webhook Facebook suffit, même avec NOM/TEL dans l’URL", () => {
  const { payloadFromBody, mapIncomingLead } = require("./saveleads");
  const payload = payloadFromBody({
    bundle: {
      full_name: "Réseau Beauté Exclusive",
      phone: "0613277582",
      email: "reseaubeauteexclusive@gmail.com",
      offer: "Bilan laser offert + test offert",
    },
  });
  const mapped = mapIncomingLead(payload, {
    center: "depil-tech-vichy",
    full_name: "NOM",
    phone: "TEL",
    email: "MAIL",
    offre: "OFFRE",
  });
  assert.equal(mapped.firstName, "Réseau");
  assert.match(mapped.lastName, /Beaut/);
  assert.equal(mapped.email, "reseaubeauteexclusive@gmail.com");
  assert.match(mapped.phone.replace(/\D/g, ""), /613277582/);
  assert.match(mapped.campaign, /Bilan laser/);
});

test("Make : le nom de page SFK n’écrase pas le contact Facebook", () => {
  const mapped = mapIncomingLead({
    page: { name: "SFK Agency fz llc" },
    full_name: "Réseau Beauté Exclusive",
    phone: "0613277582",
    email: "reseaubeauteexclusive@gmail.com",
    offer: "Bilan laser offert + test offert",
  });
  assert.equal(mapped.firstName, "Réseau");
  assert.match(mapped.lastName, /Beaut/);
});

test("Make : le full_name Facebook est enregistré tel quel", () => {
  const mapped = mapIncomingLead({
    full_name: "SFK Agency fz llc",
    phone: "0613277583",
    email: "reseaubeauteexclusive@gmail.com",
    offer: "Bilan laser offert + test offert",
  });
  assert.equal(mapped.firstName, "SFK");
  assert.match(mapped.lastName, /Agency/);
  assert.equal(mapped.email, "reseaubeauteexclusive@gmail.com");
  assert.match(mapped.phone.replace(/\D/g, ""), /613277583/);
  assert.match(mapped.campaign, /Bilan laser/);
});

test("Make / Systeme.io / SaveMyLeads : la source n’est pas Facebook", () => {
  const { resolveIncomingSource } = require("./saveleads");
  assert.equal(resolveIncomingSource({}, { source: "make" }, "Facebook"), "Make");
  assert.equal(
    resolveIncomingSource({ source: "systeme.io" }, {}, "Facebook"),
    "Systeme.io",
  );
  assert.equal(
    resolveIncomingSource({}, { source: "savemyleads" }, "Facebook"),
    "SaveMyLeads",
  );
  assert.equal(
    resolveIncomingSource({}, { source: "bookea" }, "Facebook"),
    "Bookea",
  );
  assert.equal(
    resolveIncomingSource({}, { source: "landing" }, "Facebook"),
    "Landing",
  );
  assert.equal(
    resolveIncomingSource({}, { source: "vercel" }, "Facebook"),
    "Landing",
  );
  assert.equal(
    resolveIncomingSource({}, {}, "Facebook", {
      headers: { "user-agent": "SaveMyLeads" },
    }),
    "SaveMyLeads",
  );
  assert.equal(
    resolveIncomingSource({}, { source: "systeme.io" }, "Facebook", {
      headers: { "user-agent": "SaveMyLeads" },
    }),
    "Systeme.io",
  );
  assert.equal(resolveIncomingSource({}, {}, "Facebook"), "Facebook");
});

test("SaveMyLeads : le mail du compte n’est pas collé sur le prospect", () => {
  const mapped = mapIncomingLead({
    user: { email: "webmarket.k@gmail.com", name: "Bookea" },
    account: { email: "webmarket.k@gmail.com" },
    full_name: "NATHALIE RAMOS",
    phone: "33679836461",
    form_name: "Soin minceur",
  });
  assert.equal(mapped.email, "");
  assert.equal(mapped.firstName, "NATHALIE");
  assert.equal(mapped.lastName, "RAMOS");
});

test("SaveMyLeads : user_email est le mail Facebook du prospect", () => {
  const mapped = mapIncomingLead({
    user_email: "nathalie.ramos@outlook.fr",
    full_name: "NATHALIE RAMOS",
    phone: "33679836461",
    form_name: "Soin minceur",
  });
  assert.equal(mapped.email, "nathalie.ramos@outlook.fr");
  assert.equal(mapped.firstName, "NATHALIE");
});

test("SaveMyLeads : email + user_email identiques = mail du prospect", () => {
  const mapped = mapIncomingLead({
    email: "nathalie.ramos@outlook.fr",
    user_email: "nathalie.ramos@outlook.fr",
    phone: "33679836461",
    full_name: "NATHALIE RAMOS",
  });
  assert.equal(mapped.email, "nathalie.ramos@outlook.fr");
});

test("SaveMyLeads : le mail Facebook gagne sur payload_member_email du compte", () => {
  const mapped = mapIncomingLead({
    email: "nathalie.ramos@outlook.fr",
    payload_member_email: "webmarket.k@gmail.com",
    payload_affiliate_user_email: "webmarket.k@gmail.com",
    phone: "33679836461",
    full_name: "NATHALIE RAMOS",
  });
  assert.equal(mapped.email, "nathalie.ramos@outlook.fr");
});

test("SaveMyLeads : Options Name/Value sans email Facebook", () => {
  const mapped = mapIncomingLead({
    options: [
      { name: "prénom", value: "Mohammed" },
      { name: "nom", value: "DERGHAL" },
      { name: "téléphone", value: "33611111111" },
      { name: "offre", value: "Soin minceur" },
    ],
  });
  assert.equal(mapped.email, "");
  assert.equal(mapped.firstName, "Mohammed");
  assert.equal(mapped.lastName, "DERGHAL");
});

test("SaveMyLeads : fullname + number + commentaire (zone et CP)", () => {
  const mapped = mapIncomingLead({
    email: "virg.socopi@gmail.com",
    fullname: "Virginie Berthoumieu",
    number: "+33663465714",
    commentaire:
      "Zone : ventre et poignées d'amour. Code postal : 64320",
  });
  assert.equal(mapped.firstName, "Virginie");
  assert.equal(mapped.lastName, "Berthoumieu");
  assert.match(mapped.phone.replace(/\D/g, ""), /33663465714|663465714/);
  assert.match(mapped.comment, /ventre/i);
  assert.match(mapped.comment, /64320/);
});

test("SaveMyLeads colle prénom+nom et zone+CP sans espace", () => {
  const mapped = mapIncomingLead({
    email: "virg.socopi@gmail.com",
    fullname: "VirginieBerthoumieu",
    number: "+33663465714",
    commentaire: "ventre_et_poignées_d'amour64320",
  });
  assert.equal(mapped.firstName, "Virginie");
  assert.equal(mapped.lastName, "Berthoumieu");
  assert.equal(mapped.postalCode, "64320");
  assert.match(mapped.comment, /ventre et poignées/i);
  assert.match(mapped.comment, /64320/);
});

test("SaveMyLeads JSON : le nom n’est pas le blob {\"email\"", () => {
  const { payloadFromBody, mapIncomingLead } = require("./saveleads");
  const payload = payloadFromBody({
    email: "virg.socopi@gmail.com",
    fullname: "Virginie Berthoumieu",
    number: "+33663465714",
    commentaire: "ventre_et_poignees_d_amour",
  });
  const mapped = mapIncomingLead(payload);
  assert.equal(mapped.firstName, "Virginie");
  assert.equal(mapped.lastName, "Berthoumieu");
  assert.doesNotMatch(mapped.firstName, /email|\{/);
  assert.match(mapped.phone.replace(/\D/g, ""), /33663465714|663465714/);
});

test("SaveMyLeads : code postal et zone remplissent le commentaire", () => {
  const mapped = mapIncomingLead({
    options: [
      { name: "email", value: "lea@test.fr" },
      { name: "first_name", value: "Léa" },
      { name: "phone", value: "0611111111" },
      { name: "zone", value: "ventre_et_poignees_d_amour" },
      { name: "code_postal", value: "64320" },
    ],
  });
  assert.match(mapped.comment, /ventre/i);
  assert.match(mapped.comment, /64320/);
  assert.equal(mapped.postalCode, "64320");
});

test("SaveMyLeads : le commentaire reste à droite, le champ consentement va sur l'icône", () => {
  const commentOnly = mapIncomingLead({
    first_name: "Léa",
    phone: "0611111111",
    email: "lea@test.fr",
    commentaire: "Rappeler après 18h",
    consentement: "Oui",
  });
  assert.equal(commentOnly.callConsent, "oui");
  assert.match(commentOnly.comment, /Rappeler après 18h/);
  assert.doesNotMatch(commentOnly.comment, /Consentement|Oui/);

  const non = mapIncomingLead({
    first_name: "Léa",
    phone: "0611111111",
    consentement: "Non",
  });
  assert.equal(non.callConsent, "non");
  assert.equal(non.comment, "");
  assert.equal(seyaWelcomeSkip(non, false), "call_refused");
  assert.equal(seyaWelcomeSkip(commentOnly, false), "");
  assert.equal(seyaWelcomeSkip({ phone: "0611111111", callConsent: "" }, false), "");
});

test("Systeme.io : le champ consentement Oui ou Non remonte sur l'icône", () => {
  const mapped = mapIncomingLead({
    contact: {
      email: "lea.martin@example.fr",
      fields: [
        { slug: "first_name", value: "Léa" },
        { slug: "phone_number", value: "0611111111" },
        { slug: "commentaire", value: "Rappeler demain" },
        { slug: "consentement", value: "Non" },
      ],
    },
  });
  assert.equal(mapped.callConsent, "non");
  assert.match(mapped.comment, /Rappeler demain/);
  assert.doesNotMatch(mapped.comment, /Consentement|Non/);
});

test("l'icône lit le oui ou le non déjà enregistré sur la fiche", () => {
  assert.equal(
    callConsentFromNotes(["Zone : ventre\nConsentement téléphone : oui"]),
    "oui",
  );
  assert.equal(
    callConsentFromNotes([
      { event_type: "call_consent", to_value: "non", note: "autre" },
      "Consentement téléphone : oui",
    ]),
    "non",
  );
  assert.equal(callConsentFromNotes(["Rappeler après 18h"]), "");
  const byLead = callConsentByLead([
    { lead_id: "a", event_type: "comment", note: "Zone : ventre\nConsentement téléphone : oui" },
    { lead_id: "b", event_type: "call_consent", to_value: "non", note: "autre" },
    { lead_id: "c", event_type: "comment", note: "Rappeler demain" },
  ]);
  assert.equal(byLead.get("a"), "oui");
  assert.equal(byLead.get("b"), "non");
  assert.equal(byLead.get("c"), undefined);
});

test("Systeme.io et formulaire : le oui ou non remonte quel que soit le nom du champ", () => {
  const question = mapIncomingLead({
    contact: {
      email: "lea.martin@example.fr",
      sourceURL: "https://jfg-la-ferte-bernard.systeme.io/optin",
      fields: [
        { slug: "first_name", value: "Léa" },
        { slug: "phone_number", value: "0611111111" },
        { slug: "souhaitez_vous_etre_rappele", value: "Oui, je souhaite être rappelé" },
      ],
    },
  });
  assert.equal(question.callConsent, "oui");
  assert.doesNotMatch(question.comment, /Consentement|Oui/);

  const checkbox = mapIncomingLead({
    first_name: "Léa",
    phone: "0611111111",
    email: "lea@test.fr",
    adresse: true,
  });
  assert.equal(checkbox.callConsent, "oui");

  const form = mapIncomingLead({
    full_name: "Léa Martin",
    phone_number: "0611111111",
    email: "lea@test.fr",
    form_name: "Offre découverte",
    acceptez_vous_d_etre_recontacte: "Non",
  });
  assert.equal(form.callConsent, "non");
  assert.doesNotMatch(form.comment, /Non/);

  const otherField = mapIncomingLead({
    first_name: "Léa",
    phone: "0611111111",
    question_1: "Non",
  });
  assert.equal(otherField.callConsent, "non");

  const commentStays = mapIncomingLead({
    first_name: "Léa",
    phone: "0611111111",
    commentaire: "Non",
  });
  assert.equal(commentStays.callConsent, "");
  assert.match(commentStays.comment, /Non/);
});

test("Systeme.io Bruz : le champ Adresse OUI/NON remonte en consentement, pas en adresse", () => {
  const oui = mapIncomingLead({
    contact: {
      email: "lea.martin@example.fr",
      sourceURL: "https://jfg-bruz.systeme.io/optin",
      fields: [
        { slug: "first_name", value: "Léa" },
        { slug: "surname", value: "Martin" },
        { slug: "phone_number", value: "0611111111" },
        { slug: "adresse", value: "OUI" },
      ],
    },
  });
  assert.equal(oui.callConsent, "oui");
  assert.doesNotMatch(oui.comment, /Consentement|Oui/);
  assert.doesNotMatch(oui.comment, /Zone :/i);
  assert.equal(oui.postalCode || "", "");

  const nested = mapIncomingLead({
    contact: {
      email: "lea.martin@example.fr",
      fields: [
        { slug: "first_name", value: "Léa" },
        { slug: "phone_number", value: "0611111111" },
        { slug: "adresse", value: { address: "NON", city: "", zip: "" } },
      ],
    },
  });
  assert.equal(nested.callConsent, "non");
  assert.doesNotMatch(nested.comment, /Consentement|Non/);

  const placeholder = mapIncomingLead({
    first_name: "Léa",
    phone: "0611111111",
    adresse: "OUI/NON",
  });
  assert.equal(placeholder.callConsent, "");
  assert.doesNotMatch(placeholder.comment, /Consentement|OUI/);

  const realAddress = mapIncomingLead({
    first_name: "Léa",
    phone: "0611111111",
    adresse: "12 rue de Rennes, 35170 Bruz",
  });
  assert.doesNotMatch(realAddress.comment, /Consentement/i);

  const zipNoise = mapIncomingLead({
    first_name: "Léa",
    phone: "0611111111",
    email: "lea@test.fr",
    adresse: { address: "OUI", zip: "OUI/NON", country: "France" },
  });
  assert.equal(zipNoise.postalCode || "", "");
  assert.equal(zipNoise.callConsent, "oui");
  assert.doesNotMatch(zipNoise.comment, /Consentement|Oui/);
  assert.doesNotMatch(zipNoise.comment, /Code postal/i);

  const broken = mapIncomingLead(
    payloadFromBody(
      '{"first_name":"Léa","phone":"0611111111","email":"lea@test.fr","adresse": OUI/NON}',
    ),
  );
  assert.equal(broken.firstName, "Léa");
  assert.match(broken.phone.replace(/\D/g, ""), /611111111/);
  assert.equal(broken.callConsent, "");
  assert.doesNotMatch(broken.comment, /Consentement/);
});
