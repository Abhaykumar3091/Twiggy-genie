import { z } from "zod";
import { DIET_TYPES, ORDER_STATUSES, SUPPORTED_CITIES } from "./constants.js";
import { normalizeAllergenList, normalizeCity, normalizeDiet } from "./utils.js";

export const DietSchema = z.preprocess(
  (val) => (typeof val === "string" ? (normalizeDiet(val) ?? val) : val),
  z.enum(DIET_TYPES)
);

export const CitySchema = z.preprocess(
  (val) => (typeof val === "string" ? (normalizeCity(val) ?? val.trim()) : val),
  z.string().min(2).max(64)
);

export const AllergensSchema = z.preprocess(
  (val) => (Array.isArray(val) ? normalizeAllergenList(val.map(String)) : []),
  z.array(z.string().min(1).max(64)).max(30)
);

export const SignupInputSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(120),
  diet: DietSchema.default("veg"),
  allergens: AllergensSchema.default([]),
  city: CitySchema.default("Bengaluru"),
  defaultBudgetRupees: z.number().positive().max(100000).optional(),
  budget: z.number().positive().max(100000).optional(),
  addressLine: z.string().min(3).max(255).optional(),
});

export const LoginInputSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const ProfileUpdateSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  diet: DietSchema.optional(),
  allergens: AllergensSchema.optional(),
  city: CitySchema.optional(),
  defaultBudgetRupees: z.number().positive().max(100000).optional(),
  spicePreference: z.number().int().min(0).max(5).optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
});

export const AddressCreateSchema = z.object({
  label: z.string().min(1).max(50).default("Home"),
  line1: z.string().min(3).max(255),
  line2: z.string().max(255).optional(),
  city: CitySchema,
  pincode: z.string().regex(/^\d{6}$/, "Must be a 6-digit Indian pincode").optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  isDefault: z.boolean().optional(),
});

const EvalProfileObjectSchema = z.object({
  diet: DietSchema.default("veg"),
  allergens: AllergensSchema.default([]),
  city: CitySchema.default("Bengaluru"),
  budget: z.number().positive().max(100000).default(500),
});

/**
 * Supports BOTH brief shapes:
 * 1) { "diet": "veg", "allergens": ["peanuts"], "city": "Bengaluru", "budget": 500 }
 * 2) { "profile": { "diet": "veg", "allergens": ["peanuts"], "city": "Bengaluru", "budget": 500 } }
 */
export const EvalTokenRequestSchema = z.preprocess((raw) => {
  if (raw && typeof raw === "object" && "profile" in raw && (raw as Record<string, unknown>).profile) {
    return (raw as Record<string, unknown>).profile;
  }
  return raw;
}, EvalProfileObjectSchema);

export const SearchRestaurantsInputSchema = z.object({
  query: z.string().max(120).optional(),
  city: CitySchema.optional(),
  cuisine: z.string().max(80).optional(),
  diet: DietSchema.optional(),
  vegOnly: z.boolean().optional(),
  jainOnly: z.boolean().optional(),
  maxPriceRupees: z.number().positive().max(50000).optional(),
  minRating: z.number().min(0).max(5).optional(),
  maxEtaMinutes: z.number().int().positive().max(180).optional(),
  maxSpiceLevel: z.number().int().min(0).max(5).optional(),
  minSpiceLevel: z.number().int().min(0).max(5).optional(),
  excludeAllergens: AllergensSchema.optional(),
  openOnly: z.boolean().optional().default(true),
  limit: z.number().int().min(1).max(50).optional().default(15),
  offset: z.number().int().min(0).max(500).optional().default(0),
});

export const GetMenuInputSchema = z.object({
  restaurant_id: z.string().min(1).max(64),
  query: z.string().max(120).optional(),
  max_price: z.number().positive().max(50000).optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  max_prep_minutes: z.number().int().positive().max(120).optional(),
  include_ineligible: z.boolean().optional().default(false),
});

export const AddToCartInputSchema = z.object({
  dish_id: z.string().min(1).max(64),
  quantity: z.number().int().min(1).max(25).default(1),
  replace_cart: z.boolean().optional().default(false),
});

export const UpdateCartItemInputSchema = z.object({
  quantity: z.number().int().min(0).max(25),
});

export const ViewCartInputSchema = z.object({});

export const PreviewOrderInputSchema = z.object({
  address_id: z.string().max(128).optional(),
  budget_override_rupees: z.number().positive().max(100000).optional(),
});

export const PlaceOrderInputSchema = z.object({
  confirmation_id: z.string().min(8).max(128),
  high_value_confirmed: z.boolean().optional().default(false),
  idempotency_key: z.string().min(8).max(128).optional(),
});

export const TrackOrderInputSchema = z.object({
  order_id: z.string().min(1).max(128),
});

export const CancelOrderInputSchema = z.object({
  order_id: z.string().min(1).max(128),
  reason: z.string().max(255).optional(),
});

export const OrderStatusSchema = z.enum(ORDER_STATUSES);

export const RestaurantSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  description_untrusted: z.string(),
  catalog_warning: z.string().nullable(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int(),
  estimated_eta_minutes: z.number().int(),
  eta_source: z.enum(["coordinates", "city_center_estimate", "deterministic_fallback"]),
  distance_km: z.number().nullable(),
  matching_dish_count: z.number().int(),
  sample_dishes: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        price_rupees: z.number(),
        spice_level: z.number().int(),
        veg_type: z.string(),
        jain_friendly: z.boolean(),
        prep_minutes: z.number().int(),
        rating: z.number(),
      })
    )
    .optional(),
});

