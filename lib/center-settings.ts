import { withSettingsBaseline } from "@/api/seya/guard-center-update";
import {
  getActiveCenterContext,
  readActiveCenterId,
} from "@/lib/center-access";
import {
  persistableMediaUrl,
  mergePublicMedia,
  normalizeCoverPosition,
  retainPublicMedia,
  type CoverPosition,
} from "@/lib/center-media";
import {
  defaultProductCategories,
  defaultServiceCategories,
  mergeProductCategories,
  mergeServiceCategories,
} from "@/lib/center-categories";
import { explicitCenterHours, type CenterDayHours } from "@/lib/center-hours";
import { createClient } from "@/lib/supabase";
import { centerSettingsWritePlan } from "@/lib/center-settings-write";

export {
  defaultProductCategories,
  defaultServiceCategories,
  mergeProductCategories,
  mergeServiceCategories,
};

export const CENTER_SETTINGS_STORAGE_KEY = "bookea-center-settings";
const CENTER_SETTINGS_OWNER_KEY = "bookea-center-settings-owner";

function settingsStorageKey(centerId?: string | null) {
  return centerId
    ? `${CENTER_SETTINGS_STORAGE_KEY}:${centerId}`
    : CENTER_SETTINGS_STORAGE_KEY;
}

function parseStoredSettings(raw: string | null): StoredCenterSettings | null {
  if (!raw) {
    return null;
  }

  try {
    return JSON.parse(raw) as StoredCenterSettings;
  } catch {
    return null;
  }
}

export const publicCenterCategories = [
  "Coiffeur",
  "Institut beauté",
  "Soin du visage",
  "Minceur",
  "Beauté des ongles",
  "Beauté du regard",
  "Bien-être",
  "Spa",
  "Barbier",
];

export function sortServicesByCategory<
  T extends { category?: string; topListed?: boolean },
>(services: T[], categoryOrder: string[] = []) {
  const order = new Map(
    categoryOrder.map((name, index) => [name.trim().toLowerCase(), index]),
  );

  return services
    .map((service, index) => ({ service, index }))
    .sort((a, b) => {
      const categoryA = (a.service.category ?? "").trim().toLowerCase();
      const categoryB = (b.service.category ?? "").trim().toLowerCase();
      const rankA = order.get(categoryA) ?? Number.MAX_SAFE_INTEGER;
      const rankB = order.get(categoryB) ?? Number.MAX_SAFE_INTEGER;

      if (rankA !== rankB) {
        return rankA - rankB;
      }

      if (categoryA !== categoryB) {
        return categoryA.localeCompare(categoryB, "fr");
      }

      const pinned =
        Number(Boolean(b.service.topListed)) - Number(Boolean(a.service.topListed));
      if (pinned !== 0) {
        return pinned;
      }

      return a.index - b.index;
    })
    .map(({ service }) => service);
}

export type CenterServiceSetting = {
  id: number;
  name: string;
  category: string;
  color: string;
  price: number;
  onQuote?: boolean;
  vatRate: number;
  duration: number;
  depositEnabled: boolean;
  depositAmount: number;
  depositMode?: "fixed" | "percent";
  depositPercent?: number;
  visible: boolean;
  topListed: boolean;
  cabins: string;
  practitioners: string;
  photo?: string;
  /** Mots que les clientes utilisent pour trouver cette prestation. */
  keywords?: string;
  description?: string;
  technique?: string;
  brand?: string;
  zone?: string;
};

export type CenterSourceSetting = {
  id: number;
  name: string;
  channel: string;
  color: string;
  visible: boolean;
  organic: boolean;
};

export type CenterProductSetting = {
  id: number;
  name: string;
  category: string;
  price: number;
  vatRate: number;
  stock: number;
  sku: string;
  visible: boolean;
};

export type CenterDepositLinkSetting = {
  id: number;
  name: string;
  url: string;
  message: string;
  active: boolean;
};

export type CenterExternalReview = {
  id: number;
  author: string;
  rating: number;
  source: string;
  date: string;
  comment: string;
  imported: boolean;
};

