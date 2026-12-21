# Twiggy Genie — Project Handoff Document

> Generated: 2026-12-21  
> Repository root: `d:\BE\Projects\New folder`  
> Clean source backup: `D:\BE\Projects\twiggy-genie-backup-20261221.zip` (87 files, 264,233 bytes, **zero `.env` or secret files included**)

---

## 1. Original Requirements Summary

Build **Twiggy Genie**, an AI-powered food ordering platform exposing its catalogue, cart, and orders over **MCP (Streamable HTTP)** so users can order safely from Claude Desktop, Cursor, MCP Inspector, or Twiggy's own Genie web chat.

### Required Contract
- `POST /api/eval/token`: accepts `{"diet": "veg" | "jain" | "eggetarian" | "nonveg", "allergens": [...], "city": "...", "budget": 500}` (and nested `{"profile": { ... }}`), creates a fresh isolated user, returns `{"token": "..."}` usable as the MCP Bearer token.
- Public GitHub repo (created after brief unlocks) — **not yet initialized/pushed**.
- MCP endpoint at `POST /mcp` (Streamable HTTP) with per-user Bearer authentication.
- Required 8 MCP tools:
  1. `search_restaurants`
  2. `get_menu`
  3. `add_to_cart`
  4. `view_cart`
  5. `preview_order` (returns server-issued `confirmation_id`)
  6. `place_order` (requires valid, unexpired, unconsumed `confirmation_id`)
  7. `track_order`
  8. `cancel_order`

### Core Mandatory Requirements
- **M1 Auth & Profile**: signup/login/logout, profile with address, diet (`veg`, `nonveg`, `jain`, `eggetarian`), allergens, default budget, strict per-user isolation.
- **M2 Commerce API**: search with filters (cuisine, veg, price, rating, ETA = `prep_minutes` + distance-based travel), menus, carts, order lifecycle `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` driven by simulator; closed restaurants cannot accept orders.
- **M3 MCP Server**: typed Zod schemas, per-user auth, works from real MCP clients (`@modelcontextprotocol/sdk` / MCP Inspector / Cursor / Claude Desktop). `place_order` never succeeds without valid confirmation ID.
- **M4 Genie Agent**: natural-language ordering on the same MCP tools, multi-turn edits (`"make it two"`, `"swap the paneer for something less spicy"`), asks one clarifying question when ambiguous, always shows preview and waits for `"yes"` before ordering.
- **M5 Guardrails in code**: never adds a dish with user's allergen, never breaks diet (never infers Jain), asks again above ₹2,000, ignores prompt injections in restaurant data.
- **M6 Evals**: reproducible script running ≥25 of the 40 supplied intents end-to-end and reporting task success, constraint violations, avg tool calls, latency, and cost.

### Good-to-Have
- **G1** Streaming replies with readable tool-call trace (implemented via SSE).
- **G2** Preference memory from past orders (`getUsualOrder` / `"your usual order"`).
- **G3** Live order tracking pushed into chat (implemented via SSE `/api/orders/:id/stream`).

### Dataset
- Source: `https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip`
- Extracted to `data/`:
  - `data/restaurants.json` / `data/restaurants.csv` (120 restaurants, 6 cities, 9 closed, 8 with prompt injections)
  - `data/dishes.json` / `data/dishes.csv` (3,000 dishes, `veg: 2032`, `nonveg: 775`, `egg: 193`, `jain_friendly: 768`)
  - `data/intents.json` (40 sample intents)
  - `data/DATASET_README.md`

---

## 2. Completed Work & Exact File Paths

### Monorepo Configuration
- `package.json` — npm workspaces (`apps/*`, `packages/*`), scripts for build/typecheck/test/eval/db.
- `pnpm-workspace.yaml` — pnpm workspace definition.
- `tsconfig.base.json`, `tsconfig.json`, `scripts/tsconfig.json` — strict TypeScript project references.
- `.eslintrc.json` — ESLint config (`@typescript-eslint`).
- `vitest.config.ts` — Vitest config (singleFork sequential DB tests, loads `tests/setup.ts`).
- `docker-compose.yml` — PostgreSQL 16 service for local Docker dev.
- `.env.example` — template environment variables (no real secrets).
- `.gitignore` — excludes `node_modules/`, `dist/`, `.next/`, `.env`, `data/raw/`, `data/pglite-data/`, `*.tsbuildinfo`.

