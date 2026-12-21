import "dotenv/config";
import express from "express";
import { createTables } from "./db.js";
import { authRouter } from "./auth.js";
import { restaurantsRouter } from "./restaurants.js";

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

app.get("/health", (req, res) => {
  res.json({ status: "ok", service: "twiggy-genie-api", time: new Date().toISOString() });
});

app.use("/api/auth", authRouter);
app.use("/api/restaurants", restaurantsRouter);

await createTables();

app.listen(PORT, () => {
  console.log(`Twiggy API running at http://localhost:${PORT}`);
});