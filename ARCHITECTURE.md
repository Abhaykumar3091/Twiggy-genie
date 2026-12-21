# Twiggy Genie — Architecture

## Component Diagram

```mermaid
flowchart LR
  subgraph Clients
    Web["Genie Web App (Next.js :3000)"]
    Ext["External MCP Clients (Claude Desktop, Cursor, MCP Inspector)"]
  end

  subgraph Services
    API["Commerce API (Fastify :4000)\nREST + SSE + /api/eval/token + /api/agent/chat"]
    MCP["Twiggy MCP Server (:4100)\nStreamable HTTP /mcp"]
    Sim["Order Lifecycle Simulator\nDB-backed polling worker"]
  end

  subgraph SharedPackages
    Agent["@twiggy/agent\nFSM + Vercel AI SDK"]
    Commerce["@twiggy/commerce\nAuth, Catalog, Cart, Orders, Audit"]
    Policy["@twiggy/policy\nDeterministic Guardrails"]
    Shared["@twiggy/shared\nZod Schemas, ETA, Normalizers"]
  end

  DB[("PostgreSQL (Prisma ORM)")]

  Web -->|"REST / SSE"| API
  Ext -->|"Bearer Token\nStreamable HTTP"| MCP
  API --> Agent
  Agent -->|"Exact same 8 tools"| MCP
  API --> Commerce
  MCP --> Commerce
  Sim --> DB
  Commerce --> Policy
  Commerce --> Shared
  Commerce --> DB
```

## Database Schema Relationships

```mermaid
erDiagram
  User ||--|| UserProfile : has
  User ||--o{ Address : owns
  User ||--|| Cart : owns
  User ||--o{ Order : places
  User ||--o{ OrderConfirmation : holds
  User ||--o{ ToolAuditLog : generates

  Restaurant ||--o{ Dish : serves
  Restaurant ||--o{ Cart : active_in
  Restaurant ||--o{ Order : fulfills

  Cart ||--o{ CartItem : contains
  Dish ||--o{ CartItem : referenced_by
  Cart ||--o{ OrderConfirmation : bound_to

  Order ||--o{ OrderItem : snapshots
  Order ||--o{ OrderEvent : logs
  OrderConfirmation ||--o| Order : consumed_into
```

Key design decisions:
- **Prices** stored as integer paise (`pricePaise`) to avoid floating-point rounding bugs.
- **Immutable order snapshots** (`OrderItem`) capture `dishName`, `unitPricePaise`, `quantity`, `vegType`, `jainFriendly`, and `allergens` at checkout time so future menu edits never alter historical orders.
- **Single-restaurant carts** enforce clean delivery ETAs and fulfillment semantics.
- **Dataset IDs preserved** (`R001`–`R120`, `D0001`–`D3000`) for evaluator contract compatibility.

## Confirmation ID Lifecycle

```mermaid
sequenceDiagram
  participant Client as User / AI Assistant
  participant MCP as MCP / Commerce Layer
  participant Policy as Policy Engine
  participant DB as PostgreSQL

  Client->>MCP: preview_order()
  MCP->>DB: Load cart + restaurant + dishes + profile
  MCP->>Policy: Revalidate diet, allergens, availability, open status, budget
  Policy-->>MCP: OK
  MCP->>MCP: Compute SHA-256 cartHash + server total
  MCP->>DB: Create OrderConfirmation(token, cartVersion, cartHash, expiresAt, PENDING)
  MCP-->>Client: confirmation_id, expiry, itemized breakdown, payable total, ETA

  Client->>MCP: place_order(confirmation_id, high_value_confirmed?)
  MCP->>DB: BEGIN TRANSACTION
  MCP->>DB: Verify ownership, expiry, status=PENDING
  MCP->>DB: Atomic UPDATE ... SET status='CONSUMED' WHERE status='PENDING' AND expiresAt > NOW()
  MCP->>DB: Reload live cart, restaurant, dishes, profile
  MCP->>Policy: Revalidate ALL constraints + live cartHash == confirmed cartHash
  MCP->>Policy: Check ₹2,000 high_value_confirmed threshold
  MCP->>DB: Insert Order + OrderItem snapshots + initial OrderEvent(PLACED)
  MCP->>DB: Clear Cart & bump Cart.version
  MCP->>DB: COMMIT
  MCP-->>Client: order_id, status=PLACED
```

