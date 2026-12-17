const test = require("node:test");
const assert = require("node:assert/strict");
const { rememberSeyaChange } = require("./settings-history");

const fiche = {
  seyaMission: "qualify_callback",
  treatmentBriefs: [{ name: "Laser", brief: "Tarif du centre" }],
  offerMaps: [{ match: "Laser", template: "seya_laser_jerome" }],
};

test("un horaire ou un SMS conserve la fiche et n'écrit pas d'historique", () => {
  const current = { seya: fiche, sms: { quota: { remaining: 10 } }, agenda: { hours: [1] } };
  const next = rememberSeyaChange(current, {
    ...current,
    sms: { quota: { remaining: 9 } },
    agenda: { hours: [1, 2] },
  });
  assert.equal(next.seya.treatmentBriefs[0].brief, "Tarif du centre");
  assert.equal(next.seyaHistory, undefined);
  assert.equal(next.sms.quota.remaining, 9);
});

test("une fiche modifiée garde la valeur précédente et la date", () => {
  const current = { seya: fiche, sms: { quota: { remaining: 10 } } };
  const next = rememberSeyaChange(
    current,
    { ...current, seya: { ...fiche, seyaMission: "book" } },
    "2026-12-17T16:00:00.000Z",
  );
  assert.equal(next.seya.seyaMission, "book");
  assert.equal(next.seyaHistory.length, 1);
  assert.equal(next.seyaHistory[0].at, "2026-12-17T16:00:00.000Z");
  assert.equal(next.seyaHistory[0].seya.seyaMission, "qualify_callback");
  assert.equal(next.sms.quota.remaining, 10);
});

test("une écriture inchangée n'ajoute pas de ligne", () => {
  const current = {
    seya: fiche,
    seyaHistory: [{ at: "2026-12-01T00:00:00.000Z", seya: { seyaMission: "book" } }],
  };
  const next = rememberSeyaChange(current, { seya: { ...fiche }, agenda: { hours: [] } });
  assert.equal(next.seyaHistory.length, 1);
  assert.equal(next.seyaHistory[0].at, "2026-12-01T00:00:00.000Z");
});

test("la création depuis une fiche vide n’archive rien, la modification suivante si", () => {
  const created = rememberSeyaChange(
    { seya: {}, sms: { remaining: 4 } },
    {
      seya: { whatsappAgentEnabled: false, centerProfile: { activity: "Laser" } },
      sms: { remaining: 4 },
    },
    "2026-12-17T18:00:00.000Z",
  );
  assert.equal(created.seyaHistory, undefined);
  assert.equal(created.sms.remaining, 4);
  const edited = rememberSeyaChange(
    created,
    { seya: { ...created.seya, seyaMission: "welcome_relance" }, sms: { remaining: 4 } },
    "2026-12-17T18:05:00.000Z",
  );
  assert.equal(edited.seyaHistory.length, 1);
  assert.equal(edited.seyaHistory[0].at, "2026-12-17T18:05:00.000Z");
  assert.equal(edited.seyaHistory[0].seya.whatsappAgentEnabled, false);
  assert.equal(edited.seya.seyaMission, "welcome_relance");
  assert.equal(edited.sms.remaining, 4);
});

test("deux changements successifs gardent les deux versions", () => {
  const first = rememberSeyaChange(
    { seya: fiche },
    { seya: { ...fiche, brief: "version 2" } },
    "2026-12-17T10:00:00.000Z",
  );
  const second = rememberSeyaChange(
    first,
    { seya: { ...first.seya, brief: "version 3" } },
    "2026-12-17T11:00:00.000Z",
  );
  assert.equal(second.seyaHistory.length, 2);
  assert.equal(second.seyaHistory[0].seya.brief, "version 2");
  assert.equal(second.seyaHistory[1].seya.treatmentBriefs[0].name, "Laser");
});
