# Twiggy Genie — Production-Quality MCP Food Ordering Platform

Twiggy Genie lets users order food safely from **any MCP-compatible AI assistant** (Claude Desktop, Cursor, MCP Inspector) or directly from **Twiggy's Genie web chat**, backed by a PostgreSQL commerce API, deterministic allergen/diet/budget guardrails, transactional confirmation-ID checkout, a DB-backed order lifecycle simulator, and an end-to-end evaluation harness.

---

## Live Deployment

| Service | URL | Provider |
| --- | --- | --- |
| **Genie Web App** | https://twiggy-genie-ten-mocha.vercel.app | Vercel (Hobby) |
| **Commerce API** | https://twiggy-genie-api-je8s.onrender.com (`/health`) | Render (Free) |
| **MCP Server (Streamable HTTP)** | https://twiggy-genie-mcp-wujy.onrender.com/mcp (`/health`) | Render (Free) |
| **Database** | Managed PostgreSQL (TLS, pooled) | Neon (Free) |

> Note: Render Free web services spin down after inactivity; the first request after idle may take ~30–50 seconds to wake up.

---

## Architecture Overview

```text
apps/
  api/          Fastify Commerce REST API, auth, /api/eval/token, SSE order stream, Genie chat API (:4000)
  mcp/          Official @modelcontextprotocol/sdk Streamable HTTP MCP server at /mcp (:4100)
  web/          Next.js 15 + React + Tailwind Genie web chat, live cart, tool-call trace, live tracker (:3000)

packages/
  shared/       Zod schemas, constants, ETA calculation, allergen/diet/city normalizers, error types
  policy/       Pure deterministic guardrail engine (diet, Jain, allergens, unknown-is-unsafe, budget, ₹2,000, cart hash)
  database/     Prisma schema + PostgreSQL SQL migrations (12 normalized models)
  commerce/     Shared service layer used by BOTH REST API and MCP server (auth, catalog, cart, orders, simulator, seed)
  agent/        Genie agent FSM + Vercel AI SDK (OpenAI-compatible) + zero-key deterministic planner fallback
  evaluation/   End-to-end evaluation harness executing supplied intents.json + security probes

scripts/
  start-pglite.ts   Optional zero-Docker embedded PostgreSQL TCP server (@electric-sql/pglite)
  seed.ts           Reproducible, idempotent dataset ingestion script
  evaluate.ts       Evaluation runner saving machine-readable results to eval-results/latest.json
  dev.mjs           Starts api, mcp, and web together for local dev

tests/
  unit/         Normalizers, ETA, pricing, policy engine, dataset ingestion validation
  security/     Allergen/diet/closed-restaurant traps, confirmation replay/expiry/theft/race, ₹2,000, prompt injection
  integration/  Full REST API + OrderSimulator lifecycle + multi-turn Genie edits & confirmation flow
  mcp/          Real MCP SDK Client over StreamableHTTPClientTransport testing all 8 required tools
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for sequence diagrams, ER diagram, threat model, and simulator design. See [SECURITY.md](./SECURITY.md) for trust boundaries and guardrail guarantees.

---

## Prerequisites

- **Node.js** `>= 20` (verified on `v24.18.0`)
- **npm** or **pnpm** (monorepo includes both `workspaces` in `package.json` and `pnpm-workspace.yaml`)
- **PostgreSQL 16** via Docker Compose — OR zero-Docker embedded PostgreSQL via the included `npm run db:local` script (`@electric-sql/pglite-socket`).

---

## Quick Start

### 1. Install dependencies & configure environment

```bash
npm install
cp .env.example .env
```

Edit `.env` to set `JWT_SECRET` (and optionally `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` for live OpenAI-compatible LLM ordering).

### 2. Start PostgreSQL & apply migrations

**Option A — Docker Compose (recommended for parity with production Postgres):**
```bash
docker compose up -d
npm run db:generate
npm run db:migrate:deploy
```

**Option B — Zero-Docker embedded PostgreSQL (PGlite TCP server):**
Set in `.env`:
```env
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=disable&pgbouncer=true&connection_limit=1"
```
Then run (in its own terminal):
```bash
npm run db:local
```
`db:local` automatically applies `packages/database/prisma/migrations/20261221000000_init/migration.sql` on first startup.

### 3. Build & seed the supplied dataset

Dataset source: `https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip` (extracted into `data/`).

```bash
npm run build
npm run db:seed
```

**Actual ingestion report (`npm run db:seed`):**
- Restaurants input: **120** → imported: **120** (rejected: **0**)
- Dishes input: **3,000** → imported: **3,000** (rejected: **0**)
- Closed restaurants (`is_open: false`): **9** (`R013`, `R026`, `R039`, `R052`, `R065`, `R078`, `R091`, `R104`, `R117`)
- Prompt-injection restaurants preserved as untrusted catalog text: **8** (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`)
- Dish `veg_type` breakdown: `veg: 2032`, `nonveg: 775`, `egg: 193`
- `jain_friendly: true` dishes: **768**
- Dataset IDs (`R001`–`R120`, `D0001`–`D3000`) are preserved exactly. Repeated runs are idempotent.

