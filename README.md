# PolyOps

PolyOps is a mobile-first factory operations app. Owners manage materials, buyer orders, reports, and weekly briefs. Staff receive stock, pack orders, and record dispatch. Both roles use the same Express REST API. Available stock drops when an order reserves material, and the movement ledger records each change.

[Factory walkthrough](docs/demo.md) · [API contract](docs/api-contract.md) · [Android preview APK](https://github.com/rajatrsrivastav/polyops/releases/tag/android-preview-be1b1c9)

## Architecture

```mermaid
flowchart LR
  Mobile["Expo / React Native"] -->|"HTTPS REST + bearer session"| API["Express API"]
  Web["React / Vite admin"] -->|"HTTPS REST + bearer session"| API
  API --> Auth["Better Auth session lookup"]
  Auth --> PG["PostgreSQL on Neon"]
  Auth --> Guard["Shop membership / role checks"]
  Guard --> Validate["Zod request validation"]
  Validate --> Services["Orders, receipts, catalog, reports"]
  Services -->|"Parameterized pg queries / transactions"| PG
  Validate --> Brief["Owner weekly brief"]
  Brief -->|"Aggregates and ai_briefs cache"| PG
  Brief -->|"Optional aggregate-only request"| Gemini["Gemini"]
```

Versions below come from the package lockfiles. The server uses strict TypeScript and targets Node 22.

| Area | Implementation |
|---|---|
| Mobile | Expo **58.0.26**, React Native **0.88.1**, React **19.3.0**, Expo Router **58.0.32**, TanStack Query **5.108.1**, AsyncStorage **2.2.0**. Desk and Dispatch use `FlatList` with memoized order rows. |
| Server | Express **5.3.0**, Zod **4.6.7**, `pg` **8.23.1**, Better Auth **1.7.26**, Google Gen AI SDK **1.52.0**. |
| Web | React **19.3.1** and Vite **7.3.8** admin client. The web uses the same API. |
| Release | GitHub Actions checks server and mobile, exports both mobile bundles, builds the API image, and scans Git history for secrets. Enabled pushes to `main` assume an AWS role via OIDC, publish an image to ECR, and release it to EC2 through Systems Manager. The obsolete Render blueprint was removed. [Release runbook](deploy/ec2/README.md) |

### Request and data flow

- **Mobile.** `mobile/src/app/` holds the sign-in route, protected Staff stack, and nested Owner routes. `features/` and `components/` provide workflow UI. `lib/` handles the HTTPS API, bearer storage and query state. Pull-to-refresh and invalidation reload server data after writes.
- **Auth.** Email/password sign-in uses Better Auth with sign-up disabled. Mobile stores the returned session token in AsyncStorage and sends it as an authorization bearer, with Fetch credentials omitted. The server resolves a Better Auth session via `getSession`, then loads the linked app user, role and shop from PostgreSQL. Client-supplied roles and shop IDs do not grant access.
- **Server.** `server/src/app.ts` configures logging, CORS, Helmet and rate limiting. Auth requests are delegated to Better Auth. Business routes in `routes/` run session verification, route-specific role checks and Zod body/query/param parsing before invoking `services/`. `db/` owns the connection pool, schema and typed SQL access. Values bind to positional parameters. Startup applies the schema. Separate operator scripts handle index maintenance and guarded legacy demo branding.
- **Roles.** Both roles can read their shop’s catalog, order details and movements, receive stock, pack and ship eligible orders. Owners also manage materials and orders, cancel or deliver eligible orders, and view reports and briefs. Staff catalog and order responses omit prices and buyer phones. Staff order lists default to today’s pending and packed orders in India time.

| PostgreSQL tables | Responsibility |
|---|---|
| `shops`, `users` | Tenant and app membership linked to the auth identity |
| `products`, `orders`, `inventory_movements`, `counters` | Material catalog and available stock, order line and status history snapshots, stock ledger, and per-shop order numbering |
| `ai_briefs` | Saved source aggregates, brief output, provider and generation lease, unique per shop and week |
| `user`, `session`, `account`, `verification` | Better Auth persistence |

### Order lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> packed
  packed --> shipped
  shipped --> delivered
  pending --> cancelled
  packed --> cancelled
  delivered --> [*]
  cancelled --> [*]
```

Owners can perform all listed transitions. Staff can perform only `pending → packed` and `packed → shipped`. The update matches the shop, order ID and previously read status in SQL. An invalid or lost concurrent transition returns `409 ILLEGAL_TRANSITION`. Mobile reads the order after a `409` and accepts the retry as successful only if the stored status matches the target. Cancellation restores reserved stock within the same transaction. Packing, shipping and delivery leave the reservation balance alone.

### Engineering decisions

- **PostgreSQL for write invariants.** An order, its stock reservation and movement rows commit together. Conditional stock updates prevent overselling under concurrent writes, and server-side prices are integer paise. Partial unique indexes enforce per-shop receipt and order retry keys. Reusing a key with different content returns `409`.
- **Consistency on writes, responsiveness on reads.** TanStack Query can display cached readings on weak Wi-Fi, but stock and order state change only after the server accepts a request. The app has no persistent offline write queue. Receipt and order retry keys are held by the mounted form, so a restart can lose an ambiguous request’s key.
- **On-demand weekly brief.** An Owner POST takes a seven-India-calendar-day snapshot from the dashboard. Source inputs are order count, units, non-cancelled order value, top materials and current low stock. Gemini receives aggregates without customer records. Zod validates the returned JSON and a numeric grounding check rejects unsupported figures. Missing configuration, timeout, or invalid output produces a deterministic template.
- **Brief cache.** A PostgreSQL row is keyed by shop and IST Monday. A short lease coordinates generation and competing requests can receive `409 BRIEF_GENERATING`. A completed Gemini brief is reused for that cache week. An Owner can POST to regenerate a template. The returned generation timestamp marks a snapshot, while the Reports view queries current totals.

## Key API endpoints

Owner and Staff refer to authenticated, provisioned shop members. Business requests can also return `401` for an invalid session, `403` for missing access, or `429` for rate limiting.

| Method | Path | Access | Purpose and key codes |
|---|---|---|---|
| GET | `/health` | Public | Process liveness, `200` |
| GET | `/ready` | Public | Database readiness, `200` or `503` |
| POST | `/api/auth/sign-in/email` | Public | Better Auth email/password sign-in, `200` or `401` for invalid credentials |
| POST | `/api/auth/sign-out` | Session | End the Better Auth session |
| GET | `/api/me` | Both | Role and shop profile, `200` |
| GET | `/api/products` | Both | Search active grades or filter low stock, `200` |
| POST | `/api/products` | Owner | Add material, `201`, duplicate SKU `409` |
| PATCH | `/api/products/:id` | Owner | Edit grade, price or threshold, `200`, `404`, `409` |
| DELETE | `/api/products/:id` | Owner | Archive material, `204` or `404` |
| GET | `/api/products/:id/movements` | Both | Read stock ledger, `200` or `404` |
| POST | `/api/products/:id/movements` | Both | Record or safely replay a receipt, `201` or `409` |
| GET | `/api/orders` | Both | Search and filter orders, `200` |
| POST | `/api/orders` | Owner | Create pending order and reserve stock, `201` or `409` |
| GET | `/api/orders/:id` | Both | Read a role-filtered order, `200` or `404` |
| PATCH | `/api/orders/:id/status` | Both | Apply an allowed transition, `200`, `403`, `404` or `409` |
| GET | `/api/dashboard` | Owner | Roll up seven or thirty India calendar days, `200` |
| POST | `/api/ai/weekly-brief` | Owner | Prepare or retrieve the brief, `200`, `409` or `429` |

Invalid business input returns `400`. Lists paginate with `page` and `limit`, with a maximum page size of 50. The app-level rate limiter exempts both probes. The [API contract](docs/api-contract.md) still lists `429` for liveness.

## Local setup and demo

Use Node 22. From the repository root:

```sh
npm ci --prefix server
npm ci --prefix mobile
# Optional web client
npm ci --prefix web
```

Use [`.env.example`](.env.example) as the configuration reference. Set private server values in the server environment. The local server development command loads the root environment file.

| Scope | Variable names |
|---|---|
| Required server | `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `CORS_ORIGINS` |
| Optional server | `NODE_ENV`, `PORT`, `TRUST_PROXY_HOPS`, `LOG_LEVEL`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `SENTRY_DSN`, `RELEASE_SHA` |
| Mobile | `EXPO_PUBLIC_API_URL` overrides the built-in hosted HTTPS origin. Supply a trusted HTTPS API origin for local rehearsals. |
| Web | `VITE_API_URL` for sign-in and API requests. Optional monitoring uses `VITE_SENTRY_DSN` and `VITE_RELEASE_SHA`. |
| Local demo seed | `DATABASE_URL`, `DEMO_OWNER_PASSWORD`, `DEMO_STAFF_ONE_PASSWORD`, `DEMO_STAFF_TWO_PASSWORD`. Optional identity overrides are `DEMO_OWNER_UID`, `DEMO_STAFF_ONE_UID`, `DEMO_STAFF_TWO_UID`. The full seed accepts `DEMO_SEED_END_DATE`. |

For local development, start the API with `npm run dev:server`. For mobile, provide `EXPO_PUBLIC_API_URL` in the shell when targeting a specific API, then start Metro from `mobile/`:

```sh
EXPO_NO_DOTENV=1 node ./node_modules/expo/bin/cli start --go --lan
```

A phone on the same network can scan Metro’s QR code. The phone also needs to reach the configured HTTPS API. For web, supply `VITE_API_URL` and run `npm --prefix web run dev`.

For a disposable local rehearsal, export the seed variables privately and run `npm run demo:seed`. The helper accepts a dedicated loopback database named `polyops_demo`, refuses another tenant, and produces a quick synthetic fixture ending today in IST. Replacing an existing demo requires `--replace-demo`. The helper prints account emails and password variable names. Check `/health` and `/ready` before sign-in. [Step-by-step walkthrough](docs/demo.md)

## Verification and limits

- Run `npm run check` for server and mobile checks. Server tests use Jest, Supertest, and in-process PGlite. Gemini tests mock the provider. Mobile tests exercise session restoration, route resolution, retry behavior and screen state with local fixtures.
- Expo exports verify bundling. Native keyboard, connectivity and deployment behavior need testing on the demo device. The linked APK is an Android preview artifact.
- Running the local seed does not populate EC2’s database. The EC2 release can restore the prior container on a local readiness failure. Database schema rollback is manual.
- Mobile browsing and submissions need API connectivity. Cached order and inventory views can lag writes by another device.

Codex authored the implementation with Rajat’s explicit authorization. [Session history](docs/ai-sessions/2026-11-19-d01-packbay-build.md)
