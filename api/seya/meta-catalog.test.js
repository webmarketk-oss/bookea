const assert = require("node:assert/strict");
const test = require("node:test");
const { catalogIdentity, forget, publicTemplate, remember, sealPublic } = require("./meta-catalog");

test("le catalogue Meta est réutilisé et oublié après un changement", async () => {
  forget();
  let reads = 0;
  const key = "templates:test";
  const now = Date.parse("2026-12-16T10:00:00Z");
  const first = await remember(key, async () => {
    reads += 1;
    return { templates: [{ name: "seya_accueil" }], error: null };
  }, now);
  const second = await remember(key, async () => {
    reads += 1;
    return { templates: [], error: null };
  }, now + 1000);
  assert.equal(reads, 1);
  assert.equal(second.cached, true);
  assert.equal(first.value.templates[0].name, "seya_accueil");
  forget("test");
  await remember(key, async () => {
    reads += 1;
    return { templates: [{ name: "nouveau" }], error: null };
  }, now + 2000);
  assert.equal(reads, 2);
  forget();
});

test("un échec Meta n'est pas mis en cache", async () => {
  forget();
  let reads = 0;
  await remember("templates:echec", async () => {
    reads += 1;
    return { templates: [], error: { message: "templates_failed" } };
  });
  await remember("templates:echec", async () => {
    reads += 1;
    return { templates: [{ name: "ok" }], error: null };
  });
  assert.equal(reads, 2);
  forget();
});

test("le cache ne conserve ni jeton ni champ secret", () => {
  const token = "EAA-secret-token-value";
  const sealed = sealPublic(
    {
      token: { ok: true, name: "Bookea" },
      access_token: token,
      error: `debug ${token}`,
      templates: [publicTemplate({ name: "modele", status: "APPROVED", components: [{ type: "BODY", text: "Bonjour" }], example: token })],
    },
    token,
  );
  const encoded = JSON.stringify(sealed);
  assert.equal(encoded.includes(token), false);
  assert.equal(sealed.token.name, "Bookea");
  assert.equal(sealed.templates[0].components[0].text, "Bonjour");
  assert.equal(Object.hasOwn(sealed.templates[0].components[0], "example"), false);
  const left = catalogIdentity({
    WHATSAPP_TOKEN: "jeton-alpha-secret",
    WHATSAPP_WABA_ID: "1",
    WHATSAPP_PHONE_NUMBER_ID: "2",
  });
  const right = catalogIdentity({
    WHATSAPP_TOKEN: "jeton-beta-secret",
    WHATSAPP_WABA_ID: "1",
    WHATSAPP_PHONE_NUMBER_ID: "2",
  });
  assert.notEqual(left, right);
  assert.equal(left.includes("jeton-alpha"), false);
});