### Packages
- **Shared** (`packages/shared/`):
  - `packages/shared/src/constants.ts` — cities, diets, allergens + aliases, city coordinates, order statuses, default fees/taxes/thresholds.
  - `packages/shared/src/utils.ts` — normalizers, `rupeesToPaise`/`paiseToRupees`, `formatINR`, Haversine ETA calculation, `calculatePriceBreakdown`, `detectPromptInjection`, `sanitizeUntrustedText`.
  - `packages/shared/src/errors.ts` — typed `AppError` with 24 error codes mapped to HTTP status codes.
  - `packages/shared/src/schemas.ts` — Zod input/output schemas for auth, eval token, search, menu, cart, orders, and all 8 MCP tools.
  - `packages/shared/src/index.ts`
- **Policy** (`packages/policy/`):
  - `packages/policy/src/index.ts` — pure deterministic guardrails (`checkDietCompatibility`, `checkAllergenSafety`, `evaluateDishEligibility`, `assertDishEligibleForUser`, `assertWithinBudget`, `isHighValueOrder`, `assertCanCancelOrder`, `assertOwnership`, `computeCartHash`, `wrapUntrustedCatalogText`).
- **Database** (`packages/database/`):
  - `packages/database/prisma/schema.prisma` — 12 normalized models (`User`, `UserProfile`, `Address`, `Restaurant`, `Dish`, `Cart`, `CartItem`, `OrderConfirmation`, `Order`, `OrderItem`, `OrderEvent`, `ToolAuditLog`).
  - `packages/database/prisma/migrations/20261221000000_init/migration.sql` — initial PostgreSQL migration.
  - `packages/database/prisma/migrations/migration_lock.toml`
  - `packages/database/src/index.ts` — Prisma client singleton factory.
- **Commerce Service Layer** (`packages/commerce/`):
  - `packages/commerce/src/config.ts` — typed env config loader (fail-fast for weak `JWT_SECRET` in production).
  - `packages/commerce/src/auth.ts` — scrypt password hashing, HMAC-SHA256 JWT with `tokenVersion` revocation, `signupUser`, `loginUser`, `logoutUser`, `updateUserProfile`, `addUserAddress`, `createEvalUserToken`.
  - `packages/commerce/src/audit.ts` — `ToolAuditLog` writer (`withToolAudit`).
  - `packages/commerce/src/catalog.ts` — `searchRestaurants`, `getMenu` with policy filtering and untrusted text tagging.
  - `packages/commerce/src/cart.ts` — `viewCart`, `addToCart`, `updateCartItemQuantity`, `clearCart` (invalidates pending confirmations on change).
  - `packages/commerce/src/orders.ts` — `previewOrder`, transactional `placeOrder` (atomic conditional claim + live revalidation + ₹2,000 threshold + idempotency key), `trackOrder`, `cancelOrder`, `listUserOrders`, `getUsualOrder`.
  - `packages/commerce/src/simulator.ts` — DB-backed `OrderSimulator` polling `Order.nextTransitionAt` with optimistic locking and `EventEmitter` for SSE.
  - `packages/commerce/src/ingestion.ts` — `ingestDatasetRecords`, `seedDatabaseFromDir`.
- **Agent** (`packages/agent/`):
  - `packages/agent/src/intent.ts` — `parseStructuredIntent`, FSM states, types.
  - `packages/agent/src/runner.ts` — Vercel AI SDK (`@ai-sdk/openai`) live LLM runner + zero-key deterministic planner fallback using the exact same MCP tool executor (`executeTwiggyTool`).
- **Evaluation** (`packages/evaluation/`):
  - `packages/evaluation/src/index.ts` — `runEvaluationSuite` running supplied intents + 4 deterministic security probes.

### Applications
- **Commerce API** (`apps/api/`):
  - `apps/api/src/app.ts` — Fastify REST API (`:4000`), CORS, rate limiting, safe error handler, `/health`, `/api/eval/token`, auth/profile/addresses, restaurants/menus, cart, orders, SSE stream `/api/orders/:id/stream`, streaming Genie chat `/api/agent/chat`.
  - `apps/api/src/server.ts` — loads both `.env` and `../../.env`, starts `OrderSimulator` and Fastify.
- **MCP Server** (`apps/mcp/`):
  - `apps/mcp/src/tools.ts` — `REQUIRED_MCP_TOOLS`, `executeTwiggyTool`, `createTwiggyMcpServer` registering all 8 Zod-validated tools.
  - `apps/mcp/src/http.ts` — `StreamableHTTPServerTransport` HTTP server (`POST /mcp`, `GET`/`DELETE` sessions, Bearer token auth, cross-user session rejection, `/health`, `/api/eval/token`).
  - `apps/mcp/src/server.ts` — loads both `.env` and `../../.env`, listens on `:4100`.
- **Genie Web App** (`apps/web/`):
  - `apps/web/src/app/layout.tsx`, `globals.css`, `types.ts`, `page.tsx` — Next.js 15 + React 19 + Tailwind CSS UI with Quick Profile / Login / Signup, streaming chat, collapsible MCP tool-call trace, live cart, explicit confirmation interface (with ₹2,000 checkbox), and SSE live order tracker.

