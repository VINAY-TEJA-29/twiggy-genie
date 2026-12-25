import express from "express";
import { requireAuth } from "./auth.js";

export const chatRouter = express.Router();
chatRouter.use(requireAuth);

const BASE = `http://localhost:${process.env.PORT || 3000}/api`;
const CITIES = ["bengaluru", "mumbai", "delhi", "hyderabad", "chennai", "pune"];
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const STOP_WORDS = new Set([
  "want", "get", "give", "me", "order", "add", "some", "something", "light", "please",
  "the", "from", "in", "at", "near", "under", "below", "rupees", "rs", "my", "a", "an",
  "for", "to", "of", "and", "or", "rated", "more", "than", "with", "without", "cart",
  "show", "make", "it", "that", "this", "is", "i", "would", "like", "can", "you", "spicy",
  "mild", "not", "less", "veg", "jain", "egg", "eggetarian", "nonveg", "restaurant",
  "place", "item", "dish", "minutes", "fast", "quick", "preview", "best", "good", "top",
  "just", "need", "hungry", "lunch", "dinner", "breakfast", "snack", "up", "also", "any",
  "swap", "replace", "change", "instead", "option", "one",
]);

// Hinglish and Hindi words mapped to the English words the rules already understand.
// Phrase rules run first, so "ke andar" and "ki jagah" are handled before single words.
const HINGLISH_PHRASES = [
  [/(\d+)\s*(se kam|se neeche|ke andar|tak)\b/g, "under $1"],
  [/^(.+?)\s+ko\s+(.+?)\s+se\s+(badlo|badal do|badal)$/, "swap $1 for $2"],
  [/^(.+?)\s+ki jagah\s+(.+)$/, "swap $1 for $2"],
  [/\bkam\s+(teekha|mirchi|spice|spicy)\b/g, "less spicy"],
  [/\bteekha nahi\b|\bmirchi nahi\b/g, "not spicy"],
  [/\bji haan\b|\bhaanji\b/g, "yes"],
  [/\bok place karo\b|\bplace karo\b/g, "place it"],
  [/\bsaaf karo\b|\bkhali karo\b|\bcart khali karo\b/g, "clear cart"],
  [/\bsab hatao\b/g, "clear cart"],
];

const HINGLISH_WORDS = [
  [/\bmujhe\b/g, "me"],
  [/\b(chahiye|chaiye|chahie)\b/g, "want"],
  [/\b(mein|men)\b/g, "in"],
  [/\b(dikhao|batao|dekho)\b/g, "show"],
  [/\b(hatao|nikalo|nikal do)\b/g, "remove"],
  [/\b(haan|ha|han)\b/g, "yes"],
  [/\b(nahi|nahin)\b/g, "no"],
  [/\bek\b/g, "one"],
  [/\bdo\b/g, "two"],
  [/\bteen\b/g, "three"],
  [/\bchaar\b/g, "four"],
  [/\bpaanch\b|\bpanch\b/g, "five"],
  [/\b(rupaye|rupay|rupiye)\b/g, "rupees"],
  [/\bbadlo\b|\bbadal do\b/g, "change"],
];

// Converts Hinglish to the English phrasing the rules expect. Also lowercases.
function translateHinglish(message) {
  let text = message.toLowerCase().trim();
  for (const [re, to] of HINGLISH_PHRASES) text = text.replace(re, to);
  for (const [re, to] of HINGLISH_WORDS) text = text.replace(re, to);
  return text.replace(/\s+/g, " ").trim();
}

// Per-user memory: city, last restaurant, last dish, and the preview waiting for "yes"
const sessions = new Map();

function getSession(userId) {
  if (!sessions.has(userId)) {
    sessions.set(userId, {
      city: null,
      restaurantId: null,
      lastDishId: null,
      pending: null,
      awaitingHighValue: false,
    });
  }
  return sessions.get(userId);
}

// Calls our own REST API. Every rule is enforced there, not here.
async function api(token, method, path, body, trace) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (trace) trace.push({ tool: `${method} ${path.split("?")[0]}`, status: res.status });
  return { status: res.status, data };
}

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function pick(text, re) {
  const m = text.match(re);
  return m ? Number(m[1]) : undefined;
}

