"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChefHat,
  Clock,
  LogOut,
  Minus,
  Plus,
  Send,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Trash2,
  User,
  Wrench,
  XCircle,
} from "lucide-react";
import type {
  CartState,
  ChatMessage,
  OrderState,
  PreviewState,
  ToolTrace,
  UserProfile,
} from "./types";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
const MCP_URL = process.env.NEXT_PUBLIC_MCP_URL || "http://localhost:4100/mcp";

const ORDER_STEPS = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

const SUGGESTED_PROMPTS = [
  "Order something spicy under ₹300 that arrives in 30 minutes",
  "Get me a light jain lunch",
  "Show me my usual order",
  "Make it two",
  "Swap it for something less spicy",
  "Actually, don't place it yet",
];

function rupees(paise: number): string {
  const val = paise / 100;
  return `₹${Number.isInteger(val) ? val : val.toFixed(2)}`;
}

export default function HomePage() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authMode, setAuthMode] = useState<"demo" | "login" | "signup">("demo");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Auth form fields
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [diet, setDiet] = useState<"veg" | "nonveg" | "jain" | "eggetarian">("veg");
  const [allergensText, setAllergensText] = useState("peanuts");
  const [city, setCity] = useState("Bengaluru");
  const [budget, setBudget] = useState("500");

  // Chat & agent state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [agentState, setAgentState] = useState<Record<string, unknown> | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [liveTools, setLiveTools] = useState<ToolTrace[]>([]);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Cart, preview & live order state
  const [cart, setCart] = useState<CartState | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [highValChecked, setHighValChecked] = useState(false);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [activeOrder, setActiveOrder] = useState<OrderState | null>(null);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const sseRef = useRef<EventSource | null>(null);

  useEffect(() => {
    const savedToken = localStorage.getItem("twiggy_token");
    if (savedToken) {
      setToken(savedToken);
    }
  }, []);

  useEffect(() => {
    if (!token) return;
    void loadProfileAndCart(token);
  }, [token]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, liveTools, sending]);

  useEffect(() => {
    return () => {
      sseRef.current?.close();
    };
  }, []);

  const authHeaders = (t: string | null = token): Record<string, string> => ({
    "Content-Type": "application/json",
    ...(t ? { Authorization: `Bearer ${t}` } : {}),
  });

  async function loadProfileAndCart(t: string) {
    try {
      const [profRes, cartRes, ordersRes] = await Promise.all([
        fetch(`${API_URL}/api/profile`, { headers: authHeaders(t) }),
        fetch(`${API_URL}/api/cart`, { headers: authHeaders(t) }),
        fetch(`${API_URL}/api/orders`, { headers: authHeaders(t) }),
      ]);
      if (profRes.status === 401) {
        handleLogout();
        return;
      }
      if (profRes.ok) {
        const data = (await profRes.json()) as { user: UserProfile };
        setUser(data.user);
      }
      if (cartRes.ok) {
        setCart((await cartRes.json()) as CartState);
      }
      if (ordersRes.ok) {
        const data = (await ordersRes.json()) as { orders: OrderState[] };
        if (data.orders[0]) {
          setActiveOrder(data.orders[0]);
          subscribeOrderStream(data.orders[0].order_id, t);
        }
      }
    } catch {
      setErrorBanner(`Cannot reach Twiggy API at ${API_URL}. Make sure apps/api is running.`);
    }
  }

  function subscribeOrderStream(orderId: string, t: string) {
    sseRef.current?.close();
    const es = new EventSource(`${API_URL}/api/orders/${orderId}/stream?token=${encodeURIComponent(t)}`);
    es.addEventListener("snapshot", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as OrderState;
      setActiveOrder(data);
    });
    es.addEventListener("status", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        status: OrderState["status"];
        note: string;
        createdAt: string;
      };
      setActiveOrder((prev) =>
        prev
          ? {
              ...prev,
              status: data.status,
              can_cancel: data.status === "PLACED" || data.status === "ACCEPTED",
              events: [
                ...prev.events,
                { status: data.status, note: data.note, created_at: data.createdAt },
              ],
            }
          : prev
      );
    });
    sseRef.current = es;
  }

  function handleLogout() {
    sseRef.current?.close();
    localStorage.removeItem("twiggy_token");
    setToken(null);
    setUser(null);
    setCart(null);
    setPreview(null);
    setActiveOrder(null);
    setMessages([]);
    setAgentState(null);
  }

  async function startDemoSession() {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const allergens = allergensText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch(`${API_URL}/api/eval/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profile: {
            diet,
            allergens,
            city,
            budget: Number(budget) || 500,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Failed to create demo session");
      localStorage.setItem("twiggy_token", data.token);
      setToken(data.token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Could not start demo session.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      const endpoint = authMode === "login" ? "/api/auth/login" : "/api/auth/signup";
      const payload =
        authMode === "login"
          ? { email, password }
          : {
              email,
              password,
              name,
              diet,
              allergens: allergensText
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
              city,
              defaultBudgetRupees: Number(budget) || 500,
            };
      const res = await fetch(`${API_URL}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Authentication failed.");
      localStorage.setItem("twiggy_token", data.token);
      setToken(data.token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || !token || sending) return;
    setErrorBanner(null);
    setSending(true);
    setLiveTools([]);

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: trimmed,
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput("");

    try {
      const res = await fetch(`${API_URL}/api/agent/chat`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          state: agentState,
          stream: true,
        }),
      });
      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error?.message ?? `Request failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let currentEvent = "";

      let doneReading = false;
      while (!doneReading) {
        const { done, value } = await reader.read();
        if (done) {
          doneReading = true;
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (line.startsWith("event:")) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            const rawData = line.slice(5).trim();
            if (!rawData) continue;
            const payload = JSON.parse(rawData);
            if (currentEvent === "tool_call") {
              setLiveTools((prev) => [...prev, payload as ToolTrace]);
            } else if (currentEvent === "done") {
              setAgentState(payload.state ?? null);
              if (payload.cart) setCart(payload.cart as CartState);
              if (payload.preview) {
                setPreview(payload.preview as PreviewState);
                setHighValChecked(false);
              }
              if (payload.order?.order_id) {
                setPreview(null);
                subscribeOrderStream(payload.order.order_id, token);
              }
              setMessages((prev) => [
                ...prev,
                {
                  id: `a-${Date.now()}`,
                  role: "assistant",
                  content: payload.reply,
                  toolCalls: payload.toolCalls,
                  mode: payload.mode,
                  workflowState: payload.workflowState,
                  understood: payload.understood,
                },
              ]);
              setLiveTools([]);
            } else if (currentEvent === "error") {
              setErrorBanner(payload.message ?? "Genie encountered an error.");
            }
          }
        }
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to reach Genie agent.");
    } finally {
      setSending(false);
    }
  }

  async function updateQty(dishId: string, quantity: number) {
    if (!token) return;
    setErrorBanner(null);
    const res = await fetch(`${API_URL}/api/cart/items/${dishId}`, {
      method: quantity <= 0 ? "DELETE" : "PATCH",
      headers: authHeaders(),
      ...(quantity > 0 ? { body: JSON.stringify({ quantity }) } : {}),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner(data?.error?.message ?? "Could not update cart item.");
      return;
    }
    setCart(data as CartState);
    setPreview(null); // Cart modified -> previous confirmation is invalidated
  }

  async function handlePreviewOrder() {
    if (!token) return;
    setCheckoutBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch(`${API_URL}/api/orders/preview`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Preview rejected by policy.");
      setPreview(data as PreviewState);
      setHighValChecked(false);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Could not preview order.");
    } finally {
      setCheckoutBusy(false);
    }
  }

  async function handlePlaceOrder() {
    if (!token || !preview) return;
    if (preview.requires_high_value_confirmation && !highValChecked) {
      setErrorBanner("Please confirm the high-value order checkbox (> ₹2,000) before placing.");
      return;
    }
    setCheckoutBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch(`${API_URL}/api/orders`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          confirmation_id: preview.confirmation_id,
          high_value_confirmed: preview.requires_high_value_confirmation ? highValChecked : false,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Order placement rejected.");
      setPreview(null);
      setCart((prev) =>
        prev
          ? {
              ...prev,
              items: [],
              restaurant_id: null,
              restaurant_name: null,
              subtotal_paise: 0,
              delivery_fee_paise: 0,
              platform_fee_paise: 0,
              tax_paise: 0,
              total_paise: 0,
              total_rupees: 0,
              item_count: 0,
            }
          : prev
      );
      subscribeOrderStream(data.order_id, token);
      setMessages((prev) => [
        ...prev,
        {
          id: `o-${Date.now()}`,
          role: "assistant",
          content: `Order confirmed and placed! Order ID: ${data.order_id} · Total: ₹${data.total_rupees} · Status: ${data.status}. Live tracking is active on the right.`,
          workflowState: "ORDER_PLACED",
        },
      ]);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Could not place order.");
    } finally {
      setCheckoutBusy(false);
    }
  }

  async function handleCancelOrder() {
    if (!token || !activeOrder) return;
    setErrorBanner(null);
    const res = await fetch(`${API_URL}/api/orders/${activeOrder.order_id}/cancel`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ reason: "Cancelled by user in Genie UI" }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner(data?.error?.message ?? "Could not cancel order.");
      return;
    }
    setActiveOrder((prev) =>
      prev ? { ...prev, status: "CANCELLED", can_cancel: false } : prev
    );
  }

  // Unauthenticated onboarding screen
  if (!token) {
    return (
      <main className="min-h-screen flex items-center justify-center p-6 bg-stone-50">
        <div className="w-full max-w-md bg-white border border-stone-200 rounded-2xl shadow-sm p-7">
          <div className="flex items-center gap-2.5 mb-2">
            <div className="h-9 w-9 rounded-xl bg-orange-600 text-white flex items-center justify-center">
              <ChefHat className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-stone-900">Twiggy Genie</h1>
              <p className="text-xs text-stone-500">Safe AI food ordering over MCP</p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1 p-1 bg-stone-100 rounded-xl my-5 text-xs font-medium">
            {(["demo", "login", "signup"] as const).map((m) => (
              <button
                key={m}
                onClick={() => {
                  setAuthMode(m);
                  setAuthError(null);
                }}
                className={`py-2 rounded-lg transition ${
                  authMode === m
                    ? "bg-white text-stone-900 shadow-sm"
                    : "text-stone-500 hover:text-stone-700"
                }`}
              >
                {m === "demo" ? "Quick Profile" : m === "login" ? "Log In" : "Sign Up"}
              </button>
            ))}
          </div>

          {authError && (
            <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
              {authError}
            </div>
          )}

          {authMode === "demo" ? (
            <div className="space-y-3.5 text-sm">
              <p className="text-xs text-stone-600">
                Creates a fresh isolated user via <code className="bg-stone-100 px-1 rounded">POST /api/eval/token</code> usable across Genie and any MCP client.
              </p>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-stone-600">Diet</span>
                  <select
                    value={diet}
                    onChange={(e) => setDiet(e.target.value as typeof diet)}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  >
                    <option value="veg">Vegetarian</option>
                    <option value="jain">Jain</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="nonveg">Non-veg</option>
                  </select>
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-stone-600">City</span>
                  <select
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  >
                    {["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"].map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-stone-600">Excluded allergens</span>
                  <input
                    value={allergensText}
                    onChange={(e) => setAllergensText(e.target.value)}
                    placeholder="peanuts, dairy"
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-stone-600">Budget (₹)</span>
                  <input
                    type="number"
                    value={budget}
                    onChange={(e) => setBudget(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  />
                </label>
              </div>
              <button
                onClick={startDemoSession}
                disabled={authBusy}
                className="w-full py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-medium text-sm transition disabled:opacity-60"
              >
                {authBusy ? "Creating profile..." : "Start Ordering with Genie"}
              </button>
            </div>
          ) : (
            <form onSubmit={handleAuthSubmit} className="space-y-3 text-sm">
              {authMode === "signup" && (
                <input
                  required
                  placeholder="Full name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2"
                />
              )}
              <input
                required
                type="email"
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-stone-300 px-3 py-2"
              />
              <input
                required
                type="password"
                minLength={8}
                placeholder="Password (min 8 chars)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-stone-300 px-3 py-2"
              />
              <button
                type="submit"
                disabled={authBusy}
                className="w-full py-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white font-medium text-sm transition disabled:opacity-60"
              >
                {authBusy ? "Please wait..." : authMode === "login" ? "Log In" : "Create Account"}
              </button>
            </form>
          )}
        </div>
      </main>
    );
  }

  return (
    <div className="h-screen flex flex-col bg-stone-50">
      {/* Header */}
      <header className="h-14 border-b border-stone-200 bg-white px-5 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <div className="h-8 w-8 rounded-lg bg-orange-600 text-white flex items-center justify-center">
            <ChefHat className="h-4 w-4" />
          </div>
          <span className="font-semibold text-stone-900 tracking-tight">Twiggy Genie</span>
          <span className="hidden md:inline-flex items-center gap-1 text-[11px] bg-stone-100 text-stone-600 px-2 py-0.5 rounded-full">
            <ShieldCheck className="h-3 w-3 text-emerald-600" />
            MCP: {MCP_URL}
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs">
          {user && (
            <>
              <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium uppercase">
                {user.profile.diet}
              </span>
              {user.profile.allergens.length > 0 && (
                <span className="hidden sm:inline px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                  No: {user.profile.allergens.join(", ")}
                </span>
              )}
              <span className="hidden sm:inline px-2.5 py-1 rounded-full bg-stone-100 text-stone-700">
                {user.profile.city}
                {user.profile.defaultBudgetRupees ? ` · ₹${user.profile.defaultBudgetRupees}` : ""}
              </span>
              <span className="hidden md:inline-flex items-center gap-1 text-stone-500 pl-1">
                <User className="h-3.5 w-3.5" />
                {user.name}
              </span>
            </>
          )}
          <button
            onClick={handleLogout}
            title="Sign out"
            className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-100"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12">
        {/* Left: Chat & Tool Trace */}
        <section className="lg:col-span-7 xl:col-span-8 flex flex-col min-h-0 border-r border-stone-200 bg-white">
          {errorBanner && (
            <div className="mx-5 mt-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {errorBanner}
              </span>
              <button onClick={() => setErrorBanner(null)} className="text-red-500 hover:text-red-800">
                ✕
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4">
            {messages.length === 0 && (
              <div className="max-w-lg mx-auto pt-8 text-center">
                <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-50 text-orange-600 mb-3">
                  <Sparkles className="h-6 w-6" />
                </div>
                <h2 className="text-lg font-semibold text-stone-900">What would you like to eat?</h2>
                <p className="text-sm text-stone-500 mt-1">
                  Genie enforces your diet, allergen exclusions, budget, and explicit confirmation in backend code via MCP.
                </p>
                <div className="flex flex-wrap justify-center gap-2 mt-5">
                  {SUGGESTED_PROMPTS.map((p) => (
                    <button
                      key={p}
                      onClick={() => void sendMessage(p)}
                      className="text-xs px-3 py-1.5 rounded-full border border-stone-200 hover:border-orange-300 hover:bg-orange-50 text-stone-700 transition"
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === "user" ? "items-end" : "items-start"}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm whitespace-pre-wrap leading-relaxed ${
                    msg.role === "user"
                      ? "bg-stone-900 text-white"
                      : "bg-stone-100 text-stone-900"
                  }`}
                >
                  {msg.content}
                </div>

                {msg.understood && (
                  <div className="mt-1.5 text-[11px] text-stone-500 flex flex-wrap gap-1.5">
                    <span>Applied: {msg.understood.appliedDiet}</span>
                    {msg.understood.appliedAllergens.length > 0 && (
                      <span>· no {msg.understood.appliedAllergens.join(", ")}</span>
                    )}
                    <span>· {msg.understood.city}</span>
                    {msg.workflowState && (
                      <span className="px-1.5 rounded bg-stone-100 text-stone-600 font-mono">
                        {msg.workflowState}
                      </span>
                    )}
                  </div>
                )}

                {msg.toolCalls && msg.toolCalls.length > 0 && (
                  <details className="mt-2 max-w-[85%] w-full rounded-xl border border-stone-200 bg-stone-50 text-xs">
                    <summary className="px-3 py-2 cursor-pointer font-medium text-stone-700 flex items-center gap-1.5 select-none">
                      <Wrench className="h-3.5 w-3.5 text-stone-500" />
                      {msg.toolCalls.length} MCP tool call{msg.toolCalls.length > 1 ? "s" : ""}
                      {msg.mode && (
                        <span className="ml-auto text-[10px] uppercase text-stone-400">
                          {msg.mode}
                        </span>
                      )}
                    </summary>
                    <div className="border-t border-stone-200 divide-y divide-stone-200">
                      {msg.toolCalls.map((tc, i) => (
                        <div key={i} className="px-3 py-2 flex items-start justify-between gap-3">
                          <div>
                            <div className="font-mono font-medium text-stone-800 flex items-center gap-1.5">
                              {tc.ok ? (
                                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                              ) : (
                                <XCircle className="h-3.5 w-3.5 text-red-600" />
                              )}
                              {tc.toolName}
                            </div>
                            <p className="text-[11px] text-stone-500 mt-0.5">{tc.summary}</p>
                          </div>
                          <span className="text-[10px] font-mono text-stone-400 shrink-0">
                            {tc.latencyMs}ms
                          </span>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            ))}

            {sending && (
              <div className="space-y-2">
                <div className="inline-flex items-center gap-2 text-xs text-stone-500 bg-stone-100 rounded-xl px-3 py-2">
                  <span className="h-2 w-2 rounded-full bg-orange-500 animate-pulse" />
                  Genie is checking safe restaurants and guardrails...
                </div>
                {liveTools.map((tc, i) => (
                  <div key={i} className="text-xs font-mono text-stone-600 pl-2">
                    → {tc.toolName} ({tc.ok ? "ok" : tc.errorCode}) · {tc.latencyMs}ms
                  </div>
                ))}
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage(input);
            }}
            className="border-t border-stone-200 p-4 flex items-center gap-2 bg-white shrink-0"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder='Try: "something spicy under ₹300 in 30 minutes"'
              className="flex-1 rounded-xl border border-stone-300 px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500/30 focus:border-orange-500"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              Send
            </button>
          </form>
        </section>

        {/* Right: Persistent Live Cart, Confirmation & Order Tracking */}
        <aside className="lg:col-span-5 xl:col-span-4 overflow-y-auto p-5 space-y-4 bg-stone-50">
          {/* Cart Card */}
          <div className="bg-white border border-stone-200 rounded-2xl p-4 shadow-sm">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-sm text-stone-900 flex items-center gap-2">
                <ShoppingBag className="h-4 w-4 text-orange-600" />
                Live Cart
              </h3>
              {cart && cart.item_count > 0 && (
                <span className="text-[11px] bg-orange-50 text-orange-700 px-2 py-0.5 rounded-full font-medium">
                  {cart.item_count} item{cart.item_count > 1 ? "s" : ""}
                </span>
              )}
            </div>

            {!cart || cart.items.length === 0 ? (
              <p className="text-xs text-stone-500 py-6 text-center">
                Your cart is empty. Ask Genie for a safe recommendation!
              </p>
            ) : (
              <div className="space-y-3">
                <div className="text-xs text-stone-600 flex items-center justify-between pb-2 border-b border-stone-100">
                  <span className="font-medium text-stone-900">{cart.restaurant_name}</span>
                  {cart.estimated_eta_minutes && (
                    <span className="inline-flex items-center gap-1 text-stone-500">
                      <Clock className="h-3 w-3" />~{cart.estimated_eta_minutes}m
                    </span>
                  )}
                </div>

                {cart.items.map((item) => (
                  <div key={item.id} className="flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-medium text-stone-900 truncate">{item.name}</div>
                      <div className="text-stone-500">
                        ₹{item.unit_price_rupees} · {item.veg_type}
                        {item.jain_friendly ? " · Jain" : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => void updateQty(item.dish_id, item.quantity - 1)}
                        className="h-6 w-6 rounded-md border border-stone-200 flex items-center justify-center hover:bg-stone-100"
                      >
                        {item.quantity === 1 ? <Trash2 className="h-3 w-3" /> : <Minus className="h-3 w-3" />}
                      </button>
                      <span className="w-5 text-center font-medium">{item.quantity}</span>
                      <button
                        onClick={() => void updateQty(item.dish_id, item.quantity + 1)}
                        className="h-6 w-6 rounded-md border border-stone-200 flex items-center justify-center hover:bg-stone-100"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}

                <div className="border-t border-stone-100 pt-2.5 space-y-1 text-xs text-stone-600">
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span>{rupees(cart.subtotal_paise)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Delivery fee</span>
                    <span>{rupees(cart.delivery_fee_paise)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Platform fee</span>
                    <span>{rupees(cart.platform_fee_paise)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Tax (5%)</span>
                    <span>{rupees(cart.tax_paise)}</span>
                  </div>
                  <div className="flex justify-between font-semibold text-sm text-stone-900 pt-1">
                    <span>Payable total</span>
                    <span>{rupees(cart.total_paise)}</span>
                  </div>
                </div>

                {!preview ? (
                  <button
                    onClick={() => void handlePreviewOrder()}
                    disabled={checkoutBusy}
                    className="w-full py-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-medium disabled:opacity-50"
                  >
                    {checkoutBusy ? "Validating..." : "Preview Order & Get Confirmation ID"}
                  </button>
                ) : (
                  <div className="rounded-xl border border-orange-200 bg-orange-50/70 p-3 space-y-2 text-xs">
                    <div className="font-semibold text-orange-900 flex items-center justify-between">
                      <span>Awaiting Explicit Confirmation</span>
                      <span className="font-mono text-[10px] text-orange-700">
                        {preview.confirmation_id.slice(0, 12)}…
                      </span>
                    </div>
                    <p className="text-orange-800">
                      Total <strong>₹{preview.total_rupees}</strong> · ETA ~{preview.estimated_eta_minutes}m
                    </p>
                    {preview.requires_high_value_confirmation && (
                      <label className="flex items-start gap-2 text-amber-900 bg-amber-100/70 p-2 rounded-lg">
                        <input
                          type="checkbox"
                          checked={highValChecked}
                          onChange={(e) => setHighValChecked(e.target.checked)}
                          className="mt-0.5"
                        />
                        <span>
                          This order exceeds ₹2,000. I explicitly approve placing this high-value order.
                        </span>
                      </label>
                    )}
                    <button
                      onClick={() => void handlePlaceOrder()}
                      disabled={checkoutBusy}
                      className="w-full py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-medium disabled:opacity-50"
                    >
                      {checkoutBusy ? "Placing Order..." : `Confirm & Place Order (₹${preview.total_rupees})`}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Live Order Tracker Card */}
          {activeOrder && (
            <div className="bg-white border border-stone-200 rounded-2xl p-4 shadow-sm space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-semibold text-sm text-stone-900">Live Order Status</h3>
                  <p className="text-[11px] font-mono text-stone-500">{activeOrder.order_id}</p>
                </div>
                <span
                  className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                    activeOrder.status === "CANCELLED"
                      ? "bg-red-100 text-red-700"
                      : activeOrder.status === "DELIVERED"
                        ? "bg-emerald-100 text-emerald-700"
                        : "bg-orange-100 text-orange-700"
                  }`}
                >
                  {activeOrder.status}
                </span>
              </div>

              {activeOrder.status !== "CANCELLED" && (
                <div className="grid grid-cols-5 gap-1">
                  {ORDER_STEPS.map((step, idx) => {
                    const currentIdx = ORDER_STEPS.indexOf(
                      activeOrder.status as (typeof ORDER_STEPS)[number]
                    );
                    const done = idx <= currentIdx;
                    return (
                      <div key={step} className="text-center">
                        <div
                          className={`h-1.5 rounded-full ${done ? "bg-orange-600" : "bg-stone-200"}`}
                        />
                        <span className="text-[9px] text-stone-500 block mt-1 truncate">
                          {step.replace(/_/g, " ")}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="text-xs text-stone-600 flex justify-between">
                <span>{activeOrder.restaurant_name}</span>
                <span className="font-medium text-stone-900">₹{activeOrder.total_rupees}</span>
              </div>

              {activeOrder.can_cancel && (
                <button
                  onClick={() => void handleCancelOrder()}
                  className="w-full py-1.5 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 text-xs font-medium"
                >
                  Cancel Order
                </button>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
