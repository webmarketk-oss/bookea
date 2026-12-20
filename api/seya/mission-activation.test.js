const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { applyAgentSettings } = require("./agent-settings");
const { isSeyaWelcomeOff } = require("./store");
const {
  displayedMissionChoice,
  ensureMissionChangedKey,
  recordedMissionChoice,
} = require("./settings-patch");

const CENTER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

test("une mission implicite n'est pas affichée comme déjà enregistrée", () => {
  const stored = {
    brief: "Consigne du centre",
    offerMaps: [{ match: "laser", template: "seya_laser" }],
    autoMessageOnNewLead: false,
    bookAppointment: false,
  };
  assert.equal(recordedMissionChoice(stored), "implicit");
  assert.equal(displayedMissionChoice(stored), "");
  assert.equal(displayedMissionChoice({ seyaMission: "qualify_callback" }), "qualify_callback");
});

test("choisir la préqualification enregistre la mission même si le formulaire l'affichait déjà", () => {
  const stored = {
    brief: "Consigne du centre",
    autoMessageOnNewLead: false,
    bookAppointment: false,
  };
  assert.deepEqual(
    ensureMissionChangedKey(stored, "qualify_callback", []),
    ["seyaMission"],
  );
  assert.deepEqual(
    ensureMissionChangedKey({ seyaMission: "qualify_callback" }, "qualify_callback", ["brief"]),
    ["brief"],
  );
});

test("enregistrer la préqualification allume l'accueil sans prise de rendez-vous", () => {
  const current = {
    sms: { remaining: 5 },
    seyaQuota: { conversationLimit: 150 },
    seya: {
      engine: "v2",
      whatsappAgentEnabled: true,
      autoMessageOnNewLead: false,
      bookAppointment: false,
      relanceEnabled: false,
      brief: "Consigne du centre",
      offerMaps: [{ match: "laser", template: "seya_laser" }],
    },
  };
  const saved = applyAgentSettings(
    current,
    {
      settings: {
        seyaMission: "qualify_callback",
        autoMessageOnNewLead: false,
        bookAppointment: false,
      },
      changedKeys: ["seyaMission"],
    },
    { id: CENTER, name: "Centre test" },
  );
  assert.equal(saved.seya.seyaMission, "qualify_callback");
  assert.equal(saved.seya.autoMessageOnNewLead, true);
  assert.equal(saved.seya.bookAppointment, false);
  assert.equal(saved.seyaQuota.conversationLimit, 150);
  assert.equal(saved.sms.remaining, 5);
  assert.equal(isSeyaWelcomeOff(saved.seya, "Centre test", saved), false);
});

test("sans mission enregistrée, l'accueil reste éteint si le message auto est coupé", () => {
  assert.equal(
    isSeyaWelcomeOff(
      {
        engine: "v2",
        whatsappAgentEnabled: true,
        autoMessageOnNewLead: false,
        bookAppointment: false,
      },
      "Centre test",
      { seyaQuota: { conversationLimit: 150 } },
    ),
    true,
  );
});

test("la page Seya n'affiche plus une mission implicite comme déjà choisie", () => {
  const page = fs.readFileSync(
    path.join(__dirname, "../../app/dashboard/seya-crm/page.tsx"),
    "utf8",
  );
  assert.match(page, /displayedMissionChoice\(seya\.storedSeya\)/);
  assert.doesNotMatch(page, /storedMission === "implicit"/);
  assert.match(page, /ensureMissionChangedKey/);
});