// Words that describe the dish, after removing filler, cities and numbers
function tokensOf(lower) {
  return lower
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w) && !CITIES.includes(w) && !(w in NUMBER_WORDS));
}

// Quantity such as "two" or "3", ignoring numbers that mean price or rating
function parseQty(lower) {
  const cleaned = lower
    .replace(/rated\s*[\d.]+/g, " ")
    .replace(/(under|below|upto|up to|less than)\s*₹?\s*\d+/g, " ")
    .replace(/\d+\s*(rupees|rs|minutes|mins|min)/g, " ");
  const m = cleaned.match(/\b(\d+|one|two|three|four|five)\b/);
  if (!m) return 1;
  const n = NUMBER_WORDS[m[1]] ?? parseInt(m[1], 10);
  return Math.min(Math.max(n, 1), 10);
}

// Compares two score arrays, element by element. Returns 1, 0 or -1.
function better(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

// Shows the cart and creates a preview with a confirmation ID
async function previewText(ctx) {
  const { token, session, trace } = ctx;
  const cart = await api(token, "GET", "/cart", null, trace);
  if (!cart.data.items?.length) return "Your cart is empty. Tell me what you'd like to order.";

  const lines = cart.data.items.map((i) => `- ${i.name} × ${i.qty} = ₹${i.lineTotal}`).join("\n");
  const p = await api(token, "POST", "/orders/preview", {}, trace);

  if (p.status === 409 && p.data.error === "HIGH_VALUE_ACK_REQUIRED") {
    session.pending = null;
    session.awaitingHighValue = true;
    return `${lines}\nTotal: ₹${cart.data.total}. That is above ₹2,000, so reply "yes" once more to confirm.`;
  }
  if (p.status !== 200) return p.data.error ?? "I couldn't create the preview.";

  session.pending = { confirmationId: p.data.confirmationId };
  session.awaitingHighValue = false;
  const budgetNote = cart.data.overBudget ? `\n(This is over your budget of ₹${cart.data.budget}.)` : "";
  return `${lines}\nTotal: ₹${p.data.total}.${budgetNote}\n\nReply "yes" to place the order.`;
}

// Searches open restaurants, finds the best matching dish, and adds it to the cart
async function handleOrder(ctx, lower) {
  const { token, profile, session, trace } = ctx;

  const city = CITIES.find((c) => lower.includes(c)) ?? session.city;
  if (!city) {
    return "Which city should I search in? Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune.";
  }

  const tokens = tokensOf(lower);
  if (tokens.length === 0) {
    return "What would you like to order? For example: a veg dosa under 300 in Bengaluru.";
  }

  const maxPrice = pick(lower, /(?:under|below|upto|up to|less than)\s*₹?\s*(\d+)/);
  const minRating = pick(lower, /rated\s*(\d(?:\.\d)?)/);
  const maxSpice = /(not spicy|mild|less spicy|no spice)/.test(lower) ? 2 : undefined;
  const qty = parseQty(lower);
  session.city = city;

  const q = new URLSearchParams({ city, openOnly: "true" });
  if (minRating !== undefined) q.set("minRating", String(minRating));
  const search = await api(token, "GET", `/restaurants?${q}`, null, trace);
  const restaurants = Array.isArray(search.data) ? search.data.slice(0, 10) : [];

  // Best match: the dish whose name contains the most of the requested words
  let best = null;
  for (const r of restaurants) {
    const mq = new URLSearchParams({ diet: profile.diet });
    if (profile.allergens?.length) mq.set("exclude", profile.allergens.join(","));
    if (maxPrice !== undefined) mq.set("maxPrice", String(maxPrice));
    if (maxSpice !== undefined) mq.set("maxSpice", String(maxSpice));

    const m = await api(token, "GET", `/restaurants/${encodeURIComponent(r.id)}/menu?${mq}`, null, trace);
    if (!Array.isArray(m.data)) continue;

    for (const d of m.data) {
      const name = d.name.toLowerCase();
      const score = tokens.filter((t) => name.includes(t)).length;
      if (score > 0 && (!best || score > best.score)) best = { score, dish: d, restaurant: r };
    }
    if (best && best.score === tokens.length) break;
  }

  if (!best) {
    return `I couldn't find "${tokens.join(" ")}" in ${cap(city)} that fits your profile and filters. Try other words or a different price.`;
  }

  const add = await api(token, "POST", "/cart/items", { dishId: best.dish.id, qty }, trace);
  if (add.status === 409) {
    return `${add.data.error} Say "clear cart" to start a new order.`;
  }
  if (add.status !== 201) return add.data.error ?? "I couldn't add that dish.";

  session.restaurantId = best.restaurant.id;
  session.lastDishId = best.dish.id;
  session.pending = null;
  session.awaitingHighValue = false;
  const preview = await previewText(ctx);
  return `Added ${qty} × ${best.dish.name} from ${best.restaurant.name} (₹${best.dish.price} each).\n\n${preview}`;
}

// "Swap X for Y": replaces a cart item with a dish from the same restaurant
async function handleSwap(ctx, lower) {
  const { token, profile, session, trace } = ctx;
  const m = lower.match(/^(?:swap|replace|change)\s+(?:the\s+)?(.+?)\s+(?:for|with|to)\s+(.+)$/);
  if (!m) return null;

  const oldWords = tokensOf(m[1]);
  if (oldWords.length === 0) return null;
  const newWords = tokensOf(m[2]);
  const wantsLessSpicy = /(less spicy|milder|not spicy|mild|less spice)/.test(lower);

  if (!session.restaurantId) return "Add a dish first, then I can swap it.";

  const cart = await api(token, "GET", "/cart", null, trace);
  const item = (cart.data.items ?? []).find((i) => {
    const n = i.name.toLowerCase();
    return oldWords.some((w) => n.includes(w));
  });
  if (!item) return `I couldn't find "${m[1]}" in your cart.`;

  const mq = new URLSearchParams({ diet: profile.diet });
  if (profile.allergens?.length) mq.set("exclude", profile.allergens.join(","));
  const menuRes = await api(
    token,
    "GET",
    `/restaurants/${encodeURIComponent(session.restaurantId)}/menu?${mq}`,
    null,
    trace
  );
  const menu = Array.isArray(menuRes.data) ? menuRes.data : [];
  const original = menu.find((d) => d.id === item.dishId);
  const originalSpice = original?.spice_level ?? 5;

  let best = null;
  for (const d of menu) {
    if (d.id === item.dishId) continue;
    if (wantsLessSpicy && !(d.spice_level < originalSpice)) continue;
    const name = d.name.toLowerCase();
    const score = newWords.filter((w) => name.includes(w)).length;
    if (newWords.length > 0 && score === 0) continue;
    const key = [score, wantsLessSpicy ? -d.spice_level : 0, Number(d.rating) || 0];
    if (!best || better(key, best.key) > 0) best = { key, dish: d };
  }

  if (!best) {
    return `I couldn't find a replacement for "${m[1]}" that matches "${m[2]}" at this restaurant.`;
  }

  // Add the new dish first. Only remove the old one if the add succeeded.
  const add = await api(token, "POST", "/cart/items", { dishId: best.dish.id, qty: item.qty }, trace);
  if (add.status !== 201) return add.data.error ?? "I couldn't add the replacement.";
  await api(token, "DELETE", `/cart/items/${encodeURIComponent(item.dishId)}`, null, trace);

  session.lastDishId = best.dish.id;
  session.pending = null;
  session.awaitingHighValue = false;
  const preview = await previewText(ctx);
  return `Swapped ${item.name} for ${best.dish.name} (spice ${best.dish.spice_level}, ₹${best.dish.price}).\n\n${preview}`;
}

// "yes" places the order, but only if a preview from this session exists
async function handlePlace(ctx) {
  const { token, session, trace } = ctx;

  if (!session.pending) {
    if (!session.awaitingHighValue) {
      return "There's nothing to confirm yet. Tell me what you'd like, or say \"show my order\".";
    }
    const p = await api(token, "POST", "/orders/preview", { confirmHighValue: true }, trace);
    if (p.status !== 200) return p.data.error ?? "Could not prepare the order.";
    session.pending = { confirmationId: p.data.confirmationId };
    session.awaitingHighValue = false;
  }

  const r = await api(token, "POST", "/orders/place", { confirmationId: session.pending.confirmationId }, trace);
  session.pending = null;
  if (r.status !== 201) return r.data.error ?? "Could not place the order.";

  session.lastDishId = null;
  return `Order placed. Order ID: ${r.data.orderId}. Status: ${r.data.status}. Total: ₹${r.data.total}.`;
}

// Changes the quantity of the last dish added, or removes it when n is 0
async function handleQuantity(ctx, n) {
  const { token, session, trace } = ctx;
  if (!session.lastDishId) {
    return "Which item should I change? Tell me what you'd like to order first.";
  }

  await api(token, "DELETE", `/cart/items/${encodeURIComponent(session.lastDishId)}`, null, trace);
  session.pending = null;
  session.awaitingHighValue = false;

  if (n === 0) {
    session.lastDishId = null;
    return `Removed it from your cart.\n\n${await previewText(ctx)}`;
  }
  const add = await api(token, "POST", "/cart/items", { dishId: session.lastDishId, qty: n }, trace);
  if (add.status !== 201) return add.data.error ?? "I couldn't change the quantity.";
  return `Updated to ${n}.\n\n${await previewText(ctx)}`;
}

async function handleClear(ctx) {
  const { token, session, trace } = ctx;
  await api(token, "DELETE", "/cart", null, trace);
  session.lastDishId = null;
  session.pending = null;
  session.awaitingHighValue = false;
  return "Your cart is cleared. What would you like to order?";
}

// Decides what the message means, using simple rules
async function route(ctx, lower) {
  if (/^(hi|hello|hey|help)\b/.test(lower)) {
    return "Hi, I'm Genie. Tell me what to order, for example: a veg dosa under 300 in Bengaluru. Then reply \"yes\" to place it.";
  }
  if (/^(yes|y|yep|yeah|confirm|ok place it|place it|haan|ha)\b/.test(lower)) {
    return handlePlace(ctx);
  }
  if (/(clear|empty|reset) (the )?cart|start over/.test(lower)) {
    return handleClear(ctx);
  }
  if (/(show|review|check|preview)|checkout|what.*(in|is).*(order|cart)/.test(lower)) {
    return previewText(ctx);
  }
  if (/(remove|delete) it/.test(lower)) {
    return handleQuantity(ctx, 0);
  }
  const change = lower.match(/^(make it|change it to|change to|set it to|make that)\s+(\w+)/);
  if (change) {
    const n = NUMBER_WORDS[change[2]] ?? parseInt(change[2], 10);
    if (!Number.isInteger(n) || n < 1 || n > 10) return "How many do you want? Say a number from 1 to 10.";
    return handleQuantity(ctx, n);
  }
  const swapped = await handleSwap(ctx, lower);
  if (swapped !== null) return swapped;

  return handleOrder(ctx, lower);
}

// POST /api/chat  { "message": "mujhe veg dosa chahiye Bengaluru mein 300 ke andar" }
chatRouter.post("/", async (req, res) => {
  const original = String(req.body?.message ?? "").trim().slice(0, 300);
  if (!original) return res.status(400).json({ error: "message is required" });

  const token = req.headers.authorization.slice(7);
  const me = await api(token, "GET", "/auth/me");
  const ctx = { token, profile: me.data, session: getSession(req.userId), trace: [] };

  try {
    const reply = await route(ctx, translateHinglish(original));
    res.json({ reply, trace: ctx.trace });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Genie hit an error. Try again." });
  }
});

// DELETE /api/chat  (clear this user's Genie memory)
chatRouter.delete("/", (req, res) => {
  sessions.delete(req.userId);
  res.json({ cleared: true });
});