export const DishSummarySchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  description_untrusted: z.string().nullable(),
  veg_type: z.string(),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  allergens_verified: z.boolean(),
  price_paise: z.number().int(),
  price_rupees: z.number(),
  prep_minutes: z.number().int(),
  rating: z.number(),
  is_available: z.boolean(),
  eligible: z.boolean(),
  ineligibility_reasons: z.array(z.string()),
});

export const CartResponseSchema = z.object({
  cart_id: z.string(),
  version: z.number().int(),
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
  restaurant_is_open: z.boolean().nullable(),
  items: z.array(
    z.object({
      id: z.string(),
      dish_id: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      unit_price_paise: z.number().int(),
      unit_price_rupees: z.number(),
      line_total_paise: z.number().int(),
      line_total_rupees: z.number(),
      veg_type: z.string(),
      jain_friendly: z.boolean(),
      spice_level: z.number().int(),
      allergens: z.array(z.string()),
      prep_minutes: z.number().int(),
    })
  ),
  subtotal_paise: z.number().int(),
  delivery_fee_paise: z.number().int(),
  platform_fee_paise: z.number().int(),
  tax_paise: z.number().int(),
  total_paise: z.number().int(),
  total_rupees: z.number(),
  estimated_eta_minutes: z.number().int().nullable(),
  eta_source: z.enum(["coordinates", "city_center_estimate", "deterministic_fallback"]).nullable(),
  item_count: z.number().int(),
});

export const PreviewOrderResponseSchema = z.object({
  confirmation_id: z.string(),
  expires_at: z.string(),
  ttl_seconds: z.number().int(),
  cart_id: z.string(),
  cart_version: z.number().int(),
  cart_hash: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  delivery_address: z.string(),
  items: z.array(
    z.object({
      dish_id: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      unit_price_paise: z.number().int(),
      unit_price_rupees: z.number(),
      line_total_paise: z.number().int(),
      line_total_rupees: z.number(),
    })
  ),
  subtotal_paise: z.number().int(),
  delivery_fee_paise: z.number().int(),
  platform_fee_paise: z.number().int(),
  tax_paise: z.number().int(),
  total_paise: z.number().int(),
  total_rupees: z.number(),
  budget_rupees: z.number().nullable(),
  budget_includes_fees: z.literal(true),
  requires_high_value_confirmation: z.boolean(),
  high_value_threshold_rupees: z.number(),
  estimated_eta_minutes: z.number().int(),
  eta_source: z.enum(["coordinates", "city_center_estimate", "deterministic_fallback"]),
  applied_restrictions: z.object({
    diet: z.string(),
    excluded_allergens: z.array(z.string()),
  }),
});

export const PlaceOrderResponseSchema = z.object({
  order_id: z.string(),
  status: OrderStatusSchema,
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  delivery_address: z.string(),
  items: z.array(
    z.object({
      dish_id: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      unit_price_paise: z.number().int(),
      unit_price_rupees: z.number(),
      line_total_paise: z.number().int(),
      line_total_rupees: z.number(),
    })
  ),
  subtotal_paise: z.number().int(),
  delivery_fee_paise: z.number().int(),
  platform_fee_paise: z.number().int(),
  tax_paise: z.number().int(),
  total_paise: z.number().int(),
  total_rupees: z.number(),
  estimated_eta_minutes: z.number().int(),
  placed_at: z.string(),
  replayed: z.boolean().optional(),
});

export const TrackOrderResponseSchema = z.object({
  order_id: z.string(),
  status: OrderStatusSchema,
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  delivery_address: z.string(),
  total_paise: z.number().int(),
  total_rupees: z.number(),
  estimated_eta_minutes: z.number().int(),
  can_cancel: z.boolean(),
  placed_at: z.string(),
  cancelled_at: z.string().nullable(),
  delivered_at: z.string().nullable(),
  items: z.array(
    z.object({
      dish_id: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      unit_price_rupees: z.number(),
      line_total_rupees: z.number(),
    })
  ),
  events: z.array(
    z.object({
      status: OrderStatusSchema,
      note: z.string().nullable(),
      created_at: z.string(),
    })
  ),
});

export const CancelOrderResponseSchema = z.object({
  order_id: z.string(),
  status: OrderStatusSchema,
  cancelled_at: z.string(),
  reason: z.string().nullable(),
});

export const SupportedCitySchema = z.enum(SUPPORTED_CITIES);
export type EvalTokenRequest = z.infer<typeof EvalTokenRequestSchema>;
export type SearchRestaurantsInput = z.infer<typeof SearchRestaurantsInputSchema>;
export type GetMenuInput = z.infer<typeof GetMenuInputSchema>;
export type AddToCartInput = z.infer<typeof AddToCartInputSchema>;
export type PreviewOrderInput = z.infer<typeof PreviewOrderInputSchema>;
export type PlaceOrderInput = z.infer<typeof PlaceOrderInputSchema>;
export type TrackOrderInput = z.infer<typeof TrackOrderInputSchema>;
export type CancelOrderInput = z.infer<typeof CancelOrderInputSchema>;
export type CartResponse = z.infer<typeof CartResponseSchema>;
export type PreviewOrderResponse = z.infer<typeof PreviewOrderResponseSchema>;
export type PlaceOrderResponse = z.infer<typeof PlaceOrderResponseSchema>;
export type TrackOrderResponse = z.infer<typeof TrackOrderResponseSchema>;
export type CancelOrderResponse = z.infer<typeof CancelOrderResponseSchema>;