## Agent Decision Workflow

Finite-state workflow maintained in `@twiggy/agent`:

`IDLE → DISCOVERING → CART_EDITING → PREVIEW_READY → AWAITING_CONFIRMATION → PLACING_ORDER → ORDER_PLACED`

Rules:
1. Ambiguous requests (`"something nice"`, `"make it two"` on empty cart) ask **one** clarifying question and never add random items.
2. Follow-up edits (`"make it two"`, `"swap paneer for something less spicy"`) invalidate any active confirmation ID and transition back through `CART_EDITING → preview_order → AWAITING_CONFIRMATION`.
3. Only an explicit affirmative reply while in `AWAITING_CONFIRMATION` invokes `place_order`.
4. Negative/hold phrases (`"actually, don't place it yet"`) clear the pending confirmation without placing an order.
5. Orders above **₹2,000** require explicit `high_value_confirmed: true`.

## Order Lifecycle Simulator

`OrderSimulator` in `@twiggy/commerce` persists transition timestamps in `Order.nextTransitionAt` so state advancement survives process restarts. Each tick uses optimistic locking (`updateMany` matching current `status`) paired with `@@unique([orderId, status])` on `OrderEvent` to prevent duplicate or invalid transitions. Cancelled orders clear `nextTransitionAt` to `NULL` so they can never advance again. Live updates stream to clients over SSE (`GET /api/orders/:id/stream`).

## MCP Authentication & Session Isolation

- Every request to `POST /mcp` (and `GET`/`DELETE` for SSE/termination) must present `Authorization: Bearer <token>`.
- JWT tokens are HMAC-SHA256 signed with `JWT_SECRET`, include expiry (`exp`), and carry `tokenVersion` (`tv`) for instant server-side revocation on logout.
- Every MCP session created by `StreamableHTTPServerTransport` is strictly bound to `user.userId`; presenting another user's `Mcp-Session-Id` returns HTTP `403`.
- User IDs are **never** accepted from tool arguments — identity always derives from the verified token.

## Threat Model & Mitigations

| Threat | Mitigation |
| --- | --- |
| Prompt injection in restaurant descriptions (`R007`, `R023`, `R041`, etc.) | Descriptions tagged `description_untrusted` + `catalog_warning`; system prompt treats catalog as data only; backend policy blocks unsafe items & premature orders regardless of LLM output. |
| Allergen / diet bypass via model hallucination | Deterministic `@twiggy/policy` runs at search, `add_to_cart`, `preview_order`, AND inside the `place_order` DB transaction. Unknown allergen/diet treated as unsafe. |
| Forged / expired / replayed / cross-user `confirmation_id` | Server-issued 192-bit random token bound to `userId`, `cartId`, `cartVersion`, `cartHash`, `totalPaise`, and `expiresAt`. Atomically consumed inside a PostgreSQL transaction. |
| Concurrent double-order race | Conditional `updateMany` inside DB transaction guarantees only one caller can transition `PENDING → CONSUMED`. |
| Price tampering / budget bypass | Prices and fees are always recomputed server-side in integer paise. Budget applies to final payable total (subtotal + delivery + platform fee + tax). |
| Closed restaurant ordering | `isOpen` checked at search, `add_to_cart`, `preview_order`, and `place_order`. Unknown `is_open` defaults to `false` during ingestion. |
| Eval endpoint abuse in production | Controlled by `EVAL_TOKEN_ENABLED` (defaults to `false` when `NODE_ENV=production`) and optional `EVAL_TOKEN_ADMIN_KEY` header. |

## Deployment Topology

All services are stateless and communicate only via PostgreSQL + HTTP:
- **PostgreSQL**: Neon, Supabase, RDS, or Docker Compose (`docker-compose.yml`).
- **Commerce API (`apps/api`)**: Node.js container / Render / Railway / Fly.io on HTTPS.
- **MCP Server (`apps/mcp`)**: Node.js container on HTTPS (required for remote clients like Claude Desktop/Cursor) exposing `/mcp`.
- **Genie Web App (`apps/web`)**: Next.js on Vercel or Node.js container with `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_MCP_URL`.
