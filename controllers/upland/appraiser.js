// Property appraiser and solo build calculator, read from the indexer database.
// The appraisal itself lives in indexer/appraisal.js (the property's last sale
// plus the last sale of each map asset on it; buildings named, not priced);
// this file only finds properties and serves the results.
const appraiserRouter = require("express").Router();
const { indexerDb } = require("../../utils/indexerDb");
const { userExtractor } = require("../../middleware");
const { appraiseProperty, quantile, BARE_UPX } = require("../../indexer/appraisal");

// Signed-in only: a personal tool, like the map asset pages.
appraiserRouter.use(userExtractor);

const NO_DATA = {
  error: "Appraisal data isn't available on this server: it needs the indexer database (run `npm run indexer -- neighborhoods`, then `-- appraisal --bundles`).",
};
const appraisalDb = () => {
  const db = indexerDb();
  return db && db.prepare("SELECT 1 FROM appraisal_stats WHERE key = 'summary'").get() ? db : null;
};

// GET /api/upland/appraiser/search?q=131 franklin&cityId=1 -> up to 20 properties whose
// address starts with q (Upland's addresses are upper case), or the one with that id.
appraiserRouter.get("/search", (req, res) => {
  const db = appraisalDb();
  if (!db) return res.status(503).json(NO_DATA);
  const q = String(req.query.q || "").trim().toUpperCase().replace(/\s+/g, " ");
  if (q.length < 3) return res.json({ results: [] });
  const cityId = Number(req.query.cityId);
  const cols = "id, address, city_name AS city, neighborhood_name AS neighborhood, mint_price AS mint";
  const results = /^\d{6,}$/.test(q)
    ? db.prepare(`SELECT ${cols} FROM properties WHERE id = ?`).all(q)
    : db.prepare(`SELECT ${cols} FROM properties WHERE address >= @q AND address < @hi
        ${Number.isInteger(cityId) && cityId > 0 ? "AND city_id = @cityId" : ""} ORDER BY address LIMIT 20`)
      .all({ q, hi: `${q}￿`, cityId });
  res.json({ results });
});

// "outdoordecor/bench*2,landvehicle/car" -> [{category, token, count}]
function parsePicks(raw) {
  return String(raw || "").split(",").map(s => s.trim()).filter(Boolean).slice(0, 50).map(s => {
    const [design, n] = s.split("*");
    const [category, token] = design.split("/");
    return { category, token, count: Math.min(Math.max(Number(n) || 1, 1), 999) };
  }).filter(p => p.category && p.token);
}

// GET /api/upland/appraiser/property/:id?picks=outdoordecor/bench*2 -> the appraisal
appraiserRouter.get("/property/:id", (req, res) => {
  const db = appraisalDb();
  if (!db) return res.status(503).json(NO_DATA);
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: "A property id is all digits" });
  const result = appraiseProperty(db, req.params.id, { picks: parsePicks(req.query.picks) });
  if (!result) return res.status(404).json({ error: "No such property in the catalog or the sales history" });
  res.json(result);
});

// GET /api/upland/appraiser/build-rules -> every building type someone started in the last
// 90 days (its rules from the latest BUILD payment), with what buyers pay for one over the land.
appraiserRouter.get("/build-rules", (_req, res) => {
  const db = appraisalDb();
  if (!db) return res.status(503).json(NO_DATA);
  const types = db.prepare(`SELECT token_name AS token, COALESCE(name, token_name) AS name, sales, median, p25, p75, ci_low AS ciLow, ci_high AS ciHigh,
      pairs, pair_median AS pairMedian, hours_needed AS hoursNeeded, min_stake AS minStake, max_stake AS maxStake,
      builds_90d AS builds90d, contracts_90d AS contracts90d, contract_n AS contractN, contract_median AS contractMedian
    FROM building_values WHERE hours_needed IS NOT NULL AND builds_90d > 0 ORDER BY builds_90d DESC, sales DESC`).all();
  const stats = db.prepare("SELECT value, refreshed_at FROM appraisal_stats WHERE key = 'summary'").get();
  res.json({ types, stats: JSON.parse(stats.value), refreshedAt: stats.refreshed_at });
});

