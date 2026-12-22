# CLAUDE.md

Guidance for Claude Code (and anyone else) working in this repo.

## Commands

```bash
npm start                          # the app, with nodemon; loads .env
npm test                           # every test on Node's built-in runner (NODE_ENV=test)
node --test tests/floors.test.js   # one file
npm run indexer -- <command>       # the indexer CLI; indexer/README.md lists every command
```

## Environment

Set in a gitignored `.env`. Most are read through `utils/config.js`.

| Variable | Purpose |
|---|---|
| `PORT` | HTTP port |
| `SECRET` | JWT signing secret |
| `DEVSHOPID`, `KFM_PASSWORD`, `UPLAND_URI` | Upland Developers API credentials and base URL |
| `DB_PATH` | the users database (SQLite, defaults to `dev.db`) |
| `INDEXER_DB_PATH` | the indexer's database (defaults to `data/indexer.db`) |
| `RESEND_API_KEY`, `FROM_EMAIL` | password-reset email |

## Architecture

- **Two processes, two databases.** The indexer (`indexer/`) is the only writer to the chain database: raw rows first, decoded tables second, summaries last. The app opens that database read-only (`utils/indexerDb.js`), and indexer-backed routes return 503 on a server without one (the Fly deployment).
- **Users** live in their own SQLite database through better-sqlite3 (`models/user.js`). Passwords are bcrypt hashes; `POST /api/login` returns a JWT that expires in an hour. Login and password reset are rate-limited (`middleware.js`).
- **Entry split:** `index.js` binds the port and `app.js` wires Express (helmet with a strict Content Security Policy, static files from `public/`). Tests import `app.js` through supertest, so nothing binds a port.
- **Routes:** `/api/users`, `/api/login`, and `/api/upland/*`, where `controllers/upland_api.js` mounts auth, structures, generic, user, containers, tournaments, optimizer, floors, market and appraiser.
- **Upland API:** `utils/uplandClient.js` signs app calls with Basic auth and per-user calls with the player's linked access token. Account linking is a one-time code, then Upland's webhook delivers the token, with its fields nested under `data`.
- **Front end:** vanilla JS pages in `public/`. CDN scripts are pinned with subresource integrity.
- **Pure logic stays free of I/O** (`indexer/decode.js`, `utils/priceSeries.js`, `utils/collectionOptimizer.js`), so tests feed it recorded payloads.

## Tests

Node's built-in runner with supertest. Indexer tests use in-memory SQLite; API tests point `DB_PATH` and `INDEXER_DB_PATH` at temp files. GitHub Actions runs `npm test` on every push and pull request to master.

## Working rules

- Be a good guest on Upland's API: one request per second through the shared queue, back off on 429 and 5xx, and stop for 15 minutes when blocked outright. Read `indexer/README.md` before adding anything that calls the API.
- The indexer never logs into the game, never uses game session tokens and never sends a transaction.
- Usernames in transaction memos are redacted before storage. Keep player names out of commits, tests and docs.
- Every change goes through a pull request with passing CI.
- A number isn't right until it has been checked against live data or the chain's own counts.
