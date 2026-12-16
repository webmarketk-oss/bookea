const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { pickRelanceRound } = require("./relance");

/**
 * Avance l'horloge de plusieurs jours pour vérifier les relances J+1, J+5 et J+14.
 * Aucun transport n'est chargé : pas de WhatsApp, pas d'e-mail, pas de prospect réel.
 */
describe("relances accélérées, sans envoi", () => {
  const start = "2026-12-16T09:00:00.000Z";
  const relances = [{ afterDays: 1 }, { afterDays: 5 }, { afterDays: 14 }];

  function atDay(days) {
    return new Date(Date.parse(start) + days * 86400000);
  }

  it("choisit le palier du centre et n'en renvoie pas un déjà parti", () => {
    const conversation = {
      status: "En cours",
      relanceCount: 0,
      messages: [{ author: "seya", text: "Bonjour", at: start }],
    };
    const extras = { relances, timeZone: "Europe/Paris" };

    assert.equal(pickRelanceRound(conversation, atDay(0.5), extras), 0);
    assert.equal(pickRelanceRound(conversation, atDay(1), extras), 1);

    conversation.relanceCount = 1;
    conversation.lastRelanceAt = atDay(1).toISOString();
    assert.equal(pickRelanceRound(conversation, atDay(1), extras), 0);
    assert.equal(pickRelanceRound(conversation, atDay(5), extras), 2);

    conversation.relanceCount = 2;
    conversation.lastRelanceAt = atDay(5).toISOString();
    assert.equal(pickRelanceRound(conversation, atDay(14), extras), 3);

    conversation.relanceCount = 3;
    conversation.lastRelanceAt = atDay(14).toISOString();
    assert.equal(pickRelanceRound(conversation, atDay(20), extras), 0);
  });
});
