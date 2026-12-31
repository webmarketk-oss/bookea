function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function firstText(...values) {
  for (const value of values) {
    const text = String(value || "").trim();
    if (text) {
      return text;
    }
  }
  return "";
}

function formatCenterAddress(center) {
  const settings = asRecord(center?.settings);
  const publicCenter = asRecord(asRecord(settings.public).center);
  const stored = asRecord(settings.center);
  const profile = asRecord(asRecord(settings.seya).centerProfile);
  const line1 = firstText(
    center?.address_line1,
    center?.address,
    publicCenter.address,
    publicCenter.address_line1,
    stored.address,
    stored.address_line1,
    profile.address,
  );
  const line2 = firstText(center?.address_line2, publicCenter.address_line2, stored.address_line2);
  const postal = firstText(
    center?.postal_code,
    center?.postalCode,
    publicCenter.postalCode,
    publicCenter.postal_code,
    stored.postalCode,
    stored.postal_code,
    profile.postalCode,
  );
  const city = firstText(center?.city, publicCenter.city, stored.city, profile.city);
  const parts = [line1, line2, postal].filter(Boolean);
  const joined = parts.join(", ").toLowerCase();
  if (city && !joined.includes(String(city).toLowerCase())) {
    parts.push(city);
  }
  return parts.join(", ");
}

function formatCenterPhone(center) {
  const settings = asRecord(center?.settings);
  const publicCenter = asRecord(asRecord(settings.public).center);
  const stored = asRecord(settings.center);
  const profile = asRecord(asRecord(settings.seya).centerProfile);
  return firstText(center?.phone, profile.supportPhone, publicCenter.phone, stored.phone);
}

function formatCenterEmail(center) {
  const settings = asRecord(center?.settings);
  const publicCenter = asRecord(asRecord(settings.public).center);
  const stored = asRecord(settings.center);
  const profile = asRecord(asRecord(settings.seya).centerProfile);
  return firstText(center?.email, profile.supportEmail, publicCenter.email, stored.email);
}

function hoursFact(hours) {
  const names = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
  return (Array.isArray(hours) ? hours : [])
    .map((item) => {
      const name = names[Number(item?.weekday)];
      if (!name) {
        return "";
      }
      return item.closed ? `${name} fermé` : `${name} ${item.startTime}–${item.endTime}`;
    })
    .filter(Boolean)
    .join(", ");
}

function practicalInfo(policy) {
  const profile = asRecord(policy?.centerProfile);
  if (Array.isArray(profile.extras)) {
    return profile.extras.map((item) => String(item || "").trim()).filter(Boolean).join(" ");
  }
  return firstText(profile.extras, profile.access, profile.practical);
}

const COVERAGE = /securite sociale|rembours|prise en charge|mutuelle/i;

function fold(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function coverageSentence(policy) {
  const chunks = [];
  const push = (value) => {
    if (typeof value === "string" && value.trim()) {
      chunks.push(value.trim());
    }
  };
  push(policy?.centerInstructions);
  push(policy?.priceDisclosure?.instructions);
  for (const brief of policy?.briefs || []) {
    push(brief?.brief);
    for (const value of Object.values(asRecord(brief?.health))) {
      push(value);
    }
    for (const value of Object.values(asRecord(brief?.pricing))) {
      push(value);
    }
  }
  for (const value of Object.values(asRecord(policy?.centerProfile))) {
    if (typeof value === "string") {
      push(value);
    } else if (Array.isArray(value)) {
      value.forEach(push);
    }
  }
  for (const chunk of chunks) {
    const found = chunk.split(/(?<=[.!?])\s+/).find((item) => COVERAGE.test(fold(item)));
    if (found) {
      return found.trim();
    }
  }
  return "";
}

function factLines(policy) {
  if (!policy) {
    return "";
  }
  const lines = [];
  if (policy.address) {
    lines.push(`Adresse : ${policy.address}`);
  }
  if (policy.phone) {
    lines.push(`Téléphone : ${policy.phone}`);
  }
  if (policy.email) {
    lines.push(`E-mail : ${policy.email}`);
  }
  const hours = hoursFact(policy.hours);
  if (hours) {
    lines.push(`Horaires : ${hours}`);
  }
  const practical = practicalInfo(policy);
  if (practical) {
    lines.push(`Infos pratiques : ${practical}`);
  }
  const coverage = coverageSentence(policy);
  if (coverage) {
    lines.push(`Prise en charge : ${coverage}`);
  }
  return lines.join("\n");
}

module.exports = {
  coverageSentence,
  factLines,
  formatCenterAddress,
  formatCenterEmail,
  formatCenterPhone,
  hoursFact,
  practicalInfo,
};
