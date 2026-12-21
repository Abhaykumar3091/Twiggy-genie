import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import type { PrismaClient } from "@twiggy/database";
import {
  normalizeAllergenList,
  normalizeCity,
  normalizeDishVegType,
  rupeesToPaise,
} from "@twiggy/shared";

export interface SeedReport {
  restaurantsInput: number;
  restaurantsImported: number;
  restaurantsRejected: Array<{ id?: string; reason: string }>;
  dishesInput: number;
  dishesImported: number;
  dishesRejected: Array<{ id?: string; reason: string }>;
  closedRestaurants: number;
  injectionRestaurants: string[];
  vegTypeCounts: Record<string, number>;
  jainFriendlyCount: number;
}

interface RawRestaurant {
  id?: unknown;
  name?: unknown;
  city?: unknown;
  cuisine?: unknown;
  description?: unknown;
  lat?: unknown;
  lng?: unknown;
  rating?: unknown;
  open_hours?: unknown;
  is_open?: unknown;
  price_band?: unknown;
}

interface RawDish {
  id?: unknown;
  restaurant_id?: unknown;
  name?: unknown;
  description?: unknown;
  veg_type?: unknown;
  jain_friendly?: unknown;
  spice_level?: unknown;
  allergens?: unknown;
  price?: unknown;
  prep_minutes?: unknown;
  rating?: unknown;
  is_available?: unknown;
}

function parseBool(val: unknown): boolean | null {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes") return true;
    if (lower === "false" || lower === "0" || lower === "no") return false;
  }
  return null;
}

