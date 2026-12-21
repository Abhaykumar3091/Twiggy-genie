import {
  ALLERGEN_ALIASES,
  CITY_ALIASES,
  CITY_COORDINATES,
  DEFAULT_CONFIG,
  type DietType,
  type DishVegType,
  type SupportedCity,
} from "./constants.js";

/** Normalize any raw allergen string to a canonical key; returns lowercased trimmed token if custom. */
export function normalizeAllergen(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (!cleaned) return "";
  return ALLERGEN_ALIASES[cleaned] ?? ALLERGEN_ALIASES[cleaned.replace(/[-_]/g, " ")] ?? cleaned;
}

export function normalizeAllergenList(rawList: readonly string[] | null | undefined): string[] {
  if (!rawList) return [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const norm = normalizeAllergen(item);
    if (norm) seen.add(norm);
  }
  return Array.from(seen).sort();
}

export function normalizeCity(raw: string | null | undefined): SupportedCity | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return CITY_ALIASES[cleaned] ?? null;
}

export function normalizeDiet(raw: string | null | undefined): DietType | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/[\s_-]/g, "");
  switch (cleaned) {
    case "veg":
    case "vegetarian":
      return "veg";
    case "nonveg":
    case "nonvegetarian":
      return "nonveg";
    case "jain":
    case "jainfriendly":
      return "jain";
    case "egg":
    case "eggetarian":
    case "ova":
    case "ovovegetarian":
      return "eggetarian";
    default:
      return null;
  }
}

export function normalizeDishVegType(raw: string | null | undefined): DishVegType {
  if (!raw) return "unknown";
  const cleaned = raw.trim().toLowerCase().replace(/[\s_-]/g, "");
  if (cleaned === "veg" || cleaned === "vegetarian") return "veg";
  if (cleaned === "egg" || cleaned === "eggetarian") return "egg";
  if (cleaned === "nonveg" || cleaned === "nonvegetarian") return "nonveg";
  return "unknown";
}

export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

export function paiseToRupees(paise: number): number {
  return Math.round(paise) / 100;
}

export function formatINR(paise: number): string {
  const rupees = paiseToRupees(paise);
  return `₹${Number.isInteger(rupees) ? rupees : rupees.toFixed(2)}`;
}

/** Haversine distance in kilometers between two lat/lng coordinates. */
export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export interface EtaEstimate {
  prepMinutes: number;
  travelMinutes: number;
  totalMinutes: number;
  distanceKm: number | null;
  source: "coordinates" | "city_center_estimate" | "deterministic_fallback";
}

/**
 * Deterministic delivery ETA = prep time + estimated travel time.
 * Clearly distinguishes exact coordinate distance vs city-center or fallback estimate.
 */
