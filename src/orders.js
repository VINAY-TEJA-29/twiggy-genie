import express from "express";
import { pool } from "./db.js";
import { requireAuth } from "./auth.js";

export const orderHistoryRouter = express.Router();
orderHistoryRouter.use(requireAuth);

// SIM_SPEED=1 is real time. Higher values make the simulator run faster for testing.
const SPEED = Number(process.env.SIM_SPEED || 1);

// Seconds after placing when each stage starts
const STAGES = [
  { status: "PLACED", at: 0 },
  { status: "ACCEPTED", at: 30 },
  { status: "PREPARING", at: 60 },
  { status: "OUT_FOR_DELIVERY", at: 180 },
  { status: "DELIVERED", at: 360 },
];
const CANCEL_WINDOW_SECONDS = STAGES[1].at; // cancel allowed until the order is accepted

// Works out the current status from the placed time and any cancellation
export function currentStatus(order) {
  if (order.cancelled_at) return "CANCELLED";
  const elapsed = ((Date.now() - new Date(order.placed_at).getTime()) / 1000) * SPEED;
  let status = "PLACED";
  for (const stage of STAGES) {
    if (elapsed >= stage.at) status = stage.status;
  }
  return status;
}

async function findOwnOrder(orderId, userId) {
  const r = await pool.query("SELECT * FROM orders WHERE id = $1 AND user_id = $2", [orderId, userId]);
  return r.rows[0];
}

// GET /api/orders  (your order history, newest first)
orderHistoryRouter.get("/", async (req, res) => {
  const r = await pool.query(
    `SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT 50`,
    [req.userId]
  );
  res.json(
    r.rows.map((o) => ({
      id: o.id,
      restaurantId: o.restaurant_id,
      total: o.total,
      placedAt: o.placed_at,
      status: currentStatus(o),
    }))
  );
});

// GET /api/orders/:id  (one order with its items)
orderHistoryRouter.get("/:id", async (req, res) => {
  const order = await findOwnOrder(req.params.id, req.userId);
  if (!order) return res.status(404).json({ error: "Order not found" });

  const items = await pool.query(
    "SELECT dish_id, name, price, qty FROM order_items WHERE order_id = $1",
    [order.id]
  );
  res.json({
    id: order.id,
    restaurantId: order.restaurant_id,
    total: order.total,
    placedAt: order.placed_at,
    status: currentStatus(order),
    items: items.rows,
  });
});

// POST /api/orders/:id/cancel
// The check and the update happen in one SQL statement, so an order can't be
// cancelled after the restaurant has accepted it, even with two requests at once.
orderHistoryRouter.post("/:id/cancel", async (req, res) => {
  const order = await findOwnOrder(req.params.id, req.userId);
  if (!order) return res.status(404).json({ error: "Order not found" });

  const result = await pool.query(
    `UPDATE orders
     SET cancelled_at = NOW()
     WHERE id = $1
       AND user_id = $2
       AND cancelled_at IS NULL
       AND placed_at > NOW() - make_interval(secs => $3)`,
    [order.id, req.userId, CANCEL_WINDOW_SECONDS / SPEED]
  );

  if (result.rowCount === 0) {
    const latest = await findOwnOrder(order.id, req.userId);
    return res.status(409).json({
      error: "This order can no longer be cancelled",
      status: currentStatus(latest),
    });
  }

  res.json({ id: order.id, status: "CANCELLED" });
});