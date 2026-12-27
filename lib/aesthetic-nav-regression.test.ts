import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DEFAULT_CENTER_ACTIVITY,
  activityNavVisibility,
} from "./activity-profile.ts";

const sidebar = readFileSync(new URL("../components/layout/sidebar.tsx", import.meta.url), "utf8");
const mobile = readFileSync(
  new URL("../components/layout/mobile-dashboard-nav.tsx", import.meta.url),
  "utf8",
);
const agendaPage = readFileSync(
  new URL("../app/dashboard/agenda/page.tsx", import.meta.url),
  "utf8",
);

test("l’agenda esthétique reste la page AgendaBoard", () => {
  assert.match(agendaPage, /AgendaBoard/);
  assert.doesNotMatch(agendaPage, /hair_/);
});

test("la navigation par défaut conserve Agenda et Paramètres du centre", () => {
  const nav = activityNavVisibility(DEFAULT_CENTER_ACTIVITY);
  assert.equal(nav.showAestheticAgenda, true);
  assert.equal(nav.showAestheticSettings, true);
  assert.match(sidebar, /href="\/dashboard\/agenda"/);
  assert.match(sidebar, /href="\/dashboard\/parametres-centre"/);
  assert.match(mobile, /href: "\/dashboard\/agenda"/);
});

test("les menus coiffure restent conditionnels", () => {
  assert.match(sidebar, /showHairCatalog/);
  assert.match(sidebar, /\/dashboard\/catalogue-coiffure/);
  assert.match(mobile, /showHairCatalog/);
});
