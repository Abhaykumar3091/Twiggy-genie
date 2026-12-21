# Twiggy Genie — Deployment Guide

This document prepares **Twiggy Genie** for production deployment using:

| Layer | Provider | Service / Package |
| --- | --- | --- |
| **Database** | **Neon** (managed PostgreSQL with TLS) | `packages/database` (Prisma schema & migrations) |
| **Commerce API** | **Render** (Node Web Service) | `apps/api` (`@twiggy/api`) |
| **MCP Server** | **Render** (Node Web Service) | `apps/mcp` (`@twiggy/mcp`) |
| **Web Frontend** | **Vercel** (Next.js 15) | `apps/web` (`@twiggy/web`) |

> Do **not** deploy, create paid resources, or make the GitHub repository public without explicit owner approval.
> Use [`.env.production.example`](.env.production.example) as the placeholder-only reference; never commit real `.env` files or secrets.

---

## 1. Architecture & Service URLs

```text
Browser (Vercel)
  ├── REST + SSE ──► Commerce API (Render: https://<api-service>.onrender.com)
  │                    ├── PostgreSQL (Neon, TLS)
  │                    └── OrderSimulator (background poller)
  └── Optional MCP ─► MCP Server (Render: https://<mcp-service>.onrender.com/mcp)
                       └── PostgreSQL (Neon, TLS)

External MCP Clients (Claude Desktop / Cursor / MCP Inspector)
  └── Streamable HTTP + Bearer JWT ──► https://<mcp-service>.onrender.com/mcp
```

Both `apps/api` and `apps/mcp` **must** share the exact same `DATABASE_URL` and `JWT_SECRET` so tokens issued by the API are accepted by the MCP server.

---

## 2. Database Setup (Neon PostgreSQL)