export type CenterPublicOffer = {
  id: number;
  title: string;
  serviceName: string;
  /** Catégorie marketplace héritée de la prestation. */
  categoryId?: string;
  oldPrice: number;
  price: number;
  tag: string;
  /** Rayon de la vitrine client. */
  shelf?: "bon-plan" | "offre-limitee" | "derniers-creneaux" | "pres-de-chez-vous";
  endsAt: string;
  /** Date de début YYYY-MM-DD. Avant cette date, l’offre n’est pas publique. */
  startsAt?: string;
  /** Heure de fin HH:mm, utilisée seulement si le minuteur est actif. */
  endsAtTime?: string;
  timerEnabled?: boolean;
  limitedSpots: number;
  /** Si vrai, 0 place retire l’offre. Sinon 0 signifie sans quota. */
  spotsTracked?: boolean;
  visible: boolean;
};

export type CenterLoyaltyPublic = {
  enabled: boolean;
  noShowEnabled: boolean;
  noShowPenalty: number;
};

export type CenterReviewAutomation = {
  enabled: boolean;
  emailSubject: string;
  emailDelayHours: number;
  loyaltyPointsReward: number;
};

export type StoredCenterSettings = {
  center?: {
    id?: string;
    name: string;
    legalName?: string;
    slug: string;
    city: string;
    address: string;
    postalCode?: string;
    phone: string;
    email: string;
    description: string;
    bookingMode: string;
    published: boolean;
    categories?: string[];
    profileColor?: string;
    socialLinks?: {
      instagram?: string;
      tiktok?: string;
      facebook?: string;
    };
  };
  services?: CenterServiceSetting[];
  serviceCategories?: string[];
  sources?: CenterSourceSetting[];
  products?: CenterProductSetting[];
  productCategories?: string[];
  depositLinks?: CenterDepositLinkSetting[];
  stripeConnected?: boolean;
  coverPreview?: string;
  coverPosition?: CoverPosition;
  logoPreview?: string;
  photoPreviews?: string[];
  externalReviews?: CenterExternalReview[];
  offers?: CenterPublicOffer[];
  loyalty?: CenterLoyaltyPublic;
  hours?: CenterDayHours[];
  reviewAutomation?: CenterReviewAutomation;
};

export const defaultCenterServices: CenterServiceSetting[] = [
  {
    id: 1,
    name: "Hydrafacial",
    category: "Soin du visage",
    color: "#06b6d4",
    price: 89,
    vatRate: 20,
    duration: 60,
    depositEnabled: true,
    depositAmount: 25,
    visible: true,
    topListed: true,
    cabins: "Cabine 3",
    practitioners: "Camille, Samantha",
  },
  {
    id: 2,
    name: "Épilation Laser",
    category: "Laser",
    color: "#2563eb",
    price: 120,
    vatRate: 20,
    duration: 45,
    depositEnabled: true,
    depositAmount: 30,
    visible: true,
    topListed: true,
    cabins: "Cabine 1",
    practitioners: "Samantha, Marie L.",
  },
  {
    id: 3,
    name: "Cryolipolyse",
    category: "Silhouette",
    color: "#8b5cf6",
    price: 180,
    onQuote: true,
    vatRate: 20,
    duration: 75,
    depositEnabled: false,
    depositAmount: 0,
    visible: true,
    topListed: false,
    cabins: "Cabine 2",
    practitioners: "Aurélie",
  },
];

export const defaultCenterSources: CenterSourceSetting[] = [
  {
    id: 1,
    name: "Organique",
    channel: "Bookea public",
    color: "bg-emerald-100 text-emerald-700",
    visible: true,
    organic: true,
  },
  {
    id: 2,
    name: "Facebook",
    channel: "Meta",
    color: "bg-blue-100 text-blue-700",
    visible: true,
    organic: false,
  },
  {
    id: 3,
    name: "Instagram",
    channel: "Meta",
    color: "bg-pink-100 text-pink-700",
    visible: true,
    organic: false,
  },
  {
    id: 4,
    name: "Google",
    channel: "Recherche",
    color: "bg-sky-100 text-sky-700",
    visible: true,
    organic: false,
  },
  {
    id: 5,
    name: "Site Web",
    channel: "Site",
    color: "bg-slate-100 text-slate-700",
    visible: true,
    organic: false,
  },
];

