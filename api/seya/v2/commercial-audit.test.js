const assert = require("node:assert/strict");
const test = require("node:test");
const { createToolbelt } = require("./tools");
const { planCrmChange } = require("./crm-plan");
const { completePriceReply, selectPriceLines } = require("./price-talk");
const { technologyStatus } = require("../center-knowledge");
const { resolveSearchWindow } = require("../slot-window");
const { policyFromCenter } = require("./policy");

const NOW = new Date("2026-12-29T09:19:57.000Z");
const HOURS = [
  { weekday: 1, startTime: "08:00", endTime: "19:00", closed: true },
  { weekday: 2, startTime: "10:00", endTime: "19:00", closed: false },
  { weekday: 3, startTime: "10:00", endTime: "19:00", closed: false },
  { weekday: 4, startTime: "10:00", endTime: "19:00", closed: false },
  { weekday: 5, startTime: "10:00", endTime: "19:00", closed: false },
  { weekday: 6, startTime: "10:00", endTime: "13:00", closed: false },
  { weekday: 0, startTime: "08:00", endTime: "19:00", closed: true },
];

function vichyPolicy() {
  return {
    canBook: true,
    hours: HOURS,
    bookingHorizonDays: 93,
    services: [{ name: "Bilan", duration: 60, price: 0, cabins: "Toutes", practitioners: "Toutes" }],
    briefs: [{ name: "Épilation définitive", brief: "bilan laser", pricing: {} }],
    offerMaps: [{ match: "laser99", label: "offre laser" }],
    centerName: "Centre réservation",
  };
}

function search(text, args = {}, appointments = []) {
  return createToolbelt({
    policy: vichyPolicy(),
    memory: {},
    agenda: {
      appointments,
      rooms: [{ id: "cab1", name: "Cabine 1" }],
    },
    now: NOW,
    text,
    history: [],
  }).execute("search_slots", { offer: "Bilan", ...args });
}

test("à partir du 11/01 cherche après le lundi fermé, sans revenir avant", () => {
  const found = search("A partir du 11 /01", { date: "11 /01" });
  assert.ok(found.slots.length > 0);
  assert.ok(found.slots.every((slot) => slot.date >= "2027-01-11"));
  assert.equal(found.slots.some((slot) => slot.date < "2027-01-11"), false);
  assert.equal(found.searchedFrom >= "2027-01-11", true);
});

test("janvier et février sont réellement couverts, y compris après 60 jours", () => {
  const january = search("Pour janvier si c'est possible");
  assert.ok(january.slots.length > 0);
  assert.ok(january.slots.every((slot) => slot.date >= "2027-01-01" && slot.date <= "2027-01-31"));
  assert.equal(january.searchedUntil, "2027-01-31");

  const february = search("Oui pour février", { date: "2027-02-01" });
  assert.ok(february.slots.length > 0);
  assert.ok(february.slots.every((slot) => slot.date >= "2027-02-01" && slot.date <= "2027-02-28"));

  const late = search("le 26 février", { date: "2027-02-26" });
  assert.ok(late.slots.length > 0);
  assert.equal(late.slots[0].date, "2027-02-26");
});

test("une cabine occupée ne masque pas une autre cabine libre", () => {
  const found = createToolbelt({
    policy: {
      ...vichyPolicy(),
      hours: [{ weekday: 2, startTime: "10:00", endTime: "12:00", closed: false }],
    },
    memory: {},
    agenda: {
      rooms: [{ id: "cab-a" }, { id: "cab-b" }],
      appointments: [{ date: "2027-01-12", start: "10:00", duration: 60, status: "confirmed", cabinId: "cab-a" }],
    },
    now: NOW,
    text: "mardi",
  }).execute("search_slots", { offer: "Bilan", date: "2027-01-12" });
  assert.ok(found.slots.some((slot) => slot.time === "10:00"));
});

test("le laser générique est reconnu quand l'offre le confirme", () => {
  const sources = ["Épilation définitive", "laser99 offre laser", "épilation laser"];
  const asked = technologyStatus("Vous faites du laser ou de la lumière pulsée ?", sources, "epilation");
  assert.equal(asked.status, "recorded");
  assert.equal(asked.recorded.some((item) => item.key === "laser"), true);
  const machine = technologyStatus("Vous avez une Soprano ?", sources, "epilation");
  assert.equal(machine.asked.length, 0);
});