// A city-month cell needs at least this many bare-land sales before its ratio
// means anything; thinner cells are left out so the grid doesn't show noise as signal.
const MIN_CELL_SALES = 3;
// A city needs this many sales across the whole window to be ranked at all - the
// same 30-sale bar that first surfaced this pattern (Fyscher, 2026-12-08).
const MIN_CITY_SALES = 30;
const DAY = 86_400_000;

// GET /api/upland/appraiser/city-trends?months=12&top=20 -> land price (as a
// multiple of mint price) by city and month, for the cities with the biggest
// gap between what land costs there and what it cost to mint. Same bare-land
// filter as the appraisal itself (BARE_UPX): no building, no NFTs handed over,
// a real price, not a gift. Sandbox/test cities (e.g. "Test3B") are dropped -
// they're not real market signal. Ranked by price gap, not sale count, because
// the two don't track together: Manhattan's 18x gap runs on 700-odd sales a
// year while Los Angeles does 17,000 at a flat 1.3x (verified 2026-12-08) -
// sorting by volume would bury the exact pattern this chart exists to show.
// The scan below runs over every bare-land sale in the window - six figures
// of rows on the real database, ~1.5s of synchronous work that blocks the
// whole process (better-sqlite3 has no async mode) for every other request
// meanwhile. The underlying sales don't change between the indexer's hourly
// refreshes, so a short cache keeps a normal back-and-forth through the tab
// from re-paying that cost (Fyscher, 2026-12-08).
const CITY_TRENDS_CACHE_MS = 10 * 60 * 1000;
const cityTrendsCache = new Map(); // "months:top" -> { at, body }

appraiserRouter.get("/city-trends", (req, res) => {
  const db = appraisalDb();
  if (!db) return res.status(503).json(NO_DATA);
  const months = Math.min(Math.max(Number(req.query.months) || 12, 1), 24);
  const top = Math.min(Math.max(Number(req.query.top) || 20, 1), 40);
  const cacheKey = `${months}:${top}`;
  const cached = cityTrendsCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CITY_TRENDS_CACHE_MS) return res.json(cached.body);
  const since = new Date(Date.now() - months * 30.44 * DAY).toISOString();
  const rows = db.prepare(
    `SELECT city_id AS cityId, substr(ts, 1, 7) AS month, price, mint
     FROM appraisal_sales WHERE ${BARE_UPX} AND ts >= ?`
  ).all(since);

  const monthKeys = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date();
    d.setUTCMonth(d.getUTCMonth() - i, 1);
    monthKeys.push(d.toISOString().slice(0, 7));
  }

  // One query for every city's name, not one per sale row (this loop runs over
  // every bare-land sale in the window, well into six figures on the real
  // database - a lookup per row froze the whole process for every other
  // request until it finished, better-sqlite3 being synchronous (Fyscher,
  // 2026-12-08, caught live: the site hung on a verification pass).
  const cityNames = new Map(db.prepare(
    "SELECT city_id AS cityId, MAX(city_name) AS name FROM properties WHERE city_id IS NOT NULL GROUP BY city_id"
  ).all().map(r => [r.cityId, r.name]));
  const byCity = new Map();
  for (const r of rows) {
    const name = cityNames.get(r.cityId);
    if (!name || /^test/i.test(name)) continue;
    if (!byCity.has(r.cityId)) byCity.set(r.cityId, { name, byMonth: new Map(), all: [] });
    const c = byCity.get(r.cityId);
    const ratio = r.price / r.mint;
    c.all.push(ratio);
    if (!c.byMonth.has(r.month)) c.byMonth.set(r.month, []);
    c.byMonth.get(r.month).push(ratio);
  }

  const cities = [...byCity.entries()]
    .map(([cityId, { name, byMonth, all }]) => {
      const cells = {};
      for (const month of monthKeys) {
        const ratios = (byMonth.get(month) || []).sort((a, b) => a - b);
        if (ratios.length >= MIN_CELL_SALES) cells[month] = { ratio: quantile(ratios, 0.5), n: ratios.length };
      }
      return { cityId, city: name, cells, totalSales: all.length, overallRatio: quantile(all.sort((a, b) => a - b), 0.5) };
    })
    .filter(c => c.totalSales >= MIN_CITY_SALES)
    .sort((a, b) => b.overallRatio - a.overallRatio)
    .slice(0, top);

  const body = { months: monthKeys, cities, since };
  cityTrendsCache.set(cacheKey, { at: Date.now(), body });
  res.json(body);
});

module.exports = appraiserRouter;