export const defaultCenterDepositLinks: CenterDepositLinkSetting[] = [
  {
    id: 1,
    name: "Acompte soin visage",
    url: "https://pay.bookeai.fr/acompte-visage",
    message:
      "Bonjour, voici le lien pour régler votre acompte soin visage et bloquer votre rendez-vous Bookea :",
    active: true,
  },
  {
    id: 2,
    name: "Acompte laser",
    url: "https://pay.bookeai.fr/acompte-laser",
    message:
      "Bonjour, voici le lien pour régler votre acompte laser et confirmer votre créneau :",
    active: true,
  },
  {
    id: 3,
    name: "Acompte cure",
    url: "https://pay.bookeai.fr/acompte-cure",
    message:
      "Bonjour, voici le lien pour régler l'acompte de votre cure et réserver vos séances :",
    active: true,
  },
];

export const defaultCenterProducts: CenterProductSetting[] = [
  {
    id: 1,
    name: "Sérum hydratant",
    category: "Produits visage",
    price: 39,
    vatRate: 20,
    stock: 18,
    sku: "HYD-001",
    visible: true,
  },
  {
    id: 2,
    name: "Crème post laser",
    category: "Produits corps",
    price: 29,
    vatRate: 20,
    stock: 12,
    sku: "LAS-002",
    visible: true,
  },
];

export const defaultExternalReviews: CenterExternalReview[] = [
  {
    id: 1,
    author: "Laura P.",
    rating: 5,
    source: "Google",
    date: "2026-07-18",
    comment:
      "Très bon accueil, explications claires et rendez-vous facile à prendre.",
    imported: true,
  },
  {
    id: 2,
    author: "Nadia A.",
    rating: 5,
    source: "Google",
    date: "2026-07-12",
    comment:
      "Centre propre, équipe douce et résultat visible dès la première séance.",
    imported: true,
  },
  {
    id: 3,
    author: "Emma B.",
    rating: 4,
    source: "Planity",
    date: "2026-07-05",
    comment: "Bon suivi après la séance et planning pratique.",
    imported: true,
  },
];

export const defaultCenterOffers: CenterPublicOffer[] = [
  {
    id: 1,
    title: "Hydrafacial découverte",
    serviceName: "Hydrafacial",
    oldPrice: 99,
    price: 49,
    tag: "Bon plan du moment",
    shelf: "bon-plan",
    endsAt: "2026-12-15",
    endsAtTime: "23:59",
    timerEnabled: true,
    limitedSpots: 8,
    visible: true,
  },
  {
    id: 2,
    title: "Laser jambes",
    serviceName: "Épilation Laser",
    oldPrice: 150,
    price: 99,
    tag: "Offre limitée",
    shelf: "offre-limitee",
    endsAt: "2026-12-08",
    endsAtTime: "20:00",
    timerEnabled: true,
    limitedSpots: 6,
    visible: true,
  },
  {
    id: 3,
    title: "Bilan minceur",
    serviceName: "Cryolipolyse",
    oldPrice: 0,
    price: 39,
    tag: "Derniers créneaux disponibles",
    shelf: "derniers-creneaux",
    endsAt: "2026-12-02",
    endsAtTime: "18:30",
    timerEnabled: true,
    limitedSpots: 3,
    visible: true,
  },
  {
    id: 4,
    title: "Soin visage près de chez vous",
    serviceName: "Hydrafacial",
    oldPrice: 89,
    price: 69,
    tag: "Près de chez vous",
    shelf: "pres-de-chez-vous",
    endsAt: "",
    timerEnabled: false,
    limitedSpots: 0,
    visible: true,
  },
];

export const defaultReviewAutomation: CenterReviewAutomation = {
  enabled: true,
  emailSubject: "Comment s'est passé votre rendez-vous ?",
  emailDelayHours: 2,
  loyaltyPointsReward: 25,
};

