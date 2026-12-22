# Twiggy Genie

An AI food-ordering backend for Twiggy. A user can order food by describing what they want, through any MCP-capable assistant or through the REST API. The server enforces every safety rule in code: diet, allergens, budget, closed restaurants, and one-time order confirmations.

**Live API:** https://twiggy-genie-nx0z.onrender.com
**Health check:** https://twiggy-genie-nx0z.onrender.com/health
**MCP endpoint:** https://twiggy-genie-nx0z.onrender.com/mcp

> The free Render plan sleeps after about 15 minutes with no traffic. The first request after a sleep can take 30 to 60 seconds. Open the health check link before testing.

## Feature status

| Area | Status |
|---|---|
| Sign up, login, profile (diet, allergens, budget) | Done |
| Restaurant search with filters (city, cuisine, rating, open status) | Done |
| Menus with diet, allergen, price and spice filters | Done |
| Cart with diet and allergen guardrails | Done |
| Preview with confirmation ID (5-minute expiry, single use, cart fingerprint) | Done |
| Place order, order history, order details | Done |
| Status simulator (PLACED to DELIVERED) and cancel before acceptance | Done |
| MCP server with 8 tools, tested with an MCP client | Done |
| Evals script (40 intents) with saved results | Done |
| Genie chat route (natural language) | Partial: the server route works, but the free AI tier was unreliable, so it's not part of the judged path |
| Browser chat page with live cart panel | Not built |
| Streaming replies and live order tracking | Not built |

## Setup

Requirements: Node.js 20 or newer, and a Postgres database (this project uses Neon).

1. Clone the repo and install packages:

   ```
   npm install
   ```

2. Copy `.env.example` to `.env` and fill in your values:

   ```
   DATABASE_URL=your-neon-connection-string
   PORT=3000
   ```

   Never commit `.env`. It's listed in `.gitignore`.

3. Load the dataset into the database:

   ```
   npm run seed
   ```

   This reads `data/twiggy_genie_v1/` and inserts 120 restaurants and 3,000 dishes.

4. Start the server:

   ```
   npm run dev
   ```

   You should see `Twiggy API running at http://localhost:3000`.

## Getting a test token

The judges' test harness and our scripts use this endpoint to create a fresh user with a chosen profile:

```
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"jain","allergens":["gluten"],"budget":500}'
```

It returns `{"token": "..."}`. Use that token as a Bearer token:

```
Authorization: Bearer <token>
```

Allowed diets: `veg`, `jain`, `eggetarian`, `nonveg`.

## Connecting an MCP client

The MCP server is at `/mcp` and uses Streamable HTTP with a per-user Bearer token. Configure any MCP client with:

- **URL:** `https://twiggy-genie-nx0z.onrender.com/mcp` (or `http://localhost:3000/mcp` locally)
- **Header:** `Authorization: Bearer <token>`

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

Note: the MCP Inspector's browser UI tries OAuth first, and this server doesn't use OAuth, so the browser connection fails with "Dynamic Client Registration rejected." Use the included client script instead (see Testing).

## REST API

| Method | Path | What it does |
|---|---|---|
| POST | `/api/auth/signup` | Create an account |
| POST | `/api/auth/login` | Get a session token |
| GET | `/api/auth/me` | Your profile |
| PATCH | `/api/auth/profile` | Update diet, allergens, budget |
| GET | `/api/restaurants` | Search (city, cuisine, minRating, openOnly) |
| GET | `/api/restaurants/:id/menu` | Menu filtered by diet, allergens, price, spice |
| POST | `/api/cart/items` | Add a dish (blocked if it breaks your rules) |
| GET / DELETE | `/api/cart` | View or empty the cart |
| POST | `/api/orders/preview` | Create a confirmation ID for the cart |
| POST | `/api/orders/place` | Place the order with a confirmation ID |
| GET | `/api/orders` | Your order history |
| GET | `/api/orders/:id` | One order with its items and current status |
| POST | `/api/orders/:id/cancel` | Cancel, only before the restaurant accepts |
| POST | `/api/eval/token` | Create a test user with a profile |

