import express from "express";
import { pool } from "./db.js";
import { requireAuth } from "./auth.js";

export const addressRouter = express.Router();

const AVG_SPEED_KMH = 20; // average city speed for delivery

// Adds address columns to users. Safe to run every time.
export async function ensureAddressColumns() {
  await pool.query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS address TEXT,
      ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION
  `);
}

// Straight-line distance between two points, in kilometres
function distanceKm(lat1, lng1, lat2, lng2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// PATCH /api/address  { "address": "...", "lat": 12.97, "lng": 77.59 }
addressRouter.patch("/address", requireAuth, async (req, res) => {
  const { address, lat, lng } = req.body ?? {};
  if (typeof address !== "string" || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return res.status(400).json({ error: "address (text), lat and lng (numbers) are required" });
  }
  const r = await pool.query(
    `UPDATE users SET address = $1, lat = $2, lng = $3 WHERE id = $4
     RETURNING address, lat, lng`,
    [address.slice(0, 200), lat, lng, req.userId]
  );
  res.json(r.rows[0]);
});

// GET /api/restaurants/:id/eta?dishId=D0001
// ETA = dish prep time + travel time from the restaurant to the user's address
addressRouter.get("/restaurants/:id/eta", requireAuth, async (req, res) => {
  const user = await pool.query("SELECT lat, lng FROM users WHERE id = $1", [req.userId]);
  const { lat, lng } = user.rows[0] ?? {};
  if (lat == null || lng == null) {
    return res.status(400).json({ error: "Set your address first with PATCH /api/address" });
  }

  const r = await pool.query("SELECT lat, lng FROM restaurants WHERE id = $1", [req.params.id]);
  const restaurant = r.rows[0];
  if (!restaurant) return res.status(404).json({ error: "Restaurant not found" });

  let prepMinutes;
  if (req.query.dishId) {
    const d = await pool.query(
      "SELECT prep_minutes FROM dishes WHERE id = $1 AND restaurant_id = $2",
      [req.query.dishId, req.params.id]
    );
    if (!d.rows[0]) return res.status(404).json({ error: "Dish not found at this restaurant" });
    prepMinutes = d.rows[0].prep_minutes;
  } else {
    const d = await pool.query(
      "SELECT MIN(prep_minutes) AS prep FROM dishes WHERE restaurant_id = $1",
      [req.params.id]
    );
    prepMinutes = d.rows[0].prep ?? 30;
  }

  const km = distanceKm(lat, lng, restaurant.lat, restaurant.lng);
  const travelMinutes = Math.round((km / AVG_SPEED_KMH) * 60);
  res.json({
    restaurantId: req.params.id,
    distanceKm: Number(km.toFixed(2)),
    prepMinutes,
    travelMinutes,
    etaMinutes: prepMinutes + travelMinutes,
  });
});