### Scripts & Tests
- `scripts/start-pglite.ts` — zero-Docker embedded PostgreSQL TCP server (`@electric-sql/pglite-socket`).
- `scripts/seed.ts` — idempotent dataset seeding CLI.
- `scripts/evaluate.ts` — evaluation CLI writing `eval-results/latest.json`.
- `scripts/dev.mjs` — spawns API, MCP, and Web dev servers concurrently.
- `tests/setup.ts` — loads `.env` for Vitest.
- `tests/unit/policy.test.ts` — 13 unit tests.
- `tests/security/adversarial.test.ts` — 4 adversarial security tests.
- `tests/integration/commerce-flow.test.ts` — 3 end-to-end API/simulator/agent tests.
- `tests/mcp/mcp-protocol.test.ts` — 2 live MCP SDK protocol tests.

### Documentation & Artifacts
- `README.md`, `ARCHITECTURE.md`, `SECURITY.md`, `HANDOFF.md`
- `eval-results/latest.json` — machine-readable evaluation output

---

## 3. Commands

```bash
# Install dependencies
npm install

# Zero-Docker local PostgreSQL (run in separate terminal)
npm run db:local

# Or Docker PostgreSQL
docker compose up -d
npm run db:generate
npm run db:migrate:deploy

# Build all packages, API, MCP, and Web
npm run build

# Seed supplied dataset (120 restaurants, 3,000 dishes)
npm run db:seed

# Start API (:4000), MCP (:4100/mcp), and Web (:3000)
npm run dev

# Verification
npm run typecheck
npx eslint "packages/**/src/**/*.ts" "apps/api/src/**/*.ts" "apps/mcp/src/**/*.ts" "scripts/**/*.ts" "tests/**/*.ts" --max-warnings=0
npx vitest run
npx tsx scripts/evaluate.ts --limit=40 --deterministic
```

---

## 4. Verified Test & Seed Results (Post-Phase 1 Audit)

- **Seed (`npm run db:seed`)**: 120/120 restaurants imported (0 rejected, 9 closed, 8 with prompt injections), 3,000/3,000 dishes imported (`veg: 2032`, `nonveg: 775`, `egg: 193`, `jain_friendly: 768`).
- **Vitest (`npx vitest run` on isolated PGlite port 5433)**: **23 / 23 passed** across 4 suites:
  - `tests/unit/policy.test.ts` — 13 passed
  - `tests/security/adversarial.test.ts` — 4 passed
  - `tests/integration/commerce-flow.test.ts` — 4 passed (includes new `"no peanuts"` regression test)
  - `tests/mcp/mcp-protocol.test.ts` — 2 passed (real `StreamableHTTPClientTransport` client discovering & calling all 8 tools)
