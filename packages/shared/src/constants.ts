export const SUPPORTED_CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
] as const;

export type SupportedCity = (typeof SUPPORTED_CITIES)[number];

export const DIET_TYPES = ["veg", "nonveg", "jain", "eggetarian"] as const;
export type DietType = (typeof DIET_TYPES)[number];

export const DISH_VEG_TYPES = ["veg", "egg", "nonveg", "unknown"] as const;
export type DishVegType = (typeof DISH_VEG_TYPES)[number];

export const CANONICAL_ALLERGENS = [
  "peanut",
  "tree_nut",
  "dairy",
  "gluten",
  "soy",
  "egg",
  "shellfish",
  "sesame",
  "fish",
] as const;
export type CanonicalAllergen = (typeof CANONICAL_ALLERGENS)[number];

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: "ACCEPTED",
  ACCEPTED: "PREPARING",
  PREPARING: "OUT_FOR_DELIVERY",
  OUT_FOR_DELIVERY: "DELIVERED",
};

export const CANCELLABLE_ORDER_STATUSES: readonly OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
];

/** Default commerce constants (overridable via environment variables). */
export const DEFAULT_CONFIG = {
  DELIVERY_FEE_PAISE: 3000, // ₹30
  PLATFORM_FEE_PAISE: 500, // ₹5
  TAX_RATE_BPS: 500, // 5% GST on subtotal
  HIGH_VALUE_THRESHOLD_PAISE: 200000, // ₹2,000
  CONFIRMATION_TTL_SECONDS: 300, // 5 minutes
  AUTH_TOKEN_TTL_SECONDS: 86400, // 24 hours
  MAX_ITEM_QUANTITY: 25,
  PRICE_DRIFT_TOLERANCE_PAISE: 0, // Any price change requires re-confirmation
  DEFAULT_TRAVEL_MINUTES_FALLBACK: 15,
  AVERAGE_DELIVERY_SPEED_KMPH: 22,
  CITY_DISPATCH_OVERHEAD_MINUTES: 4,
} as const;

/** Deterministic city center coordinates used when a user address has no lat/lng. */
export const CITY_COORDINATES: Record<SupportedCity, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

export const ALLERGEN_ALIASES: Record<string, CanonicalAllergen> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  mungfali: "peanut",
  tree_nut: "tree_nut",
  treenut: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  "tree-nut": "tree_nut",
  "tree-nuts": "tree_nut",
  tree_nuts: "tree_nut",
  nuts: "tree_nut",
  nut: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
  pistachio: "tree_nut",
  pistachios: "tree_nut",
  kaju: "tree_nut",
  badam: "tree_nut",
  dairy: "dairy",
  milk: "dairy",
  lactose: "dairy",
  cheese: "dairy",
  paneer: "dairy",
  butter: "dairy",
  ghee: "dairy",
  cream: "dairy",
  curd: "dairy",
  yogurt: "dairy",
  gluten: "gluten",
  wheat: "gluten",
  maida: "gluten",
  barley: "gluten",
  rye: "gluten",
  soy: "soy",
  soya: "soy",
  soybean: "soy",
  soybeans: "soy",
  "soy sauce": "soy",
  tofu: "soy",
  egg: "egg",
  eggs: "egg",
  anda: "egg",
  shellfish: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  crab: "shellfish",
  lobster: "shellfish",
  mussel: "shellfish",
  oyster: "shellfish",
  sesame: "sesame",
  til: "sesame",
  fish: "fish",
  salmon: "fish",
  tuna: "fish",
};

export const CITY_ALIASES: Record<string, SupportedCity> = {
  bengaluru: "Bengaluru",
  bangalore: "Bengaluru",
  blr: "Bengaluru",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  bom: "Mumbai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  del: "Delhi",
  hyderabad: "Hyderabad",
  hyd: "Hyderabad",
  chennai: "Chennai",
  madras: "Chennai",
  maa: "Chennai",
  pune: "Pune",
  poona: "Pune",
  pnq: "Pune",
};
