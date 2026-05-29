# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm start        # Start server with nodemon (auto-restart on changes)
npm test         # Run all tests with Node's built-in test runner
```

To run a single test file:
```bash
node --test tests/users_api.test.js
```

## Environment Variables

The app reads from environment variables (no `.env` file committed). Required vars:

| Variable | Purpose |
|---|---|
| `PORT` | HTTP server port |
| `MONGODB_URI` | Production MongoDB connection string |
| `TEST_MONGODB_URI` | MongoDB URI used when `NODE_ENV=test` |
| `SECRET` | JWT signing secret |
| `DEVSHOPID` | Upland API shop ID |
| `KFM_PASSWORD` | Upland API password |
| `UPLAND_URI` | Upland API base URL |

`utils/config.js` centralises all env var reads and switches `MONGODB_URI` to `TEST_MONGODB_URI` automatically when `NODE_ENV=test`.

## Architecture

**Entry point split**: `index.js` only binds the port; `app.js` wires up Express, Mongoose, and all middleware. Tests import `app.js` directly via supertest, so the server never binds a port during test runs.

**Request flow**: `tokenExtractor` middleware (in `middleware.js`) runs on every request and attaches `req.token` from the `Authorization: Bearer <token>` header. The `userExtractor` middleware is available but not globally applied — controllers requiring auth must apply it individually. `errorHandler` at the tail of `app.js` normalises Mongoose, JWT, and duplicate-key errors into JSON responses.

**Auth**: Login (`POST /api/login`) returns a JWT signed with `process.env.SECRET`, expiring in 1 hour. Passwords are hashed with bcrypt (10 salt rounds).

**Controllers**:
- `controllers/users.js` — user CRUD (`POST /api/users`, `GET /api/users`, `DELETE /api/users/:id`)
- `controllers/login.js` — issues JWTs (`POST /api/login`)
- `controllers/upland_api.js` — stub/placeholder for Upland game API integration (currently empty)

**Testing**: Uses Node's built-in `node:test` + `node:assert` with supertest. Tests hit a real MongoDB (via `TEST_MONGODB_URI`), not mocks. `tests/test_helper.js` holds seed fixtures and a `usersInDb()` helper reused across test files.

**HTTP request samples** are in `Requests/` (`.http` files usable with REST Client extensions).

