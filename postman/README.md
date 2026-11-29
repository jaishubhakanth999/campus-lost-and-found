# CampusConnect — Postman

Two files, both generated from the routers in `src/routes/`:

| File | What it is |
|---|---|
| `CampusConnect-API.postman_collection.json` | 41 requests in 6 folders |
| `CampusConnect.postman_environment.json` | the live environment (baseUrl, demo accounts, the code) |
| `CampusConnect-local.postman_environment.json` | the same, pointed at `localhost:3000` |

## Import

Postman → **Import** → drop **both** files in → top-right dropdown → pick
**CampusConnect — live**.

The collection works on its own, but without the environment the `{{ownerEmail}}`,
`{{otpCode}}` and `{{handoffAt}}` variables are empty and everything 401s.

## Verified, not assumed

`npm run postman:run` executes all 41 requests against a real instance (PGlite,
seeded) and asserts each status. It runs in CI on every push, so the collection
cannot drift away from the API.

```
41/41 requests matched their expected status
```

## Run it in Postman

1. `npm run seed:demo` — creates the accounts, listings and the code `246810`.
2. **1 · Auth → Login (owner)** → then run `npm run seed:demo -- --otp-only`
   → then **Verify OTP**. Signing in mints a fresh random code, so the stamper has
   to run in between. (The Collection Runner does this automatically.)
3. Continue down the folders. Tokens and ids fill themselves in.

Or skip Postman entirely and run the whole thing from a terminal:

```bash
npm run postman:run
```

## The two identities

Nobody may claim their own listing, so the collection signs in twice:

- **owner** — `demo.asha@saiuniversity.edu.in`, creates items, decides claims
- **claimant** — `demo.vikram@saiuniversity.edu.in`, files the claim

Both use `DemoStudent#2026`. The administrator is
`demo.admin@saiuniversity.edu.in` / `DemoAdmin#2026`.

## Folders

| Folder | What it covers |
|---|---|
| 0 · Health | health + public stats (no token) |
| 1 · Auth | login → verify for both identities, profile, sessions |
| 2 · Items | list, create, get, edit; a second listing for moderation |
| 3 · Claims | claim, list, decide, handover, complete |
| 4 · Admin | login → verify, overview, users, sessions, events, moderation, audit |
| 5 · Edge cases | each expects a specific error: 401, 403, 400, 404 |

## Statuses that are correct

| Situation | Status |
|---|---|
| No or bad token | `401` |
| Valid token, wrong role | `403` |
| Validation failed | `400` with `error.fields` |
| Email already registered | `409` |
| Non-university domain | `403` |
| OTP cooldown or cap | `429` with `retryAfter` |
| Mail provider down | `503 mail_unavailable` |
| Storage provider down | `502 storage_failed` |

## Regenerate after adding a route

```bash
npm run postman:build     # rewrites both the collection and the environments
npm run postman:run       # proves it still passes
```

## Demo data and OTPs

```bash
npm run seed:demo                       # accounts, listings, claim, code 246810
npm run seed:demo -- --otp-only         # re-stamp 246810 onto the live row
npm run seed:demo -- --otp-only --email someone@saiuniversity.edu.in
npm run otp:reveal someone@saiuniversity.edu.in   # read a code already triggered
```
