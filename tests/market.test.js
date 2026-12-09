const { test, describe, after, before } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const supertest = require("supertest");

const { openDb, setCheckpoint } = require("../indexer/db");
const { refreshMarket } = require("../indexer/nfts");

// Each test file gets its own databases: node --test runs files in parallel.
const tmp = name => path.join(os.tmpdir(), `kfm-market-${process.pid}-${name}.db`);
const INDEXER_FILE = tmp("indexer");
process.env.INDEXER_DB_PATH = INDEXER_FILE;
process.env.DB_PATH = tmp("users");
after(() => {
  for (const f of [INDEXER_FILE, tmp("users")]) for (const s of ["", "-wal", "-shm"]) fs.rmSync(f + s, { force: true });
});

const DAY = 86_400_000;
const ago = days => new Date(Date.now() - days * DAY).toISOString();

before(() => {
  const db = openDb(INDEXER_FILE);
  const design = db.prepare(`INSERT INTO designs (category, token_name, category_name_id, max_supply, issued_supply, current_supply, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'x')`);
  const name = db.prepare("INSERT INTO design_names (category_name_id, display_name, updated_at) VALUES (?, ?, 'x')");
  [["outdoordecor", "bench", "1", "Park Bench", 100, 50], ["outdoordecor", "lamp", "2", "Street Lamp 100%", 20, 20],
   ["seeds", "rose", "3", "Red Rose", 9000, 8000],
   // Never sold, but more listed than anything else: proves the sort-last rule
   // isn't just "happens to also be unpopular" (Fyscher, 2026-12-08).
   ["outdoordecor", "stool", "4", "Wood Stool", 50, 10]].forEach(([c, t, id, n, max, issued]) => {
    design.run(c, t, id, max, issued, issued);
    name.run(id, n);
  });
  const item = db.prepare("INSERT INTO nft_items (id, category, token_name, serial, in_escrow) VALUES (?, ?, ?, ?, ?)");
  item.run(1, "outdoordecor", "bench", 1, 1); // listed by alice 2 days ago
  item.run(2, "outdoordecor", "bench", 2, 1); // listed by bob 5 days ago
  item.run(3, "outdoordecor", "bench", 3, 1); // listed, delisted, then escrowed some other way
  item.run(4, "outdoordecor", "bench", 4, 1); // in escrow since before our history
  item.run(5, "outdoordecor", "bench", 5, 0);
  item.run(6, "outdoordecor", "lamp", 1, 0);
  item.run(7, "seeds", "rose", 10, 1);
  const ev = db.prepare(`INSERT INTO nft_escrow_events (id, global_sequence, ts, block_num, dgood_id, direction, account, kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  ev.run("e1", "101", ago(2), 101, 1, "in", "alice", "listing");
  ev.run("e2", "102", ago(5), 50, 2, "in", "bob", "listing");
  ev.run("e3", "103", ago(9), 10, 3, "in", "carol", "listing");
  ev.run("e4", "104", ago(8), 20, 3, "out", "carol", "delist");
  ev.run("e5", "105", ago(7), 30, 3, "in", "carol", "other");
  ev.run("e6", "106", ago(1), 120, 7, "in", "dave", "listing");
  item.run(9, "outdoordecor", "stool", 1, 1);
  item.run(10, "outdoordecor", "stool", 2, 1);
  item.run(11, "outdoordecor", "stool", 3, 1);
  ev.run("e8", "108", ago(1), 140, 9, "in", "frank", "listing");
  ev.run("e9", "109", ago(1), 141, 10, "in", "frank", "listing");
  ev.run("e10", "110", ago(1), 142, 11, "in", "frank", "listing");
  // Placed on a property its owner listed in the same block: comes with the property, not for sale alone.
  item.run(8, "outdoordecor", "bench", 6, 1);
  db.prepare(`INSERT INTO nft_escrow_events (id, global_sequence, ts, block_num, dgood_id, direction, account, kind, property_id)
    VALUES ('e7', '107', ?, 130, 8, 'in', 'erin', 'bundle', '131000000001')`).run(ago(1));
  const prop = db.prepare(`INSERT INTO properties (id, address, city_id, city_name, neighborhood_id, neighborhood_name, mint_price, status, updated_at)
    VALUES (?, ?, 1, 'San Francisco', 5, 'Mission', ?, 'For sale', 'x')`);
  prop.run("131000000001", "131 FRANKLIN ST", 8000);
  prop.run("131000000002", "1310 FRANKLIN ST", 9000);
  prop.run("200000000003", "20 MAIN ST", 7000);
  db.prepare("INSERT INTO listings_current (property_id, price_upx, price_fiat, snapshot_at) VALUES ('131000000001', 25000, 0, 'x')").run();
  db.prepare(`INSERT INTO building_values (token_name, name, sales, median, p25, p75, pairs, hours_needed, min_stake, max_stake, builds_90d, contracts_90d, refreshed_at)
    VALUES ('tiny', 'Tiny House', 40, 2000, -500, 6000, 3, 1500000, 50, 72000, 900, 4, 'x'), ('old', 'Old Shed', 2, 900, 800, 1000, 0, NULL, NULL, NULL, 0, 0, 'x')`).run();
  db.prepare("INSERT INTO appraisal_stats (key, value, refreshed_at) VALUES ('summary', ?, 'x')")
    .run(JSON.stringify({ backtest: { days: 30, land: { n: 0 }, withBuilding: { n: 0 } }, decor: {}, usd: { upxPerUsd: 6000 } }));
  const sale = db.prepare(`INSERT INTO nft_sales (global_sequence, trx_id, ts, block_num, price, buyer_paid, mint, dgood_id, dg_category, dg_token, buyer, seller)
    VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`);
  // Two sales on one UTC day at fixed times (a "now"-relative time flipped their order after 23:00 UTC).
  const day20 = ago(20).slice(0, 10);
  sale.run("s1", "t1", `${day20}T01:00:00.000Z`, 100, 105, 5, "5", "outdoordecor", "bench", "buyer1", "carol");
  sale.run("s2", "t2", `${day20}T23:00:00.000Z`, 140, 147, 5, "5", "outdoordecor", "bench", "buyer2", "alice");
  sale.run("s3", "t3", ago(3), 120, 126, 5, "5", "outdoordecor", "bench", "buyer3", "bob");
  sale.run("s4", "t4", ago(4), 900, 945, 1, "6", "outdoordecor", "lamp", "buyer4", "dave");
  sale.run("s5", "t5", ago(2), 2, 2.1, 10, "7", "seeds", "rose", "buyer5", "erin");
  setCheckpoint(db, "snapshot:nfts", ago(0.5));
  refreshMarket(db);

  // Bare-land sales for the city heatmap. Hightown has fewer sales than Lowtown
  // but the bigger price-over-mint gap, so sorting by that gap (not by volume)
  // is the thing under test. Thintown has the biggest gap of all but too few
  // sales to count; "Test3B" has plenty of sales but is a sandbox city name,
  // excluded regardless of the numbers (both patterns seen on the real server,
  // Fyscher, 2026-12-08).
  const cityProp = db.prepare(`INSERT INTO properties (id, address, city_id, city_name, neighborhood_id, neighborhood_name, mint_price, status, updated_at)
    VALUES (?, ?, ?, ?, 9, 'n', 1000, 'For sale', 'x')`);
  const landSale = db.prepare(`INSERT INTO appraisal_sales (global_sequence, property_id, ts, price, currency, mint, city_id, neighborhood_id, buildings, nfts)
    VALUES (?, ?, ?, ?, 'UPX', ?, ?, 1, 0, 0)`);
  cityProp.run("900000000101", "1 HIGH ST", 101, "Hightown");
  cityProp.run("900000000102", "1 LOW ST", 102, "Lowtown");
  cityProp.run("900000000103", "1 THIN ST", 103, "Thintown");
  cityProp.run("900000000104", "1 TEST ST", 104, "Test3B");
  for (let i = 0; i < 35; i++) landSale.run(`h${i}`, "900000000101", ago(1), 5000, 1000, 101);
  for (let i = 0; i < 60; i++) landSale.run(`l${i}`, "900000000102", ago(1), 1200, 1000, 102);
  for (let i = 0; i < 5; i++) landSale.run(`t${i}`, "900000000103", ago(1), 9000, 1000, 103);
  for (let i = 0; i < 35; i++) landSale.run(`x${i}`, "900000000104", ago(1), 9000, 1000, 104);
  db.close();
});

let token;
const app = () => require("../app");
const get = path => supertest(app()).get(path).set("Authorization", `Bearer ${token}`);
before(async () => {
  const User = require("../models/user");
  const api = supertest(app());
  await User.deleteMany();
  await api.post("/api/users").send({ username: "marketuser", name: "marketuser", password: "testpass1" }).expect(201);
  token = (await api.post("/api/login").send({ username: "marketuser", password: "testpass1" }).expect(200)).body.token;
});

describe("GET /api/upland/market", () => {
  test("needs a signed-in user", async () => {
    await supertest(app()).get("/api/upland/market/summary").expect(401);
  });

  test("summary: categories with their labels and counts", async () => {
    const r = await get("/api/upland/market/summary").expect(200);
    assert.deepStrictEqual(r.body.categories.map(c => [c.label, c.designs, c.listed, c.escrow]),
      [["Outdoor Decor", 3, 5, 8], ["Seeds", 1, 1, 1]], "a property bundle is in escrow but not listed");
    assert.strictEqual(r.body.salesCount, 5);
    // Median of the 30-day sales, not an average of each design's own median:
    // outdoordecor's three bench sales (100, 140, 120) plus the one lamp sale
    // (900) median to 130; seeds has only the one 2-UPX sale.
    assert.deepStrictEqual(r.body.categories.map(c => [c.label, c.medianPrice30d]),
      [["Outdoor Decor", 130], ["Seeds", 2]]);
  });

  test("browse: sort, search, filters and paging", async () => {
    const names = async qs => (await get(`/api/upland/market/assets?${qs}`).expect(200)).body.assets.map(a => a.display_name);
    assert.deepStrictEqual(await names(""), ["Park Bench", "Red Rose", "Street Lamp 100%", "Wood Stool"],
      "most listed first, but never-sold Wood Stool (listed 3, more than any of them) still sorts last");
    assert.deepStrictEqual(await names("sort=cheapest"), ["Red Rose", "Park Bench", "Street Lamp 100%", "Wood Stool"]);
    assert.deepStrictEqual(await names("category=seeds"), ["Red Rose"]);
    assert.deepStrictEqual(await names("q=street"), ["Street Lamp 100%"], "case-insensitive name search");
    assert.deepStrictEqual(await names("q=%25"), ["Street Lamp 100%"], "a % in the search is literal, not a wildcard");
    assert.deepStrictEqual(await names("listed=1&sort=name"), ["Park Bench", "Red Rose", "Wood Stool"],
      "alphabetical among what's sold, then the never-sold Wood Stool (also listed) last");
    assert.deepStrictEqual(await names("minPrice=50&maxPrice=500"), ["Park Bench"], "price = cheapest real 30-day sale");
    const paged = await get("/api/upland/market/assets?pageSize=1&page=2").expect(200);
    assert.deepStrictEqual([paged.body.pageSize, paged.body.total, paged.body.assets.length], [10, 4, 0], "page size is at least 10");
    const bench = (await get("/api/upland/market/assets?q=bench").expect(200)).body.assets[0];
    assert.deepStrictEqual([bench.listed, bench.escrow, bench.sales_30d, bench.median_30d, bench.floor_30d, bench.last_price], [2, 5, 3, 120, 100, 120]);
  });

  test("a design that's never sold sorts last under every ordering, whatever else would rank it first", async () => {
    for (const sort of ["listed", "cheapest", "priciest", "traded", "recent", "rarest", "name"]) {
      const list = (await get(`/api/upland/market/assets?sort=${sort}`).expect(200)).body.assets;
      assert.strictEqual(list[list.length - 1].display_name, "Wood Stool", `sort=${sort}`);
    }
  });

  test("one design: chart series per day, week (from Mondays) and month (from the 1st), with stats per period", async () => {
    const r = await get("/api/upland/market/asset/outdoordecor/bench").expect(200);
    // The two sales 20 days ago and the one 3 days ago always fall in different weeks.
    assert.deepStrictEqual(r.body.series.week.map(p => [p.open, p.high, p.low, p.close, p.median, p.volume]), [[100, 140, 100, 140, 120, 2], [120, 120, 120, 120, 120, 1]]);
    for (const p of r.body.series.week) assert.strictEqual(new Date(`${p.time}T00:00:00Z`).getUTCDay(), 1, `${p.time} is a Monday`);
    for (const p of r.body.series.month) assert.ok(p.time.endsWith("-01"), `${p.time} is the 1st`);
    assert.strictEqual(r.body.series.month.reduce((n, p) => n + p.volume, 0), 3);
    assert.strictEqual(r.body.outliers, 0, "three sales in a tight range: nothing to leave out");
    assert.deepStrictEqual([r.body.stats[0], r.body.stats[365]], [{ trades: 3, avg: 120, min: 100, max: 140 }, { trades: 3, avg: 120, min: 100, max: 140 }]);
    // Escrow moves: serial 3 listed 9 days ago and delisted a day later, then 2 (5 days ago) and 1 (2 days ago)
    // listed; serial 6 went in with a property listing (not for sale on its own). Listed now: 2.
    const daily = r.body.listedSeries.day;
    assert.deepStrictEqual([daily[0].listed, daily[1].listed, daily[daily.length - 1].listed], [1, 0, 2]);
    assert.strictEqual(r.body.listedSeries.week[r.body.listedSeries.week.length - 1].listed, 2);
    assert.strictEqual(r.body.listed.length, 2, "the serials for sale now are still there");
    assert.ok(r.body.listedFrom, "when the escrow history starts");
  });

  test("one design: listings with seller and time, other escrow, sales and daily points", async () => {
    const r = await get("/api/upland/market/asset/outdoordecor/bench").expect(200);
    assert.deepStrictEqual(r.body.listed.map(i => [i.serial, i.seller]), [[1, "alice"], [2, "bob"]], "newest listing first");
    assert.deepStrictEqual(r.body.otherEscrow.map(i => [i.serial, i.kind, i.address]), [[6, "bundle", "131 FRANKLIN ST"], [3, "other", null], [4, null, null]]);
    assert.deepStrictEqual(r.body.sales.map(s => s.price), [120, 140, 100], "newest first, at the seller's price");
    assert.deepStrictEqual(r.body.sales.map(s => [s.buyer, s.seller, s.outlier]),
      [["buyer3", "bob", null], ["buyer2", "alice", null], ["buyer1", "carol", null]],
      "who traded it, and none flagged as an outlier (all close together)");
    assert.deepStrictEqual(r.body.series.day.map(c => [c.open, c.high, c.low, c.close, c.volume]), [[100, 140, 100, 140, 2], [120, 120, 120, 120, 1]]);
    assert.strictEqual(r.body.design.categoryLabel, "Outdoor Decor");
    assert.deepStrictEqual(r.body.stats[7], { trades: 1, avg: 120, min: 120, max: 120 });
    assert.deepStrictEqual(r.body.stats[30], { trades: 3, avg: 120, min: 100, max: 140 });
    await get("/api/upland/market/asset/outdoordecor/nope").expect(404);
  });
});

describe("GET /api/upland/appraiser", () => {
  test("needs a signed-in user", async () => {
    await supertest(app()).get("/api/upland/appraiser/search?q=131").expect(401);
  });

  test("search: address prefix (any case), or a property id", async () => {
    const ids = async qs => (await get(`/api/upland/appraiser/search?${qs}`).expect(200)).body.results.map(r => r.id);
    assert.deepStrictEqual(await ids("q=131 franklin"), ["131000000001"], "prefix of the address, any case");
    assert.deepStrictEqual(await ids("q=131"), ["131000000001", "131000000002"]);
    assert.deepStrictEqual(await ids("q=200000000003"), ["200000000003"]);
    assert.deepStrictEqual(await ids("q=13"), [], "too short");
    assert.deepStrictEqual(await ids("q=131&cityId=2"), []);
  });

  test("one property: never sold, so its mint, plus the listing bundle and the user's picks at their last sale", async () => {
    const r = await get("/api/upland/appraiser/property/131000000001?picks=outdoordecor/bench*2,bad").expect(200);
    assert.strictEqual(r.body.property.address, "131 FRANKLIN ST");
    assert.deepStrictEqual(r.body.lastSale, { source: "mint", ts: null, price: 8000, currency: "UPX", upx: 8000 });
    assert.deepStrictEqual(r.body.assets.map(a => [a.name, a.source, a.count, a.lastPrice]),
      [["Park Bench", "listing", 1, 120], ["Park Bench", "added by you", 2, 120]]);
    assert.deepStrictEqual(r.body.totals, { property: 8000, assets: 360, unpriced: 0, total: 8360 });
    assert.deepStrictEqual(r.body.listing, { upx: 25000, usd: null, usdInUpx: null, asOf: "x" });
    await get("/api/upland/appraiser/property/999").expect(404);
    await get("/api/upland/appraiser/property/abc").expect(400);
  });

  test("build rules: types being built, with their stake limits and what buyers pay", async () => {
    const r = await get("/api/upland/appraiser/build-rules").expect(200);
    assert.deepStrictEqual(r.body.types.map(t => [t.name, t.hoursNeeded, t.minStake, t.maxStake, t.median]), [["Tiny House", 1500000, 50, 72000, 2000]]);
    assert.deepStrictEqual([r.body.types[0].contractN, r.body.types[0].contractMedian], [null, null], "no contract prices yet");
    assert.strictEqual(r.body.stats.usd.upxPerUsd, 6000);
  });

  test("city-trends: ranked by the price-over-mint gap, not by sale count; thin and sandbox cities dropped", async () => {
    const r = await get("/api/upland/appraiser/city-trends").expect(200);
    assert.strictEqual(r.body.months.length, 12, "defaults to a 12-month window");
    // Lowtown outsells Hightown (60 sales to 35), so this order only comes out
    // right if cities are ranked by their price gap and not by volume.
    assert.deepStrictEqual(r.body.cities.map(c => [c.city, c.overallRatio, c.totalSales]),
      [["Hightown", 5, 35], ["Lowtown", 1.2, 60]],
      "Thintown (biggest gap, 5 sales) and Test3B (35 sales, sandbox name) are both left out");
    for (const city of r.body.cities) {
      const cells = Object.values(city.cells);
      assert.strictEqual(cells.length, 1, `${city.city}: every sale landed on the same day, so one month bucket`);
      assert.strictEqual(cells.reduce((n, c) => n + c.n, 0), city.totalSales);
      assert.strictEqual(cells[0].ratio, city.overallRatio);
    }
  });
});
