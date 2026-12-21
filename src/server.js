import express from "express";
import "dotenv/config";

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// A simple check that the server is alive
app.get("/health", (req, res) => {
  res.json({ status: "ok", service: "twiggy-genie-api", time: new Date().toISOString() });
});

app.listen(PORT, () => {
  console.log(`Twiggy API running at http://localhost:${PORT}`);
});