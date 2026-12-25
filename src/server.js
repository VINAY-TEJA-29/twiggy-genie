import "dotenv/config";
import express from "express";
import path from "node:path";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { pool, createTables } from "./db.js";
import { authRouter } from "./auth.js";
import { restaurantsRouter } from "./restaurants.js";
import { cartRouter, ordersRouter } from "./cart.js";
import { orderHistoryRouter } from "./orders.js";
import { chatRouter } from "./agent.js";
import { mcpRouter } from "./mcp.js";
import { addressRouter, ensureAddressColumns } from "./eta.js";

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

app.use("/genie", express.static(path.join(process.cwd(), "public")));

app.get("/", (req, res) => {
  res.json({
    service: "twiggy-genie-api",
    description: "AI food-ordering backend for Twiggy. Rules are enforced in code: diet, allergens, budget, closed restaurants, single-use confirmations.",
    endpoints: {
      genie: "GET /genie (web chat page)",
      health: "GET /health",
      mcp: "POST /mcp (Streamable HTTP, Bearer token)",
      evalToken: "POST /api/eval/token",
      address: "PATCH /api/address",
      eta: "GET /api/restaurants/:id/eta",
      restaurants: "GET /api/restaurants",
      menu: "GET /api/restaurants/:id/menu",
      cart: "GET /api/cart",
      orders: "GET /api/orders",
    },
    docs: "https://github.com/VINAY-TEJA-29/twiggy-genie",
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "ok", service: "twiggy-genie-api", time: new Date().toISOString() });
});

// POST /api/eval/token  { "diet": "jain", "allergens": ["gluten"], "budget": 500 }
const DIETS = ["veg", "jain", "eggetarian", "nonveg"];
app.post("/api/eval/token", async (req, res) => {
  const diet = req.body?.diet ?? "veg";
  const allergens = Array.isArray(req.body?.allergens) ? req.body.allergens : [];
  const budget = Number.isInteger(req.body?.budget) ? req.body.budget : 500;

  if (!DIETS.includes(diet)) return res.status(400).json({ error: "invalid diet" });

  const email = `eval-${crypto.randomUUID()}@eval.local`;
  const passwordHash = await bcrypt.hash(crypto.randomUUID(), 10);
  const user = await pool.query(
    `INSERT INTO users (email, password_hash, diet, allergens, budget)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [email, passwordHash, diet, allergens.map((a) => String(a).toLowerCase()), budget]
  );

  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  await pool.query("INSERT INTO sessions (token_hash, user_id) VALUES ($1, $2)", [tokenHash, user.rows[0].id]);

  res.status(201).json({ token });
});

app.use("/api/auth", authRouter);
app.use("/api", addressRouter);
app.use("/api/restaurants", restaurantsRouter);
app.use("/api/cart", cartRouter);
app.use("/api/orders", ordersRouter);
app.use("/api/orders", orderHistoryRouter);
app.use("/api/chat", chatRouter);
app.use("/mcp", mcpRouter);

await createTables();
await ensureAddressColumns();

app.listen(PORT, () => {
  console.log(`Twiggy API running at http://localhost:${PORT}`);
});