const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const ROOT = __dirname;

function bindings(source) {
  const found = [];
  const destructure = /(?:const|let)\s*\{([^}]+)\}\s*=\s*require\(\s*["'](\.[^"']+)["']\s*\)/g;
  for (const match of source.matchAll(destructure)) {
    const spec = match[2];
    for (const piece of match[1].split(",")) {
      const name = piece.trim().split(":")[0].trim();
      if (name) found.push({ spec, name });
    }
  }
  const member = /require\(\s*["'](\.[^"']+)["']\s*\)\.([A-Za-z_$][\w$]*)/g;
  for (const match of source.matchAll(member)) {
    found.push({ spec: match[1], name: match[2] });
  }
  return found;
}

function assertExports(relativeFile) {
  const file = path.join(ROOT, relativeFile);
  const source = fs.readFileSync(file, "utf8");
  const dir = path.dirname(file);
  for (const { spec, name } of bindings(source)) {
    const loaded = require(path.resolve(dir, spec));
    assert.notEqual(
      loaded?.[name],
      undefined,
      `${relativeFile} utilise ${name} depuis ${spec}, absent du module`,
    );
  }
}

test("les fonctions appelées par les réponses et les relances existent", () => {
  assertExports("whatsapp.js");
  assertExports("relance.js");
  const source = require("./conversation-source");
  assert.equal(typeof source.loadCenterHead, "function");
  const queue = require("./due-queue");
  assert.equal(typeof queue.centerIndexReady, "function");
});

test("le cron des échéances ne relit pas la fiche complète de chaque centre", () => {
  const relance = fs.readFileSync(path.join(ROOT, "relance.js"), "utf8");
  assert.match(relance, /select\("id,name,slug,email,egress:settings->seya->egress"\)/);
  const inbound = fs.readFileSync(path.join(ROOT, "whatsapp.js"), "utf8");
  assert.doesNotMatch(inbound, /loadRelanceHoldKeys/);
  assert.match(inbound, /settings_unreadable/);
  assert.match(inbound, /\.eq\("id", context\.centerId\)/);
});
