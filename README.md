# Kingfyscher Manufacturing

Market data for [Upland](https://www.upland.me), a virtual property game whose trades settle on its own public blockchain. A Node.js indexer reads the chain's full trading history into SQLite, and an Express app turns it into price charts, floor prices, property appraisals and a collection optimizer.

The live dashboard is private and login-gated, because it shows individual players' trades. This repo is the complete source. The screenshots show aggregate views only.

<!-- SCREENSHOTS: add 2 or 3 PNGs to docs/screenshots/ and uncomment.
![Median price chart with percentile band and flagged outliers](docs/screenshots/price-chart.png)
![Property Appraiser land-price heatmap by city](docs/screenshots/heatmap.png)
-->

Not affiliated with Upland.

## What's in here

| Part | What it does |
|---|---|
| **Indexer** (`indexer/`) | Follows the chain through its public history API: 12 feeds covering sales, listings, offers, escrow moves, builds, construction contracts and store purchases (the live deployment follows 11 of them around the clock). Raw rows are stored first and decoded second, so a better decoder only needs a re-decode, never another download. NFT and property sales go back to the appchain's first trades (April 2025): 5+ GB of SQLite. Details in [`indexer/README.md`](indexer/README.md). |
| **Price charts** | Per-item median price with a 25th to 75th percentile band or candles, daily, weekly or monthly, with a moving average and volume bars. Each sale is judged against the median of the ~13 weeks around it, so one 10,000 UPX trade doesn't flatten a 300 to 450 market, and each flagged sale says why. |
| **Floor Board** | Cheapest, 3rd cheapest and median ask per city from the whole on-chain listing book (400,000+ rows), kept current by replaying listing changes. |
| **Map asset browser** | What's for sale and what it really sells for. Asking prices aren't on chain, so "for sale" is worked out from escrow; giveaways at 1 UPX are filtered out of "cheapest sold". |
| **Building Browser** | Which building stands on which property, rebuilt from chain tables because Upland's own building search returns a server error. |
| **Property Appraiser** | Recent sales, what's placed on a property, and a land-price heatmap by city. A build calculator estimates what buyers pay over land. |
| **Collection optimizer** | Chooses which collections to complete with a player's properties for the most yield: branch and bound over a min-cost-flow relaxation (`utils/collectionOptimizer.js`, `utils/minCostFlow.js`). |
| **Account linking** | Connects a player's Upland account through Upland's Developers API (one-time code, then a webhook). |

Asset-page tables export to CSV or Excel.

## Being a good guest on someone else's API

- One request per second through a single queue, with a User-Agent that names this project.
- Exponential backoff on 429 and 5xx, honouring `Retry-After`. If Upland refuses the indexer outright (403 or 429), it waits 15 minutes instead of hammering a retry loop (`indexer/sync.js`).
- Read-only: it never logs into the game, never uses player session tokens and never sends a transaction. Usernames in transaction memos are redacted before anything is stored.

## Checking the numbers against the source

| Check | Result |
|---|---|
| Escrow totals vs the NFT contract's own per-design tally (2026-11-03) | 8,301 of 8,301 designs, 1,200,709 NFTs, difference 0 |
| One day of property sales vs the chain's own counts (2026-11-02) | 300 of 300 UPX sales, 147 of 147 USD sales |
| Building map vs construction payments, full history (2026-11-03) | 171,379 of 171,379 standing buildings on the property the payment named |
| Listings vs Upland's official property API (sample of 60) | 59 agree; the miss is a property Upland's own API doesn't know |
| Six hours of history vs the history server's own counts (2026-10-17) | Exact match: 586 NFT resales, 106 UPX and 28 USD property sales, 884 listing and 235 offer changes |

## Things that broke, and what fixed them

- **The webhook that never worked** (`3625ad8`). Account linking had silently failed since it was written: Upland nests the fields under `data`, and the handler read them from the top of the body. Found in Upland's own webhook delivery log. Simulating the real payload locally before redeploying then caught a second bug the first had always hidden: a raw `Date` that better-sqlite3 can't bind.
- **One query per row froze everything** (`f96a344`). better-sqlite3 is synchronous, so a city-trends endpoint that ran a lookup per row over 130,000+ sales blocked every other request, logins included. Fixed with one grouped query and a 10-minute cache: about 1.8 s cold, 13 ms cached.
- **A connection dropping mid-download** (`6093e90`). Retries covered failed connections but not a response body cut off partway, which killed a long backfill. The retry now covers both.
- **Heatmap cells rendered at 0 px** (`77b257c`). CSS grid cells with no height. It looked fine in a code read and was caught by checking the deployed page in a real browser.

## How it fits together

```
Upland chain history API --> indexer (Node, 1 req/s) --> SQLite: raw rows -> decoded tables -> summaries
                                                              |
                                                         read-only
                                                              |
Upland Developers API <--> Express 5 app <-------------------+--> vanilla JS pages (lightweight-charts)
(account linking)
```

- The indexer is the only writer. The app opens the indexer database read-only, and its indexer-backed routes return 503 on a server that doesn't have one.
- Backfills run one day at a time and checkpoint after every window, so an interrupted run resumes where it stopped.
- Security: helmet with a strict Content Security Policy, CDN scripts pinned with subresource integrity, every player-made string escaped before it reaches the page, bcrypt passwords, JWT sessions, a rate-limited login.

## Running it

Needs Node 22. Create a `.env` with at least `PORT` and `SECRET`; the Upland features also need `DEVSHOPID`, `KFM_PASSWORD` and `UPLAND_URI` from an Upland developer account.

```bash
npm install
npm run indexer -- backfill --from 2026-12-01 --to 2026-12-02   # one day of history at 1 req/s
npm run indexer -- tail                                          # then follow the chain live
npm start                                                        # app on $PORT
npm test
```

`indexer/README.md` lists every indexer command and what each table holds.

## Tests

113 tests on Node's built-in runner (`node:test` with supertest) covering decoding, price series and outliers, the appraiser, buildings, floors, the optimizer and its collection rules (checked against what Upland accepted on chain), and the API. GitHub Actions runs them on every push and pull request; every change since November 2026 went through a pull request.

## How it was built

A solo project by [Fyscher Kraal](https://github.com/fyscher). It started in July 2025 as a hand-written Express app. Since May 2026 it has been built with Claude Code as a pair programmer: I set the direction, review every change, and verify it against live data and the tests before it merges.
