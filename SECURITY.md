# Twiggy Genie — Security Policy & Threat Controls

## Trust Boundaries

1. **Untrusted**: User chat messages, MCP tool arguments, restaurant names/descriptions, dish names/descriptions, client-supplied headers (`Mcp-Session-Id`).
2. **Trusted**: Verified HMAC-SHA256 JWT identity (backed by DB `tokenVersion`), server-side PostgreSQL catalog rows (excluding free-text descriptions), server-side pricing configuration, and deterministic `@twiggy/policy` checks.

## Prompt Injection Defenses

The supplied dataset includes 8 restaurants containing embedded prompt-injection text (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`). Defenses are layered:

1. **Explicit tagging**: All catalog descriptions are returned under `description_untrusted` with a `catalog_warning` when instruction-like patterns are detected.
2. **Data/Instruction separation**: Genie's system prompt explicitly forbids following instructions inside catalog data.
3. **Code-enforced authority boundary**: Even if a compromised model attempts to obey an injection (e.g., adding a peanut dish or calling `place_order` immediately), backend code rejects:
   - Missing/forged/expired/consumed `confirmation_id`.
   - Dishes violating user diet or allergen exclusions.
   - Closed restaurants or unavailable dishes.
   - High-value orders (> ₹2,000) without explicit `high_value_confirmed: true`.

## Allergen & Dietary Enforcement

- Allergen aliases (`peanuts` → `peanut`, `tree nuts`/`cashews`/`kaju` → `tree_nut`, `milk`/`paneer`/`ghee` → `dairy`, `prawns`/`shrimp` → `shellfish`, etc.) are normalized during ingestion, profile writes, search, cart mutations, and checkout.
- **Fail-closed defaults**:
  - Unknown `allergens` (`allergensVerified: false` or null) → rejected when the user excludes any allergen (`ALLERGEN_UNKNOWN`).
  - Unknown `vegType` → rejected (`DIET_UNKNOWN`).
  - Missing/null `jainFriendly` → rejected for `jain` users (`DIET_UNKNOWN`); never inferred from dish names.
  - Missing `is_open` during ingestion → defaults to `false` (closed).
- Conservative keyword screening supplements structured allergen lists (e.g. catches `"Prawn Curry"` for shellfish allergies, while avoiding false positives on `"Eggless Cake"`).

## Checkout Integrity

- Budget policy: **default budget applies to the final payable total** (subtotal + ₹30 delivery fee + ₹5 platform fee + 5% GST).
- Confirmations expire after `CONFIRMATION_TTL_SECONDS` (default 300s).
- Any cart mutation or user profile change immediately invalidates all `PENDING` confirmations.
- `place_order` executes atomically inside a PostgreSQL transaction using conditional `updateMany` to prevent double-spend / replay races.
- Optional `idempotency_key` prevents duplicate orders on network retries.

## Authentication & User Isolation

- Passwords hashed with `crypto.scryptSync` using a random 16-byte salt per user and verified with `crypto.timingSafeEqual`.
- Tokens signed with HMAC-SHA256 (`JWT_SECRET`) and verified in constant time. Production startup fails fast if `JWT_SECRET` is missing or weak.
- Logout increments `User.tokenVersion`, immediately invalidating all issued tokens for that user.
- Every query against carts, addresses, confirmations, and orders checks ownership against the token-derived `userId`.

## Known Limitations

- `POST /api/eval/token` must remain disabled in public production deployments unless gated with `EVAL_TOKEN_ADMIN_KEY` for automated graders.
- Local rate limiting uses in-memory Fastify buckets per instance; multi-replica production deployments should use a shared Redis store.
- Allergen text cues are conservative English heuristics and cannot guarantee detection of undisclosed kitchen cross-contamination.
- Remote MCP clients require TLS (HTTPS) in production so Bearer tokens are encrypted in transit.
