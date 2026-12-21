import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { z } from "zod";
import type { PrismaClient } from "@twiggy/database";
import {
  OrderSimulator,
  addToCart,
  addUserAddress,
  authenticateBearerToken,
  cancelOrder,
  clearCart,
  createEvalUserToken,
  getMenu,
  getUsualOrder,
  listUserAddresses,
  listUserOrders,
  loadCommerceConfig,
  loginUser,
  logoutUser,
  placeOrder,
  previewOrder,
  searchRestaurants,
  signupUser,
  trackOrder,
  updateCartItemQuantity,
  updateUserProfile,
  viewCart,
  type AuthenticatedUser,
} from "@twiggy/commerce";
import {
  createInitialAgentState,
  isLiveLlmConfigured,
  runGenieTurn,
  type AgentConversationState,
  type AgentMessage,
} from "@twiggy/agent";
import { AppError, isAppError } from "@twiggy/shared";

declare module "fastify" {
  interface FastifyRequest {
    authUser?: AuthenticatedUser;
  }
}

const AgentChatBodySchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(4000),
      })
    )
    .min(1)
    .max(50),
  state: z.any().optional(),
  stream: z.boolean().optional().default(true),
});

export interface ApiAppOptions {
  prisma: PrismaClient;
  simulator?: OrderSimulator;
  logger?: boolean;
}

