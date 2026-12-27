import assert from "node:assert/strict";
import test from "node:test";

import { hairServiceFromRow } from "./hair-catalog-model.ts";
import { aestheticCatalogFallbackAllowed } from "./activity-profile.ts";

test("une ligne catalogue coiffure ne reprend aucun champ esthétique", () => {
  const service = hairServiceFromRow({
    id: "svc-1",
    center_id: "center-hair",
    name: "Coupe fixture",
    category: "Coupe",
    duration_minutes: 45,
    price_cents: 3500,
    deposit_cents: 1000,
    seya_mode: "salon",
    is_active: true,
  });

  assert.equal(service.centerId, "center-hair");
  assert.equal(service.name, "Coupe fixture");
  assert.equal(service.durationMinutes, 45);
  assert.equal("cabins" in service, false);
  assert.equal("zone" in service, false);
});

test("un salon coiffure n’autorise pas le repli catalogue esthétique", () => {
  assert.equal(
    aestheticCatalogFallbackAllowed({
      aestheticModuleEnabled: false,
      hairModuleEnabled: true,
    }),
    false,
  );
});
