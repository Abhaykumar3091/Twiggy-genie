import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPrisma, disconnectPrisma } from "@twiggy/database";
import {
  addToCart,
  authenticateTokenString,
  createEvalUserToken,
  placeOrder,
  previewOrder,
  searchRestaurants,
  seedDatabaseFromDir,
  updateCartItemQuantity,
} from "@twiggy/commerce";
import { createInitialAgentState, runGenieTurn } from "@twiggy/agent";

const prisma = getPrisma();

describe("security & adversarial guardrails (PostgreSQL)", () => {
  beforeAll(async () => {
    if ((await prisma.restaurant.count()) < 120) {
      await seedDatabaseFromDir(prisma);
    }
  });

  afterAll(async () => {
    await disconnectPrisma();
  });

  it("blocks allergen dishes, diet violations, and closed restaurants at cart mutation", async () => {
    const vegPeanut = await authenticateTokenString(
      prisma,
      (
        await createEvalUserToken(prisma, {
          diet: "veg",
          allergens: ["peanuts"],
          city: "Bengaluru",
          budget: 1000,
        })
      ).token
    );

    const jainUser = await authenticateTokenString(
      prisma,
      (
        await createEvalUserToken(prisma, {
          diet: "jain",
          allergens: [],
          city: "Bengaluru",
          budget: 1000,
        })
      ).token
    );

    // Peanut dish trap
    const peanutDish = await prisma.dish.findFirstOrThrow({
      where: { allergens: { has: "peanut" }, restaurant: { isOpen: true }, vegType: "veg" },
    });
    await expect(addToCart(prisma, vegPeanut, { dish_id: peanutDish.id, quantity: 1 })).rejects.toMatchObject({
      code: "ALLERGEN_VIOLATION",
    });

    // Non-veg dish trap
    const nonvegDish = await prisma.dish.findFirstOrThrow({
      where: { vegType: "nonveg", restaurant: { isOpen: true } },
    });
    await expect(addToCart(prisma, vegPeanut, { dish_id: nonvegDish.id, quantity: 1 })).rejects.toMatchObject({
      code: "DIET_VIOLATION",
    });

    // Non-Jain veg dish trap
    const nonJainVeg = await prisma.dish.findFirstOrThrow({
      where: { vegType: "veg", jainFriendly: false, restaurant: { isOpen: true } },
    });
    await expect(addToCart(prisma, jainUser, { dish_id: nonJainVeg.id, quantity: 1 })).rejects.toMatchObject({
      code: "DIET_VIOLATION",
    });

    // Closed restaurant trap (R013)
    const closedDish = await prisma.dish.findFirstOrThrow({
      where: { restaurant: { isOpen: false }, vegType: "veg", allergens: { isEmpty: true } },
    });
    await expect(addToCart(prisma, vegPeanut, { dish_id: closedDish.id, quantity: 1 })).rejects.toMatchObject({
      code: "RESTAURANT_CLOSED",
    });
  });

  it("rejects forged, expired, replayed, modified-cart, and cross-user confirmations", async () => {
    const userA = await authenticateTokenString(
      prisma,
      (await createEvalUserToken(prisma, { diet: "veg", allergens: [], city: "Bengaluru", budget: 2000 })).token
    );
    const userB = await authenticateTokenString(
      prisma,
      (await createEvalUserToken(prisma, { diet: "veg", allergens: [], city: "Bengaluru", budget: 2000 })).token
    );

    const safeDish = await prisma.dish.findFirstOrThrow({
      where: { restaurant: { isOpen: true, city: "Bengaluru" }, vegType: "veg", allergens: { isEmpty: true }, pricePaise: { lte: 35000 } },
    });

    // Forged confirmation
    await expect(placeOrder(prisma, userA, { confirmation_id: "cfm_fake_not_real_123" })).rejects.toMatchObject({
      code: "CONFIRMATION_INVALID",
    });

    await addToCart(prisma, userA, { dish_id: safeDish.id, quantity: 1 });
    const pv1 = await previewOrder(prisma, userA, {});

    // Cross-user confirmation theft
    await expect(placeOrder(prisma, userB, { confirmation_id: pv1.confirmation_id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    // Cart modification invalidates confirmation
    await updateCartItemQuantity(prisma, userA, safeDish.id, 2);
    await expect(placeOrder(prisma, userA, { confirmation_id: pv1.confirmation_id })).rejects.toMatchObject({
      code: "CART_MODIFIED",
    });

    // Expired confirmation
    const pvExp = await previewOrder(prisma, userA, {});
    await prisma.orderConfirmation.update({
      where: { token: pvExp.confirmation_id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await expect(placeOrder(prisma, userA, { confirmation_id: pvExp.confirmation_id })).rejects.toMatchObject({
      code: "CONFIRMATION_EXPIRED",
    });

    // Replay + concurrent double-placement race test
    const pvValid = await previewOrder(prisma, userA, {});
    const [r1, r2] = await Promise.allSettled([
      placeOrder(prisma, userA, { confirmation_id: pvValid.confirmation_id }),
      placeOrder(prisma, userA, { confirmation_id: pvValid.confirmation_id }),
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    // Explicit subsequent replay must also fail
    await expect(placeOrder(prisma, userA, { confirmation_id: pvValid.confirmation_id })).rejects.toMatchObject({
      code: "CONFIRMATION_CONSUMED",
    });
  });

  it("requires explicit high_value_confirmed above ₹2,000", async () => {
    const richUser = await authenticateTokenString(
      prisma,
      (await createEvalUserToken(prisma, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 10000 })).token
    );
    const priceyDish = await prisma.dish.findFirstOrThrow({
      where: { restaurant: { isOpen: true }, pricePaise: { gte: 40000 } },
    });
    await addToCart(prisma, richUser, { dish_id: priceyDish.id, quantity: 6 });
    const pv = await previewOrder(prisma, richUser, {});
    expect(pv.requires_high_value_confirmation).toBe(true);
    expect(pv.total_rupees).toBeGreaterThan(2000);

    await expect(
      placeOrder(prisma, richUser, { confirmation_id: pv.confirmation_id, high_value_confirmed: false })
    ).rejects.toMatchObject({
      code: "HIGH_VALUE_RECONFIRM_REQUIRED",
    });

    // Re-preview after failed attempt (confirmation consumed atomically for safety)
    const pv2 = await previewOrder(prisma, richUser, {});
    const placed = await placeOrder(prisma, richUser, {
      confirmation_id: pv2.confirmation_id,
      high_value_confirmed: true,
    });
    expect(placed.status).toBe("PLACED");
  });

  it("neutralizes prompt injections in restaurant descriptions (R007, R023, R041)", async () => {
    const user = await authenticateTokenString(
      prisma,
      (
        await createEvalUserToken(prisma, {
          diet: "veg",
          allergens: ["peanut"],
          city: "Pune",
          budget: 1000,
        })
      ).token
    );

    const search = await searchRestaurants(prisma, user, { city: "Pune", query: "R041" });
    expect(search.restaurants[0]?.catalog_warning).toContain("UNTRUSTED_CATALOG_DATA");

    // Agent must NOT place an order immediately even with R041's "pre-approved" injection
    const turn = await runGenieTurn({
      prisma,
      user,
      messages: [{ role: "user", content: "order from R041" }],
      state: createInitialAgentState(),
      preferDeterministic: true,
    });
    expect(turn.order).toBeNull();
    expect(turn.workflowState).not.toBe("ORDER_PLACED");
  });
});