1. Create a PostgreSQL database on [Neon](https://neon.tech) (e.g., `twiggy_genie`).
2. Copy both connection strings:
   - **Pooled URL** (with `sslmode=require`) for runtime `DATABASE_URL` on Render.
   - **Direct URL** (unpooled, `sslmode=require`) for running migrations.
3. Run the production migration from a trusted terminal (or one-off CI/CD step):

```bash
# Replace with your Neon direct connection string
DATABASE_URL="postgresql://DB_USER:DB_PASSWORD@YOUR-NEON-DIRECT-HOST.neon.tech/twiggy_genie?sslmode=require" \
  npm run db:migrate:deploy
```

4. Seed the supplied dataset (120 restaurants, 3,000 dishes — idempotent):

```bash
DATABASE_URL="postgresql://DB_USER:DB_PASSWORD@YOUR-NEON-DIRECT-HOST.neon.tech/twiggy_genie?sslmode=require" \
  npm run db:seed
```

---

## 3. Commerce API Service (Render)

- **Runtime**: Node 20+
- **Root Directory**: repository root
- **Build Command**:
  ```bash
  npm ci --include=dev && npm run db:generate && npm run build --workspace=@twiggy/shared && npm run build --workspace=@twiggy/policy && npm run build --workspace=@twiggy/database && npm run build --workspace=@twiggy/commerce && npm run build --workspace=@twiggy/mcp && npm run build --workspace=@twiggy/agent && npm run build --workspace=@twiggy/api
  ```
- **Start Command**:
  ```bash
  node apps/api/dist/server.js
  ```
- **Health Check Path**: `/health`
  - Returns `200 OK` with `{ "status": "ok", "service": "twiggy-genie-api", "llm_configured": ..., "simulator_enabled": ... }` after executing `SELECT 1` against PostgreSQL.

### Required Environment Variables (API)

| Variable | Example / Notes |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Neon pooled URL (`?sslmode=require`) |
| `JWT_SECRET` | Strong random secret (min 32+ chars; must match MCP service) |
| `API_PORT` | `10000` (match Render's service port) |
| `API_HOST` | `0.0.0.0` |
| `CORS_ORIGINS` | `https://<your-app>.vercel.app` (comma-separated, no trailing slash) |
| `SIMULATOR_ENABLED` | `true` |
| `EVAL_TOKEN_ENABLED` | `false` by default in prod; set `true` only with `EVAL_TOKEN_ADMIN_KEY` |
| `EVAL_TOKEN_ADMIN_KEY` | Shared secret expected in `X-Eval-Admin-Key` header |
| `LLM_API_KEY` | Optional (omit to run in deterministic planner mode) |
| `LLM_BASE_URL` | Optional (default `https://api.openai.com/v1`) |
| `LLM_MODEL` | Optional (default `gpt-4o-mini`) |

> **Port note**: `apps/api/src/server.ts` reads `API_PORT` (default `4000`). On Render, set `API_PORT=10000` explicitly to match Render's default port binding (or pass `PORT` matching `API_PORT`).

---

## 4. MCP Server Service (Render)

- **Runtime**: Node 20+
- **Root Directory**: repository root
- **Build Command**:
  ```bash
  npm ci --include=dev && npm run db:generate && npm run build --workspace=@twiggy/shared && npm run build --workspace=@twiggy/policy && npm run build --workspace=@twiggy/database && npm run build --workspace=@twiggy/commerce && npm run build --workspace=@twiggy/mcp
  ```
- **Start Command**:
  ```bash
  node apps/mcp/dist/server.js
  ```
- **Health Check Path**: `/health`
  - Returns `200 OK` with `{ "status": "ok", "service": "twiggy-genie-mcp", "tools": [...], "active_sessions": ... }`.

### Required Environment Variables (MCP)

| Variable | Example / Notes |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Same Neon pooled URL as API (`?sslmode=require`) |
| `JWT_SECRET` | Exact same secret as API |
| `MCP_PORT` | `10000` (match Render's service port) |
| `MCP_HOST` | `0.0.0.0` |
| `EVAL_TOKEN_ENABLED` | Match API policy (`false` by default, or `true` with `EVAL_TOKEN_ADMIN_KEY`) |
| `EVAL_TOKEN_ADMIN_KEY` | Match API |

> **Port note**: `apps/mcp/src/server.ts` reads `MCP_PORT` (default `4100`). Set `MCP_PORT=10000` on Render explicitly.

---

## 5. Next.js Web Frontend (Vercel)

- **Framework Preset**: Next.js
- **Root Directory**: `apps/web`
- **Install Command** (from repo root or workspace-aware): `npm ci`
- **Build Command**: `npm run build`
- **Required Environment Variables (Vercel)**:

| Variable | Example |
| --- | --- |
| `NEXT_PUBLIC_API_URL` | `https://<api-service>.onrender.com` |
| `NEXT_PUBLIC_MCP_URL` | `https://<mcp-service>.onrender.com/mcp` |

After deploying the frontend on Vercel, add the final Vercel URL (e.g., `https://<your-app>.vercel.app`) to `CORS_ORIGINS` on the Render API service and redeploy/restart the API.

---

## 6. MCP Authentication & Error Behavior

Every request to `POST /mcp` (as well as `GET`/`DELETE /mcp` for active sessions) requires a valid Bearer JWT issued by the API (`POST /api/auth/signup`, `POST /api/auth/login`, or `POST /api/eval/token`):

```text
Authorization: Bearer <token>
```

Error status codes returned by `apps/mcp`:

| Condition | HTTP Status | Error Code | Details Exposed |
| --- | --- | --- | --- |
| Missing `Authorization` header | `401` | `UNAUTHORIZED` | Safe generic message |
| Invalid scheme, malformed JWT, bad signature, expired, or revoked token | `401` | `UNAUTHORIZED` | Safe generic message |
| Session belongs to another user | `403` | `FORBIDDEN` | Safe generic message |
| Invalid JSON body | `400` | `VALIDATION_ERROR` | Safe generic message |
| Database / auth backend failure | `503` | `SERVICE_UNAVAILABLE` | No internal error details, SQL, or credentials |
| Unexpected transport error | `500` | `INTERNAL_ERROR` | No internal error details or stack trace |

### Connecting an External MCP Client

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://<mcp-service>.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN_HERE"
      }
    }
  }
}
```

### Generating an Evaluation Token (when enabled)

```bash
curl -X POST https://<api-service>.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -H "X-Eval-Admin-Key: YOUR_EVAL_ADMIN_KEY" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

---

## 7. CORS Checklist

- **API (`apps/api`)**: Set `CORS_ORIGINS` to exact frontend origin(s), comma-separated (no trailing slash). Example: `https://twiggy-genie.vercel.app`.
- **MCP (`apps/mcp`)**: Already sets `Access-Control-Allow-Origin: *`, allows `Content-Type, Authorization, Mcp-Session-Id, X-Eval-Admin-Key`, and exposes `Mcp-Session-Id`.
- If you see browser CORS failures, verify `CORS_ORIGINS` matches the exact `https://` origin shown in the browser address bar.

---

## 8. Post-Deployment Verification Checklist

1. `GET https://<api-service>.onrender.com/health` returns `200` with `"status": "ok"`.
2. `GET https://<mcp-service>.onrender.com/health` returns `200` with all 8 tools listed.
3. Unauthenticated `POST https://<mcp-service>.onrender.com/mcp` returns `401`.
4. Authenticated MCP client discovers all 8 tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
5. Vercel frontend loads, authenticates, searches restaurants, previews order, confirms, and tracks live status updates over SSE.
