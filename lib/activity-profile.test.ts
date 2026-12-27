import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_CENTER_ACTIVITY,
  activityNavVisibility,
  aestheticCatalogFallbackAllowed,
  assertIndependentModuleSwitches,
  canReadHairCatalog,
  defaultModulesForProfile,
  normalizeCenterActivity,
} from "./activity-profile.ts";

test("un centre sans colonnes d’activité reste esthétique", () => {
  const activity = normalizeCenterActivity("center-1", null);
  assert.deepEqual(activity, {
    centerId: "center-1",
    ...DEFAULT_CENTER_ACTIVITY,
  });
});

test("les interrupteurs restent indépendants du type mixte", () => {
  const activity = normalizeCenterActivity("center-mixte", {
    activity_profile: "mixte",
    aesthetic_module_enabled: true,
    hair_module_enabled: false,
  });
  assert.equal(activity.activityProfile, "mixte");
  assert.equal(activity.aestheticModuleEnabled, true);
  assert.equal(activity.hairModuleEnabled, false);
});

test("la navigation esthétique par défaut n’ouvre aucun menu coiffure", () => {
  const nav = activityNavVisibility(DEFAULT_CENTER_ACTIVITY);
  assert.equal(nav.showAestheticAgenda, true);
  assert.equal(nav.showAestheticSettings, true);
  assert.equal(nav.showHairCatalog, false);
  assert.equal(nav.showHairPlanning, false);
  assert.equal(nav.mixed, false);
});

test("un salon coiffure n’affiche pas l’agenda esthétique", () => {
  const nav = activityNavVisibility({
    activityProfile: "coiffure",
    ...defaultModulesForProfile("coiffure"),
  });
  assert.equal(nav.showAestheticAgenda, false);
  assert.equal(nav.showHairCatalog, true);
  assert.equal(nav.showHairSettings, true);
});

test("un établissement mixte affiche les deux modules", () => {
  const nav = activityNavVisibility({
    activityProfile: "mixte",
    ...defaultModulesForProfile("mixte"),
  });
  assert.equal(nav.showAestheticAgenda, true);
  assert.equal(nav.showHairCatalog, true);
  assert.equal(nav.mixed, true);
});

test("le catalogue coiffure reste fermé tant que le module est éteint", () => {
  assert.equal(canReadHairCatalog({ hairModuleEnabled: false }), false);
  assert.equal(
    aestheticCatalogFallbackAllowed({
      aestheticModuleEnabled: true,
      hairModuleEnabled: false,
    }),
    true,
  );
  assert.equal(
    aestheticCatalogFallbackAllowed({
      aestheticModuleEnabled: false,
      hairModuleEnabled: true,
    }),
    false,
  );
});

test("les deux modules ne peuvent pas être éteints ensemble", () => {
  assert.throws(
    () =>
      assertIndependentModuleSwitches({
        aestheticModuleEnabled: false,
        hairModuleEnabled: false,
      }),
    /Au moins un module/,
  );
});
