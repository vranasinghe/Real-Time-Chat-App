export const LANGUAGE_LABELS: Record<string, string> = {
  si: "සිංහල",
  ta: "தமிழ்",
  en: "English",
  hi: "हिन्दी",
  fr: "Français",
  es: "Español",
  ar: "العربية",
};

export interface DiscoveryFilters {
  min_age: number | null;
  max_age: number | null;
  city: string | null;
  language: string | null;
  relationship_intention: string | null;
}

export const EMPTY_FILTERS: DiscoveryFilters = {
  min_age: null,
  max_age: null,
  city: null,
  language: null,
  relationship_intention: null,
};

export function filterQuery(filters: DiscoveryFilters): string {
  return new URLSearchParams(Object.entries(filters).map(([key, value]) => [key, value == null ? "" : String(value)])).toString();
}
