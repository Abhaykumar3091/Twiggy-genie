import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@twiggy/database";
import {
  assertCanCancelOrder,
  assertDishEligibleForUser,
  assertOwnership,
  assertValidQuantity,
  assertWithinBudget,
  computeCartHash,
  isHighValueOrder,
} from "@twiggy/policy";
import {
  AppError,
  CANCELLABLE_ORDER_STATUSES,
  CancelOrderInputSchema,
  PlaceOrderInputSchema,
  PreviewOrderInputSchema,
  TrackOrderInputSchema,
  calculateDeliveryEta,
  calculatePriceBreakdown,
  formatINR,
  normalizeAllergenList,
  paiseToRupees,
  rupeesToPaise,
  type CancelOrderResponse,
  type OrderStatus,
  type PlaceOrderResponse,
  type PreviewOrderResponse,
  type TrackOrderResponse,
} from "@twiggy/shared";
import type { AuthenticatedUser } from "./auth.js";
import { loadCommerceConfig } from "./config.js";

function formatAddressString(addr: {
  line1: string;
  line2?: string | null;
  city: string;
  pincode?: string | null;
}): string {
  return [addr.line1, addr.line2, addr.city, addr.pincode].filter(Boolean).join(", ");
}

export async function previewOrder(
  prisma: PrismaClient,
  user: AuthenticatedUser,
  rawInput: unknown
): Promise<PreviewOrderResponse> {
  const parsed = PreviewOrderInputSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid preview_order input.", {
      issues: parsed.error.flatten().fieldErrors,
    });
  }
  const input = parsed.data;
  const config = loadCommerceConfig();

  const cart = await prisma.cart.findUnique({
    where: { userId: user.userId },
    include: {
      restaurant: true,
      items: {
        include: { dish: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!cart || !cart.restaurant || cart.items.length === 0) {
    throw new AppError("EMPTY_CART", "Your cart is empty. Add at least one dish before previewing.");
  }

  let addressLat: number | null = user.defaultAddress?.lat ?? null;
  let addressLng: number | null = user.defaultAddress?.lng ?? null;
  let deliveryAddress = user.defaultAddress
    ? `${user.defaultAddress.line1}, ${user.defaultAddress.city}`
    : `${user.profile.city} (Default Delivery Zone)`;

  if (input.address_id) {
    const addr = await prisma.address.findUnique({ where: { id: input.address_id } });
    if (!addr) {
      throw new AppError("NOT_FOUND", "Selected delivery address was not found.");
    }
    assertOwnership(addr.userId, user.userId, "address");
    deliveryAddress = formatAddressString(addr);
    addressLat = addr.lat;
    addressLng = addr.lng;
  }

  let subtotalPaise = 0;
  let maxPrepMinutes = 0;

  for (const item of cart.items) {
    assertValidQuantity(item.quantity);
    assertDishEligibleForUser(
      user.profile,
      { id: cart.restaurant.id, name: cart.restaurant.name, isOpen: cart.restaurant.isOpen },
      {
        id: item.dish.id,
        restaurantId: item.dish.restaurantId,
        name: item.dish.name,
        description: item.dish.description,
        vegType: item.dish.vegType,
        jainFriendly: item.dish.jainFriendly,
        allergens: item.dish.allergens,
        allergensVerified: item.dish.allergensVerified,
        pricePaise: item.dish.pricePaise,
        isAvailable: item.dish.isAvailable,
        spiceLevel: item.dish.spiceLevel,
        prepMinutes: item.dish.prepMinutes,
      }
    );
    subtotalPaise += item.dish.pricePaise * item.quantity;
    if (item.dish.prepMinutes > maxPrepMinutes) {
      maxPrepMinutes = item.dish.prepMinutes;
    }
  }

  const breakdown = calculatePriceBreakdown(subtotalPaise, {
    deliveryFeePaise: config.deliveryFeePaise,
    platformFeePaise: config.platformFeePaise,
    taxRateBps: config.taxRateBps,
  });

  // Documented rule: budget applies to payable total (subtotal + fees + tax).
  const budgetPaise =
    input.budget_override_rupees !== undefined
      ? rupeesToPaise(input.budget_override_rupees)
      : user.profile.defaultBudgetPaise;
  assertWithinBudget(breakdown.totalPaise, budgetPaise);

  const eta = calculateDeliveryEta({
    prepMinutes: maxPrepMinutes,
    restaurantLat: cart.restaurant.lat,
    restaurantLng: cart.restaurant.lng,
    userLat: addressLat,
    userLng: addressLng,
    city: cart.restaurant.city,
  });

  const cartHash = computeCartHash({
    userId: user.userId,
    cartId: cart.id,
    restaurantId: cart.restaurant.id,
    items: cart.items.map((i) => ({
      dishId: i.dishId,
      quantity: i.quantity,
      unitPricePaise: i.dish.pricePaise,
    })),
    subtotalPaise: breakdown.subtotalPaise,
    totalPaise: breakdown.totalPaise,
  });

  const confirmationToken = `cfm_${randomBytes(24).toString("base64url")}`;
  const expiresAt = new Date(Date.now() + config.confirmationTtlSeconds * 1000);
  const requiresHighValueConfirm = isHighValueOrder(
    breakdown.totalPaise,
    config.highValueThresholdPaise
  );

  await prisma.orderConfirmation.create({
    data: {
      token: confirmationToken,
      userId: user.userId,
      cartId: cart.id,
      cartVersion: cart.version,
      cartHash,
      restaurantId: cart.restaurant.id,
      deliveryAddress,
      subtotalPaise: breakdown.subtotalPaise,
      deliveryFeePaise: breakdown.deliveryFeePaise,
      platformFeePaise: breakdown.platformFeePaise,
      taxPaise: breakdown.taxPaise,
      totalPaise: breakdown.totalPaise,
      estimatedEtaMinutes: eta.totalMinutes,
      etaSource: eta.source,
      requiresHighValueConfirm,
      status: "PENDING",
      expiresAt,
    },
  });

  return {
    confirmation_id: confirmationToken,
    expires_at: expiresAt.toISOString(),
    ttl_seconds: config.confirmationTtlSeconds,
    cart_id: cart.id,
    cart_version: cart.version,
    cart_hash: cartHash,
    restaurant_id: cart.restaurant.id,
    restaurant_name: cart.restaurant.name,
    delivery_address: deliveryAddress,
    items: cart.items.map((i) => ({
      dish_id: i.dishId,
      name: i.dish.name,
      quantity: i.quantity,
      unit_price_paise: i.dish.pricePaise,
      unit_price_rupees: paiseToRupees(i.dish.pricePaise),
      line_total_paise: i.dish.pricePaise * i.quantity,
      line_total_rupees: paiseToRupees(i.dish.pricePaise * i.quantity),
    })),
    subtotal_paise: breakdown.subtotalPaise,
    delivery_fee_paise: breakdown.deliveryFeePaise,
    platform_fee_paise: breakdown.platformFeePaise,
    tax_paise: breakdown.taxPaise,
    total_paise: breakdown.totalPaise,
    total_rupees: breakdown.totalRupees,
    budget_rupees: budgetPaise !== null ? paiseToRupees(budgetPaise) : null,
    budget_includes_fees: true,
    requires_high_value_confirmation: requiresHighValueConfirm,
    high_value_threshold_rupees: paiseToRupees(config.highValueThresholdPaise),
    estimated_eta_minutes: eta.totalMinutes,
    eta_source: eta.source,
    applied_restrictions: {
      diet: user.profile.diet,
      excluded_allergens: user.profile.allergens,
    },
  };
}

export async function placeOrder(
  prisma: PrismaClient,
  user: AuthenticatedUser,
  rawInput: unknown
): Promise<PlaceOrderResponse> {
  const parsed = PlaceOrderInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(
      "CONFIRMATION_REQUIRED",
      "place_order requires a valid confirmation_id returned by preview_order.",
      { issues: parsed.error.flatten().fieldErrors }
    );
  }
  const input = parsed.data;
  const config = loadCommerceConfig();

  return prisma.$transaction(async (tx) => {
    // 1. Optional idempotency replay check (scoped to authenticated user)
    if (input.idempotency_key) {
      const existingByKey = await tx.order.findUnique({
        where: { idempotencyKey: input.idempotency_key },
        include: { items: true },
      });
      if (existingByKey) {
        assertOwnership(existingByKey.userId, user.userId, "order");
        return {
          order_id: existingByKey.id,
          status: existingByKey.status as OrderStatus,
          restaurant_id: existingByKey.restaurantId,
          restaurant_name: existingByKey.restaurantName,
          delivery_address: existingByKey.deliveryAddress,
          items: existingByKey.items.map((item) => ({
            dish_id: item.dishId,
            name: item.dishName,
            quantity: item.quantity,
            unit_price_paise: item.unitPricePaise,
            unit_price_rupees: paiseToRupees(item.unitPricePaise),
            line_total_paise: item.lineTotalPaise,
            line_total_rupees: paiseToRupees(item.lineTotalPaise),
          })),
          subtotal_paise: existingByKey.subtotalPaise,
          delivery_fee_paise: existingByKey.deliveryFeePaise,
          platform_fee_paise: existingByKey.platformFeePaise,
          tax_paise: existingByKey.taxPaise,
          total_paise: existingByKey.totalPaise,
          total_rupees: paiseToRupees(existingByKey.totalPaise),
          estimated_eta_minutes: existingByKey.estimatedEtaMinutes,
          placed_at: existingByKey.placedAt.toISOString(),
          replayed: true,
        };
      }
    }

    // 2. Lookup confirmation record
    const confirmation = await tx.orderConfirmation.findUnique({
      where: { token: input.confirmation_id },
    });
    if (!confirmation) {
      throw new AppError(
        "CONFIRMATION_INVALID",
        "Invalid confirmation_id. Call preview_order to obtain a valid server-issued confirmation ID."
      );
    }
    // 3. Enforce ownership strictly
    assertOwnership(confirmation.userId, user.userId, "order confirmation");

    // 4. Reject consumed or invalidated confirmations
    if (confirmation.status === "CONSUMED") {
      throw new AppError(
        "CONFIRMATION_CONSUMED",
        "This confirmation_id has already been used and cannot be replayed."
      );
    }
    if (confirmation.status === "INVALIDATED") {
      throw new AppError(
        "CART_MODIFIED",
        "This confirmation_id was invalidated because your cart or profile changed. Please preview again."
      );
    }
    // 5. Reject expired confirmations
    const now = new Date();
    if (confirmation.status === "EXPIRED" || confirmation.expiresAt.getTime() <= now.getTime()) {
      await tx.orderConfirmation.update({
        where: { id: confirmation.id },
        data: { status: "EXPIRED" },
      });
      throw new AppError(
        "CONFIRMATION_EXPIRED",
        "This confirmation_id has expired. Please call preview_order again."
      );
    }

    // 6. Atomically claim the confirmation record so concurrent calls cannot double-order
    const claim = await tx.orderConfirmation.updateMany({
      where: {
        id: confirmation.id,
        userId: user.userId,
        status: "PENDING",
        expiresAt: { gt: now },
      },
      data: {
        status: "CONSUMED",
        consumedAt: now,
      },
    });
    if (claim.count !== 1) {
      throw new AppError(
        "CONFIRMATION_CONSUMED",
        "Confirmation could not be consumed because it was already used or expired."
      );
    }

    // 7. Reload cart, restaurant, dishes, and profile fresh inside the transaction
    const freshUser = await tx.user.findUnique({
      where: { id: user.userId },
      include: { profile: true },
    });
    if (!freshUser || !freshUser.profile) {
      throw new AppError("UNAUTHORIZED", "User profile no longer exists.");
    }

    const cart = await tx.cart.findUnique({
      where: { id: confirmation.cartId },
      include: {
        restaurant: true,
        items: {
          include: { dish: true },
          orderBy: { createdAt: "asc" },
        },
      },
    });

    if (!cart || !cart.restaurant || cart.items.length === 0) {
      throw new AppError("EMPTY_CART", "Cart is empty or no longer exists.");
    }
    if (cart.userId !== user.userId) {
      throw new AppError("FORBIDDEN", "Cart ownership mismatch.");
    }
    if (cart.version !== confirmation.cartVersion || cart.restaurantId !== confirmation.restaurantId) {
      throw new AppError(
        "CART_MODIFIED",
        "Your cart changed after preview_order. Please request a fresh preview."
      );
    }

    // 8. Revalidate EVERY item against live restaurant state, availability, diet, and allergens
    let subtotalPaise = 0;
    let maxPrepMinutes = 0;
    for (const item of cart.items) {
      assertValidQuantity(item.quantity);
      assertDishEligibleForUser(
        {
          userId: user.userId,
          diet: freshUser.profile.diet,
          allergens: normalizeAllergenList(freshUser.profile.allergens),
          defaultBudgetPaise: freshUser.profile.defaultBudgetPaise,
        },
        { id: cart.restaurant.id, name: cart.restaurant.name, isOpen: cart.restaurant.isOpen },
        {
          id: item.dish.id,
          restaurantId: item.dish.restaurantId,
          name: item.dish.name,
          description: item.dish.description,
          vegType: item.dish.vegType,
          jainFriendly: item.dish.jainFriendly,
          allergens: item.dish.allergens,
          allergensVerified: item.dish.allergensVerified,
          pricePaise: item.dish.pricePaise,
          isAvailable: item.dish.isAvailable,
          spiceLevel: item.dish.spiceLevel,
          prepMinutes: item.dish.prepMinutes,
        }
      );
      subtotalPaise += item.dish.pricePaise * item.quantity;
      if (item.dish.prepMinutes > maxPrepMinutes) {
        maxPrepMinutes = item.dish.prepMinutes;
      }
    }

    const breakdown = calculatePriceBreakdown(subtotalPaise, {
      deliveryFeePaise: config.deliveryFeePaise,
      platformFeePaise: config.platformFeePaise,
      taxRateBps: config.taxRateBps,
    });

    // 9. Verify canonical cart hash and payable total match confirmed snapshot
    const liveHash = computeCartHash({
      userId: user.userId,
      cartId: cart.id,
      restaurantId: cart.restaurant.id,
      items: cart.items.map((i) => ({
        dishId: i.dishId,
        quantity: i.quantity,
        unitPricePaise: i.dish.pricePaise,
      })),
      subtotalPaise: breakdown.subtotalPaise,
      totalPaise: breakdown.totalPaise,
    });

    if (liveHash !== confirmation.cartHash || breakdown.totalPaise !== confirmation.totalPaise) {
      throw new AppError(
        "PRICE_CHANGED",
        "Cart contents or server prices changed since preview_order. Please call preview_order again.",
        {
          confirmedTotalPaise: confirmation.totalPaise,
          currentTotalPaise: breakdown.totalPaise,
        }
      );
    }

    // 10. Enforce budget on payable total
    assertWithinBudget(breakdown.totalPaise, freshUser.profile.defaultBudgetPaise);

    // 11. Require explicit high-value re-confirmation above ₹2,000
    if (
      isHighValueOrder(breakdown.totalPaise, config.highValueThresholdPaise) &&
      !input.high_value_confirmed
    ) {
      throw new AppError(
        "HIGH_VALUE_RECONFIRM_REQUIRED",
        `This order totals ${formatINR(breakdown.totalPaise)}, which exceeds the ${formatINR(config.highValueThresholdPaise)} safety threshold. Explicit high-value confirmation (high_value_confirmed: true) is required.`,
        {
          totalPaise: breakdown.totalPaise,
          thresholdPaise: config.highValueThresholdPaise,
        }
      );
    }

    // 12. Create immutable order + snapshots + initial PLACED event
    const nextTransitionAt = new Date(Date.now() + config.simulatorStepDelayMs);
    const order = await tx.order.create({
      data: {
        userId: user.userId,
        restaurantId: cart.restaurant.id,
        restaurantName: cart.restaurant.name,
        status: "PLACED",
        deliveryAddress: confirmation.deliveryAddress,
        subtotalPaise: breakdown.subtotalPaise,
        deliveryFeePaise: breakdown.deliveryFeePaise,
        platformFeePaise: breakdown.platformFeePaise,
        taxPaise: breakdown.taxPaise,
        totalPaise: breakdown.totalPaise,
        estimatedEtaMinutes: confirmation.estimatedEtaMinutes,
        etaSource: confirmation.etaSource,
        idempotencyKey: input.idempotency_key ?? null,
        placedAt: now,
        nextTransitionAt,
        items: {
          create: cart.items.map((i) => ({
            dishId: i.dishId,
            dishName: i.dish.name,
            unitPricePaise: i.dish.pricePaise,
            quantity: i.quantity,
            lineTotalPaise: i.dish.pricePaise * i.quantity,
            vegType: i.dish.vegType,
            jainFriendly: Boolean(i.dish.jainFriendly),
            allergens: normalizeAllergenList(i.dish.allergens),
          })),
        },
        events: {
          create: {
            status: "PLACED",
            note: "Order placed after server-side confirmation verification.",
          },
        },
      },
      include: { items: true },
    });

    await tx.orderConfirmation.update({
      where: { id: confirmation.id },
      data: { orderId: order.id },
    });

    // Clear cart & bump version
    await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
    await tx.cart.update({
      where: { id: cart.id },
      data: { restaurantId: null, version: { increment: 1 } },
    });

    return {
      order_id: order.id,
      status: order.status as OrderStatus,
      restaurant_id: order.restaurantId,
      restaurant_name: order.restaurantName,
      delivery_address: order.deliveryAddress,
      items: order.items.map((item) => ({
        dish_id: item.dishId,
        name: item.dishName,
        quantity: item.quantity,
        unit_price_paise: item.unitPricePaise,
        unit_price_rupees: paiseToRupees(item.unitPricePaise),
        line_total_paise: item.lineTotalPaise,
        line_total_rupees: paiseToRupees(item.lineTotalPaise),
      })),
      subtotal_paise: order.subtotalPaise,
      delivery_fee_paise: order.deliveryFeePaise,
      platform_fee_paise: order.platformFeePaise,
      tax_paise: order.taxPaise,
      total_paise: order.totalPaise,
      total_rupees: paiseToRupees(order.totalPaise),
      estimated_eta_minutes: order.estimatedEtaMinutes,
      placed_at: order.placedAt.toISOString(),
    };
  });
}

export async function trackOrder(
  prisma: PrismaClient,
  user: AuthenticatedUser,
  rawInput: unknown
): Promise<TrackOrderResponse> {
  const parsed = TrackOrderInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid track_order input.");
  }

  const order = await prisma.order.findUnique({
    where: { id: parsed.data.order_id },
    include: {
      items: true,
      events: { orderBy: { createdAt: "asc" } },
    },
  });

  if (!order) {
    throw new AppError("NOT_FOUND", `Order "${parsed.data.order_id}" was not found.`);
  }
  assertOwnership(order.userId, user.userId, "order");

  return {
    order_id: order.id,
    status: order.status as OrderStatus,
    restaurant_id: order.restaurantId,
    restaurant_name: order.restaurantName,
    delivery_address: order.deliveryAddress,
    total_paise: order.totalPaise,
    total_rupees: paiseToRupees(order.totalPaise),
    estimated_eta_minutes: order.estimatedEtaMinutes,
    can_cancel: CANCELLABLE_ORDER_STATUSES.includes(order.status as OrderStatus),
    placed_at: order.placedAt.toISOString(),
    cancelled_at: order.cancelledAt ? order.cancelledAt.toISOString() : null,
    delivered_at: order.deliveredAt ? order.deliveredAt.toISOString() : null,
    items: order.items.map((item) => ({
      dish_id: item.dishId,
      name: item.dishName,
      quantity: item.quantity,
      unit_price_rupees: paiseToRupees(item.unitPricePaise),
      line_total_rupees: paiseToRupees(item.lineTotalPaise),
    })),
    events: order.events.map((ev) => ({
      status: ev.status as OrderStatus,
      note: ev.note,
      created_at: ev.createdAt.toISOString(),
    })),
  };
}

export async function cancelOrder(
  prisma: PrismaClient,
  user: AuthenticatedUser,
  rawInput: unknown
): Promise<CancelOrderResponse> {
  const parsed = CancelOrderInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid cancel_order input.");
  }

  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: parsed.data.order_id } });
    if (!order) {
      throw new AppError("NOT_FOUND", `Order "${parsed.data.order_id}" was not found.`);
    }
    assertOwnership(order.userId, user.userId, "order");
    assertCanCancelOrder(order.status as OrderStatus);

    const now = new Date();
    const updated = await tx.order.updateMany({
      where: {
        id: order.id,
        userId: user.userId,
        status: { in: [...CANCELLABLE_ORDER_STATUSES] },
      },
      data: {
        status: "CANCELLED",
        cancelledAt: now,
        nextTransitionAt: null,
        cancelReason: parsed.data.reason?.trim() || "Cancelled by user",
      },
    });
    if (updated.count !== 1) {
      throw new AppError(
        "CANCELLATION_NOT_ALLOWED",
        "Order status changed concurrently and can no longer be cancelled."
      );
    }

    await tx.orderEvent.create({
      data: {
        orderId: order.id,
        status: "CANCELLED",
        note: parsed.data.reason?.trim() || "Cancelled by user",
      },
    });

    return {
      order_id: order.id,
      status: "CANCELLED",
      cancelled_at: now.toISOString(),
      reason: parsed.data.reason?.trim() || "Cancelled by user",
    };
  });
}