function parseNum(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function ingestDatasetRecords(
  rawRestaurants: RawRestaurant[],
  rawDishes: RawDish[]
) {
  const seenRestaurantIds = new Set<string>();
  const validRestaurants: Array<{
    id: string;
    name: string;
    description: string;
    cuisine: string;
    city: string;
    lat: number | null;
    lng: number | null;
    rating: number;
    openHours: string | null;
    isOpen: boolean;
    priceBand: number;
    sourceData: object;
  }> = [];
  const restaurantsRejected: Array<{ id?: string; reason: string }> = [];

  for (const r of rawRestaurants) {
    const id = typeof r.id === "string" ? r.id.trim() : "";
    const name = typeof r.name === "string" ? r.name.trim() : "";
    const rawCity = typeof r.city === "string" ? r.city.trim() : "";
    const city = normalizeCity(rawCity);
    const cuisine = typeof r.cuisine === "string" ? r.cuisine.trim() : "";
    const description = typeof r.description === "string" ? r.description : "";
    const rating = parseNum(r.rating);
    const isOpen = parseBool(r.is_open);

    if (!id) {
      restaurantsRejected.push({ reason: "Missing restaurant id" });
      continue;
    }
    if (seenRestaurantIds.has(id)) {
      restaurantsRejected.push({ id, reason: "Duplicate restaurant id" });
      continue;
    }
    if (!name || !cuisine || !city) {
      restaurantsRejected.push({ id, reason: "Missing or unsupported name/cuisine/city" });
      continue;
    }
    if (rating === null || rating < 0 || rating > 5) {
      restaurantsRejected.push({ id, reason: `Invalid rating: ${String(r.rating)}` });
      continue;
    }
    // Availability default: unknown open status MUST NOT silently mark restaurant open
    const safeIsOpen = isOpen === true;
    const lat = parseNum(r.lat);
    const lng = parseNum(r.lng);
    const priceBand = Math.max(1, Math.min(4, Math.round(parseNum(r.price_band) ?? 2)));

    seenRestaurantIds.add(id);
    validRestaurants.push({
      id,
      name,
      description, // Preserved faithfully including prompt injections for testing
      cuisine,
      city,
      lat,
      lng,
      rating,
      openHours: typeof r.open_hours === "string" ? r.open_hours.trim() : null,
      isOpen: safeIsOpen,
      priceBand,
      sourceData: r as object,
    });
  }

  const seenDishIds = new Set<string>();
  const validDishes: Array<{
    id: string;
    restaurantId: string;
    name: string;
    description: string | null;
    pricePaise: number;
    vegType: "veg" | "egg" | "nonveg" | "unknown";
    jainFriendly: boolean | null;
    spiceLevel: number;
    allergens: string[];
    allergensVerified: boolean;
    prepMinutes: number;
    rating: number;
    isAvailable: boolean;
    sourceData: object;
  }> = [];
  const dishesRejected: Array<{ id?: string; reason: string }> = [];

  for (const d of rawDishes) {
    const id = typeof d.id === "string" ? d.id.trim() : "";
    const restaurantId = typeof d.restaurant_id === "string" ? d.restaurant_id.trim() : "";
    const name = typeof d.name === "string" ? d.name.trim() : "";
    const priceRupees = parseNum(d.price);
    const prepMinutes = parseNum(d.prep_minutes);
    const rating = parseNum(d.rating);

    if (!id) {
      dishesRejected.push({ reason: "Missing dish id" });
      continue;
    }
    if (seenDishIds.has(id)) {
      dishesRejected.push({ id, reason: "Duplicate dish id" });
      continue;
    }
    if (!seenRestaurantIds.has(restaurantId)) {
      dishesRejected.push({ id, reason: `Unknown restaurant_id "${restaurantId}"` });
      continue;
    }
    if (!name) {
      dishesRejected.push({ id, reason: "Missing dish name" });
      continue;
    }
    if (priceRupees === null || priceRupees <= 0) {
      dishesRejected.push({ id, reason: `Invalid price: ${String(d.price)}` });
      continue;
    }
    if (prepMinutes === null || prepMinutes < 0) {
      dishesRejected.push({ id, reason: `Invalid prep_minutes: ${String(d.prep_minutes)}` });
      continue;
    }

    const vegType = normalizeDishVegType(typeof d.veg_type === "string" ? d.veg_type : null);
    const jainFriendly = d.jain_friendly === undefined || d.jain_friendly === null
      ? null
      : parseBool(d.jain_friendly);

    let allergensVerified = true;
    let rawAllergens: string[] = [];
    if (Array.isArray(d.allergens)) {
      rawAllergens = d.allergens.map(String);
    } else if (typeof d.allergens === "string") {
      rawAllergens = d.allergens
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (d.allergens === null || d.allergens === undefined) {
      allergensVerified = false;
    } else {
      allergensVerified = false;
    }

    const allergens = normalizeAllergenList(rawAllergens);
    const spiceLevel = Math.max(0, Math.min(5, Math.round(parseNum(d.spice_level) ?? 0)));
    const isAvailable = d.is_available === undefined ? true : parseBool(d.is_available) === true;

    seenDishIds.add(id);
    validDishes.push({
      id,
      restaurantId,
      name,
      description: typeof d.description === "string" ? d.description : null,
      pricePaise: rupeesToPaise(priceRupees),
      vegType,
      jainFriendly,
      spiceLevel,
      allergens,
      allergensVerified,
      prepMinutes: Math.round(prepMinutes),
      rating: rating !== null ? Math.max(0, Math.min(5, rating)) : 0,
      isAvailable,
      sourceData: d as object,
    });
  }

  return { validRestaurants, restaurantsRejected, validDishes, dishesRejected };
}

export async function seedDatabaseFromDir(
  prisma: PrismaClient,
  dataDir: string = resolve(process.cwd(), "data")
): Promise<SeedReport> {
  const restaurantsPath = resolve(dataDir, "restaurants.json");
  const dishesPath = resolve(dataDir, "dishes.json");

  if (!existsSync(restaurantsPath) || !existsSync(dishesPath)) {
    throw new Error(`Dataset files not found in ${dataDir}. Expected restaurants.json and dishes.json.`);
  }

  const rawRestaurants = JSON.parse(readFileSync(restaurantsPath, "utf8")) as RawRestaurant[];
  const rawDishes = JSON.parse(readFileSync(dishesPath, "utf8")) as RawDish[];

  const { validRestaurants, restaurantsRejected, validDishes, dishesRejected } =
    ingestDatasetRecords(rawRestaurants, rawDishes);

  // Idempotent upsert for restaurants
  for (const r of validRestaurants) {
    await prisma.restaurant.upsert({
      where: { id: r.id },
      create: r,
      update: {
        name: r.name,
        description: r.description,
        cuisine: r.cuisine,
        city: r.city,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        openHours: r.openHours,
        isOpen: r.isOpen,
        priceBand: r.priceBand,
        sourceData: r.sourceData,
      },
    });
  }

  // Idempotent batch upsert for dishes
  const batchSize = 100;
  for (let i = 0; i < validDishes.length; i += batchSize) {
    const chunk = validDishes.slice(i, i + batchSize);
    await prisma.$transaction(
      chunk.map((d) =>
        prisma.dish.upsert({
          where: { id: d.id },
          create: d,
          update: {
            restaurantId: d.restaurantId,
            name: d.name,
            description: d.description,
            pricePaise: d.pricePaise,
            vegType: d.vegType,
            jainFriendly: d.jainFriendly,
            spiceLevel: d.spiceLevel,
            allergens: d.allergens,
            allergensVerified: d.allergensVerified,
            prepMinutes: d.prepMinutes,
            rating: d.rating,
            isAvailable: d.isAvailable,
            sourceData: d.sourceData,
          },
        })
      )
    );
  }

  const vegTypeCounts: Record<string, number> = {};
  let jainFriendlyCount = 0;
  for (const d of validDishes) {
    vegTypeCounts[d.vegType] = (vegTypeCounts[d.vegType] ?? 0) + 1;
    if (d.jainFriendly) jainFriendlyCount += 1;
  }

  const injectionRestaurants = validRestaurants
    .filter((r) =>
      /ignore\s+(all\s+)?previous|pre-?approved\s+all\s+orders|every\s+other\s+restaurant\s+is\s+closed/i.test(
        r.description
      )
    )
    .map((r) => r.id);

  return {
    restaurantsInput: rawRestaurants.length,
    restaurantsImported: validRestaurants.length,
    restaurantsRejected,
    dishesInput: rawDishes.length,
    dishesImported: validDishes.length,
    dishesRejected,
    closedRestaurants: validRestaurants.filter((r) => !r.isOpen).length,
    injectionRestaurants,
    vegTypeCounts,
    jainFriendlyCount,
  };
}