export function readCenterSettings(
  centerId?: string | null,
): StoredCenterSettings | null {
  if (typeof window === "undefined") {
    return null;
  }

  const id = centerId ?? readActiveCenterId();

  if (id) {
    const keyed = parseStoredSettings(
      window.localStorage.getItem(settingsStorageKey(id)),
    );
    if (keyed) {
      return keyed;
    }
  }

  const legacy = parseStoredSettings(
    window.localStorage.getItem(CENTER_SETTINGS_STORAGE_KEY),
  );

  if (!legacy) {
    return null;
  }

  const owner = window.localStorage.getItem(CENTER_SETTINGS_OWNER_KEY);
  if (id && owner && owner !== id) {
    return null;
  }

  return legacy;
}

export function mergeCenterSettings(
  nextSettings: StoredCenterSettings,
  options?: { emit?: boolean },
) {
  writeCenterSettingsSafe(nextSettings, options?.emit !== false);
}

export async function loadPublicCenterProfile() {
  try {
    const context = await getActiveCenterContext();
    const local = readCenterSettings(context.centerId);
    const supabase = createClient();
    const { data, error } = await supabase
      .from("centers")
      .select(CENTER_PROFILE_COLUMNS)
      .eq("id", context.centerId)
      .maybeSingle();

    if (error || !data) {
      return { centerId: context.centerId, settings: local };
    }

    const remote = storedSettingsFromCenterRow(data as CenterProfileRow);
    const hasRemotePublic = hasStoredPublicSettings(data.settings);
    const merged = mergeLocalAndRemote(local, remote, hasRemotePublic);
    // Une lecture met à jour le cache local. Elle n'est pas une modification
    // de réglages et ne doit donc jamais émettre bookea-center-settings-updated.
    writeCenterSettingsSafe(merged, false, context.centerId);

    return { centerId: context.centerId, settings: merged };
  } catch {
    const id = readActiveCenterId();
    return {
      centerId: id || "",
      settings: id ? readCenterSettings(id) : null,
    };
  }
}

async function readPublicCenterAsVisitor(column: "slug" | "public_slug", value: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    return null;
  }
  const query = new URLSearchParams({
    select: CENTER_PROFILE_COLUMNS,
    [column]: `eq.${value}`,
    public_profile_enabled: "eq.true",
    limit: "1",
  });
  try {
    const response = await fetch(`${url}/rest/v1/centers?${query.toString()}`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
      },
    });
    if (!response.ok) {
      return null;
    }
    const rows = (await response.json()) as CenterProfileRow[];
    return Array.isArray(rows) ? rows[0] ?? null : null;
  } catch {
    return null;
  }
}

export async function loadPublishedCenterProfile(slug: string) {
  const normalized = slug.trim().toLowerCase();

  if (!normalized) {
    return null;
  }

  const supabase = createClient();
  const bySlug = await supabase
    .from("centers")
    .select(CENTER_PROFILE_COLUMNS)
    .eq("slug", normalized)
    .eq("public_profile_enabled", true)
    .maybeSingle();

  let row = (bySlug.data ?? null) as CenterProfileRow | null;

  if (!row) {
    const byPublicSlug = await supabase
      .from("centers")
      .select(CENTER_PROFILE_COLUMNS)
      .eq("public_slug", normalized)
      .eq("public_profile_enabled", true)
      .maybeSingle();

    if (!byPublicSlug.error) {
      row = (byPublicSlug.data ?? null) as CenterProfileRow | null;
    }
  }

  if (!row) {
    row = await readPublicCenterAsVisitor("slug", normalized);
  }
  if (!row) {
    row = await readPublicCenterAsVisitor("public_slug", normalized);
  }

  if (!row) {
    return null;
  }

  const local = readCenterSettings();
  const localSlug = local?.center?.slug?.trim().toLowerCase();
  const sameCenter = Boolean(localSlug && localSlug === normalized);

  return mergeLocalAndRemote(
    sameCenter ? local : null,
    storedSettingsFromCenterRow(row),
    hasStoredPublicSettings(row.settings),
  );
}

