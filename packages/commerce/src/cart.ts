import type { PrismaClient } from "@twiggy/database";
import { assertDishEligibleForUser, assertValidQuantity } from "@twiggy/policy";
import {
  AddToCartInputSchema,
  AppError,
  calculateDeliveryEta,
  calculatePriceBreakdown,
  normalizeAllergenList,
  paiseToRupees,
  type CartResponse,
} from "@twiggy/shared";
import type { AuthenticatedUser } from "./auth.js";
import { loadCommerceConfig } from "./config.js";

async function ensureCart(prisma: PrismaClient, userId: string) {
  return prisma.cart.upsert({
    where: { userId },
    create: { userId },
    update: {},
  });
}

export async function viewCart(prisma: PrismaClient, user: AuthenticatedUser): Promise<CartResponse> {
  const config = loadCommerceConfig();
  await ensureCart(prisma, user.userId);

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

  if (!cart) {
    throw new AppError("NOT_FOUND", "Cart not found.");
  }

  let subtotalPaise = 0;
  let maxPrepMinutes = 0;

  const items = cart.items.map((item) => {
    const lineTotalPaise = item.dish.pricePaise * item.quantity;
    subtotalPaise += lineTotalPaise;
    if (item.dish.prepMinutes > maxPrepMinutes) {
      maxPrepMinutes = item.dish.prepMinutes;
    }
    return {
      id: item.id,
      dish_id: item.dishId,
      name: item.dish.name,
      quantity: item.quantity,
      unit_price_paise: item.dish.pricePaise,
      unit_price_rupees: paiseToRupees(item.dish.pricePaise),
      line_total_paise: lineTotalPaise,
      line_total_rupees: paiseToRupees(lineTotalPaise),
      veg_type: item.dish.vegType,
      jain_friendly: Boolean(item.dish.jainFriendly),
      spice_level: item.dish.spiceLevel,
      allergens: normalizeAllergenList(item.dish.allergens),
      prep_minutes: item.dish.prepMinutes,
    };
  });

  const breakdown = calculatePriceBreakdown(subtotalPaise, {
    deliveryFeePaise: config.deliveryFeePaise,
    platformFeePaise: config.platformFeePaise,
    taxRateBps: config.taxRateBps,
  });

  const eta =
    cart.restaurant && items.length > 0
      ? calculateDeliveryEta({
          prepMinutes: maxPrepMinutes,
          restaurantLat: cart.restaurant.lat,
          restaurantLng: cart.restaurant.lng,
          userLat: user.defaultAddress?.lat ?? null,
          userLng: user.defaultAddress?.lng ?? null,
          city: cart.restaurant.city,
        })
      : null;

  return {
    cart_id: cart.id,
    version: cart.version,
    restaurant_id: cart.restaurantId,
    restaurant_name: cart.restaurant?.name ?? null,
    restaurant_is_open: cart.restaurant?.isOpen ?? null,
    items,
    subtotal_paise: breakdown.subtotalPaise,
    delivery_fee_paise: breakdown.deliveryFeePaise,
    platform_fee_paise: breakdown.platformFeePaise,
    tax_paise: breakdown.taxPaise,
    total_paise: breakdown.totalPaise,
    total_rupees: breakdown.totalRupees,
    estimated_eta_minutes: eta?.totalMinutes ?? null,
    eta_source: eta?.source ?? null,
    item_count: items.reduce((sum, i) => sum + i.quantity, 0),
  };
}

