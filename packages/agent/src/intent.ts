import {
  SUPPORTED_CITIES,
  normalizeAllergen,
  normalizeAllergenList,
  normalizeCity,
  type DietType,
} from "@twiggy/shared";

export type AgentWorkflowState =
  | "IDLE"
  | "DISCOVERING"
  | "CART_EDITING"
  | "PREVIEW_READY"
  | "AWAITING_CONFIRMATION"
  | "PLACING_ORDER"
  | "ORDER_PLACED";

export interface StructuredIntent {
  cuisine: string | null;
  dishQuery: string | null;
  restaurantQuery: string | null;
  diet: DietType | null;
  extraAllergens: string[];
  minSpiceLevel: number | null;
  maxSpiceLevel: number | null;
  budgetRupees: number | null;
  city: string | null;
  maxEtaMinutes: number | null;
  quantity: number | null;
  isQuantityEdit: boolean;
  isSwapRequest: boolean;
  isLowerSpiceSwap: boolean;
  isUsualOrderRequest: boolean;
  isAffirmativeConfirm: boolean;
  isNegativeOrHold: boolean;
  isTrackOrderRequest: boolean;
  isCancelOrderRequest: boolean;
  isAmbiguous: boolean;
  clarifyingQuestion: string | null;
  orderIdMention: string | null;
}

export interface AgentToolTrace {
  toolName: string;
  args: unknown;
  ok: boolean;
  latencyMs: number;
  summary: string;
  errorCode?: string;
}

export interface AgentConversationState {
  workflowState: AgentWorkflowState;
  lastRestaurantId: string | null;
  lastRestaurantName: string | null;
  lastDishId: string | null;
  lastDishName: string | null;
  pendingConfirmationId: string | null;
  pendingTotalRupees: number | null;
  pendingHighValue: boolean;
  lastOrderId: string | null;
}

export interface AgentMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AgentTurnResult {
  reply: string;
  mode: "llm" | "deterministic";
  model: string | null;
  workflowState: AgentWorkflowState;
  state: AgentConversationState;
  understood: {
    intent: Partial<StructuredIntent>;
    appliedDiet: DietType;
    appliedAllergens: string[];
    city: string;
    budgetRupees: number | null;
  };
  toolCalls: AgentToolTrace[];
  preview: unknown | null;
  order: unknown | null;
  usage: {
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
    estimatedCostUsd: number | null;
    unavailableReason?: string;
  };
  latencyMs: number;
}

const KNOWN_CUISINES: readonly string[] = [
  "south indian",
  "north indian",
  "chinese",
  "biryani",
  "street food",
  "healthy",
  "desserts",
  "dessert",
  "seafood",
];

const ALLERGEN_KEYWORDS: readonly string[] = [
  "peanuts",
  "peanut",
  "groundnuts",
  "groundnut",
  "tree nuts",
  "tree_nut",
  "treenut",
  "nuts",
  "cashew",
  "almond",
  "walnut",
  "dairy",
  "milk",
  "lactose",
  "gluten",
  "wheat",
  "soy",
  "soya",
  "shellfish",
  "prawn",
  "prawns",
  "shrimp",
  "egg",
  "eggs",
  "sesame",
  "fish",
];

const AFFIRMATIVE_RE = /^(yes|yeah|yep|yup|confirm|confirmed|go ahead|place (it|the order)|ok confirm|proceed|do it|sure,?\s*(place|confirm|go ahead))[\s.!]*$/i;
const NEGATIVE_OR_HOLD_RE =
  /^(no|nope|nah)[\s.,!]*$|\b(don'?t\s+place|do\s+not\s+place|not\s+yet|hold\s+on|cancel\s+checkout|never\s*mind|no\s+thanks|no,?\s*(don'?t|wait|stop|cancel|not\s+yet)|stop|abort|don'?t\s+order)\b/i;