export async function buildApiServer(options: ApiAppOptions): Promise<FastifyInstance> {
  const { prisma } = options;
  const config = loadCommerceConfig();
  const simulator =
    options.simulator ??
    new OrderSimulator(prisma, {
      pollIntervalMs: config.simulatorPollIntervalMs,
      stepDelayMs: config.simulatorStepDelayMs,
    });

  const app = Fastify({
    logger: options.logger ?? process.env.NODE_ENV !== "test",
  });

  const allowedOrigins = (process.env.CORS_ORIGINS ?? "http://localhost:3000,http://127.0.0.1:3000")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  await app.register(cors, {
    origin: allowedOrigins.length > 0 ? allowedOrigins : true,
    credentials: true,
    allowedHeaders: ["Content-Type", "Authorization", "X-Eval-Admin-Key", "Idempotency-Key"],
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  });

  await app.register(rateLimit, {
    max: Number.parseInt(process.env.RATE_LIMIT_MAX ?? "120", 10),
    timeWindow: Number.parseInt(process.env.RATE_LIMIT_WINDOW_MS ?? "60000", 10),
  });

  // Global safe error handler — never leaks stack traces or secrets
  app.setErrorHandler((err, _req, reply) => {
    if (isAppError(err)) {
      reply.code(err.statusCode).send(err.toJSON());
      return;
    }
    if ((err as { statusCode?: number }).statusCode === 429) {
      reply.code(429).send({
        error: { code: "RATE_LIMITED", message: "Too many requests. Please slow down." },
      });
      return;
    }
    app.log.error(err);
    reply.code(500).send({
      error: { code: "INTERNAL_ERROR", message: "An internal server error occurred." },
    });
  });

  const requireAuth = async (req: FastifyRequest): Promise<AuthenticatedUser> => {
    if (req.authUser) return req.authUser;
    const authUser = await authenticateBearerToken(prisma, req.headers.authorization);
    req.authUser = authUser;
    return authUser;
  };

  // Health & readiness
  app.get("/health", async () => {
    await prisma.$queryRaw`SELECT 1`;
    return {
      status: "ok",
      service: "twiggy-genie-api",
      llm_configured: isLiveLlmConfigured(),
      simulator_enabled: config.simulatorEnabled,
    };
  });

  // =========================================================================
  // REQUIRED EVALUATION TOKEN CONTRACT: POST /api/eval/token
  // =========================================================================
  app.post("/api/eval/token", async (req, reply) => {
    const adminKey = req.headers["x-eval-admin-key"];
    const result = await createEvalUserToken(
      prisma,
      req.body,
      typeof adminKey === "string" ? adminKey : null
    );
    reply.code(201).send({
      token: result.token,
      userId: result.userId,
      profile: result.profile,
    });
  });

  // =========================================================================
  // Auth & Profile
  // =========================================================================
  app.post("/api/auth/signup", async (req, reply) => {
    const result = await signupUser(prisma, req.body);
    reply.code(201).send(result);
  });

  app.post("/api/auth/login", async (req, reply) => {
    const result = await loginUser(prisma, req.body);
    reply.code(200).send(result);
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const user = await requireAuth(req);
    await logoutUser(prisma, user.userId);
    reply.code(200).send({ ok: true });
  });

  app.get("/api/profile", async (req) => {
    const user = await requireAuth(req);
    const addresses = await listUserAddresses(prisma, user.userId);
    return { user, addresses };
  });

  app.patch("/api/profile", async (req) => {
    const user = await requireAuth(req);
    const updated = await updateUserProfile(prisma, user.userId, req.body);
    return { user: updated };
  });

  app.get("/api/addresses", async (req) => {
    const user = await requireAuth(req);
    return { addresses: await listUserAddresses(prisma, user.userId) };
  });

  app.post("/api/addresses", async (req, reply) => {
    const user = await requireAuth(req);
    const address = await addUserAddress(prisma, user.userId, req.body);
    reply.code(201).send({ address });
  });

  // =========================================================================
  // Restaurants & Menus
  // =========================================================================
  app.get("/api/restaurants", async (req) => {
    const user = await requireAuth(req);
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const rawFilters = {
      query: q.query ?? q.q,
      city: q.city,
      cuisine: q.cuisine,
      diet: q.diet,
      vegOnly: q.vegOnly === "true",
      jainOnly: q.jainOnly === "true",
      maxPriceRupees: q.maxPrice ? Number(q.maxPrice) : undefined,
      minRating: q.minRating ? Number(q.minRating) : undefined,
      maxEtaMinutes: q.maxEta ? Number(q.maxEta) : undefined,
      minSpiceLevel: q.minSpice ? Number(q.minSpice) : undefined,
      maxSpiceLevel: q.maxSpice ? Number(q.maxSpice) : undefined,
      excludeAllergens: q.excludeAllergens ? q.excludeAllergens.split(",") : undefined,
      openOnly: q.openOnly !== "false",
      limit: q.limit ? Number(q.limit) : undefined,
      offset: q.offset ? Number(q.offset) : undefined,
    };
    return searchRestaurants(prisma, user, rawFilters);
  });

  app.get("/api/restaurants/:id/menu", async (req) => {
    const user = await requireAuth(req);
    const { id } = req.params as { id: string };
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    return getMenu(prisma, user, {
      restaurant_id: id,
      query: q.query ?? q.q,
      max_price: q.maxPrice ? Number(q.maxPrice) : undefined,
      min_spice: q.minSpice ? Number(q.minSpice) : undefined,
      max_spice: q.maxSpice ? Number(q.maxSpice) : undefined,
      max_prep_minutes: q.maxPrep ? Number(q.maxPrep) : undefined,
      include_ineligible: q.includeIneligible === "true",
    });
  });

  // =========================================================================
  // Cart
  // =========================================================================
  app.get("/api/cart", async (req) => {
    const user = await requireAuth(req);
    return viewCart(prisma, user);
  });

  app.post("/api/cart/items", async (req, reply) => {
    const user = await requireAuth(req);
    const cart = await addToCart(prisma, user, req.body);
    reply.code(200).send(cart);
  });

  app.patch("/api/cart/items/:dishId", async (req) => {
    const user = await requireAuth(req);
    const { dishId } = req.params as { dishId: string };
    const body = (req.body ?? {}) as { quantity?: unknown };
    const qty = Number(body.quantity);
    if (!Number.isInteger(qty) || qty < 0) {
      throw new AppError("VALIDATION_ERROR", "quantity must be a non-negative integer.");
    }
    return updateCartItemQuantity(prisma, user, dishId, qty);
  });

  app.delete("/api/cart/items/:dishId", async (req) => {
    const user = await requireAuth(req);
    const { dishId } = req.params as { dishId: string };
    return updateCartItemQuantity(prisma, user, dishId, 0);
  });

  app.delete("/api/cart", async (req) => {
    const user = await requireAuth(req);
    return clearCart(prisma, user);
  });

  // =========================================================================
  // Orders (Preview → Confirm → Place → Track → Cancel → SSE Stream)
  // =========================================================================
  app.post("/api/orders/preview", async (req) => {
    const user = await requireAuth(req);
    return previewOrder(prisma, user, req.body ?? {});
  });

  app.post("/api/orders", async (req, reply) => {
    const user = await requireAuth(req);
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const headerKey = req.headers["idempotency-key"];
    const merged = {
      ...body,
      ...(typeof headerKey === "string" && !body.idempotency_key ? { idempotency_key: headerKey } : {}),
    };
    const order = await placeOrder(prisma, user, merged);
    reply.code(201).send(order);
  });

  app.get("/api/orders", async (req) => {
    const user = await requireAuth(req);
    return { orders: await listUserOrders(prisma, user) };
  });

  app.get("/api/orders/usual", async (req) => {
    const user = await requireAuth(req);
    return { usual: await getUsualOrder(prisma, user) };
  });

  app.get("/api/orders/:id", async (req) => {
    const user = await requireAuth(req);
    const { id } = req.params as { id: string };
    return trackOrder(prisma, user, { order_id: id });
  });

  app.post("/api/orders/:id/cancel", async (req) => {
    const user = await requireAuth(req);
    const { id } = req.params as { id: string };
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as { reason?: string };
    return cancelOrder(prisma, user, { order_id: id, reason: body.reason });
  });

  // G3: Live order status updates via SSE
  app.get("/api/orders/:id/stream", async (req, reply) => {
    const q = (req.query ?? {}) as { token?: string };
    const authHeader = req.headers.authorization ?? (q.token ? `Bearer ${q.token}` : undefined);
    const user = await authenticateBearerToken(prisma, authHeader);
    const { id } = req.params as { id: string };

    // Verify ownership up front
    const initial = await trackOrder(prisma, user, { order_id: id });

    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });

    const writeEvent = (event: string, data: unknown) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    writeEvent("snapshot", initial);

    if (initial.status === "DELIVERED" || initial.status === "CANCELLED") {
      reply.raw.end();
      return;
    }

    const listener = (ev: { orderId: string; status: string; note: string; createdAt: string }) => {
      writeEvent("status", ev);
      if (ev.status === "DELIVERED" || ev.status === "CANCELLED") {
        cleanup();
        reply.raw.end();
      }
    };

    const heartbeat = setInterval(() => {
      reply.raw.write(": ping\n\n");
    }, 15000);

    const cleanup = () => {
      clearInterval(heartbeat);
      simulator.emitter.off(`order:${id}`, listener);
    };

    simulator.emitter.on(`order:${id}`, listener);
    req.raw.on("close", cleanup);
  });

  // =========================================================================
  // Genie Agent Chat (uses exact same MCP tools + streams tool-call trace over SSE)
  // =========================================================================
  app.post("/api/agent/chat", async (req, reply) => {
    const user = await requireAuth(req);
    const parsed = AgentChatBodySchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError("VALIDATION_ERROR", "Invalid chat payload.", {
        issues: parsed.error.flatten().fieldErrors,
      });
    }

    const messages = parsed.data.messages as AgentMessage[];
    const state = (parsed.data.state as AgentConversationState | undefined) ?? createInitialAgentState();

    if (!parsed.data.stream) {
      const result = await runGenieTurn({
        prisma,
        user,
        messages,
        state,
        source: "agent",
      });
      const cart = await viewCart(prisma, user);
      reply.send({ ...result, cart });
      return;
    }

    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });

    const emit = (event: string, data: unknown) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await runGenieTurn({
        prisma,
        user,
        messages,
        state,
        source: "agent",
        onToolEvent: (trace) => {
          emit("tool_call", trace);
        },
      });
      const cart = await viewCart(prisma, user);
      emit("assistant_delta", { text: result.reply });
      emit("done", { ...result, cart });
    } catch (err) {
      emit("error", {
        code: isAppError(err) ? err.code : "INTERNAL_ERROR",
        message: err instanceof Error ? err.message : "Genie encountered an error.",
      });
    } finally {
      reply.raw.end();
    }
  });

  // Expose simulator instance on app for clean shutdown & testing
  app.decorate("simulator", simulator);
  return app;
}
