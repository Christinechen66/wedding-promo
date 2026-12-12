const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "could",
  "do", "does", "for", "from", "get", "have", "here", "how", "i", "if",
  "in", "into", "is", "it", "its", "me", "my", "of", "on", "or", "our",
  "please", "should", "tell", "that", "the", "their", "there", "they",
  "this", "to", "us", "was", "we", "what", "when", "where", "which",
  "who", "will", "with", "would", "you", "your"
]);

const SYNONYM_MAP = {
  heels: "heel",
  shoes: "shoe",
  footwear: "shoe",
  boots: "shoe",
  clothes: "attire",
  outfit: "attire",
  dressed: "attire",
  lawn: "grass",
  field: "grass",
  ground: "grass",
  cabins: "cabin",
  cottages: "cottage",
  lodging: "accommodation",
  accommodations: "accommodation",
  bedrooms: "bedroom",
  rooms: "room",
  sleep: "overnight",
  sleeping: "overnight",
  staying: "stay",
  stays: "stay",
  foods: "food",
  meals: "meal",
  dinners: "dinner",
  caterer: "catering",
  caterers: "catering",
  drinks: "drink",
  beverages: "drink",
  champagne: "alcohol",
  liquor: "alcohol",
  flowers: "flower",
  floral: "flower",
  florals: "flower",
  bouquet: "flower",
  photos: "photo",
  pictures: "photo",
  photographers: "photographer",
  vendors: "vendor",
  suppliers: "supplier",
  celebrants: "celebrant",
  minister: "officiant",
  pastor: "officiant",
  raining: "rain",
  rainy: "rain",
  storm: "rain",
  storms: "rain",
  snowing: "snow",
  snowy: "snow",
  windy: "wind",
  seasons: "season",
  tents: "tent",
  prices: "price",
  costs: "cost",
  rates: "rate",
  fees: "fee",
  quotes: "quote",
  dates: "date",
  booking: "book",
  booked: "book",
  reserving: "reserve",
  reservation: "reserve",
  guests: "guest",
  attending: "guest",
  attendees: "guest",
  directions: "direction",
  driving: "drive",
  airports: "airport",
  flights: "airport",
  pets: "pet",
  dogs: "dog",
  cats: "pet",
  animals: "animal",
  children: "child",
  kids: "kid",
  disabled: "accessibility",
  handicap: "accessibility",
  wheelchairs: "wheelchair",
  cars: "car",
  vehicles: "car",
  hours: "hour",
  times: "hour",
  policies: "policy",
  rules: "rule",
  proposals: "proposal",
  stars: "star",
  weddings: "wedding",
  ceremonies: "ceremony",
  packages: "package",
  inclusions: "inclusion",
  included: "include"
};

export function stemToken(word) {
  if (SYNONYM_MAP[word]) return SYNONYM_MAP[word];
  if (word.length > 4 && word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.length > 4 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 3 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

export function tokenize(text) {
  const raw = String(text || "").toLowerCase().match(/[a-z0-9]+/g) || [];
  return raw.filter(w => !STOP_WORDS.has(w)).map(stemToken);
}

/**
 * Selects top-scoring backend knowledge entries for a guest question.
 * Keeps prompt size bounded as the knowledge base grows.
 */
export function selectKnowledgeForQuestion(question, entries, limit = 5) {
  const normalized = String(question || "").toLowerCase().trim();
  const tokens = tokenize(normalized);
  if (!tokens.length) return [];

  const scored = entries.map(entry => {
    let score = 0;

    for (const phrase of entry.phrases || []) {
      if (normalized.includes(phrase)) score += 5;
    }

    const matchedTerms = new Set();
    for (const kw of entry.keywords || []) {
      const stemmedKw = stemToken(kw.term);
      if (tokens.includes(stemmedKw) || tokens.includes(kw.term)) {
        if (!matchedTerms.has(stemmedKw)) {
          score += kw.weight;
          matchedTerms.add(stemmedKw);
        }
      }
    }

    const qTokens = new Set(tokenize(entry.question));
    for (const t of tokens) {
      if (qTokens.has(t) && !matchedTerms.has(t)) score += 1;
    }

    return { entry, score };
  });

  return scored
    .filter(item => item.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
