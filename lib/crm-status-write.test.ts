import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideCrmStatusWrite } from "./crm-status-write.ts";

describe("écriture de statut CRM", () => {
  it("n'écrit pas un statut déjà enregistré", () => {
    assert.equal(
      decideCrmStatusWrite({
        snapshotStatus: "À relancer",
        storedStatus: "À relancer",
        requestedStatus: "À relancer",
      }),
      "skip",
    );
  });

  it("écrit seulement si la fiche n'a pas bougé depuis l'écran", () => {
    assert.equal(
      decideCrmStatusWrite({
        snapshotStatus: "Nouveau",
        storedStatus: "Nouveau",
        requestedStatus: "RDV pris",
      }),
      "write",
    );
  });

  it("refuse d'écraser un statut plus récent posé par Seya ou un autre utilisateur", () => {
    assert.equal(
      decideCrmStatusWrite({
        snapshotStatus: "Nouveau",
        storedStatus: "RDV pris",
        requestedStatus: "À relancer",
      }),
      "stale",
    );
  });

  it("après un échec Seya, le même statut déjà enregistré relance seulement la synchro", () => {
    assert.equal(
      decideCrmStatusWrite({
        snapshotStatus: "Nouveau",
        storedStatus: "RDV pris",
        requestedStatus: "RDV pris",
      }),
      "skip",
    );
  });
});