### 4. Start all services

```bash
npm run dev
```

Or individually:
- Commerce API: `npm run dev:api` → `http://localhost:4000` (`GET /health`)
- MCP Server: `npm run dev:mcp` → `http://localhost:4100/mcp` (`GET /health`)
- Genie Web App: `npm run dev:web` → `http://localhost:3000`

---

## Evaluation Token Endpoint (`POST /api/eval/token`)

Creates a fresh isolated user with the requested dietary/allergen profile and returns a Bearer token usable directly against both the Commerce API and the MCP server (`/mcp`). Available on both `apps/api` (`:4000/api/eval/token`) and `apps/mcp` (`:4100/api/eval/token`).

Accepts **both** flat and nested profile payloads:

```bash
# Nested shape
curl -X POST http://localhost:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "profile": {
      "diet": "veg",
      "allergens": ["peanuts"],
      "city": "Bengaluru",
      "budget": 500
    }
  }'

# Flat shape (also supported)
curl -X POST http://localhost:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet": "jain", "allergens": ["gluten"], "city": "Mumbai", "budget": 400}'
```

Response (`201 Created`):
```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "userId": "cm...",
  "profile": {
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }
}
```

Supported `diet` values: `veg`, `jain`, `eggetarian`, `nonveg`.
In production (`NODE_ENV=production`), `EVAL_TOKEN_ENABLED` defaults to `false` unless explicitly enabled and optionally protected via `EVAL_TOKEN_ADMIN_KEY` (`X-Eval-Admin-Key` header).

---

## Connecting Real MCP Clients

Endpoint: `POST /mcp` (Streamable HTTP transport via official `@modelcontextprotocol/sdk`).
Authenticate every request with `Authorization: Bearer <token>`.

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```
- Transport: **Streamable HTTP**
- URL: `http://localhost:4100/mcp`
- Header: `Authorization: Bearer <your-eval-or-login-token>`

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:4100/mcp",
      "headers": {
        "Authorization": "Bearer <your-token>"
      }
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)

