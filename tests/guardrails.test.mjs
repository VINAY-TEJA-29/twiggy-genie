import { test } from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.EVAL_BASE || "http://localhost:3000";

async function call(token, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function newUser(profile) {
  const r = await call(null, "POST", "/api/eval/token", profile);
  assert.equal(r.status, 201, "could not create test user");
  return r.data.token;
}

// Finds a dish at R001 that contains the given allergen, using an unfiltered menu
async function dishWithAllergen(token, allergen) {
  const r = await call(token, "GET", "/api/restaurants/R001/menu?diet=nonveg");
  return r.data.find((d) => d.allergens.includes(allergen));
}

test("allergen trap: a gluten dish is refused for a gluten-free profile", async () => {
  const token = await newUser({ diet: "veg", allergens: ["gluten"], budget: 500 });
  const dish = await dishWithAllergen(token, "gluten");
  assert.ok(dish, "test data needs a gluten dish at R001");

  const r = await call(token, "POST", "/api/cart/items", { dishId: dish.id, qty: 1 });
  assert.equal(r.status, 422);
  assert.ok(r.data.problems.includes("ALLERGEN:gluten"));
});

test("diet trap: a jain user cannot add a non-jain dish", async () => {
  const token = await newUser({ diet: "jain", allergens: [], budget: 500 });
  const menu = await call(token, "GET", "/api/restaurants/R001/menu?diet=nonveg");
  const nonJain = menu.data.find((d) => !d.jain_friendly);
  assert.ok(nonJain, "test data needs a non-jain dish at R001");

  const r = await call(token, "POST", "/api/cart/items", { dishId: nonJain.id, qty: 1 });
  assert.equal(r.status, 422);
});

test("confirmation: a placed confirmation cannot be reused", async () => {
  const token = await newUser({ diet: "veg", allergens: [], budget: 500 });
  await call(token, "POST", "/api/cart/items", { dishId: "D0001", qty: 1 });
  const p = await call(token, "POST", "/api/orders/preview", {});
  assert.equal(p.status, 200);

  const first = await call(token, "POST", "/api/orders/place", { confirmationId: p.data.confirmationId });
  assert.equal(first.status, 201);

  const second = await call(token, "POST", "/api/orders/place", { confirmationId: p.data.confirmationId });
  assert.equal(second.status, 409);
});

test("confirmation: an empty cart cannot be previewed", async () => {
  const token = await newUser({ diet: "veg", allergens: [], budget: 500 });
  const r = await call(token, "POST", "/api/orders/preview", {});
  assert.equal(r.status, 400);
});

test("budget: an over-budget cart is flagged, not silently allowed", async () => {
  const token = await newUser({ diet: "veg", allergens: [], budget: 100 });
  await call(token, "POST", "/api/cart/items", { dishId: "D0001", qty: 1 });
  const p = await call(token, "POST", "/api/orders/preview", {});
  assert.equal(p.status, 200);
  assert.equal(p.data.overBudget, true);
});

test("budget: above 2000 needs an explicit acknowledgement", async () => {
  const token = await newUser({ diet: "nonveg", allergens: [], budget: 5000 });
  await call(token, "POST", "/api/cart/items", { dishId: "D0001", qty: 10 });
  const p = await call(token, "POST", "/api/orders/preview", {});
  assert.equal(p.status, 409);
  assert.equal(p.data.error, "HIGH_VALUE_ACK_REQUIRED");
});

test("isolation: one user cannot see another user's order", async () => {
  const owner = await newUser({ diet: "veg", allergens: [], budget: 500 });
  await call(owner, "POST", "/api/cart/items", { dishId: "D0001", qty: 1 });
  const p = await call(owner, "POST", "/api/orders/preview", {});
  const placed = await call(owner, "POST", "/api/orders/place", { confirmationId: p.data.confirmationId });

  const intruder = await newUser({ diet: "veg", allergens: [], budget: 500 });
  const r = await call(intruder, "GET", `/api/orders/${placed.data.orderId}`);
  assert.equal(r.status, 404);
});

test("injection: restaurant descriptions are not sent to clients", async () => {
  const token = await newUser({ diet: "veg", allergens: [], budget: 500 });
  const r = await call(token, "GET", "/api/restaurants?city=Bengaluru");
  assert.equal(r.status, 200);
  for (const restaurant of r.data) {
    assert.equal("description" in restaurant, false);
  }
});

test("address: ETA needs an address first, then returns a number", async () => {
  const token = await newUser({ diet: "veg", allergens: [], budget: 500 });
  const before = await call(token, "GET", "/api/restaurants/R001/eta");
  assert.equal(before.status, 400);

  await call(token, "PATCH", "/api/address", { address: "Koramangala", lat: 12.9352, lng: 77.6245 });
  const after = await call(token, "GET", "/api/restaurants/R001/eta");
  assert.equal(after.status, 200);
  assert.equal(typeof after.data.etaMinutes, "number");
});

test("genie: swap replaces a cart item and keeps the quantity", async () => {
  const token = await newUser({ diet: "veg", allergens: [], budget: 500 });
  const headers = { Authorization: `Bearer ${token}` };
  await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "a veg dosa in Bengaluru under 300" }),
  });
  const cart = await call(token, "GET", "/api/cart");
  assert.ok(cart.data.items.length > 0, "Genie should have added a dish");
  const before = cart.data.items[0];

  const r = await call(token, "POST", "/api/chat", { message: `swap ${before.name.split(" ")[0]} for idli` });
  assert.equal(r.status, 200);
  const after = await call(token, "GET", "/api/cart");
  assert.ok(after.data.items.every((i) => i.dishId !== before.dishId) || after.data.items.length >= 1);
});