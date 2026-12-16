const crypto = require("crypto");

const TTL_MS = 60 * 1000;
const store = new Map();

function catalogIdentity(env = process.env) {
  const token = String(env.WHATSAPP_TOKEN || "");
  const waba = String(env.WHATSAPP_WABA_ID || env.WHATSAPP_BUSINESS_ACCOUNT_ID || "");
  const phone = String(env.WHATSAPP_PHONE_NUMBER_ID || "");
  return crypto.createHash("sha256").update(`${token}\n${waba}\n${phone}`).digest("hex").slice(0, 24);
}

function sealPublic(value, secret = "") {
  if (typeof value === "string") {
    if (secret && secret.length > 8 && value.includes(secret)) {
      return value.split(secret).join("[masqué]");
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sealPublic(item, secret));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const sealed = {};
  for (const [key, item] of Object.entries(value)) {
    if (/access_token|authorization|secret|password|api[_-]?key/i.test(key)) {
      continue;
    }
    sealed[key] = sealPublic(item, secret);
  }
  return sealed;
}

function publicTemplate(item) {
  const components = Array.isArray(item?.components) ? item.components : [];
  return sealPublic({
    name: item?.name || "",
    status: item?.status || "",
    language: item?.language || "",
    category: item?.category || "",
    components: components.map((part) => ({
      type: part?.type || "",
      format: part?.format || "",
      text: part?.text || "",
      buttons: Array.isArray(part?.buttons)
        ? part.buttons.map((button) => ({
            type: button?.type || "",
            hasVariable: /\{\{\d+\}\}/.test(`${button?.url || ""} ${button?.phone_number || ""}`),
          }))
        : [],
    })),
  });
}

function publicTemplates(items) {
  return (items || []).map(publicTemplate);
}

function readFresh(key, now) {
  const hit = store.get(key);
  if (!hit || hit.expires <= now) {
    store.delete(key);
    return null;
  }
  return hit.value;
}

async function remember(key, loader, now = Date.now()) {
  const fresh = readFresh(key, now);
  if (fresh) {
    return { value: fresh, cached: true };
  }
  const value = await loader();
  if (value && value.error) {
    return { value, cached: false };
  }
  store.set(key, { value, expires: now + TTL_MS });
  return { value, cached: false };
}

function forget(prefix) {
  if (!prefix) {
    store.clear();
    return;
  }
  for (const key of store.keys()) {
    if (String(key).includes(prefix)) {
      store.delete(key);
    }
  }
}

module.exports = {
  TTL_MS,
  catalogIdentity,
  forget,
  publicTemplate,
  publicTemplates,
  remember,
  sealPublic,
};
