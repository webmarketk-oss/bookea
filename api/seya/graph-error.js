/**
 * Meta refuse un paramètre de modèle s'il est vide, s'il contient un
 * retour à la ligne ou une tabulation, ou s'il contient plus de quatre
 * espaces de suite. Le numéro doit être international, sans « + ».
 */

const PERMANENT_CODES = new Set([
  131009, 131021, 131026, 131030, 131042, 131045, 131051,
  132000, 132001, 132005, 132007, 132012, 132015,
  133010,
]);

function sanitizeTemplateParameter(value, fallback) {
  const cleaned = String(value ?? "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1024)
    .trim();
  return cleaned || String(fallback || "").trim();
}

function toGraphPhone(phone) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  }
  if (/^330[1-9]\d{8}$/.test(digits)) {
    digits = `33${digits.slice(3)}`;
  }
  if (digits.startsWith("66") && digits.length >= 10) {
    return digits;
  }
  if (digits.startsWith("33") && digits.length >= 11) {
    return digits;
  }
  if (/^0[67]\d{8}$/.test(digits)) {
    return `33${digits.slice(1)}`;
  }
  if (digits.length >= 11) {
    return digits;
  }
  const last9 = digits.slice(-9);
  return last9.length === 9 ? `33${last9}` : digits;
}

function unsupportedTemplateReason(template) {
  const components = Array.isArray(template?.components) ? template.components : [];
  for (const part of components) {
    const type = String(part?.type || "").toUpperCase();
    if (type === "HEADER" && String(part?.format || "TEXT").toUpperCase() !== "TEXT") {
      return "template_media";
    }
    const buttons = Array.isArray(part?.buttons) ? part.buttons : [];
    if (
      buttons.some(
        (button) =>
          button?.hasVariable === true ||
          /\{\{\d+\}\}/.test(`${button?.url || ""} ${button?.phone_number || ""}`),
      )
    ) {
      return "template_button";
    }
  }
  return "";
}

function headerTextParameter(template, vars) {
  const header = (template?.components || []).find(
    (part) => String(part?.type || "").toUpperCase() === "HEADER",
  );
  if (!header || String(header.format || "TEXT").toUpperCase() !== "TEXT") {
    return "";
  }
  if (!/\{\{\d+\}\}/.test(header.text || "")) {
    return "";
  }
  return sanitizeTemplateParameter(vars?.centerName || vars?.firstName, "notre centre");
}

function isGraphRecipient(value) {
  return /^[1-9]\d{7,14}$/.test(String(value || ""));
}

function graphAlertNote(result) {
  const template = String(result?.template || "")
    .replace(/[^A-Za-z0-9_.-]/g, "")
    .slice(0, 80);
  const note = `graph=${result?.code || ""} cause=${result?.cause || "meta"}`;
  return template ? `${note} template=${template}` : note;
}

function graphFailure(error) {
  const code = Number(error?.code);
  const details = `${error?.message || ""} ${error?.error_data?.details || ""}`;
  let cause = "meta";
  if (/new-line|newline|tab character|consecutive spaces/i.test(details)) {
    cause = "param_chars";
  } else if (code === 131026 || /recipient|phone number/i.test(details)) {
    cause = "phone";
  } else if (code === 132000 || code === 132001 || code === 132005 || code === 132007) {
    cause = "template_shape";
  } else if (/header.*(image|video|document)|media/i.test(details)) {
    cause = "template_media";
  } else if (/button/i.test(details)) {
    cause = "template_button";
  } else if (code === 131009) {
    cause = "param_invalid";
  }
  const transient = !Number.isFinite(code) || code === 130429 || code === 131016;
  return {
    code: Number.isFinite(code) ? code : null,
    kind: PERMANENT_CODES.has(code) && !transient ? "permanent" : "transient",
    cause,
  };
}

module.exports = {
  graphAlertNote,
  graphFailure,
  headerTextParameter,
  isGraphRecipient,
  sanitizeTemplateParameter,
  toGraphPhone,
  unsupportedTemplateReason,
};
