# Twiggy Genie

A food-ordering backend for Twiggy. A user can order food through any MCP-capable assistant, through a chat route with a web page, or through the REST API. The server enforces every safety rule in code: diet, allergens, budget, closed restaurants, and one-time order confirmations.

**Live API:** https://twiggy-genie-nx0z.onrender.com
**Genie web page:** https://twiggy-genie-nx0z.onrender.com/genie/
**Health check:** https://twiggy-genie-nx0z.onrender.com/health
**MCP endpoint:** https://twiggy-genie-nx0z.onrender.com/mcp

> The free Render plan sleeps after about 15 minutes with no traffic. The first request after a sleep can take 30 to 60 seconds. Open the health check link before testing.

## Feature status

| Area | Status |
|---|---|
| Sign up, login, profile (diet, allergens, budget) | Done |
| Delivery address and coordinates on the profile | Done |
| Restaurant search with filters (city, cuisine, rating, open status, veg, price band) | Done |
| Menus with diet, allergen, price and spice filters | Done |
| Delivery ETA (prep time plus travel time from coordinates) | Done |
| Cart with diet and allergen guardrails | Done |
| Preview with confirmation ID (5-minute expiry, single use, cart fingerprint) | Done |
| Place order, order history, order details | Done |
| Status simulator (PLACED to DELIVERED) and cancel before acceptance | Done |
| MCP server with 8 tools, tested with an MCP client script | Done |
| Genie chat route (clarifying question, multi-turn edits, yes-to-place gate) | Done (keyword rules, same API checks) |
| Dish swap in Genie ("swap X for Y") | Done |
| Genie web page with chat, tool trace and live cart panel (`/genie`) | Done |
| Evals script (40 intents) with saved results | Done |
| Guardrail test file (`tests/guardrails.test.mjs`, 10 tests) | Done |
| Streaming replies and live order tracking | Not built |
| Preference memory from past orders | Not built |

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

This endpoint creates a fresh user with a chosen profile and returns a Bearer token:

```
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"jain","allergens":["gluten"],"budget":500}'
```

It returns `{"token": "..."}`. Send it on every request:

```
Authorization: Bearer <token>
```

Allowed diets: `veg`, `jain`, `eggetarian`, `nonveg`.

## Genie web page

Open `/genie` in a browser (locally `http://localhost:3000/genie`). Choose a diet, allergens and budget, then click **Start ordering**. Type a request such as "a veg dosa in Bengaluru under 300". Each reply shows the tools it called, and the cart panel updates after every message.

## Genie chat route

`POST /api/chat` takes `{"message": "..."}` and replies in plain language. It understands:

- A dish, a city, a price limit ("under 300") and a rating ("rated 4")
- Quantity changes ("make it two")
- Dish swaps ("swap masala dosa for idli")
- Showing the order ("show my order")
- Clearing the cart ("clear cart")
- Placing the order ("yes"), only when a preview from the same session exists

Genie uses keyword rules, not an AI model. Every rule it applies is also enforced by the REST API it calls, so a wrong guess can't break a diet, an allergen, or the confirmation gate.

## Connecting an MCP client

The MCP server is at `/mcp`, uses Streamable HTTP, and authenticates with a per-user Bearer token. Configure any MCP client with:

- **URL:** `https://twiggy-genie-nx0z.onrender.com/mcp` (or `http://localhost:3000/mcp` locally)
- **Header:** `Authorization: Bearer <token>`

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

Note: the MCP Inspector's browser UI starts with OAuth, and this server doesn't use OAuth, so the browser connection fails with "Dynamic Client Registration rejected." Use the included client script instead (see Testing).

## REST API

| Method | Path | What it does |
|---|---|---|
| POST | `/api/auth/signup` | Create an account |
| POST | `/api/auth/login` | Get a session token |
| GET | `/api/auth/me` | Your profile |
| PATCH | `/api/auth/profile` | Update diet, allergens, budget |
| PATCH | `/api/address` | Save your delivery address and coordinates |
| GET | `/api/restaurants` | Search (city, cuisine, minRating, openOnly, veg, maxPriceBand) |
| GET | `/api/restaurants/:id/menu` | Menu filtered by diet, allergens, price, spice |
| GET | `/api/restaurants/:id/eta` | Delivery ETA: prep time plus travel time |
| POST | `/api/cart/items` | Add a dish (blocked if it breaks your rules) |
| GET / DELETE | `/api/cart` | View or empty the cart |
| POST | `/api/orders/preview` | Create a confirmation ID for the cart |
| POST | `/api/orders/place` | Place the order with a confirmation ID |
| GET | `/api/orders` | Your order history |
| GET | `/api/orders/:id` | One order with its items and current status |
| POST | `/api/orders/:id/cancel` | Cancel, only before the restaurant accepts |
| POST | `/api/chat` | Genie: plain-language ordering |
| POST | `/api/eval/token` | Create a test user with a profile |