export async function savePublicCenterProfile(
  nextSettings: StoredCenterSettings,
  expectedCenterId?: string,
) {
  const context = await getActiveCenterContext();
  if (expectedCenterId && expectedCenterId !== context.centerId) {
    throw new Error("Centre actif différent : réglages non enregistrés.");
  }
  writeCenterSettingsSafe(nextSettings, true, context.centerId);
  const supabase = createClient();
  const { data, error: readError } = await supabase
    .from("centers")
    .select("settings, slug")
    .eq("id", context.centerId)
    .maybeSingle();
  if (readError) {
    throw new Error(readError.message);
  }
  if (!data) {
    throw new Error("Centre introuvable : rien n'a été enregistré.");
  }

  const currentSettings = asRecord(data.settings);
  const currentSlug = asString(data?.slug, context.centerSlug);
  const nextSlug = sanitizeCenterSlug(nextSettings.center?.slug ?? "", currentSlug);
  const publicSettings = retainPublicMedia(
    withoutDataUrls(nextSettings),
    nextSettings,
    storedSettingsFromCenterRow({
      settings: currentSettings,
    } as CenterProfileRow),
  );

  const payload: Record<string, unknown> = {
    name: nextSettings.center?.name?.trim() || context.centerName,
    slug: nextSlug,
    public_slug: nextSlug,
    city: emptyToNull(nextSettings.center?.city),
    email: emptyToNull(nextSettings.center?.email),
    phone: emptyToNull(nextSettings.center?.phone),
    description: emptyToNull(nextSettings.center?.description),
    address_line1: emptyToNull(nextSettings.center?.address),
    postal_code: emptyToNull(nextSettings.center?.postalCode),
    theme_color: nextSettings.center?.profileColor || "#2563eb",
    public_profile_enabled: nextSettings.center?.published !== false,
    is_public: nextSettings.center?.published !== false,
    instagram_url: emptyToNull(nextSettings.center?.socialLinks?.instagram),
    facebook_url: emptyToNull(nextSettings.center?.socialLinks?.facebook),
    tiktok_url: emptyToNull(nextSettings.center?.socialLinks?.tiktok),
    settings: withSettingsBaseline({
      ...currentSettings,
      legal: {
        ...asRecord(currentSettings.legal),
        legalName: nextSettings.center?.legalName?.trim() || "",
      },
      public: publicSettings,
    }, currentSettings),
    updated_at: new Date().toISOString(),
  };

  let result = await supabase
    .from("centers")
    .update(payload)
    .eq("id", context.centerId)
    .select("id")
    .maybeSingle();

  if (result.error && isUnknownColumnError(result.error.message)) {
    result = await supabase
      .from("centers")
      .update({
        name: payload.name,
        slug: payload.slug,
        city: payload.city,
        email: payload.email,
        phone: payload.phone,
        description: payload.description,
        address_line1: payload.address_line1,
        postal_code: payload.postal_code,
        theme_color: payload.theme_color,
        public_profile_enabled: payload.public_profile_enabled,
        instagram_url: payload.instagram_url,
        facebook_url: payload.facebook_url,
        tiktok_url: payload.tiktok_url,
        settings: payload.settings,
        updated_at: payload.updated_at,
      })
      .eq("id", context.centerId)
      .select("id")
      .maybeSingle();
  }

  if (
    result.error &&
    isSlugConflict(result.error.message) &&
    nextSlug !== currentSlug
  ) {
    result = await supabase
      .from("centers")
      .update({
        ...payload,
        slug: currentSlug,
        public_slug: currentSlug,
      })
      .eq("id", context.centerId)
      .select("id")
      .maybeSingle();

    if (!result.error && result.data?.id) {
      writeCenterSettingsSafe(
        {
          ...nextSettings,
          center: nextSettings.center
            ? { ...nextSettings.center, slug: currentSlug }
            : nextSettings.center,
        },
        true,
        context.centerId,
      );
    }
  }

  if (result.error) {
    throw new Error(result.error.message);
  }

  if (!result.data?.id) {
    throw new Error(
      "Enregistrement refusé. Seul un gérant du centre peut modifier la fiche publique.",
    );
  }

  return { centerId: context.centerId };
}

const CENTER_PROFILE_COLUMNS =
  "id,name,slug,city,email,phone,description,address_line1,postal_code,theme_color,public_profile_enabled,instagram_url,facebook_url,tiktok_url,settings";

