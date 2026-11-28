export type MarketplaceCategory = {
  slug: string;
  title: string;
  aliases: string[];
  photo: string;
};

export type MarketplacePage = {
  ok: boolean;
  category: MarketplaceCategory | null;
  city: string;
  query: string;
  offers: Array<{
    id: string;
    title: string;
    service: string;
    center: string;
    city: string;
    price: number;
    oldPrice: number;
    photo: string;
    badge: string;
    categorySlug: string;
    spots: number;
  }>;
  slots: Array<{
    id: string;
    label: string;
    sort: number;
    service: string;
    center: string;
    city: string;
    categorySlug: string;
  }>;
  services: Array<{
    id: string;
    name: string;
    category: string;
    categorySlug: string;
    price: number;
    photo: string;
    center: string;
    city: string;
    duration: number;
    bookings?: number;
  }>;
  popular: MarketplacePage["services"];
  seeAllHref: string;
};

export function marketplaceCategories(): MarketplaceCategory[];
export function categoryBySlug(slug: string): MarketplaceCategory | null;
export function categorySlugForLabel(label: string): string;
export function offerIsActive(
  offer: {
    visible?: boolean;
    startsAt?: string;
    timerEnabled?: boolean;
    endsAt?: string;
    endsAtTime?: string;
    spotsTracked?: boolean;
    limitedSpots?: number;
  },
  now?: number,
): boolean;
export function buildMarketplace(input: {
  centers?: Array<{
    name: string;
    city?: string;
    hours?: Array<{ weekday: number; startTime: string; closed?: boolean }>;
    services?: Array<{
      id?: number;
      name: string;
      category?: string;
      price?: number;
      visible?: boolean;
      photo?: string;
      duration?: number;
    }>;
    offers?: Array<Record<string, unknown>>;
  }>;
  bookings?: Array<{
    treatment?: string;
    service?: string;
    status?: string;
    at?: string;
    appointment_date?: string;
    center?: string;
    city?: string;
  }>;
  category?: string;
  city?: string;
  query?: string;
  now?: number;
}): MarketplacePage;
