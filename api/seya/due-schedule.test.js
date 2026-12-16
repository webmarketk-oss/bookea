const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const {
  listViewOf,
  nextRelanceDueAt,
  nextWelcomeDueAt,
  selectDue,
} = require("./due-schedule");
const { isRelanceQuietHours, pickRelanceRound, shouldSkipRelance } = require("./relance");

const DAY = "2026-06-10T08:00:00.000Z";

function openConversation(at) {
  return {
    status: "Qualifié",
    relanceCount: 0,
    messages: [{ author: "seya", text: "Bonjour, je peux vous aider ?", at }],
  };
}

describe("échéances Seya", () => {
  it("programme l'accueil à l'heure prévue et n'envoie pas si le prospect a déjà écrit", () => {
    const now = new Date(DAY);
    const waiting = {
      status: "À envoyer",
      welcomeSendAt: "2026-06-10T08:04:00.000Z",
      messages: [],
    };
    assert.equal(nextWelcomeDueAt(waiting, now), "2026-06-10T08:04:00.000Z");
    const replied = {
      ...waiting,
      messages: [{ author: "lead", text: "Bonjour", at: DAY }],
    };
    assert.equal(nextWelcomeDueAt(replied, now), now.toISOString());
    assert.equal(nextWelcomeDueAt({ status: "Qualifié" }, now), null);
  });

  it("ne programme pas une relance que les règles existantes refusent", () => {
    const now = new Date(DAY);
    const booked = { ...openConversation("2026-06-08T08:00:00.000Z"), status: "RDV pris" };
    assert.equal(shouldSkipRelance(booked, {}), true);
    assert.equal(nextRelanceDueAt(booked, now, {}), null);
  });

  it("réveille une relance due avec les mêmes règles, hors heures calmes", () => {
    const now = new Date(DAY);
    const conversation = openConversation("2026-06-08T08:00:00.000Z");
    assert.equal(shouldSkipRelance(conversation, {}), false);
    assert.equal(isRelanceQuietHours(now, "Europe/Paris"), false);
    assert.ok(pickRelanceRound(conversation, now, { timeZone: "Europe/Paris" }) > 0);
    const due = nextRelanceDueAt(conversation, now, { timeZone: "Europe/Paris" });
    assert.ok(due);
    const dueAt = new Date(due);
    assert.equal(isRelanceQuietHours(dueAt, "Europe/Paris"), false);
    assert.ok(pickRelanceRound(conversation, dueAt, { timeZone: "Europe/Paris" }) > 0);
  });

  it("repousse une relance tombée la nuit au lendemain 7 h", () => {
    const night = new Date("2026-06-10T20:30:00.000Z");
    assert.equal(isRelanceQuietHours(night, "Europe/Paris"), true);
    const conversation = openConversation("2026-06-08T08:00:00.000Z");
    const due = nextRelanceDueAt(conversation, night, { timeZone: "Europe/Paris" });
    assert.ok(due);
    const dueAt = new Date(due);
    assert.equal(isRelanceQuietHours(dueAt, "Europe/Paris"), false);
    assert.ok(dueAt.getTime() > night.getTime());
    assert.ok(pickRelanceRound(conversation, dueAt, { timeZone: "Europe/Paris" }) > 0);
  });

  it("ne modifie pas la conversation en fabriquant l'aperçu", () => {
    const messages = [
      { author: "lead", text: "Bonjour", at: "1" },
      { author: "seya", text: "Oui", at: "2" },
      { author: "lead", text: "Merci", at: "3" },
    ];
    const conversation = { id: "c", messages };
    const view = listViewOf(conversation);
    assert.equal(messages.length, 3);
    assert.equal(view.messageCount, 3);
    assert.equal(view.messages.length, 2);
    assert.equal(conversation.messages.length, 3);
  });

  it("ne sélectionne que les lignes dues des centres autorisés, de 40 à 2 000", () => {
    const now = new Date(DAY);
    for (const size of [40, 100, 500, 2000]) {
      const rows = [];
      for (let index = 0; index < size; index += 1) {
        rows.push({
          id: `${size}-${index}`,
          center_id: `center-${index}`,
          welcome_due_at: index % 2 === 0 ? "2026-06-10T07:00:00.000Z" : null,
          relance_due_at: null,
          claimed_until: index % 4 === 0 ? "2026-06-10T09:00:00.000Z" : null,
        });
      }
      const allowed = new Set(["center-2", "center-6"]);
      const due = selectDue(rows, now, allowed);
      assert.deepEqual(
        due.map((row) => row.center_id),
        ["center-2", "center-6"],
      );
    }
  });

  it("garde l'historique et sort de la file une relance qui attend une correction", () => {
    const now = new Date(DAY);
    const conversation = {
      ...openConversation("2026-06-08T08:00:00.000Z"),
      relanceCount: 1,
      lastRelanceAt: "2026-06-09T08:00:00.000Z",
      sendError: "needs_correction",
    };
    assert.equal(nextRelanceDueAt(conversation, now), null);
    assert.equal(conversation.relanceCount, 1);
    assert.equal(conversation.messages.length, 1);
    const held = {
      ...openConversation("2026-06-08T08:00:00.000Z"),
      correctionHoldUntil: "2026-06-10T20:00:00.000Z",
    };
    assert.equal(nextRelanceDueAt(held, now), "2026-06-10T20:00:00.000Z");
    assert.equal(held.messages[0].text, "Bonjour, je peux vous aider ?");
  });
});
