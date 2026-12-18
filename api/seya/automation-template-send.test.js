const test = require("node:test");
const assert = require("node:assert/strict");

const previous = {
  token: process.env.WHATSAPP_TOKEN,
  phone: process.env.WHATSAPP_PHONE_NUMBER_ID,
  waba: process.env.WHATSAPP_WABA_ID,
  fetch: global.fetch,
};

process.env.WHATSAPP_TOKEN = "test-token";
process.env.WHATSAPP_PHONE_NUMBER_ID = "123";
process.env.WHATSAPP_WABA_ID = "999";

const { forget } = require("./meta-catalog");
const { sendSharedWhatsApp } = require("./whatsapp");

const TEMPLATES = [
  body("seya_accueil", "Bonjour {{1}}, merci pour votre inscription chez {{2}}. Vous avez indiqué {{3}}."),
  body("annulation_seya", "Annulation J+1 {{1}}"),
  body("annulation_seya_j3", "Annulation J+3 {{1}}"),
  body("noshow_seya", "Absence J+1 {{1}}"),
  body("noshow_seya_j3", "Absence J+3 {{1}}"),
  body("confirmation_rdv", "Bonjour {{1}}, confirmez le {{2}} à {{3}} chez {{4}}."),
];

function body(name, text) {
  return {
    name,
    status: "APPROVED",
    language: "fr",
    components: [{ type: "BODY", text }],
  };
}

function agenda(status) {
  return {
    from() {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        maybeSingle: async () => ({
          data: {
            id: "rdv-isole",
            appointment_date: "2026-12-21",
            starts_at: "17:00:00",
            status,
          },
          error: null,
        }),
      };
    },
  };
}

function installFetch() {
  const posted = [];
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    if (address.includes("message_templates")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: TEMPLATES }),
      };
    }
    const payload = JSON.parse(options.body || "{}");
    posted.push(payload);
    if (payload.type === "text") {
      return {
        ok: false,
        status: 400,
        json: async () => ({
          error: {
            code: 131047,
            message: "Message failed to send because more than 24 hours have passed",
          },
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: "wamid.isole" }] }),
    };
  };
  return posted;
}

async function outsideWindow(extras) {
  forget();
  const posted = installFetch();
  const result = await sendSharedWhatsApp("0612345678", "Texte libre de la relance", {
    supabase: agenda(extras.purpose === "confirmation" ? "confirmed" : "cancelled"),
    centerId: "centre-isole",
    appointmentId: "rdv-isole",
    firstName: "Sam",
    centerName: "Centre test",
    ...extras,
  });
  return { result, posted };
}

test("hors 24 h, annulation, No show et confirmation partent avec le modèle choisi", async () => {
  const cases = [
    { purpose: "recovery", templateName: "annulation_seya", preferTemplate: false },
    { purpose: "recovery", templateName: "annulation_seya_j3", preferTemplate: false },
    { purpose: "recovery", templateName: "noshow_seya", preferTemplate: false },
    { purpose: "recovery", templateName: "noshow_seya_j3", preferTemplate: false },
    { purpose: "confirmation", templateName: "confirmation_rdv", preferTemplate: true },
  ];
  for (const item of cases) {
    const { result, posted } = await outsideWindow(item);
    const templates = posted.filter((payload) => payload.type === "template").map((payload) => payload.template.name);
    assert.equal(result.sent, true, item.templateName);
    assert.equal(result.template, item.templateName);
    assert.deepEqual(templates, [item.templateName]);
    assert.equal(posted.some((payload) => payload.template?.name === "seya_accueil"), false);
    if (item.purpose === "confirmation") {
      const sent = posted.find((payload) => payload.type === "template");
      const values = sent.template.components[0].parameters.map((parameter) => parameter.text);
      assert.deepEqual(values, ["Sam", "21 décembre 2026", "17h", "Centre test"]);
      assert.equal(posted.some((payload) => payload.type === "text"), false);
    }
  }
});

test("hors 24 h, un modèle absent n'est pas remplacé par le modèle d'accueil", async () => {
  const { result, posted } = await outsideWindow({
    purpose: "recovery",
    templateName: "annulation_inconnue",
    preferTemplate: false,
  });
  assert.equal(result.sent, false);
  assert.equal(posted.some((payload) => payload.type === "template"), false);
  assert.equal(posted.some((payload) => payload.template?.name === "seya_accueil"), false);
});

test.after(() => {
  process.env.WHATSAPP_TOKEN = previous.token;
  process.env.WHATSAPP_PHONE_NUMBER_ID = previous.phone;
  process.env.WHATSAPP_WABA_ID = previous.waba;
  if (previous.token === undefined) delete process.env.WHATSAPP_TOKEN;
  if (previous.phone === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (previous.waba === undefined) delete process.env.WHATSAPP_WABA_ID;
  global.fetch = previous.fetch;
  forget();
});
