import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const agenda = readFileSync(new URL("./agenda-supabase.ts", import.meta.url), "utf8");

describe("rendez-vous fictif", () => {
  it("la modification de prestation relit la fiche enregistrée", () => {
    const start = agenda.indexOf("export async function updateCrmAppointment");
    const block = agenda.slice(start, start + 2200);
    assert.match(block, /withSavedAppointmentIdentity/);
    assert.match(block, /services\(name\)/);
    assert.match(block, /duration_minutes/);
  });

  it("le soin enregistré n'est plus remplacé par un déplacement", () => {
    assert.match(agenda, /saved\.treatment\.trim\(\) && saved\.treatment !== "Soin à préciser"/);
    assert.match(agenda, /ensureAppointmentService/);
  });
});
