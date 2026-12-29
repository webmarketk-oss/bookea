import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const crm = readFileSync(new URL("./crm-supabase.ts", import.meta.url), "utf8");

describe("fiche client fictive", () => {
  it("un changement de statut ne supprime pas la fiche client", () => {
    const start = crm.indexOf("async function writeCrmLeadStatus");
    const end = crm.indexOf("export async function addCrmLeadActivity");
    const block = crm.slice(start, end);
    assert.equal(block.includes(".delete("), false);
    assert.match(block, /ensureClientForConvertedLead/);
    assert.match(block, /clientLeadStatuses\.includes\(liveStatus\)/);
  });

  it("une fiche convertie reste visible après correction du statut", () => {
    const start = crm.indexOf("function isVisibleCrmClientRow");
    const block = crm.slice(start, start + 1800);
    assert.match(block, /Converti depuis le prospect/);
    assert.match(block, /appointments\.length > 0 \|\| invoices\.length > 0 \|\| documents\.length > 0/);
  });
});
