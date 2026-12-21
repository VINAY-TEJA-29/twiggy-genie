import express from "express";
import { pool } from "./db.js";

export const restaurantsRouter = express.Router();

// Which veg types each diet can eat
const DIET_TYPES = {
  veg: ["veg"],
  jain: ["veg"],
  eggetarian: ["veg", "egg"],
  nonveg: ["veg", "egg", "nonveg"],
};

// GET /api/restaurants?city=Bengaluru&cuisine=South%20Indian&minRating=4&openOnly=true
restaurantsRouter.get("/", async (req, res) => {
  const { city, cuisine, minRating, openOnly } = req.query;
  const conditions = [];
  const values = [];

  if (city) {
    values.push(city);
    conditions.push(`city ILIKE $${values.length}`);
  }
  if (cuisine) {
    values.push(cuisine);
    conditions.push(`cuisine ILIKE $${values.length}`);
  }
  if (minRating !== undefined) {
    const n = Number(minRating);
    if (Number.isNaN(n)) return res.status(400).json({ error: "minRating must be a number" });
    values.push(n);
    conditions.push(`rating >= $${values.length}`);
  }
  if (openOnly === "true") {
    conditions.push("is_open = true");
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `SELECT id, name, city, cuisine, rating, is_open, price_band, open_hours
     FROM restaurants ${where}
     ORDER BY rating DESC
     LIMIT 50`,
    values
  );
  res.json(result.rows);
});

// GET /api/restaurants/R001/menu?diet=jain&maxPrice=300&maxSpice=3&exclude=peanut,dairy
restaurantsRouter.get("/:id/menu", async (req, res) => {
  const { diet = "nonveg", maxPrice, maxSpice, exclude } = req.query;

  if (!DIET_TYPES[diet]) {
    return res.status(400).json({ error: "diet must be veg, jain, eggetarian or nonveg" });
  }

  const values = [req.params.id, DIET_TYPES[diet]];
  const conditions = ["restaurant_id = $1", "veg_type = ANY($2)"];

  if (diet === "jain") {
    conditions.push("jain_friendly = true");
  }
  if (maxPrice !== undefined) {
    values.push(Number(maxPrice));
    conditions.push(`price <= $${values.length}`);
  }
  if (maxSpice !== undefined) {
    values.push(Number(maxSpice));
    conditions.push(`spice_level <= $${values.length}`);
  }
  if (exclude) {
    // Remove any dish that contains one of these allergens
    values.push(exclude.split(",").map(s => s.trim().toLowerCase()));
    conditions.push(`NOT (allergens && $${values.length}::text[])`);
  }

  const result = await pool.query(
    `SELECT id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
     FROM dishes
     WHERE ${conditions.join(" AND ")}
     ORDER BY rating DESC`,
    values
  );
  res.json(result.rows);
});