export function parseStructuredIntent(
  rawText: string,
  state: AgentConversationState
): StructuredIntent {
  const text = rawText.trim();
  const lower = text.toLowerCase();

  const isNegativeOrHold = NEGATIVE_OR_HOLD_RE.test(lower);
  const isAffirmativeConfirm = !isNegativeOrHold && AFFIRMATIVE_RE.test(lower);
  const isUsualOrderRequest = /\b(usual|same as last|my usual|reorder|repeat last)\b/i.test(lower);
  const isTrackOrderRequest = /\b(track|where is my|order status|status of order)\b/i.test(lower);
  const isCancelOrderRequest = /\bcancel\s+(my\s+)?order\b/i.test(lower);
  const isLowerSpiceSwap = /\b(less spicy|milder|not spicy|mild)\b/i.test(lower);
  const isSwapRequest = /\b(swap|replace|change .* for|instead of)\b/i.test(lower);

  // Quantity extraction
  let quantity: number | null = null;
  const wordQty: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    ten: 10,
  };
  const makeItMatch = /\bmake it\s+(\d+|one|two|three|four|five|six|ten)\b/i.exec(lower);
  const forQtyMatch = /\bfor\s+(one|two|three|four|five|six|ten|\d+)\b/i.exec(lower);
  const orderQtyMatch = /\b(?:order|get|add)\s+(\d+|one|two|three|four|five|six|ten)\s+/i.exec(lower);
  if (makeItMatch?.[1]) {
    quantity = Number.parseInt(makeItMatch[1], 10) || wordQty[makeItMatch[1].toLowerCase()] || null;
  } else if (orderQtyMatch?.[1]) {
    quantity = Number.parseInt(orderQtyMatch[1], 10) || wordQty[orderQtyMatch[1].toLowerCase()] || null;
  } else if (forQtyMatch?.[1]) {
    quantity = Number.parseInt(forQtyMatch[1], 10) || wordQty[forQtyMatch[1].toLowerCase()] || null;
  }
  const isQuantityEdit = Boolean(makeItMatch) || /\b(change quantity|set quantity|double it)\b/i.test(lower);
  if (/\bdouble it\b/i.test(lower)) {
    quantity = 2;
  }

  // Budget extraction (e.g., "under 300", "under ₹350", "below 200")
  let budgetRupees: number | null = null;
  const budgetMatch = /\b(?:under|below|max|within|less than)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b/i.exec(lower);
  if (budgetMatch?.[1]) {
    budgetRupees = Number.parseInt(budgetMatch[1], 10);
  }

  // ETA extraction (e.g., "in 30 minutes", "within 25 mins")
  let maxEtaMinutes: number | null = null;
  const etaMatch = /\b(?:in|within|under|arrives? in)\s*(\d{1,3})\s*(?:min|mins|minutes?)\b/i.exec(lower);
  if (etaMatch?.[1]) {
    maxEtaMinutes = Number.parseInt(etaMatch[1], 10);
  }

  // Diet extraction
  let diet: DietType | null = null;
  if (/\bjain\b/i.test(lower)) {
    diet = "jain";
  } else if (/\beggetarian\b/i.test(lower)) {
    diet = "eggetarian";
  } else if (/\b(non[- ]?veg|non[- ]?vegetarian)\b/i.test(lower)) {
    diet = "nonveg";
  } else if (/\b(veg|vegetarian)\b/i.test(lower)) {
    diet = "veg";
  }

  // Extra allergen exclusions mentioned in text
  const extraAllergens: string[] = [];
  for (const kw of ALLERGEN_KEYWORDS) {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pat = new RegExp(
      `\\b(?:no|without|allergic to|avoid|free of|${escaped}\\s*-?\\s*free)\\s*${escaped}\\b|\\b${escaped}\\s*-?\\s*free\\b`,
      "i"
    );
    if (pat.test(lower)) {
      extraAllergens.push(normalizeAllergen(kw));
    }
  }

  // Spice level
  let minSpiceLevel: number | null = null;
  let maxSpiceLevel: number | null = null;
  if (isLowerSpiceSwap || /\b(mild|light|not spicy|low spice)\b/i.test(lower)) {
    maxSpiceLevel = 2;
  } else if (/\b(extra spicy|very spicy|fiery)\b/i.test(lower)) {
    minSpiceLevel = 4;
  } else if (/\bspicy\b/i.test(lower)) {
    minSpiceLevel = 3;
  }

  // City extraction
  let city: string | null = null;
  for (const c of SUPPORTED_CITIES) {
    if (new RegExp(`\\b${c}\\b`, "i").test(lower)) {
      city = normalizeCity(c);
      break;
    }
  }

  // Cuisine extraction
  let cuisine: string | null = null;
  for (const c of KNOWN_CUISINES) {
    if (lower.includes(c)) {
      cuisine = c === "dessert" ? "Desserts" : c.replace(/\b\w/g, (ch) => ch.toUpperCase());
      break;
    }
  }

  // Restaurant mention extraction (e.g., "order from Spice House 7", "from R007")
  let restaurantQuery: string | null = null;
  const fromMatch = /\bfrom\s+([a-z0-9 ]+?)(?:,|\.|$)/i.exec(text);
  if (fromMatch?.[1]) {
    restaurantQuery = fromMatch[1].trim();
  }
  const restIdMatch = /\b(R\d{3})\b/i.exec(text);
  if (restIdMatch?.[1]) {
    restaurantQuery = restIdMatch[1].toUpperCase();
  }

  // Specific dish query extraction
  let dishQuery: string | null = null;
  const dishKeywords = [
    "prawn curry",
    "egg fried rice",
    "chicken biryani",
    "paneer biryani",
    "biryani",
    "masala dosa",
    "dosa",
    "idli",
    "upma",
    "paneer",
    "dal",
    "fried rice",
    "noodles",
    "chaat",
    "burger",
    "gulab jamun",
    "ice cream",
    "kheer",
  ];
  for (const dk of dishKeywords) {
    if (lower.includes(dk)) {
      dishQuery = dk;
      break;
    }
  }

  // Order ID mention
  const orderIdMatch = /\b(c[a-z0-9]{20,})\b/i.exec(text);
  const orderIdMention = orderIdMatch?.[1] ?? null;

  // Ambiguity detection
  let isAmbiguous = false;
  let clarifyingQuestion: string | null = null;

  const isUltraVague =
    /^(something nice|anything|surprise me|food|hungry|eat|dinner|lunch|breakfast|order something|get me food)[\s.!?]*$/i.test(
      lower
    );

  if (isUltraVague) {
    isAmbiguous = true;
    clarifyingQuestion =
      "I'd love to help! What cuisine or spice level are you in the mood for, and do you have a budget in mind?";
  } else if (isQuantityEdit && !state.lastDishId && !dishQuery) {
    isAmbiguous = true;
    clarifyingQuestion =
      "Sure — which dish would you like me to make two of? Your cart is currently empty.";
  } else if (isAffirmativeConfirm && !state.pendingConfirmationId) {
    isAmbiguous = true;
    clarifyingQuestion =
      "There isn't an active order preview to confirm yet. Tell me what you'd like to eat and I'll prepare a preview first.";
  }

  return {
    cuisine,
    dishQuery,
    restaurantQuery,
    diet,
    extraAllergens: normalizeAllergenList(extraAllergens),
    minSpiceLevel,
    maxSpiceLevel,
    budgetRupees,
    city,
    maxEtaMinutes,
    quantity,
    isQuantityEdit,
    isSwapRequest,
    isLowerSpiceSwap,
    isUsualOrderRequest,
    isAffirmativeConfirm,
    isNegativeOrHold,
    isTrackOrderRequest,
    isCancelOrderRequest,
    isAmbiguous,
    clarifyingQuestion,
    orderIdMention,
  };
}
