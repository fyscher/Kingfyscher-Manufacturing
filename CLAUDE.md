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

**Request flow**: `tokenExtractor` middleware (in `middleware.js` at project root) runs on every request and attaches `req.token` from the `Authorization: Bearer <token>` header. The `userExtractor` middleware is applied per-route to endpoints requiring auth (GET and DELETE on `/api/users`). `errorHandler` at the tail of `app.js` normalises Mongoose, JWT, and duplicate-key errors into JSON responses.

**Auth**: Login (`POST /api/login`) returns a JWT signed with `config.SECRET` (centralised in `utils/config.js`), expiring in 1 hour. Passwords are hashed with bcrypt (10 salt rounds).

**Controllers**:
- `controllers/users.js` — user CRUD (`POST /api/users` open for registration, `GET /api/users` and `DELETE /api/users/:id` require auth via `userExtractor`)
- `controllers/login.js` — issues JWTs (`POST /api/login`)
- `controllers/upland_api.js` — stub router for future Upland game API integration

**Frontend**: `public/` contains a vanilla JS SPA (login, dashboard, user management). Served via `express.static` in `app.js`.

**Testing**: Uses Node's built-in `node:test` + `node:assert` with supertest. Tests hit a real MongoDB (via `TEST_MONGODB_URI`), not mocks. `tests/test_helper.js` holds seed fixtures and a `usersInDb()` helper reused across test files.

**HTTP request samples** are in `Requests/` (`.http` files usable with REST Client extensions).