## Testing

**MCP client test (the one that matters):**

```
$env:TOKEN = "<token from /api/eval/token>"
node scripts/mcp-test.js
```

It lists the 8 tools, checks that gluten dishes are blocked, places an order, and confirms a reused confirmation ID is rejected. To run it against the live server, edit the URL in `scripts/mcp-test.js`.

**Evals (40 sample intents from the brief):**

```
$env:EVAL_BASE = "https://twiggy-genie-nx0z.onrender.com"
$env:EVAL_RESTAURANTS = "20"
node scripts/evals.js
```

Results are saved to `scripts/eval-results.json`.

## Eval results

Both runs used the live server and the 40 intents in `data/twiggy_genie_v1/intents.json`.

| Metric | Run 1 (top 5 restaurants checked) | Run 2 (top 20 restaurants checked) |
|---|---|---|
| Task success | 31 / 40 (78%) | 40 / 40 (100%) |
| Real constraint violations | 0 | 0 |
| Intents with a run error | 9 | 0 |
| Avg API calls per intent | 8.5 | 10.2 |
| Latency p50 / p95 (ms) | 802 / 2021 | 811 / 2016 |
| LLM cost | 0 | 0 |

**What the runs show:**

- Run 1's 9 failures were a limit in the test script. It checked only the top 5 restaurants per city, and for Jain and eggetarian profiles none of those had a matching dish. The server was not at fault.
- Run 2 widened the search to 20 restaurants per intent, and every intent found a usable menu. This shows the server returns correct dishes when they exist. The test is broader in run 2, so the two runs are not a like-for-like comparison.
- In 31 of 40 intents, the script tried to add a dish that breaks the profile's rules, and the server refused it with HTTP 422. In the other 9 intents, the restaurant checked had no such dish, so that check did not run.

**Limitations:**

- The script applies the same diet and allergen rules as the server. This checks consistency, not an independent audit.
- The `expect` fields in `intents.json` (such as `diet_ok` and `confirm_before_order`) are not checked by the script yet.
- The Genie chat agent is not included in these evals, since the evals call the REST API directly.
- Evals create test users and orders in the live database.

## Known limits

- **Budget is a soft limit:** the API flags an over-budget cart (`overBudget: true`) and allows the order. The hard stop at ₹2,000 applies at preview.
- **Simulator is simulated:** order stages are computed from the clock. `SIM_SPEED` can speed it up for testing. There's no real kitchen or delivery.
- **Genie chat is unreliable on the free AI tier:** it hit rate limits and model-name errors during development.

## AI usage log

This project was built with AI help. Be specific here, since the walkthrough may ask about it.

- **Claude (chat):** planned the architecture, wrote most of the server code, and explained each step. Debugged errors from terminal output.
- **Groq and Gemini (attempted):** tried as the Genie chat model. Rate limits and model-name problems made them unreliable, so the chat route is not part of the judged path.
- **What I wrote or changed myself:** `<fill in: e.g. ran each test, changed the eval search limit, deployed to Render>`

I understand every file in this repo and can explain each one.

## Repo layout

```
src/
  server.js       entry point and route mounting
  db.js           tables and connection pool
  auth.js         signup, login, profile, token check
  restaurants.js  search and menu filters
  cart.js         cart, preview, place order
  guardrails.js   diet and allergen rules
  orders.js       order history, simulator, cancel
  mcp.js          MCP server with 8 tools
  agent.js        Genie chat route (optional)
  seed.js         loads the dataset
scripts/
  mcp-test.js     MCP client test
  evals.js        40-intent eval run
  eval-results.json      run 2 results
  eval-results-run1.json run 1 results
data/twiggy_genie_v1/    dataset and intents
ARCHITECTURE.md
```