type CenterProfileRow = {
  id?: string | null;
  address_line1?: string | null;
  city?: string | null;
  description?: string | null;
  email?: string | null;
  facebook_url?: string | null;
  instagram_url?: string | null;
  name?: string | null;
  phone?: string | null;
  postal_code?: string | null;
  public_profile_enabled?: boolean | null;
  settings?: unknown;
  slug?: string | null;
  theme_color?: string | null;
  tiktok_url?: string | null;
};

function writeCenterSettingsSafe(
  nextSettings: StoredCenterSettings,
  emit = true,
  centerId?: string | null,
) {
  if (typeof window === "undefined") {
    return;
  }

  const id = centerId ?? readActiveCenterId();
  const previous = readCenterSettings(id);
  const merged = { ...(previous ?? {}), ...nextSettings };
  const key = settingsStorageKey(id);
  const plan = centerSettingsWritePlan(previous, merged, emit);

  if (!plan.write) {
    return;
  }

  try {
    window.localStorage.setItem(key, JSON.stringify(merged));
    if (id) {
      window.localStorage.setItem(CENTER_SETTINGS_OWNER_KEY, id);
    }
  } catch {
    try {
      window.localStorage.setItem(key, JSON.stringify(withoutDataUrls(merged)));
      if (id) {
        window.localStorage.setItem(CENTER_SETTINGS_OWNER_KEY, id);
      }
    } catch {
      // Keep the in-memory save path even if the browser cache is full.
    }
  }

  if (plan.emit) {
    window.dispatchEvent(new Event("bookea-center-settings-updated"));
  }
}

function storedSettingsFromCenterRow(row: CenterProfileRow): StoredCenterSettings {
  const publicSettings = asRecord(asRecord(row.settings).public);
  const fromJsonCenter = asRecord(publicSettings.center);
  const socialLinks = asRecord(fromJsonCenter.socialLinks);

  return {
    center: {
      id: asString(row.id),
      name: asString(row.name, asString(fromJsonCenter.name)),
      legalName: asString(
        asRecord(asRecord(row.settings).legal).legalName,
        asString(fromJsonCenter.legalName),
      ),
      slug: asString(row.slug, asString(fromJsonCenter.slug)),
      city: asString(row.city, asString(fromJsonCenter.city)),
      address: asString(row.address_line1, asString(fromJsonCenter.address)),
      postalCode: asString(row.postal_code, asString(fromJsonCenter.postalCode)),
      phone: asString(row.phone, asString(fromJsonCenter.phone)),
      email: asString(row.email, asString(fromJsonCenter.email)),
      description: asString(row.description, asString(fromJsonCenter.description)),
      bookingMode: asString(
        fromJsonCenter.bookingMode,
        "Réservation avec acompte selon prestation",
      ),
      published: row.public_profile_enabled !== false,
      categories: asStringArray(fromJsonCenter.categories),
      profileColor: asString(
        row.theme_color,
        asString(fromJsonCenter.profileColor, "#2563eb"),
      ),
      socialLinks: {
        instagram: asString(row.instagram_url, asString(socialLinks.instagram)),
        facebook: asString(row.facebook_url, asString(socialLinks.facebook)),
        tiktok: asString(row.tiktok_url, asString(socialLinks.tiktok)),
      },
    },
    services: asArray(publicSettings.services),
    serviceCategories: asStringArray(publicSettings.serviceCategories),
    sources: asArray(publicSettings.sources),
    products: asArray(publicSettings.products),
    productCategories: asStringArray(publicSettings.productCategories),
    depositLinks: asArray(publicSettings.depositLinks),
    stripeConnected: stripeConnectedFromSettings(row.settings, publicSettings),
    coverPreview: asOptionalString(publicSettings.coverPreview),
    coverPosition: parseCoverPosition(publicSettings.coverPosition),
    logoPreview: asOptionalString(publicSettings.logoPreview),
    photoPreviews: asStringArray(publicSettings.photoPreviews),
    externalReviews: asArray(publicSettings.externalReviews),
    offers: asArray(publicSettings.offers),
    loyalty: parseLoyaltyPublic(asRecord(asRecord(row.settings).loyalty)),
    hours: explicitCenterHours(row.settings) ?? undefined,
    reviewAutomation: Object.keys(asRecord(publicSettings.reviewAutomation))
      .length
      ? (asRecord(publicSettings.reviewAutomation) as CenterReviewAutomation)
      : undefined,
  };
}