## Testing

**Guardrail tests (10 tests, run against the server):**

```
node --test tests/guardrails.test.mjs
```

They cover the allergen trap, the diet trap, confirmation reuse, the empty-cart rule, both budget rules, user isolation, the injection check (restaurant descriptions are never returned), the ETA, and the Genie swap. The swap test is loose: it checks that the request succeeds and the cart still has an item. It does not yet prove the exact swapped dish.

**MCP client test:**

```
$env:TOKEN = "<token from /api/eval/token>"
node scripts/mcp-test.js
```

It lists the 8 tools, checks that gluten dishes are blocked, places an order, and confirms a reused confirmation ID is rejected. To run it against the live server, change the URL in `scripts/mcp-test.js`.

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

- Run 1's 9 failures came from a limit in the test script. It checked only the top 5 restaurants per city, and for Jain and eggetarian profiles none of those had a matching dish. The server was not at fault.
- Run 2 widened the search to 20 restaurants per intent, and every intent found a usable menu. The test is broader in run 2, so the two runs are not a like-for-like comparison.
- In 31 of 40 intents, the script tried to add a dish that breaks the profile's rules, and the server refused it with HTTP 422. In the other 9, the restaurants checked had no such dish, so that check did not run.

**Limitations:**

- The script applies the same diet and allergen rules as the server. This checks consistency, not an independent audit.
- The `expect` fields in `intents.json` (such as `diet_ok` and `confirm_before_order`) are not checked by the script.
- Genie is not part of these evals, since the evals call the REST API directly.
- Evals create test users and orders in the live database.

## Known limits

- **Budget is a soft limit:** the API flags an over-budget cart (`overBudget: true`) and allows the order. The hard stop at ₹2,000 applies at preview.
- **Simulator is simulated:** order stages are computed from the clock. `SIM_SPEED` can speed it up for testing. There's no real kitchen or delivery.
- **ETA is an estimate:** it uses straight-line distance at 20 km/h, not road routing.
- **Genie is rule-based:** it handles the phrasings it was written for. It doesn't understand free-form language the way an AI model would, and it has no streaming.
- **Session memory is in RAM:** Genie's sessions and pending previews are cleared on every restart or deploy.
- **Free hosting sleeps:** the first request after idle time is slow.

## AI usage log

This project was built with AI assistance. I wrote the notes below myself.

- **Claude (chat):** I used it to plan the architecture, generate most of the server code, and explain each step. I pasted terminal output back into the chat when something failed, and used its answers to debug.
- **Groq and Gemini (attempted):** I tried both as the model behind Genie. Rate limits and a wrong model name made them unreliable, so I replaced Genie with keyword rules.
- **What I did myself:** I ran the test commands in PowerShell and read the output. I checked that the gluten and diet traps blocked the right dishes. I read the first eval run, found that the 9 failures came from the script checking only 5 restaurants, and changed the limit to 20 before rerunning. I deployed to Render and added the root route after the public link showed "Cannot GET /". I tested the Genie page locally end to end, then added the swap, ETA, search filters and guardrail tests. I can explain each file in the repo.

## Repo layout

```
src/
  server.js       entry point, root page, eval token route, route mounting
  db.js           tables and connection pool
  auth.js         signup, login, profile, token check
  eta.js          delivery address and ETA
  restaurants.js  search and menu filters
  cart.js         cart, preview, place order
  guardrails.js   diet and allergen rules
  orders.js       order history, simulator, cancel
  mcp.js          MCP server with 8 tools
  agent.js        Genie chat route (keyword rules, swap, quantity)
  seed.js         loads the dataset
public/
  index.html      Genie web page
scripts/
  mcp-test.js            MCP client test
  evals.js               40-intent eval run
  eval-results.json      run 2 results
  eval-results-run1.json run 1 results
tests/
  guardrails.test.mjs    10 guardrail and feature tests
data/twiggy_genie_v1/    dataset and intents
ARCHITECTURE.md
```