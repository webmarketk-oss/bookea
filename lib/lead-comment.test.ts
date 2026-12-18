import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      !/\.[cm]?[jt]s$/.test(specifier)
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { visibleReceptionNote } = await import("./lead-offer.ts");
const {
  duplicateEventIdError,
  sameRecordedComment,
  withoutRepeatedStoredComment,
  withStoredComment,
} = await import("./lead-comment.ts");

const createdAt = "2026-11-01T09:00:00.000Z";
const commentDate = "2026-12-01T09:00:00.000Z";
const statusDate = "2026-12-17T18:00:00.000Z";

function comment(id: string, text: string, occurredAt = commentDate) {
  return {
    id,
    type: "comment" as const,
    text,
    author: "Équipe",
    date: occurredAt,
    occurredAt,
  };
}

function status(id = "status-1") {
  return {
    id,
    type: "status" as const,
    text: "Statut changé : Nouveau → Devis.",
    author: "Équipe",
    date: statusDate,
    occurredAt: statusDate,
  };
}

test("un commentaire déjà historique n'est pas recopié quand la fiche est mise à jour", () => {
  const raw = "Rappeler demain. Email : ada@example.com.";
  const shown = visibleReceptionNote(raw);
  const log = [status(), comment("evt-1", shown)];
  const next = withStoredComment(log, {
    leadId: "lead-1",
    latestComment: raw,
    createdAt,
    formatDate: (iso) => iso,
  });

  assert.equal(next.length, 2);
  assert.equal(next.some((item) => item.id.endsWith("-latest-comment")), false);
  assert.equal(next.find((item) => item.id === "evt-1")?.occurredAt, commentDate);
  assert.equal(sameRecordedComment(shown, `  ${raw}  `), true);
  assert.equal(sameRecordedComment("Rappeler   demain", "Rappeler demain"), true);
});

test("un statut ne donne pas une nouvelle date au commentaire conservé seulement sur la fiche", () => {
  const next = withStoredComment([status()], {
    leadId: "lead-1",
    latestComment: "Rappeler demain",
    createdAt,
    formatDate: (iso) => `fmt:${iso}`,
  });

  assert.equal(next[0]?.id, "lead-1-latest-comment");
  assert.equal(next[0]?.occurredAt, createdAt);
  assert.equal(next[0]?.date, `fmt:${createdAt}`);
  assert.equal(next[1]?.id, "status-1");
  assert.equal(next[1]?.occurredAt, statusDate);
});

test("le même commentaire saisi une seconde fois reste dans l'historique", () => {
  const log = [
    comment("call-2", "Absent", statusDate),
    comment("call-1", "Absent", commentDate),
  ];
  const next = withStoredComment(log, {
    leadId: "lead-1",
    latestComment: "Absent",
    createdAt,
    formatDate: (iso) => iso,
  });
  const shown = withoutRepeatedStoredComment(next);

  assert.deepEqual(
    shown.map((item) => item.id),
    ["call-2", "call-1"],
  );
  assert.deepEqual(
    shown.map((item) => item.occurredAt),
    [statusDate, commentDate],
  );
});

test("la copie d'affichage disparaît dès qu'un événement réel porte le même texte", () => {
  const shown = withoutRepeatedStoredComment([
    comment("lead-1-latest-comment", "Rappeler.", statusDate),
    status(),
    comment("evt-1", "Rappeler.", commentDate),
  ]);

  assert.deepEqual(
    shown.map((item) => item.id),
    ["status-1", "evt-1"],
  );
});

test("une reprise du même enregistrement n'est pas une nouvelle erreur", () => {
  assert.equal(duplicateEventIdError({ code: "23505", message: "duplicate key value" }), true);
  assert.equal(duplicateEventIdError({ message: "unique constraint violated" }), true);
  assert.equal(duplicateEventIdError({ message: "permission denied" }), false);
  assert.equal(duplicateEventIdError(null), false);
});
