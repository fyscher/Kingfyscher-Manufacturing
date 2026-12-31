// Upland collections come from the Developers API (GET /collections) with their
// requirement as an English sentence ("Own 3 properties on Park Ave. in
// Manhattan"). This turns each sentence into a rule we can test a property
// against. Anything we can't read confidently is marked unsupported rather
// than guessed: a wrong match would mean a wrong recommendation.

const WORDS = {
  AVENUE: "AVE", STREET: "ST", BOULEVARD: "BLVD", DRIVE: "DR", ROAD: "RD", PLACE: "PL",
  LANE: "LN", COURT: "CT", TERRACE: "TER", PARKWAY: "PKWY", HIGHWAY: "HWY", EXPRESSWAY: "EXPY",
  SQUARE: "SQ", CIRCLE: "CIR", TRAIL: "TRL", CRESCENT: "CRES", ALLEY: "ALY", PLAZA: "PLZ",
  WEST: "W", EAST: "E", NORTH: "N", SOUTH: "S", SAINT: "ST", MOUNT: "MT",
};

/** Upper case, no punctuation, single spaces. */
const norm = s =>
  (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[.,'’]/g, "").replace(/\s+/g, " ").trim();

/** "West 8th Avenue" and "W 8TH AVE" both become "W 8TH AVE". */
const normStreet = s => norm(s).split(" ").map(w => WORDS[w] || w).join(" ");

/**
 * The street part of a property address. Handles "1467 28TH AVE",
 * "RUA MARTINS LAGE, 88B" and "12-14 MAIN ST": number-like tokens are dropped
 * and, with a comma, the first segment that has a real word wins.
 */
// Words that mean "street" on their own. When one is all that's left after
// dropping numbers, the number is the street's name: in Turkish addresses
// "63/4 SOKAK 4" is house 4 on 63/4 Sokak, a different street from "61 SOKAK".
const BARE_STREET_WORDS = new Set(["SOKAK", "SOKAGI", "SK", "CADDE", "CADDESI", "CD", "BULVAR", "BULVARI", "STREET", "ST", "AVENUE", "AVE", "ROAD", "RD"]);

function streetOf(address) {
  const isNumberish = t => /^\d+[A-Z]?$|^\d+-\d+[A-Z]?$|^\d+\/\d+[A-Z]?$/.test(t);
  // Split before norm(): norm() drops commas, so "CALLE MAYOR, 4A, CENTRO" would
  // otherwise come out as "CALLE MAYOR CENTRO", with the district glued on.
  const segments = (address || "").split(",").map(norm).filter(Boolean);
  for (const seg of segments) {
    const tokens = seg.split(" ").filter(Boolean);
    const words = tokens.filter(t => !isNumberish(t));
    if (!words.length) continue;
    if (words.length === 1 && BARE_STREET_WORDS.has(words[0])) {
      const at = tokens.indexOf(words[0]);
      return normStreet(tokens.slice(0, at + 1).join(" ")); // keep the number that names the street
    }
    return normStreet(words.join(" "));
  }
  return "";
}

const CITY_ALIASES = { SF: "SAN FRANCISCO", NYC: "MANHATTAN", LA: "LOS ANGELES", KC: "KANSAS CITY", "WASHINGTON DC": "WASHINGTON" };

/**
 * Neighborhood comparison ignores spaces and hyphens ("Haight-Ashbury" =
 * "HAIGHT ASHBURY", "Sea Cliff" = "SEACLIFF") and reads San/Santa/Santo/Sant
 * as "S.", the way the catalog abbreviates them ("San Frediano" = "S. FREDIANO",
 * "Sant'Elena" = "SANT ELENA").
 */
const placeKey = s => norm((s || "").replace(/['’]/g, " ")).replace(/\b(SAN|SANTA|SANTO|SANT)\b/g, "S").replace(/[-\s]/g, "");

// How Upland matches a street collection, read off the chain (n21: properties
// it accepted into each collection, Jul to Dec 2026):
// - a direction prefix the rule doesn't name still counts ("Broad St." took
//   S BROAD ST and N BROAD ST), but one the rule names is required ("West 13th
//   Avenue" only ever took W 13TH AV);
// - a trailing direction or unit still counts (PARK AVE S and PARK AVENUE SOUTH
//   for Park Ave, QUEENS RD CENTRAL, BROADWAY STE, VAN NESS AVE APT);
// - AV, AVE and AVENIDA are the same word, and so are a mid-name SAN and S
//   (BORGO S FREDIANO for Borgo San Frediano);
// - an address that leaves off the street type still counts (W GRAND RIVER for
//   Grand River Ave., GRATIOT for Gratiot Ave. in Detroit), unless the bare name
//   could be another of the city's collection streets: none of the 287 bare
//   GRAND, W GRAND and E GRAND addresses ever went into Detroit's Grand Blvd.,
//   which shares GRAND with Grand River Ave. (see parseCollections).
const DIRECTIONS = new Set(["N", "S", "E", "W", "NE", "NW", "SE", "SW"]);
const STREET_TAIL = new Set([...DIRECTIONS, "CENTRAL", "APT", "UNIT", "STE", "SUITE", "#", "EXT", "REAR", "FL", "BLDG", "LOT", "SPC", "RM"]);
const STREET_TYPES = new Set(["ST", "AVE", "BLVD", "DR", "RD", "PL", "LN", "CT", "TER", "PKWY", "HWY", "EXPY", "SQ", "CIR", "TRL", "CRES", "ALY", "PLZ", "WAY"]);
// Only past a street's first word: a leading S is a direction ("S BROAD ST").
const canonStreet = tokens => tokens
  .map((t, i) => (t === "AV" || t === "AVENIDA" ? "AVE" : i > 0 && /^(SAN|SANTA|SANTO|SANT)$/.test(t) ? "S" : t));

/** Does a property's street (from streetOf) count toward a collection's street (from the rule)? */
function streetMatches(ruleStreet, propStreet, allowBare = true) {
  if (!ruleStreet || !propStreet) return false;
  const wantRaw = ruleStreet.split(" ").filter(Boolean);
  const haveRaw = propStreet.split(" ").filter(Boolean);
  const skip = !DIRECTIONS.has(wantRaw[0]) && DIRECTIONS.has(haveRaw[0]) && haveRaw.length > wantRaw.length - 1 ? 1 : 0;
  const want = canonStreet(wantRaw);
  const body = canonStreet(haveRaw.slice(skip));
  if (body.length === want.length - 1 && STREET_TYPES.has(want[want.length - 1])) {
    return allowBare && body.length > 0 && body.every((t, j) => t === want[j]); // street type left off the address
  }
  for (let j = 0; j < want.length; j++) if (body[j] !== want[j]) return false;
  const rest = body.slice(want.length);
  return rest.length === 0 || STREET_TAIL.has(rest[0]) || rest[0].length === 1;
}

// Everyday names a collection uses for a street the catalog spells out in full.
const STREET_ALIASES = { "EL CAMINO": "EL CAMINO REAL" }; // Santa Clara

/**
 * The street(s) a street rule names. "X, Y or Z", "either X or Y" and
 * "X (address must be either N X or S X)" list several. Part of a street
 * ("47th St. between 5th and 6th Ave", "the crooked part of Lombard St.") or a
 * street limited to an area ("Rodeo Dr. in Beverly Hills") can't be read from
 * an address, so those return null.
 */
function streetsOf(raw) {
  const listed = /\(([^)]*\bor\b[^)]*)\)\s*$/i.exec(raw);
  let body = listed ? listed[1].replace(/^\s*address must be\s*/i, "") : raw;
  body = body.replace(/^\s*either\s+/i, "");
  const parts = (/\sor\s/i.test(body) ? body.split(/,\s*|\s+or\s+/i) : [body])
    .map(normStreet).filter(Boolean).map(p => STREET_ALIASES[p] || p);
  return parts.length && !parts.some(p => /\b(BETWEEN|PART OF|IN)\b/.test(p)) ? parts : null;
}

// "in the Wisconsin Ave NW" / "in the Rue de la Republique" name a street, not an area.
const STREET_HINT = /(^| )(AVE|ST|BLVD|DR|RD|PL|LN|CT|WAY|PKWY|HWY|RUE|AV|AVENIDA|RUA)( |$)/;

// Regions for the "Nomad" collections. Upland doesn't publish these lists, so
// they are our reading of the collection names (INFERRED) and every result
// that uses one says so. Confirmed by Upland accepting them in Fyscher's own
// collections (2026-11-02): Central = Nashville, Detroit; East = Washington,
// Brooklyn, Queens; West = Los Angeles, South Lake Tahoe. Las Vegas (NV) and
// Park City (UT) sit west of the central states and aren't coastal, so they
// count toward no regional Nomad, and Turkey isn't European Nomad (Fyscher's calls).
const REGIONS = {
  "SOUTH AMERICAN": c => ["BR", "AR", "CO", "CL", "PE", "UY"].includes(c.countryName),
  EUROPEAN: c => ["UK", "FR", "PT", "IT", "DE", "SP", "NL"].includes(c.countryName), // not TR (Fyscher, 2026-11-02)
  "EAST COAST": c => c.countryName === "US" && ["NY", "NJ", "FL", "MD", "D.C."].includes(c.stateName),
  "WEST COAST": c => c.countryName === "US" && ["CA", "WA", "OR"].includes(c.stateName),
  CENTRAL: c => c.countryName === "US" && ["IL", "MO", "TX", "OH", "MI", "LA", "TN", "NE"].includes(c.stateName),
};

const COUNT = "(?:any )?(\\d+|an?)";
const PROPS = "propert(?:y|ies)";

/**
 * Parse one Developers API collection into a rule.
 * ctx: { citiesById: Map<id, city>, neighborhoodsByCity: Map<cityId, [{id, name}]> }
 */
function parseCollection(col, ctx) {
  const base = { collectionId: col.id, name: col.name, amount: col.amount, boost: col.yieldBoost,
    reward: col.oneTimeReward, rarity: col.rarityLevel, cityId: col.cityId, requirements: col.requirements };
  const text = (col.requirements || "").trim().replace(/\s+/g, " ").replace(/\.$/, "");
  const lower = text.toLowerCase();
  const city = col.cityId != null ? ctx.citiesById.get(col.cityId) : null;
  const unsupported = reason => ({ ...base, type: "unsupported", reason });

  if (/curated|designed by|historic/.test(lower)) return unsupported("curated list of specific properties");

  let m;
  if (col.cityId == null) {
    if (new RegExp(`^own ${COUNT} ${PROPS} in upland$`, "i").test(text)) return { ...base, type: "any" };
    if (/in the same city$/i.test(text)) return { ...base, type: "sameCity" };
    if (/on the same street$/i.test(text)) return { ...base, type: "sameStreet" };
    if (/different countries$/i.test(text)) return { ...base, type: "distinct", by: "country", region: null };
    if ((m = /in \d+ different (.+?) cities(?: in .+)?$/i.exec(text)) ||
        (m = /in \d+ different cities (?:on|in) the (.+?) cities?$/i.exec(text))) {
      const key = Object.keys(REGIONS).find(k => norm(m[1]).replace(/ CITIES$/, "").includes(k));
      return key ? { ...base, type: "distinct", by: "city", region: key, inferred: true }
        : unsupported(`unknown region "${m[1]}"`);
    }
    if (/in \d+ different cities$/i.test(text)) return { ...base, type: "distinct", by: "city", region: null };
    return unsupported("cross-city rule we can't read");
  }
  if (!city) return unsupported(`unknown city id ${col.cityId}`);

  // Only "properties" count; "Own 2 Distilleries" names a curated building type.
  if (!new RegExp(`^own ${COUNT} ${PROPS} (on|in) `, "i").test(text)) return unsupported("not a plain property rule");

  const cityNames = new Set([norm(city.name), ...Object.entries(CITY_ALIASES).filter(([, v]) => v === norm(city.name)).map(([k]) => k)]);
  const stripCity = s => {
    const parts = s.split(/ in /i);
    return parts.length > 1 && cityNames.has(norm(parts[parts.length - 1])) ? parts.slice(0, -1).join(" in ") : s;
  };

  const streetRule = (raw, extra = {}) => {
    const streets = streetsOf(raw);
    if (!streets) return unsupported("only part of a street, or a street limited to an area");
    // A one-street rule's wording can drift from the street's real name ("Own 3
    // Properties on Channel Dr." for the collection "Beach Channel Dr.", which
    // Upland fills with BEACH CHANNEL DR), so a street-like name counts too.
    const named = normStreet(col.name || "");
    const also = streets.length === 1 && STREET_HINT.test(named) && !streets.includes(named) ? [named] : [];
    return { ...base, type: "street", street: streets.join(" / "), streets: [...streets, ...also], ...extra };
  };

  if ((m = new RegExp(`^own ${COUNT} ${PROPS} on (?:the )?(.+)$`, "i").exec(text))) {
    return streetRule(stripCity(m[2]));
  }
  if ((m = new RegExp(`^own ${COUNT} ${PROPS} in (?:the )?(.+)$`, "i").exec(text))) {
    const place = stripCity(m[2]).replace(/ neighborhood$/i, "");
    if (cityNames.has(norm(place))) return { ...base, type: "city" };
    // "Downtown Bakersfield" in Bakersfield is usually the Downtown neighborhood,
    // but some catalogs keep the city word ("DOWNTOWN OMAHA", "SOUTH TRENTON"),
    // so the full name is tried first.
    const cityWord = norm(city.name);
    const places = [place];
    if (norm(place).endsWith(` ${cityWord}`)) places.push(place.slice(0, place.length - city.name.length).trim());
    const hoods = ctx.neighborhoodsByCity.get(col.cityId) || [];
    let hood = null;
    for (const p of places) {
      const want = placeKey(p);
      const trimmed = want.replace(/(DISTRICT|AREA)$/, "");
      hood = hoods.find(h => placeKey(h.name) === want) ||
        hoods.find(h => placeKey(h.name) === trimmed) ||
        hoods.find(h => placeKey(h.name).replace(/(DISTRICT|AREA)$/, "") === want);
      if (hood) break;
    }
    if (hood) return { ...base, type: "neighborhood", neighborhoodId: hood.id, neighborhood: norm(hood.name) };
    const short = places[places.length - 1];
    if (STREET_HINT.test(normStreet(short))) return streetRule(short, { inferred: true });
    return unsupported(`no neighborhood called "${short}" in ${city.name}`);
  }
  return unsupported("unrecognized wording");
}

const withoutType = s => { const t = s.split(" "); return t.length > 1 && STREET_TYPES.has(t[t.length - 1]) ? t.slice(0, -1).join(" ") : null; };

/**
 * Parse a set of collections together. A street rule's bare name (its street
 * without the type) stops counting when it starts another collection street
 * in the same city: in Detroit "GRAND" could be Grand Blvd. or Grand River
 * Ave., and Upland counts it for neither.
 */
function parseCollections(collections, ctx) {
  const rules = collections.map(c => parseCollection(c, ctx));
  const streetRules = rules.filter(r => r.type === "street");
  for (const r of streetRules) {
    const others = streetRules.filter(o => o !== r && o.cityId === r.cityId).flatMap(o => o.streets);
    const noBare = r.streets.filter(s => {
      const bare = withoutType(s);
      return bare && others.some(o => o.startsWith(`${bare} `) && withoutType(o) !== bare);
    });
    if (noBare.length) r.noBare = noBare;
  }
  return rules;
}

/** Can this property count toward a single-variant rule? (sameCity/sameStreet/distinct are grouped by the optimizer.) */
function eligible(rule, prop) {
  switch (rule.type) {
    case "any": return true;
    case "city": return prop.cityId === rule.cityId;
    case "street": return prop.cityId === rule.cityId &&
      (rule.streets || [rule.street]).some(s => streetMatches(s, prop.street, !rule.noBare?.includes(s)));
    case "neighborhood": return prop.cityId === rule.cityId && prop.neighborhoodId === rule.neighborhoodId;
    default: return false;
  }
}

module.exports = { norm, normStreet, streetOf, streetMatches, parseCollection, parseCollections, eligible, REGIONS };
