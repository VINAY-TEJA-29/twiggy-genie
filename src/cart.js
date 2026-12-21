import express from "express";
import crypto from "node:crypto";
import { pool } from "./db.js";
import { requireAuth } from "./auth.js";
import { dishProblems } from "./guardrails.js";

export const cartRouter = express.Router();
export const ordersRouter = express.Router();

cartRouter.use(requireAuth);
ordersRouter.use(requireAuth);

const HIGH_VALUE_LIMIT = 2000;
const PREVIEW_MINUTES = 5;

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

async function getUser(userId, db = pool) {
  const r = await db.query("SELECT id, diet, allergens, budget FROM users WHERE id = $1", [userId]);
  return r.rows[0];
}

// Loads the cart. Prices come from the dishes table, never from the client.
async function loadCart(userId, db = pool) {
  const r = await db.query(
    `SELECT c.dish_id, c.qty, d.name, d.price, d.veg_type, d.jain_friendly, d.allergens,
            d.restaurant_id, r.is_open
     FROM cart_items c
     JOIN dishes d ON d.id = c.dish_id
     JOIN restaurants r ON r.id = d.restaurant_id
     WHERE c.user_id = $1
     ORDER BY d.name`,
    [userId]
  );
  return r.rows;
}

function cartTotal(items) {
  return items.reduce((sum, i) => sum + i.price * i.qty, 0);
}

// A fingerprint of the cart. If anything changes, the fingerprint changes.
function cartHash(items) {
  const canon = items
    .map((i) => `${i.dish_id}:${i.qty}:${i.price}`)
    .sort()
    .join("|");
  return crypto.createHash("sha256").update(canon).digest("hex");
}

async function cartView(userId) {
  const items = await loadCart(userId);
  const user = await getUser(userId);
  const total = cartTotal(items);
  return {
    items: items.map((i) => ({
      dishId: i.dish_id,
      name: i.name,
      qty: i.qty,
      unitPrice: i.price,
      lineTotal: i.price * i.qty,
    })),
    total,
    budget: user.budget,
    overBudget: total > user.budget,
  };
}

// GET /api/cart
cartRouter.get("/", async (req, res) => {
  res.json(await cartView(req.userId));
});

// POST /api/cart/items  { "dishId": "D0001", "qty": 1 }
cartRouter.post("/items", async (req, res) => {
  const { dishId, qty = 1 } = req.body ?? {};
  const quantity = Number(qty);

  if (!dishId || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
    return res.status(400).json({ error: "dishId and qty (1 to 10) are required" });
  }

  const user = await getUser(req.userId);
  const found = await pool.query(
    `SELECT d.*, r.is_open
     FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
     WHERE d.id = $1`,
    [dishId]
  );
  const dish = found.rows[0];
  if (!dish) return res.status(404).json({ error: "Dish not found" });
  if (!dish.is_open) return res.status(409).json({ error: "This restaurant is closed right now" });

  const problems = dishProblems(dish, user);
  if (problems.length > 0) {
    return res.status(422).json({ error: "This dish is not allowed for your profile", problems });
  }

  const cart = await loadCart(req.userId);
  if (cart.some((i) => i.restaurant_id !== dish.restaurant_id)) {
    return res.status(409).json({ error: "Your cart has items from another restaurant. Clear it first." });
  }

  await pool.query(
    `INSERT INTO cart_items (user_id, dish_id, qty) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, dish_id)
     DO UPDATE SET qty = LEAST(cart_items.qty + EXCLUDED.qty, 10)`,
    [req.userId, dishId, quantity]
  );

  res.status(201).json(await cartView(req.userId));
});

// DELETE /api/cart/items/:dishId
cartRouter.delete("/items/:dishId", async (req, res) => {
  await pool.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [
    req.userId,
    req.params.dishId,
  ]);
  res.json(await cartView(req.userId));
});

// DELETE /api/cart  (empty the whole cart)
cartRouter.delete("/", async (req, res) => {
  await pool.query("DELETE FROM cart_items WHERE user_id = $1", [req.userId]);
  res.json(await cartView(req.userId));
});

// POST /api/orders/preview  { "confirmHighValue": true }   (only needed above ₹2,000)
ordersRouter.post("/preview", async (req, res) => {
  const items = await loadCart(req.userId);
  if (items.length === 0) return res.status(400).json({ error: "Your cart is empty" });
  if (items.some((i) => !i.is_open)) {
    return res.status(409).json({ error: "A restaurant in your cart is closed" });
  }

  const user = await getUser(req.userId);
  const problems = items.flatMap((i) => dishProblems(i, user).map((p) => `${i.name}: ${p}`));
  if (problems.length > 0) {
    return res.status(422).json({ error: "Your cart breaks your profile rules", problems });
  }

  const total = cartTotal(items);
  if (total > HIGH_VALUE_LIMIT && req.body?.confirmHighValue !== true) {
    return res.status(409).json({
      error: "HIGH_VALUE_ACK_REQUIRED",
      message: `Order is above ₹${HIGH_VALUE_LIMIT}. Ask the user to confirm, then send confirmHighValue: true.`,
    });
  }

  const confirmationId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + PREVIEW_MINUTES * 60 * 1000);
  await pool.query(
    `INSERT INTO confirmations (id, user_id, restaurant_id, cart_hash, total, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [confirmationId, req.userId, items[0].restaurant_id, cartHash(items), total, expiresAt]
  );

  res.json({
    confirmationId,
    expiresAt,
    total,
    overBudget: total > user.budget,
    items: items.map((i) => ({ name: i.name, qty: i.qty, lineTotal: i.price * i.qty })),
  });
});

// POST /api/orders/place  { "confirmationId": "..." }
ordersRouter.post("/place", async (req, res) => {
  const { confirmationId } = req.body ?? {};
  if (!confirmationId) return res.status(400).json({ error: "confirmationId is required" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Lock the confirmation row so it can be used only once
    const c = (
      await client.query("SELECT * FROM confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE", [
        confirmationId,
        req.userId,
      ])
    ).rows[0];

    if (!c) throw httpError(404, "Confirmation not found");
    if (c.used_at) throw httpError(409, "This confirmation was already used");
    if (c.expires_at < new Date()) throw httpError(410, "Confirmation expired. Preview the order again");

    const items = await loadCart(req.userId, client);
    if (items.length === 0) throw httpError(400, "Your cart is empty");
    if (cartHash(items) !== c.cart_hash) {
      throw httpError(409, "Your cart changed after the preview. Preview again");
    }

    const rest = await client.query("SELECT is_open FROM restaurants WHERE id = $1", [c.restaurant_id]);
    if (!rest.rows[0]?.is_open) throw httpError(409, "This restaurant is closed");

    const orderId = crypto.randomUUID();
    await client.query(
      "INSERT INTO orders (id, user_id, restaurant_id, total, status) VALUES ($1, $2, $3, $4, 'PLACED')",
      [orderId, req.userId, c.restaurant_id, c.total]
    );
    for (const i of items) {
      await client.query(
        "INSERT INTO order_items (order_id, dish_id, name, price, qty) VALUES ($1, $2, $3, $4, $5)",
        [orderId, i.dish_id, i.name, i.price, i.qty]
      );
    }
    await client.query("UPDATE confirmations SET used_at = NOW() WHERE id = $1", [confirmationId]);
    await client.query("DELETE FROM cart_items WHERE user_id = $1", [req.userId]);

    await client.query("COMMIT");
    res.status(201).json({ orderId, status: "PLACED", total: c.total });
  } catch (err) {
    await client.query("ROLLBACK");
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: "Could not place the order" });
  } finally {
    client.release();
  }
});