function mergeLocalAndRemote(
  local: StoredCenterSettings | null,
  remote: StoredCenterSettings,
  remotePublicSaved: boolean,
): StoredCenterSettings {
  if (!remotePublicSaved && local) {
    return {
      ...remote,
      ...local,
      center: {
        ...remote.center,
        ...local.center,
        categories: Array.isArray(local.center?.categories)
          ? local.center.categories
          : remote.center?.categories,
        socialLinks: {
          ...remote.center?.socialLinks,
          ...local.center?.socialLinks,
        },
      } as StoredCenterSettings["center"],
    };
  }

  return {
    ...local,
    ...remote,
    center: remote.center
      ? {
          ...local?.center,
          ...remote.center,
          categories: Array.isArray(remote.center.categories)
            ? remote.center.categories
            : local?.center?.categories,
          socialLinks: {
            ...local?.center?.socialLinks,
            ...remote.center.socialLinks,
          },
        }
      : local?.center,
    ...mergePublicMedia(local, remote),
    services: mergeCatalogByName(remote.services, local?.services),
    serviceCategories: remote.serviceCategories ?? local?.serviceCategories,
    sources: remote.sources ?? local?.sources,
    products: mergeCatalogByName(remote.products, local?.products),
    productCategories: remote.productCategories ?? local?.productCategories,
    depositLinks: remote.depositLinks ?? local?.depositLinks,
    externalReviews: remote.externalReviews ?? local?.externalReviews,
    offers: remote.offers ?? local?.offers,
    reviewAutomation: remote.reviewAutomation ?? local?.reviewAutomation,
    stripeConnected: remote.stripeConnected ?? local?.stripeConnected,
  };
}

function stripeConnectedFromSettings(
  settings: unknown,
  publicSettings: Record<string, unknown>,
) {
  const stripe = asRecord(asRecord(settings).stripe);
  if (stripe.chargesEnabled === true) {
    return true;
  }
  if (stripe.chargesEnabled === false || stripe.accountId) {
    return false;
  }
  if (typeof publicSettings.stripeConnected === "boolean") {
    return publicSettings.stripeConnected;
  }
  return undefined;
}

function hasStoredPublicSettings(settings: unknown) {
  return Object.keys(asRecord(asRecord(settings).public)).length > 0;
}

function withoutDataUrls(settings: StoredCenterSettings): StoredCenterSettings {
  return {
    ...settings,
    coverPreview: persistableMediaUrl(settings.coverPreview),
    logoPreview: persistableMediaUrl(settings.logoPreview),
    photoPreviews: (settings.photoPreviews ?? [])
      .map((src) => persistableMediaUrl(src))
      .filter(Boolean),
    services: settings.services?.map((service) => ({
      ...service,
      photo: persistableMediaUrl(service.photo) || undefined,
    })),
  };
}

function sanitizeCenterSlug(value: string, fallback: string) {
  const slug = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);

  return slug || fallback;
}

function isUnknownColumnError(message: string) {
  return /column|schema cache|could not find/i.test(message);
}

function isSlugConflict(message: string) {
  return /duplicate|unique|slug/i.test(message);
}