export async function addToCart(
  prisma: PrismaClient,
  user: AuthenticatedUser,
  rawInput: unknown
): Promise<CartResponse> {
  const parsed = AddToCartInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid add_to_cart arguments.", {
      issues: parsed.error.flatten().fieldErrors,
    });
  }
  const input = parsed.data;
  assertValidQuantity(input.quantity);

  const dish = await prisma.dish.findUnique({
    where: { id: input.dish_id },
    include: { restaurant: true },
  });
  if (!dish) {
    throw new AppError("NOT_FOUND", `Dish "${input.dish_id}" was not found.`);
  }

  // Deterministic policy enforcement before ANY cart mutation
  assertDishEligibleForUser(
    user.profile,
    { id: dish.restaurant.id, name: dish.restaurant.name, isOpen: dish.restaurant.isOpen },
    {
      id: dish.id,
      restaurantId: dish.restaurantId,
      name: dish.name,
      description: dish.description,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      allergens: dish.allergens,
      allergensVerified: dish.allergensVerified,
      pricePaise: dish.pricePaise,
      isAvailable: dish.isAvailable,
      spiceLevel: dish.spiceLevel,
      prepMinutes: dish.prepMinutes,
    }
  );

  await prisma.$transaction(async (tx) => {
    const cart = await tx.cart.upsert({
      where: { userId: user.userId },
      create: { userId: user.userId },
      update: {},
      include: { items: true },
    });

    if (cart.restaurantId && cart.restaurantId !== dish.restaurantId && cart.items.length > 0) {
      if (!input.replace_cart) {
        throw new AppError(
          "MULTI_RESTAURANT_CONFLICT",
          `Your cart already contains items from restaurant "${cart.restaurantId}". Each order is restricted to one restaurant. Pass replace_cart=true or clear the cart first.`,
          {
            currentRestaurantId: cart.restaurantId,
            requestedRestaurantId: dish.restaurantId,
          }
        );
      }
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
    }

    const existingItem =
      cart.restaurantId === dish.restaurantId
        ? cart.items.find((i) => i.dishId === dish.id)
        : undefined;
    const nextQty = (existingItem?.quantity ?? 0) + input.quantity;
    assertValidQuantity(nextQty);

    await tx.cartItem.upsert({
      where: { cartId_dishId: { cartId: cart.id, dishId: dish.id } },
      create: {
        cartId: cart.id,
        dishId: dish.id,
        quantity: input.quantity,
      },
      update: {
        quantity: nextQty,
      },
    });

    await tx.cart.update({
      where: { id: cart.id },
      data: {
        restaurantId: dish.restaurantId,
        version: { increment: 1 },
      },
    });

    // Any cart modification invalidates outstanding confirmations
    await tx.orderConfirmation.updateMany({
      where: { cartId: cart.id, status: "PENDING" },
      data: { status: "INVALIDATED" },
    });
  });

  return viewCart(prisma, user);
}

export async function updateCartItemQuantity(
  prisma: PrismaClient,
  user: AuthenticatedUser,
  dishId: string,
  quantity: number
): Promise<CartResponse> {
  if (!Number.isInteger(quantity) || quantity < 0) {
    throw new AppError("VALIDATION_ERROR", "Quantity must be a non-negative integer.");
  }
  if (quantity > 0) {
    assertValidQuantity(quantity);
  }

  await prisma.$transaction(async (tx) => {
    const cart = await tx.cart.findUnique({
      where: { userId: user.userId },
      include: { items: true, restaurant: true },
    });
    if (!cart) throw new AppError("NOT_FOUND", "Cart not found.");
    const item = cart.items.find((i) => i.dishId === dishId);
    if (!item) {
      throw new AppError("NOT_FOUND", `Dish "${dishId}" is not in your cart.`);
    }

    if (quantity === 0) {
      await tx.cartItem.delete({ where: { id: item.id } });
    } else {
      const dish = await tx.dish.findUnique({
        where: { id: dishId },
        include: { restaurant: true },
      });
      if (!dish) throw new AppError("NOT_FOUND", `Dish "${dishId}" no longer exists.`);
      assertDishEligibleForUser(
        user.profile,
        { id: dish.restaurant.id, name: dish.restaurant.name, isOpen: dish.restaurant.isOpen },
        {
          id: dish.id,
          restaurantId: dish.restaurantId,
          name: dish.name,
          description: dish.description,
          vegType: dish.vegType,
          jainFriendly: dish.jainFriendly,
          allergens: dish.allergens,
          allergensVerified: dish.allergensVerified,
          pricePaise: dish.pricePaise,
          isAvailable: dish.isAvailable,
          spiceLevel: dish.spiceLevel,
          prepMinutes: dish.prepMinutes,
        }
      );
      await tx.cartItem.update({
        where: { id: item.id },
        data: { quantity },
      });
    }

    const remaining = await tx.cartItem.count({ where: { cartId: cart.id } });
    await tx.cart.update({
      where: { id: cart.id },
      data: {
        restaurantId: remaining === 0 ? null : cart.restaurantId,
        version: { increment: 1 },
      },
    });

    await tx.orderConfirmation.updateMany({
      where: { cartId: cart.id, status: "PENDING" },
      data: { status: "INVALIDATED" },
    });
  });

  return viewCart(prisma, user);
}

export async function clearCart(prisma: PrismaClient, user: AuthenticatedUser): Promise<CartResponse> {
  await prisma.$transaction(async (tx) => {
    const cart = await tx.cart.findUnique({ where: { userId: user.userId } });
    if (!cart) return;
    await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
    await tx.cart.update({
      where: { id: cart.id },
      data: { restaurantId: null, version: { increment: 1 } },
    });
    await tx.orderConfirmation.updateMany({
      where: { cartId: cart.id, status: "PENDING" },
      data: { status: "INVALIDATED" },
    });
  });
  return viewCart(prisma, user);
}
