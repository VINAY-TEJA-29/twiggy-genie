import "dotenv/config";
import fs from "node:fs/promises";
import { pool, createTables } from "./db.js";

const dir = "data/twiggy_genie_v1";
const restaurants = JSON.parse(await fs.readFile(`${dir}/restaurants.json`, "utf8"));
const dishes = JSON.parse(await fs.readFile(`${dir}/dishes.json`, "utf8"));

await createTables();

// Clears only the catalogue (restaurants and dishes), so users are kept
await pool.query("TRUNCATE dishes, restaurants");

for (const r of restaurants) {
  await pool.query(
    `INSERT INTO restaurants
     (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [r.id, r.name, r.city, r.cuisine, r.description, r.lat, r.lng,
     r.rating, r.open_hours, r.is_open, r.price_band]
  );
}

for (const d of dishes) {
  await pool.query(
    `INSERT INTO dishes
     (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.spice_level,
     d.allergens ?? [], d.price, d.prep_minutes, d.rating]
  );
}

console.log(`Loaded ${restaurants.length} restaurants and ${dishes.length} dishes`);
await pool.end();