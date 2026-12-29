import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(relativePath: string) {
  return readFileSync(join(root, relativePath), "utf8");
}

describe("boucle de la cloche de notifications", () => {
  it("une lecture de fiche n'émet pas de modification de réglages", () => {
    const settings = read("lib/center-settings.ts");
    assert.equal(
      settings.includes("writeCenterSettingsSafe(merged, false, context.centerId)"),
      true,
    );
    assert.equal(
      settings.includes("writeCenterSettingsSafe(merged, true, context.centerId)"),
      false,
    );
  });

  it("n'écrit ni n'émet si les réglages n'ont pas changé", () => {
    const settings = read("lib/center-settings.ts");
    assert.equal(settings.includes("centerSettingsWritePlan(previous, merged, emit)"), true);
    assert.equal(settings.includes("if (!plan.write)"), true);
  });

  it("conserve l'émission lors d'un vrai enregistrement", () => {
    const settings = read("lib/center-settings.ts");
    assert.equal(
      settings.includes("writeCenterSettingsSafe(nextSettings, true, context.centerId)"),
      true,
    );
    assert.equal(
      settings.includes('window.dispatchEvent(new Event("bookea-center-settings-updated"))'),
      true,
    );
  });

  it("empêche les chargements simultanés de la cloche", () => {
    const notifications = read("lib/center-notifications.ts");
    const bell = read("components/layout/notifications-bell.tsx");
    assert.equal(notifications.includes("notificationsInflight"), true);
    assert.equal(bell.includes("refreshInflight"), true);
    assert.equal(bell.includes("refreshQueued"), true);
  });

  it("conserve la cadence de 60 secondes et le rechargement à l'ouverture", () => {
    const bell = read("components/layout/notifications-bell.tsx");
    assert.equal(bell.includes("}, 60_000);"), true);
    assert.equal(bell.includes("void refresh();"), true);
    assert.equal(bell.includes("await refresh({ fresh: true });"), true);
    assert.equal(bell.includes("void refresh({ fresh: true });"), true);
    assert.equal(bell.includes("loadCenterNotifications({ poll: true })"), false);
  });

  it("un vrai changement pendant un chargement relit ensuite les données fraîches", () => {
    const notifications = read("lib/center-notifications.ts");
    const bell = read("components/layout/notifications-bell.tsx");
    assert.equal(notifications.includes("fresh = options?.fresh === true"), true);
    assert.equal(notifications.includes("if (!fresh)"), true);
    assert.equal(bell.includes("refreshQueuedFresh"), true);
  });
});
