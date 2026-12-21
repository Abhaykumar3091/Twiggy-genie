import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPrisma, disconnectPrisma } from "@twiggy/database";
import { OrderSimulator, seedDatabaseFromDir } from "@twiggy/commerce";
import { buildApiServer } from "../../apps/api/src/app.js";
import { createInitialAgentState, runGenieTurn } from "@twiggy/agent";
import { authenticateTokenString } from "@twiggy/commerce";

const prisma = getPrisma();

describe("commerce API, simulator & multi-turn agent integration", () => {
  let app: Awaited<ReturnType<typeof buildApiServer>>;
  let simulator: OrderSimulator;

  beforeAll(async () => {
    if ((await prisma.restaurant.count()) < 120) {
      await seedDatabaseFromDir(prisma);
    }
    simulator = new OrderSimulator(prisma, { pollIntervalMs: 60000, stepDelayMs: 500 });
    app = await buildApiServer({ prisma, simulator, logger: false });
    await app.ready();
  });

  afterAll(async () => {
    simulator?.stop();
    await app?.close();
    await disconnectPrisma();
  });

  it("supports POST /api/eval/token in both flat and nested shapes", async () => {
    const flatRes = await app.inject({
      method: "POST",
      url: "/api/eval/token",
      payload: { diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 500 },
    });
    expect(flatRes.statusCode).toBe(201);
    const flatBody = flatRes.json();
    expect(typeof flatBody.token).toBe("string");

    const nestedRes = await app.inject({
      method: "POST",
      url: "/api/eval/token",
      payload: { profile: { diet: "jain", allergens: ["gluten"], city: "Mumbai", budget: 400 } },
    });
    expect(nestedRes.statusCode).toBe(201);
    expect(typeof nestedRes.json().token).toBe("string");
  });

  it("runs complete lifecycle: eval token → search → cart → preview → place → simulator → delivered", async () => {
    const tokRes = await app.inject({
      method: "POST",
      url: "/api/eval/token",
      payload: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 800 },
    });
    const token = tokRes.json().token as string;
    const headers = { authorization: `Bearer ${token}` };

    const searchRes = await app.inject({
      method: "GET",
      url: "/api/restaurants?city=Bengaluru&maxEta=45",
      headers,
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().restaurants.length).toBeGreaterThan(0);

    // Get R001 menu & pick first eligible veg dish without peanuts
    const menuRes = await app.inject({
      method: "GET",
      url: "/api/restaurants/R001/menu",
      headers,
    });
    expect(menuRes.statusCode).toBe(200);
    const dish = menuRes.json().dishes.find((d: { eligible: boolean }) => d.eligible);
    expect(dish).toBeTruthy();

    const addRes = await app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers,
      payload: { dish_id: dish.id, quantity: 1 },
    });
    expect(addRes.statusCode).toBe(200);

    const previewRes = await app.inject({
      method: "POST",
      url: "/api/orders/preview",
      headers,
      payload: {},
    });
    expect(previewRes.statusCode).toBe(200);
    const confirmationId = previewRes.json().confirmation_id as string;

    const placeRes = await app.inject({
      method: "POST",
      url: "/api/orders",
      headers,
      payload: { confirmation_id: confirmationId },
    });
    expect(placeRes.statusCode).toBe(201);
    const orderId = placeRes.json().order_id as string;
    expect(placeRes.json().status).toBe("PLACED");

    // Advance simulator step-by-step through full lifecycle
    const expectedStages = ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
    let future = Date.now() + 15000;
    for (const stage of expectedStages) {
      await simulator.tick(new Date(future));
      const trackRes = await app.inject({
        method: "GET",
        url: `/api/orders/${orderId}`,
        headers,
      });
      expect(trackRes.json().status).toBe(stage);
      future += 15000;
    }

    // Cannot cancel delivered order
    const cancelRes = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/cancel`,
      headers,
      payload: { reason: "Too late" },
    });
    expect(cancelRes.statusCode).toBe(409);
  });

  it("supports multi-turn Genie agent edits and explicit confirmation before ordering", async () => {
    const tokRes = await app.inject({
      method: "POST",
      url: "/api/eval/token",
      payload: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 1500 },
    });
    const user = await authenticateTokenString(prisma, tokRes.json().token as string);

    // Turn 1: Initial request -> preview ready, NO order placed
    const t1 = await runGenieTurn({
      prisma,
      user,
      messages: [{ role: "user", content: "something spicy under 400 in 45 minutes" }],
      state: createInitialAgentState(),
      preferDeterministic: true,
    });
    expect(t1.order).toBeNull();
    expect(t1.workflowState).toBe("AWAITING_CONFIRMATION");

    // Turn 2: Multi-turn quantity edit -> updates preview, STILL no order placed
    const t2 = await runGenieTurn({
      prisma,
      user,
      messages: [
        { role: "user", content: "something spicy under 400 in 45 minutes" },
        { role: "assistant", content: t1.reply },
        { role: "user", content: "make it two" },
      ],
      state: t1.state,
      preferDeterministic: true,
    });
    expect(t2.order).toBeNull();
    expect(t2.reply).toContain("2");

    // Turn 3: Explicit negative reply -> cancels preview, NO order placed
    const t3 = await runGenieTurn({
      prisma,
      user,
      messages: [{ role: "user", content: "actually, don't place it yet" }],
      state: t2.state,
      preferDeterministic: true,
    });
    expect(t3.order).toBeNull();
    expect(t3.state.pendingConfirmationId).toBeNull();
  });

  it("regression: 'no peanuts' in an ordering request is NOT misclassified as order cancellation", async () => {
    const tokRes = await app.inject({
      method: "POST",
      url: "/api/eval/token",
      payload: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 300 },
    });
    const user = await authenticateTokenString(prisma, tokRes.json().token as string);

    const turn = await runGenieTurn({
      prisma,
      user,
      messages: [
        {
          role: "user",
          content: "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian",
        },
      ],
      state: createInitialAgentState(),
      preferDeterministic: true,
    });
    expect(turn.toolCalls.length).toBeGreaterThan(0);
    expect(turn.reply).not.toContain("I have NOT placed the order");
    expect(turn.understood.appliedAllergens).toContain("peanut");
    expect(turn.order).toBeNull();
  });
});