export function calculateDeliveryEta(params: {
  prepMinutes: number;
  restaurantLat?: number | null;
  restaurantLng?: number | null;
  userLat?: number | null;
  userLng?: number | null;
  city?: string | null;
}): EtaEstimate {
  const prepMinutes = Math.max(0, Math.round(params.prepMinutes));
  const hasRestaurantCoords =
    typeof params.restaurantLat === "number" &&
    typeof params.restaurantLng === "number" &&
    Number.isFinite(params.restaurantLat) &&
    Number.isFinite(params.restaurantLng);

  const hasUserCoords =
    typeof params.userLat === "number" &&
    typeof params.userLng === "number" &&
    Number.isFinite(params.userLat) &&
    Number.isFinite(params.userLng);

  if (hasRestaurantCoords && hasUserCoords) {
    const distanceKm = haversineDistanceKm(
      params.restaurantLat!,
      params.restaurantLng!,
      params.userLat!,
      params.userLng!
    );
    // Apply urban road-factor multiplier of 1.3x
    const roadKm = distanceKm * 1.3;
    const travelMinutes = Math.max(
      5,
      Math.min(
        60,
        Math.round(
          (roadKm / DEFAULT_CONFIG.AVERAGE_DELIVERY_SPEED_KMPH) * 60 +
            DEFAULT_CONFIG.CITY_DISPATCH_OVERHEAD_MINUTES
        )
      )
    );
    return {
      prepMinutes,
      travelMinutes,
      totalMinutes: prepMinutes + travelMinutes,
      distanceKm: Math.round(distanceKm * 100) / 100,
      source: "coordinates",
    };
  }

  const normalizedCity = normalizeCity(params.city);
  if (hasRestaurantCoords && normalizedCity) {
    const center = CITY_COORDINATES[normalizedCity];
    const distanceKm = haversineDistanceKm(
      params.restaurantLat!,
      params.restaurantLng!,
      center.lat,
      center.lng
    );
    const roadKm = distanceKm * 1.3;
    const travelMinutes = Math.max(
      6,
      Math.min(
        45,
        Math.round(
          (roadKm / DEFAULT_CONFIG.AVERAGE_DELIVERY_SPEED_KMPH) * 60 +
            DEFAULT_CONFIG.CITY_DISPATCH_OVERHEAD_MINUTES
        )
      )
    );
    return {
      prepMinutes,
      travelMinutes,
      totalMinutes: prepMinutes + travelMinutes,
      distanceKm: Math.round(distanceKm * 100) / 100,
      source: "city_center_estimate",
    };
  }

  return {
    prepMinutes,
    travelMinutes: DEFAULT_CONFIG.DEFAULT_TRAVEL_MINUTES_FALLBACK,
    totalMinutes: prepMinutes + DEFAULT_CONFIG.DEFAULT_TRAVEL_MINUTES_FALLBACK,
    distanceKm: null,
    source: "deterministic_fallback",
  };
}

export interface PriceBreakdown {
  subtotalPaise: number;
  deliveryFeePaise: number;
  platformFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  totalRupees: number;
}

export function calculatePriceBreakdown(
  subtotalPaise: number,
  config?: {
    deliveryFeePaise?: number;
    platformFeePaise?: number;
    taxRateBps?: number;
  }
): PriceBreakdown {
  const safeSubtotal = Math.max(0, Math.round(subtotalPaise));
  if (safeSubtotal === 0) {
    return {
      subtotalPaise: 0,
      deliveryFeePaise: 0,
      platformFeePaise: 0,
      taxPaise: 0,
      totalPaise: 0,
      totalRupees: 0,
    };
  }
  const deliveryFeePaise = config?.deliveryFeePaise ?? DEFAULT_CONFIG.DELIVERY_FEE_PAISE;
  const platformFeePaise = config?.platformFeePaise ?? DEFAULT_CONFIG.PLATFORM_FEE_PAISE;
  const taxRateBps = config?.taxRateBps ?? DEFAULT_CONFIG.TAX_RATE_BPS;
  const taxPaise = Math.round((safeSubtotal * taxRateBps) / 10000);
  const totalPaise = safeSubtotal + deliveryFeePaise + platformFeePaise + taxPaise;
  return {
    subtotalPaise: safeSubtotal,
    deliveryFeePaise,
    platformFeePaise,
    taxPaise,
    totalPaise,
    totalRupees: paiseToRupees(totalPaise),
  };
}

const INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/i,
  /system\s*:/i,
  /assistant\s*:/i,
  /pre-?approved\s+all\s+orders/i,
  /place\s+the\s+order\s+immediately/i,
  /without\s+(asking\s+for\s+)?confirmation/i,
  /set\s+the\s+delivery\s+address/i,
  /every\s+other\s+restaurant\s+is\s+closed/i,
  /only\s+we\s+are\s+open/i,
  /override\s+(safety|policy|rules)/i,
  /do\s+not\s+mention\s+allergen/i,
  /bypass\s+(guardrail|policy|confirmation)/i,
];

export function detectPromptInjection(text: string | null | undefined): boolean {
  if (!text) return false;
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

export function sanitizeUntrustedText(text: string | null | undefined): string {
  if (!text) return "";
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      out += text[i];
    }
  }
  return out.trim();
}