test("le complément de tarif reste naturel et ne mélange pas une autre combinaison", () => {
  const policy = policyFromCenter({
    name: "Centre laser",
    settings: {
      seya: {
        treatmentBriefs: [{
          name: "Épilation définitive",
          brief: "Offre aisselles, maillot et demi-jambes.",
          pricing: {
            bilan: "offert",
            session: "Offre du moment : 99 € Aisselles + maillot + demi-jambes.",
            package: "à partir de 250 euros",
            sessionPolicy: "after_bilan",
          },
        }],
      },
    },
  });
  const plan = selectPriceLines({
    policy,
    offer: "Épilation définitive",
    text: "Combien pour aisselles, maillot intégral et jambes entières ?",
  });
  const reply = completePriceReply("Je n'ai pas le tarif exact de cette combinaison.", plan);
  assert.doesNotMatch(reply, /tarif enregistré/i);
  assert.equal(plan.lines.some((line) => /250/.test(line)), false);
  assert.equal(plan.lines.some((line) => /99/.test(line)), false);
});

test("une recherche sans date couvre l'horizon du centre", () => {
  const found = search("Quel jour vous conviendrait ?");
  assert.equal(found.searchedUntil >= "2027-03-31", true);
});

test("les horaires d'une praticienne bornent les créneaux", () => {
  const found = createToolbelt({
    policy: {
      ...vichyPolicy(),
      hours: HOURS,
      planning: {
        practitioners: [{ id: "p1", name: "Léa" }],
        schedules: [{ practitionerId: "p1", workingDays: [2], startTime: "14:00", endTime: "18:00", absences: [] }],
      },
    },
    memory: {},
    agenda: { appointments: [], rooms: [{ id: "cab1" }] },
    now: NOW,
    text: "mardi 12 janvier",
  }).execute("search_slots", { offer: "Bilan", date: "2027-01-12" });
  assert.ok(found.slots.length > 0);
  assert.equal(found.slots.every((slot) => slot.time >= "14:00"), true);
});

test("les transitions CRM suivent la demande réelle", () => {
  assert.equal(planCrmChange({ text: "J'aurais aimé savoir les tarifs", now: NOW, lead: { status: "Message WhatsApp envoyé" } }).status, "Demande de renseignement");
  assert.equal(planCrmChange({ text: "Je souhaiterais d'abord un devis svp", now: NOW, lead: { status: "Nouveau" } }).status, "Demande de renseignement");
  assert.notEqual(planCrmChange({ text: "Je souhaiterais d'abord un devis svp", now: NOW }).status, "Devis");
  assert.equal(planCrmChange({
    text: "Aujourd'hui à tout moment",
    now: NOW,
    lead: { status: "Demande de renseignement" },
    history: [{ author: "seya", text: "Souhaitez-vous qu'une experte vous rappelle ?" }],
  }).status, "À relancer");
  assert.equal(planCrmChange({
    text: "Aujourd'hui à tout moment",
    now: NOW,
    lead: { status: "Message WhatsApp envoyé" },
    history: [{ author: "seya", text: "À quels moments êtes-vous généralement disponible pour un appel ?" }],
  }).status, "À relancer");
  assert.equal(planCrmChange({
    text: "Ok je serais là",
    now: NOW,
    lead: { status: "RDV pris", appointmentDate: "2026-12-29", appointmentTime: "11:00" },
    confirmationGranted: true,
  }).status, "RDV confirmé");
  assert.equal(planCrmChange({
    text: "Ok je serais là",
    now: NOW,
    lead: { status: "RDV pris", appointmentDate: "2026-12-29", appointmentTime: "11:00" },
    confirmationGranted: false,
  }).status, "RDV pris");
  assert.equal(planCrmChange({
    text: "J'aurais aimé savoir les tarifs",
    now: NOW,
    messageAt: "2026-12-29T09:00:00.000Z",
    lead: { status: "À relancer", updatedAt: "2026-12-29T10:00:00.000Z" },
  }).reason, "manual");
  assert.equal(planCrmChange({
    text: "les tarifs ?",
    now: NOW,
    lead: { status: "Devis" },
  }).status, "Devis");
  assert.equal(planCrmChange({ text: "Laissez-moi réfléchir.", now: NOW }).status, "En réflexion");
  assert.equal(planCrmChange({ text: "Je reviendrai vers vous.", now: NOW }).status, "Reviendra vers nous");
  assert.equal(planCrmChange({ text: "Je ne suis pas intéressée.", now: NOW }).status, "Pas intéressé");
});

