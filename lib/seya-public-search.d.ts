export const UNMATCHED_STORAGE_KEY: string;

export type SeyaSearchCard = {
  action: "slot" | "offer" | "offers" | "fiche";
  title?: string;
  service?: string;
  center?: string;
  city?: string;
  distanceKm?: number | null;
  when?: string;
  slot?: string;
  button: string;
  href?: string;
};

export type SeyaSearchReply = {
  text: string;
  cards: SeyaSearchCard[];
  state: Record<string, unknown>;
  unmatched: { query: string } | null;
  misses: Array<{ key: string; query: string; count: number }>;
};

export function replyPublicSeya(input: {
  text: string;
  catalog?: Array<Record<string, unknown>>;
  context?: Record<string, unknown>;
  state?: Record<string, unknown>;
  now?: number;
  taken?: Array<{ center?: string; service?: string; slot?: string }>;
  misses?: Array<{ key: string; query: string; count: number }>;
}): SeyaSearchReply;

export function suggestServiceMeta(service: {
  name?: string;
}): { keywords: string; category: string } | null;

export function rememberUnmatched(
  list: Array<{ key: string; query: string; count: number }>,
  query: string,
): Array<{ key: string; query: string; count: number }>;

export function serviceSearchDocument(service: Record<string, unknown>): string;