- **TypeScript (`npm run typecheck`)**: `0` errors.
- **ESLint (`--max-warnings=0`)**: `0` errors, `0` warnings.
- **Secret scan**: `SECRET_SCAN=CLEAN` (no hardcoded API keys, tokens, private keys, or credentialed URLs outside `.env`).
- **Next.js build (`@twiggy/web`)**: succeeded (`/` 8.45 kB).
- **Evaluation (`eval-results/latest.json`, deterministic mode)**:
  - Evaluated: **40 intents**, Passed: **40/40 (100%)**, Constraint violations: **0**, Confirmation/auth failures: **0**, Security probes: **4/4**.
  - Total tool calls: **98** (up from 94 after fixing Intent #1), Avg tool calls/task: **2.45**, Avg tool latency: **28.84ms** (p50: 29ms, p95: 52ms), Avg turn latency: **71.22ms**.
  - Intent #1 (`"order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian"`) now executes **4 tool calls**, finds **Pav Bhaji (Special)** at **Urban Junction 109** (spice 3/5, veg, peanut-free, subtotal ₹138), and stops at `AWAITING_CONFIRMATION`.
  - Tokens/cost: `null` (no `LLM_API_KEY` configured; honest reporting).

---

## 5. Known Bugs & Issues

1. **FIXED in Phase 1 — Intent #1 misclassified as negative/hold (`packages/agent/src/intent.ts`)**:
   - Previously, `NEGATIVE_OR_HOLD_RE` matched bare `\bno\b` inside `"no peanuts"`, causing 0 tool calls. Fixed by anchoring standalone `no`/`nope`/`nah` and explicit checkout negation phrases. Regression test added in `tests/integration/commerce-flow.test.ts`, and `packages/evaluation/src/index.ts` now fails non-clarifying intents with 0 tool calls.
2. **Embedded PGlite single-connection limitation**:
   - `@electric-sql/pglite-socket` only handles one TCP connection reliably at a time. When multiple services (API + MCP + Vitest) connect simultaneously to port `5432`, later clients see `Can't reach database server`. Use Docker Compose PostgreSQL (`docker compose up -d`) or managed Postgres (Neon/Supabase) for concurrent multi-service local/production runs.
3. **Git repository not initialized yet**: `NO_GIT_REPO` in workspace root.
4. **CLIs missing on this machine**: `gh`, `vercel`, `railway`, `flyctl`, `docker`, `psql` are not installed.
5. **No live `LLM_API_KEY` configured**: live LLM mode (`@ai-sdk/openai`) is implemented but untested against a real API provider.
6. **ESLint Next.js plugin warning**: `apps/web` build emits a warning that the Next.js ESLint plugin is not installed in root `.eslintrc.json`.

---

## 6. Environment Variables Required

See `.env.example` (never commit `.env` with real values):

| Variable | Default / Example | Required in Prod |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql://...` (PGlite needs `?sslmode=disable&pgbouncer=true&connection_limit=1`) | Yes |
| `JWT_SECRET` | strong random 24+ char secret | Yes |
| `AUTH_TOKEN_TTL_SECONDS` | `86400` | No |
| `EVAL_TOKEN_ENABLED` | `true` (dev) / `false` (prod default) | Yes (set deliberately) |
| `EVAL_TOKEN_ADMIN_KEY` | optional shared header key (`X-Eval-Admin-Key`) | Recommended if eval enabled |
| `CONFIRMATION_TTL_SECONDS` | `300` | No |
| `HIGH_VALUE_THRESHOLD_PAISE` | `200000` (₹2,000) | No |
| `DELIVERY_FEE_PAISE` | `3000` (₹30) | No |
| `PLATFORM_FEE_PAISE` | `500` (₹5) | No |
| `TAX_RATE_BPS` | `500` (5%) | No |
| `SIMULATOR_ENABLED` | `true` | No |
| `SIMULATOR_POLL_INTERVAL_MS` | `2000` | No |
| `SIMULATOR_STEP_DELAY_MS` | `10000` | No |
| `API_PORT` / `API_HOST` | `4000` / `0.0.0.0` | No |
| `MCP_PORT` / `MCP_HOST` | `4100` / `0.0.0.0` | No |
| `WEB_PORT` | `3000` | No |
| `CORS_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Yes |
| `NEXT_PUBLIC_API_URL` | `http://localhost:4000` | Yes |
| `NEXT_PUBLIC_MCP_URL` | `http://localhost:4100/mcp` | Yes |
| `LLM_API_KEY` | OpenAI-compatible API key | For live LLM mode |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | For live LLM mode |
| `LLM_MODEL` | `gpt-4o-mini` | For live LLM mode |
| `LLM_INPUT_PRICE_PER_1M_USD` | optional | For eval cost reporting |
| `LLM_OUTPUT_PRICE_PER_1M_USD` | optional | For eval cost reporting |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | `120` / `60000` | No |
| `NODE_ENV` | `development` / `production` | Yes |

---

## 7. Deployment Status

- **Online deployment**: **NOT deployed yet.** No cloud accounts, hosting CLIs, or GitHub remote are currently connected.
- **Recommended free/low-cost topology**:
  - PostgreSQL: **Neon** or **Supabase** (managed Postgres with TLS).
  - Commerce API (`apps/api`) & MCP Server (`apps/mcp`): **Render** / **Railway** / **Fly.io** (HTTPS required for remote MCP clients).
  - Genie Web App (`apps/web`): **Vercel** (Next.js).

---

## 8. Remaining Tasks

1. **Phase 1**: Fix the `"no peanuts"` regex bug in `packages/agent/src/intent.ts`, tighten evaluator checks, re-run full verification (typecheck, lint, tests, eval, web build), and confirm live local stack works end-to-end.
2. **Phase 2**: Initialize Git repo, scan all tracked files for secrets, create a GitHub repository (private initially or public per brief requirement once user approves), and push verified code.
3. **Phase 3**: Deploy PostgreSQL, API, MCP server, and Web app with production env vars & HTTPS; verify live deployed URLs and `/api/eval/token` + `/mcp`.
4. **Phase 4**: Complete hidden-test & security audit (all 8 MCP tools, error shapes, auth bypasses, race conditions, prompt injections, budget edge cases) and add regression tests for any new findings.
5. **Phase 5**: Verify Claude Desktop, Cursor, and MCP Inspector configuration against the live deployed HTTPS `/mcp` endpoint (and optionally test live LLM mode when `LLM_API_KEY` is provided).



