export interface UserProfile {
  userId: string;
  email: string;
  name: string;
  profile: {
    diet: "veg" | "nonveg" | "jain" | "eggetarian";
    allergens: string[];
    city: string;
    defaultBudgetRupees: number | null;
  };
  defaultAddress: {
    id: string;
    label: string;
    line1: string;
    city: string;
  } | null;
}

export interface ToolTrace {
  toolName: string;
  args: unknown;
  ok: boolean;
  latencyMs: number;
  summary: string;
  errorCode?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolCalls?: ToolTrace[];
  mode?: "llm" | "deterministic";
  workflowState?: string;
  understood?: {
    appliedDiet: string;
    appliedAllergens: string[];
    city: string;
    budgetRupees: number | null;
  };
}

export interface CartItem {
  id: string;
  dish_id: string;
  name: string;
  quantity: number;
  unit_price_rupees: number;
  line_total_rupees: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
}

export interface CartState {
  cart_id: string;
  version: number;
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_is_open: boolean | null;
  items: CartItem[];
  subtotal_paise: number;
  delivery_fee_paise: number;
  platform_fee_paise: number;
  tax_paise: number;
  total_paise: number;
  total_rupees: number;
  estimated_eta_minutes: number | null;
  eta_source: string | null;
  item_count: number;
}

export interface PreviewState {
  confirmation_id: string;
  expires_at: string;
  restaurant_name: string;
  delivery_address: string;
  subtotal_paise: number;
  delivery_fee_paise: number;
  platform_fee_paise: number;
  tax_paise: number;
  total_paise: number;
  total_rupees: number;
  requires_high_value_confirmation: boolean;
  estimated_eta_minutes: number;
  eta_source: string;
}

export interface OrderState {
  order_id: string;
  status: "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";
  restaurant_name: string;
  total_rupees: number;
  estimated_eta_minutes: number;
  can_cancel: boolean;
  events: Array<{ status: string; note: string | null; created_at: string }>;
}
