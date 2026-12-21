import express from "express";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { pool } from "./db.js";

export const authRouter = express.Router();

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

// POST /api/auth/signup
authRouter.post("/signup", async (req, res) => {
  const { email, password, name } = req.body ?? {};

  if (!email || !password || password.length < 8) {
    return res.status(400).json({ error: "Email and a password of at least 8 characters are required" });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      "INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING id, email, name",
      [email.toLowerCase(), passwordHash, name ?? null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "This email is already registered" });
    }
    console.error(err);
    res.status(500).json({ error: "Something went wrong" });
  }
});

// POST /api/auth/login
authRouter.post("/login", async (req, res) => {
  const { email, password } = req.body ?? {};

  try {
    const result = await pool.query(
      "SELECT id, password_hash FROM users WHERE email = $1",
      [String(email ?? "").toLowerCase()]
    );
    const user = result.rows[0];

    if (!user || !(await bcrypt.compare(String(password ?? ""), user.password_hash))) {
      return res.status(401).json({ error: "Wrong email or password" });
    }

    // Create a random token, store only its hash, and return the token once
    const token = crypto.randomBytes(32).toString("hex");
    await pool.query(
      "INSERT INTO sessions (token_hash, user_id) VALUES ($1, $2)",
      [hashToken(token), user.id]
    );

    res.json({ token });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Something went wrong" });
  }
});

// Middleware: checks the "Authorization: Bearer <token>" header
export async function requireAuth(req, res, next) {
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ error: "Missing token" });
  }

  const result = await pool.query(
    "SELECT user_id FROM sessions WHERE token_hash = $1",
    [hashToken(token)]
  );

  if (!result.rows[0]) {
    return res.status(401).json({ error: "Invalid token" });
  }

  req.userId = result.rows[0].user_id;
  next();
}

// GET /api/auth/me (needs a token)
authRouter.get("/me", requireAuth, async (req, res) => {
  const result = await pool.query(
    "SELECT id, email, name, diet, allergens, budget FROM users WHERE id = $1",
    [req.userId]
  );
  res.json(result.rows[0]);
});
// PATCH /api/auth/profile  { "diet": "jain", "allergens": ["gluten"], "budget": 500 }
authRouter.patch("/profile", requireAuth, async (req, res) => {
  const { diet, allergens, budget } = req.body ?? {};
  const allowedDiets = ["veg", "jain", "eggetarian", "nonveg"];

  if (diet !== undefined && !allowedDiets.includes(diet)) {
    return res.status(400).json({ error: "diet must be veg, jain, eggetarian or nonveg" });
  }

  const cleanAllergens = Array.isArray(allergens)
    ? allergens.map((a) => String(a).toLowerCase())
    : null;

  const result = await pool.query(
    `UPDATE users
     SET diet = COALESCE($1, diet),
         allergens = COALESCE($2, allergens),
         budget = COALESCE($3, budget)
     WHERE id = $4
     RETURNING id, email, name, diet, allergens, budget`,
    [diet ?? null, cleanAllergens, budget ?? null, req.userId]
  );
  res.json(result.rows[0]);
});