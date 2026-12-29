import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { centerSettingsWritePlan } from "./center-settings-write.ts";

describe("écriture locale des réglages centre", () => {
  it("n'écrit ni n'émet si la fiche est identique", () => {
    const current = { center: { name: "Centre test" } };
    assert.deepEqual(centerSettingsWritePlan(current, current, true), {
      write: false,
      emit: false,
    });
  });

  it("écrit et émet seulement quand une donnée change", () => {
    assert.deepEqual(
      centerSettingsWritePlan(
        { center: { name: "Centre test" } },
        { center: { name: "Centre test modifié" } },
        true,
      ),
      { write: true, emit: true },
    );
  });

  it("une lecture peut mettre à jour le cache sans événement", () => {
    assert.deepEqual(
      centerSettingsWritePlan(null, { center: { name: "Centre lu" } }, false),
      { write: true, emit: false },
    );
  });
});