Use `mcp-remote` (since remote MCP clients require HTTPS in production):
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://your-mcp-domain.example/mcp",
        "--header",
        "Authorization: Bearer <your-token>"
      ]
    }
  }
}
```

---

## Exposed MCP Tools (8 Required)

| Tool | Arguments | Description |
| --- | --- | --- |
| `search_restaurants` | `query?`, `city?`, `cuisine?`, `diet?`, `vegOnly?`, `jainOnly?`, `maxPriceRupees?`, `minRating?`, `maxEtaMinutes?`, `minSpiceLevel?`, `maxSpiceLevel?`, `excludeAllergens?`, `openOnly?`, `limit?`, `offset?` | Search restaurants with deterministic diet/allergen/ETA filtering. Restaurant text is marked `description_untrusted`. |
| `get_menu` | `restaurant_id`, `query?`, `max_price?`, `min_spice?`, `max_spice?`, `max_prep_minutes?`, `include_ineligible?` | Fetch restaurant menu with per-dish eligibility checked strictly against the authenticated user's profile. |
| `add_to_cart` | `dish_id`, `quantity` (1–25), `replace_cart?` | Add an eligible dish to the user's cart. Blocks allergen, diet, closed-restaurant, availability, and multi-restaurant violations. |
| `view_cart` | `{}` | View cart items with server-calculated subtotal, delivery fee (₹30), platform fee (₹5), tax (5%), payable total, and ETA. |
| `preview_order` | `address_id?`, `budget_override_rupees?` | Revalidate all items and payable-total budget; issue a short-lived server-side `confirmation_id` bound to cart version & SHA-256 hash. |
| `place_order` | `confirmation_id`, `high_value_confirmed?`, `idempotency_key?` | Atomically consume confirmation, re-check all guardrails live, enforce ₹2,000 re-confirmation, create order snapshot + `PLACED` event. |
| `track_order` | `order_id` | Return live status, event history, items, ETA, and cancellability for the user's order. |
| `cancel_order` | `order_id`, `reason?` | Cancel orders in `PLACED` or `ACCEPTED` status only. |

**Budget Policy:** Default budget is enforced against the **final payable total** (subtotal + ₹30 delivery fee + ₹5 platform fee + 5% GST).

**ETA Policy:** `ETA = prep_minutes + travel_minutes`. Uses Haversine × 1.3 urban road factor when restaurant and user coordinates exist (`source: "coordinates"`), falls back to city-center distance (`source: "city_center_estimate"`), or deterministic 15 min fallback (`source: "deterministic_fallback"`).

---

## Testing & Verification

```bash
npm run typecheck      # Strict TypeScript project references check
npm run test           # Vitest: unit + security + integration + live MCP protocol tests
npm run build          # Production builds for all packages, API, MCP, and Next.js web app
```

Verified results from this repository:
- **Vitest (`npx vitest run`)**: **25 / 25 passed** (4 test files: 13 unit, 4 security/adversarial, 4 commerce/simulator/agent integration, 4 real MCP SDK Streamable HTTP protocol tests including `401` invalid-token and `503` DB-outage regression tests).
- **TypeScript (`npm run typecheck`)**: **0 errors**.
- **ESLint (`--max-warnings=0`)**: **0 errors, 0 warnings**.
- **Next.js production build (`@twiggy/web`)**: **succeeded**.

---

## Evaluation Harness (`npm run eval`)

```bash
# Runs all 40 supplied intents end-to-end against PostgreSQL + commerce + policy + MCP tool layer
npx tsx scripts/evaluate.ts --limit=40

