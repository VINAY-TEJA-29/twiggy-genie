import "dotenv/config";
import express from "express";
import { createTables } from "./db.js";
import { authRouter } from "./auth.js";

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

app.get("/health", (req, res) => {
  res.json({ status: "ok", service: "twiggy-genie-api", time: new Date().toISOString() });
});

app.use("/api/auth", authRouter);

// Create tables before the server starts accepting requests
await createTables();

app.listen(PORT, () => {
  console.log(`Twiggy API running at http://localhost:${PORT}`);
});