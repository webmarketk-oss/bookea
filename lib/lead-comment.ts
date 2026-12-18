import { visibleReceptionNote } from "./lead-offer.ts";

export type StoredCommentActivity = {
  id: string;
  type: string;
  text: string;
  author?: string;
  date?: string;
  occurredAt?: string;
};

// Même texte visible : les espaces doubles et les mentions techniques d'import ne comptent pas comme un autre commentaire.
export function recordedCommentKey(text: string) {
  return visibleReceptionNote(String(text || "")).replace(/\s+/g, " ").trim();
}

export function sameRecordedComment(left: string, right: string) {
  const key = recordedCommentKey(left);
  return Boolean(key && key === recordedCommentKey(right));
}

export function duplicateEventIdError(
  error: { code?: string | null; message?: string | null } | null | undefined,
) {
  if (!error) {
    return false;
  }
  return (
    error.code === "23505" ||
    /duplicate key|unique constraint/i.test(String(error.message || ""))
  );
}

/**
 * Le commentaire courant de la fiche n'est ajouté à l'historique que s'il n'y figure pas déjà.
 * Sa date reste celle de la création de la fiche : un statut, un rappel, un montant,
 * une praticienne ou une date ne doivent pas la déplacer.
 * Un second événement réel, même avec le même texte, n'est pas retiré.
 */
export function withStoredComment<T extends StoredCommentActivity>(
  activityLog: T[],
  input: {
    leadId: string;
    latestComment: string;
    createdAt?: string | null;
    formatDate: (iso: string) => string;
  },
): T[] {
  const latestComment = String(input.latestComment || "").trim();
  if (
    !latestComment ||
    activityLog.some(
      (activity) =>
        activity.type === "comment" && sameRecordedComment(activity.text, latestComment),
    )
  ) {
    return activityLog;
  }

  const createdAt = String(input.createdAt || "").trim();
  const stored: StoredCommentActivity = {
    id: `${input.leadId}-latest-comment`,
    author: "Équipe",
    date: createdAt ? input.formatDate(createdAt) : "",
    text: latestComment,
    type: "comment",
    ...(createdAt ? { occurredAt: createdAt } : {}),
  };
  return [stored as T, ...activityLog];
}

export function withoutRepeatedStoredComment<T extends StoredCommentActivity>(
  activities: T[],
): T[] {
  return activities.filter((activity, index) => {
    if (activity.type !== "comment" || !activity.id.endsWith("-latest-comment")) {
      return true;
    }
    const key = recordedCommentKey(activity.text);
    if (!key) {
      return true;
    }
    return !activities.some(
      (other, otherIndex) =>
        otherIndex !== index &&
        other.type === "comment" &&
        !other.id.endsWith("-latest-comment") &&
        recordedCommentKey(other.text) === key,
    );
  });
}
