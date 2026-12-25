const LANGUAGES = ["si", "ta", "en", "hi", "fr", "es", "ar"];
const INTENTIONS = ["long_term", "short_term", "friendship", "figuring_out"];

function cleanCity(value) {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/u.test(value) || value.length > 80) return undefined;
  return value.normalize("NFC").trim().replace(/\s+/gu, " ") || null;
}

function profileDiscoveryFields(body) {
  const fields = {};
  if (body.city !== undefined) {
    const city = cleanCity(body.city);
    if (city === undefined) return { error: "Enter a city name of up to 80 characters." };
    fields.city = city;
  }
  if (body.languages !== undefined) {
    const languages = body.languages;
    if (!Array.isArray(languages) || languages.length > LANGUAGES.length ||
        languages.some(language => !LANGUAGES.includes(language))) {
      return { error: "Choose languages from the list." };
    }
    fields.languages = [...new Set(languages)];
  }
  if (body.relationship_intention !== undefined) {
    const intention = body.relationship_intention;
    if (intention !== null && !INTENTIONS.includes(intention)) return { error: "Choose a relationship intention from the list." };
    fields.relationship_intention = intention;
  }
  return { fields };
}

const FILTER_KEYS = ["min_age", "max_age", "city", "language", "relationship_intention"];

function parseFilters(input, saved = {}, query = false) {
  const filters = {};
  for (const key of FILTER_KEYS) {
    filters[key] = input[key] === undefined ? saved[key] ?? null : input[key];
    if (query && filters[key] === "") filters[key] = null;
  }
  for (const key of ["min_age", "max_age"]) {
    if (query && typeof filters[key] === "string" && /^\d{2}$/.test(filters[key])) filters[key] = Number(filters[key]);
    const age = filters[key];
    if (age !== null && (!Number.isInteger(age) || age < 18 || age > 99)) {
      return { error: "Enter an age between 18 and 99." };
    }
  }
  if (filters.min_age !== null && filters.max_age !== null && filters.min_age > filters.max_age) {
    return { error: "Minimum age must be at or below maximum age." };
  }
  filters.city = cleanCity(filters.city);
  if (filters.city === undefined) return { error: "Enter a city name of up to 80 characters." };
  if (filters.language !== null && !LANGUAGES.includes(filters.language)) return { error: "Choose a language from the list." };
  if (filters.relationship_intention !== null && !INTENTIONS.includes(filters.relationship_intention)) {
    return { error: "Choose a relationship intention from the list." };
  }
  return { filters };
}

module.exports = { INTENTIONS, LANGUAGES, parseFilters, profileDiscoveryFields };