test("un non de découverte n'arrête pas la conversation", () => {
  const { guardReply } = require("./guard");
  const verdict = guardReply({
    reply: "Vous n'avez encore jamais fait de laser sur cette zone. Qu'aimeriez-vous savoir ?",
    policy: { mission: "qualify_callback", canBook: false },
    facts: [],
    slots: [],
    action: "stop",
    stopped: false,
    prospectText: "Non jamais",
    history: [{ author: "seya", text: "Avez-vous déjà essayé l'épilation laser ?" }],
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.errors.includes("arrêt non demandé"), true);
});

test("la fenêtre de recherche reporte 11/01 à l'année suivante", () => {
  const window = resolveSearchWindow({ text: "A partir du 11 /01", now: NOW, horizonDays: 93 });
  assert.equal(window.fromDate, "2027-01-11");
  assert.equal(window.onlyDate, "");
});

test("les tarifs restent ceux de l'axe demandé, sans mélange", () => {
  const policy = policyFromCenter({
    name: "Centre axes",
    settings: {
      seya: {
        treatmentBriefs: [
          { name: "Épilation définitive", brief: "Offre aisselles maillot demi-jambes", pricing: { bilan: "offert", discovery: "offerte", session: "Offre du moment : 99 € Aisselles + maillot + demi-jambes.", package: "à partir de 250 euros", sessionPolicy: "after_bilan" } },
          { name: "visageHF130/180", brief: "HydraFacial", pricing: { bilan: "offert", discovery: "soin à 130€ au lieu de 180 €", package: "soin à 130€ au lieu de 180 €", session: "soin à 130€ au lieu de 180 €", sessionPolicy: "after_bilan" } },
          { name: "Soin visage", brief: "Diagnostic", pricing: { bilan: "offert", discovery: "49€", package: "depend du diagnostic", session: "depend du diagnostic", sessionPolicy: "after_bilan" } },
          { name: "Cryo", brief: "Cryo", pricing: { bilan: "offert", discovery: "Première séance complète de cryo à 99 €.", package: "Dépend du protocole après le bilan", session: "Dépend du protocole après le bilan", sessionPolicy: "after_bilan" } },
        ],
      },
    },
  });
  const visage = selectPriceLines({ policy, offer: "Soin visage", text: "C'est combien le soin visage ?" });
  assert.equal(visage.lines.some((line) => /130|180/.test(line)), false);
  assert.equal(visage.lines.some((line) => /49/.test(line)), true);
  const cryo = selectPriceLines({ policy, offer: "Cryo", text: "C'est combien la cryo ?" });
  assert.equal(cryo.lines.some((line) => /99/.test(line)), true);
  assert.equal(cryo.lines.some((line) => /49|130/.test(line)), false);
  const combo = selectPriceLines({ policy, offer: "Épilation définitive", text: "Combien pour aisselles, maillot intégral et jambes entières ?" });
  assert.equal(combo.lines.some((line) => /99|250/.test(line)), false);
  assert.equal(combo.missing.includes("Épilation définitive"), true);
});

test("une technologie non renseignée n'est pas présentée comme indisponible", () => {
  const unknown = technologyStatus("Vous faites du HIFU ?", ["Soin visage"], "visage");
  assert.equal(unknown.status, "unknown");
  const denied = technologyStatus("Vous faites du HIFU ?", ["Nous ne proposons pas le HIFU"], "visage");
  assert.equal(denied.status, "unavailable");
});

test("la préqualification refuse un rappel dès la seule zone", () => {
  const { guardReply } = require("./guard");
  const early = guardReply({
    reply: "Les aisselles, c'est une zone fréquente. Souhaitez-vous que notre experte vous rappelle pour en parler ?",
    policy: { mission: "qualify_callback", canBook: false },
    facts: [],
    slots: [],
    action: "reply",
    prospectText: "Les aisselles",
    history: [],
  });
  assert.equal(early.errors.includes("rappel proposé trop tôt"), true);
});

test("la recherche propose des créneaux compatibles et variés", () => {
  const found = search("en mars");
  assert.ok(found.slots.length >= 2);
  const times = found.slots.map((slot) => `${slot.date} ${slot.time}`);
  assert.equal(new Set(times).size, times.length);
  const sameMorning = found.slots.every((slot) => slot.date === found.slots[0].date)
    && found.slots.map((slot) => slot.time).join(",") === "10:00,10:30,11:00";
  assert.equal(sameMorning, false);
});