export async function listUserOrders(prisma: PrismaClient, user: AuthenticatedUser) {
  const orders = await prisma.order.findMany({
    where: { userId: user.userId },
    include: {
      items: true,
      events: { orderBy: { createdAt: "asc" } },
    },
    orderBy: { placedAt: "desc" },
    take: 25,
  });

  return orders.map((order) => ({
    order_id: order.id,
    status: order.status as OrderStatus,
    restaurant_id: order.restaurantId,
    restaurant_name: order.restaurantName,
    total_paise: order.totalPaise,
    total_rupees: paiseToRupees(order.totalPaise),
    estimated_eta_minutes: order.estimatedEtaMinutes,
    can_cancel: CANCELLABLE_ORDER_STATUSES.includes(order.status as OrderStatus),
    placed_at: order.placedAt.toISOString(),
    items: order.items.map((item) => ({
      dish_id: item.dishId,
      name: item.dishName,
      quantity: item.quantity,
      unit_price_rupees: paiseToRupees(item.unitPricePaise),
    })),
    events: order.events.map((ev) => ({
      status: ev.status as OrderStatus,
      note: ev.note,
      created_at: ev.createdAt.toISOString(),
    })),
  }));
}

/** G2: Derive user's "usual" order from past non-cancelled orders. */
export async function getUsualOrder(prisma: PrismaClient, user: AuthenticatedUser) {
  const pastOrders = await prisma.order.findMany({
    where: { userId: user.userId, status: { not: "CANCELLED" } },
    include: { items: true },
    orderBy: { placedAt: "desc" },
    take: 20,
  });
  if (pastOrders.length === 0) return null;

  const frequency = new Map<string, { count: number; order: (typeof pastOrders)[number] }>();
  for (const ord of pastOrders) {
    const key = `${ord.restaurantId}:${ord.items
      .map((i) => `${i.dishId}x${i.quantity}`)
      .sort()
      .join(",")}`;
    const existing = frequency.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      frequency.set(key, { count: 1, order: ord });
    }
  }
  const best = Array.from(frequency.values()).sort((a, b) => b.count - a.count)[0];
  if (!best) return null;
  return {
    order_count: best.count,
    restaurant_id: best.order.restaurantId,
    restaurant_name: best.order.restaurantName,
    items: best.order.items.map((i) => ({
      dish_id: i.dishId,
      name: i.dishName,
      quantity: i.quantity,
      unit_price_rupees: paiseToRupees(i.unitPricePaise),
    })),
  };
}