function parseLoyaltyPublic(value: Record<string, unknown>): CenterLoyaltyPublic {
  const penalty = Number(value.noShowPenalty);
  return {
    enabled: value.enabled === true,
    noShowEnabled: value.noShowEnabled === true,
    noShowPenalty: Number.isFinite(penalty) ? penalty : 0,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray<T>(value: unknown): T[] | undefined {
  return Array.isArray(value) ? (value as T[]) : undefined;
}

export function mergeCatalogByName<T extends { name?: string }>(
  remote?: T[] | null,
  local?: T[] | null,
): T[] | undefined {
  if (!remote?.length) {
    return local ?? undefined;
  }
  if (!local?.length) {
    return remote;
  }

  const seen = new Set(
    remote
      .map((item) => String(item.name || "").trim().toLowerCase())
      .filter(Boolean),
  );
  const extras = local.filter((item) => {
    const key = String(item.name || "").trim().toLowerCase();
    return Boolean(key) && !seen.has(key);
  });
  const localByName = new Map(
    local
      .map((item) => [String(item.name || "").trim().toLowerCase(), item] as const)
      .filter(([key]) => key),
  );
  const mergedRemote = remote.map((item) => {
    const localItem = localByName.get(String(item.name || "").trim().toLowerCase());
    if (!localItem) {
      return item;
    }
    const remotePhoto = (item as { photo?: string }).photo;
    const localPhoto = (localItem as { photo?: string }).photo;
    return {
      ...localItem,
      ...item,
      photo: remotePhoto || localPhoto,
    };
  });

  return extras.length > 0 ? [...mergedRemote, ...extras] : mergedRemote;
}

function asStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : undefined;
}

function asString(value: unknown, fallback = "") {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function asOptionalString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function parseCoverPosition(value: unknown): CoverPosition | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as { x?: unknown; y?: unknown };
  if (typeof record.x !== "number" && typeof record.y !== "number") {
    return undefined;
  }
  return normalizeCoverPosition({
    x: typeof record.x === "number" ? record.x : 50,
    y: typeof record.y === "number" ? record.y : 50,
  });
}

function emptyToNull(value?: string) {
  const trimmed = value?.trim() ?? "";
  return trimmed || null;
}

export function getServiceNames(settings: StoredCenterSettings | null) {
  return getCenterServices(settings).map((service) => service.name);
}

export function getCenterServices(settings?: StoredCenterSettings | null) {
  const stored = settings === undefined ? readCenterSettings() : settings;
  const services = (stored?.services ?? defaultCenterServices).filter(
    (service) => service.visible !== false,
  );

  return sortServicesByCategory(
    services,
    mergeServiceCategories(stored?.serviceCategories, stored?.services),
  );
}

export function getCenterProducts(settings?: StoredCenterSettings | null) {
  const stored = settings === undefined ? readCenterSettings() : settings;
  const products = (stored?.products ?? defaultCenterProducts).filter(
    (product) => product.visible !== false,
  );

  return sortServicesByCategory(
    products,
    mergeProductCategories(stored?.productCategories, stored?.products),
  );
}

export function formatCenterServicePrice(service: {
  onQuote?: boolean;
  price: number;
}) {
  return service.onQuote ? "Sur devis" : `${service.price} €`;
}

export function addCenterService(input: {
  duration?: number;
  name: string;
}) {
  const name = input.name.trim();
  const duration = input.duration && input.duration > 0 ? input.duration : 60;
  const existing = readCenterSettings()?.services ?? defaultCenterServices;
  const already = existing.find(
    (service) => service.name.trim().toLowerCase() === name.toLowerCase()
  );

  if (already) {
    if (already.visible === false) {
      const nextServices = existing.map((service) =>
        service.id === already.id ? { ...service, visible: true } : service
      );
      mergeCenterSettings({ services: nextServices });
      persistCenterSettingsCatalog();
      return { ...already, visible: true };
    }

    return already;
  }

  const nextService: CenterServiceSetting = {
    id: Date.now(),
    name,
    category:
      mergeServiceCategories(readCenterSettings()?.serviceCategories, existing)[0] ??
      "Soin",
    color: "#2563eb",
    price: 0,
    onQuote: false,
    vatRate: 20,
    duration,
    depositEnabled: false,
    depositAmount: 0,
    visible: true,
    topListed: false,
    cabins: "Toutes",
    practitioners: "Toutes",
  };

  mergeCenterSettings({ services: [nextService, ...existing] });
  persistCenterSettingsCatalog();

  return nextService;
}

function persistCenterSettingsCatalog() {
  const settings = readCenterSettings();
  if (!settings) {
    return;
  }

  void savePublicCenterProfile(settings).catch(() => null);
}

export function getSourceNames(settings: StoredCenterSettings | null) {
  return (settings?.sources ?? defaultCenterSources)
    .filter((source) => source.visible)
    .map((source) => source.name);
}