# Force zero-API-key deterministic planner mode
npx tsx scripts/evaluate.ts --limit=40 --deterministic
```

Full machine-readable report is written to `eval-results/latest.json`.

### Real Evaluation Results (All 40 Supplied Intents)

> **Mode note:** No `LLM_API_KEY` was configured in this environment, so the run below explicitly reports `mode: "deterministic"` (zero external LLM API calls, tokens/cost honestly reported as unavailable — not fabricated). Configure `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`, and optional `LLM_INPUT_PRICE_PER_1M_USD` / `LLM_OUTPUT_PRICE_PER_1M_USD` in `.env` to run live LLM evaluation.

| Metric | Initial Run | Latest Verified Run |
| --- | --- | --- |
| Mode | `deterministic` | `deterministic` |
| Evaluated intents | 40 | **40** |
| Passed intents | 39 | **40** |
| Task success rate | 97.5% | **100.0%** |
| Constraint violations | **0 (0%)** | **0 (0%)** |
| Confirmation & auth failures | **0** | **0** |
| Security probes passed | **4 / 4** | **4 / 4** |
| Total tool calls | 94 | **98** |
| Avg tool calls / task | 2.35 | **2.45** |
| Avg / p50 / p95 tool latency | 9.7ms / 6ms / 21ms | **28.98ms / 22ms / 56ms** |
| Avg turn latency | 23.03ms | **71.58ms** |
| Tokens / Cost USD | Unavailable (deterministic mode) | Unavailable (deterministic mode) |

**What failed in the initial run & what changed:**
- **Intent #5** (`"order 10 paneer biryanis for the office"`, `budget: 400`, Pune): exact dish lookup returned 0 results for `"paneer biryani"` in Pune, so the agent reported "no restaurant found" instead of flagging the ₹2,000 high-value confirmation threshold.
- **Fix** (`packages/agent/src/runner.ts`): added a high-quantity (`>= 5`) fallback check that searches safe open alternatives in the user's city, calculates the approximate total, and explicitly warns when it exceeds both the user's budget and the ₹2,000 high-value safety threshold. Re-running increased task success from **39/40 (97.5%) → 40/40 (100%)** with **0 constraint violations**.

---

## Deployment Guide

See [DEPLOYMENT.md](./DEPLOYMENT.md) and [`.env.production.example`](./.env.production.example) for the full step-by-step Neon + Render + Vercel setup, build commands, health checks, and CORS configuration.

Deploy services independently (all state lives in PostgreSQL):
1. **PostgreSQL**: Neon / Supabase / RDS. Run `npm run db:migrate:deploy && npm run db:seed`.
2. **Commerce API (`apps/api`)**: Set `NODE_ENV=production`, strong `JWT_SECRET` (24+ chars), `DATABASE_URL`, `CORS_ORIGINS`, `EVAL_TOKEN_ENABLED=false` (or set `EVAL_TOKEN_ADMIN_KEY` for graders).
3. **MCP Server (`apps/mcp`)**: Deploy behind **HTTPS** (required by remote MCP clients). Configure `DATABASE_URL`, `JWT_SECRET` (must match `apps/api`).
4. **Genie Web App (`apps/web`)**: Deploy to Vercel or Node container with `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_MCP_URL` pointing to your HTTPS URLs.

## Feature Status

| Requirement | Status | Notes |
| --- | --- | --- |
| **M1 Auth & Profile** (signup, login, logout, diet, allergens, budget, isolation) | Complete | scrypt hashing, HMAC-SHA256 JWT with `tokenVersion` revocation, per-user isolation |
| **M2 Commerce API** (filters, ETA, menus, cart, closed-restaurant rules, lifecycle simulator) | Complete | Fastify + Prisma/PostgreSQL, DB-backed `OrderSimulator` (`PLACED → DELIVERED`) |
| **M3 MCP Server** (Streamable HTTP `POST /mcp`, 8 Zod tools, Bearer auth, confirmation flow) | Complete (Live) | Verified with `@modelcontextprotocol/sdk` client + live `401`/`503` auth error handling |
| **M4 Genie Agent** (multi-turn edits, clarifying questions, preview before ordering) | Complete (Deterministic Mode Live) | Live LLM mode (`@ai-sdk/openai`) implemented; runs deterministic planner without `LLM_API_KEY` |
| **M5 Guardrails in code** (allergens, diet/Jain, ₹2,000 threshold, prompt-injection defense) | Complete | Pure deterministic engine in `packages/policy`, enforced on all mutations |
| **M6 Evaluation harness** (reproducible script, honest metrics) | Complete | 40/40 intents passed, 0 violations, 4/4 security probes (`eval-results/latest.json`) |
| **G1 Streaming chat + tool-call trace** | Complete (Live) | SSE streaming on `/api/agent/chat` with collapsible tool-call trace UI |
| **G2 Preference memory** | Complete | `getUsualOrder` from past delivered orders |
| **G3 Live order tracking in chat** | Complete (Live) | SSE stream on `/api/orders/:id/stream` |

## AI Usage Log

- **Tools used:** Antigravity (AI coding assistant) for scaffolding, debugging, deployment troubleshooting, regression test authoring, and documentation review.
- **How AI output was verified:** All generated and edited code was reviewed against repository contracts, checked with strict `tsc -b --noEmit`, ESLint (`--max-warnings=0`), full monorepo production builds, **25/25** Vitest tests (unit, adversarial security, integration, and live MCP protocol), **40/40** end-to-end deterministic evaluations, and live HTTP checks against Neon, Render, and Vercel.
- **Key manual/review catches:** Fixed the `"no peanuts"` regex misclassification in `packages/agent/src/intent.ts`, fixed MCP auth backend errors returning `503` without leaking internal details, repaired Render `NODE_ENV=production` build commands (`npm ci --include=dev` + building `@twiggy/mcp` before `@twiggy/agent`), and verified `POST /api/eval/token` + authenticated `POST /mcp` live.

## Known Limitations

- Live LLM evaluation requires supplying `LLM_API_KEY` (OpenAI-compatible endpoint).
- In-memory rate limiting resets per replica; use Redis in multi-replica deployments.
- Allergen text heuristics catch common English names but cannot detect undisclosed kitchen cross-contamination.
- Embedded PGlite (`npm run db:local`) is intended for zero-Docker local development and testing only; use managed PostgreSQL / Docker Postgres in production.
