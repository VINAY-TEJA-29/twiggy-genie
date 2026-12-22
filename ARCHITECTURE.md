# Architecture

## Overview

Twiggy Genie has one rules engine, the REST API, and three ways to reach it:
the MCP server (for MCP clients such as Claude Desktop or the MCP Inspector),
the Genie chat route (optional, see README), and the test scripts.

```
 MCP client (Claude Desktop, Inspector, scripts/mcp-test.js)
        │  Streamable HTTP, Bearer token
        ▼
 /mcp  (src/mcp.js)  ── calls ──┐
                                 ▼
 Genie chat (src/agent.js) ──► REST API (Express, src/*.js) ──► Postgres (Neon)
                                 ▲
 scripts/evals.js ───────────────┘
```

The MCP tools and the chat agent never decide business rules themselves. They call the
REST API, and the API enforces every rule. So the website, the chat, and MCP clients
all follow the same checks.

## Data model

- `users`: email, bcrypt password hash, diet, allergens, budget.
- `sessions`: SHA-256 hash of each login token. The database never stores a usable token.
- `restaurants`: 120 rows from the dataset, with location, rating, open status.
- `dishes`: 3,000 rows, each linked to a restaurant, with veg type, Jain flag, spice level, allergens, price, prep time.
- `cart_items`: one row per user and dish, with quantity 1 to 10.
- `confirmations`: one row per preview, with the cart fingerprint, total, expiry, and `used_at`.
- `orders` and `order_items`: placed orders. Item names and prices are copied at purchase time.

## Key decisions and trade-offs

**Confirmation ID lives in the database, not in the prompt.** `place_order` needs a
confirmation ID that the server created in `preview_order`. The server checks that the
ID belongs to this user, has not been used, has not expired (5 minutes), and matches a
fingerprint of the current cart. The row is locked with `SELECT ... FOR UPDATE`, so two
simultaneous requests cannot both use it. Trade-off: a preview must be recreated after
any cart change, which is intentional.

**Diet and allergens come from the profile, never from the caller.** The MCP tool
`get_menu` reads the saved profile and sends it to the API. A caller, including an AI
model, cannot ask for a different diet or remove an allergen filter. Trade-off: a user
must update their profile through the profile route to change it.

**Price comes from the database.** The client sends only a dish ID and quantity. The
total is computed on the server at preview and placement time.

**Closed restaurants cannot take orders.** Checked at add-to-cart, preview, and placement.

**Cancel is one SQL statement.** The cancel route's `UPDATE` includes the time window in
its `WHERE` clause, so an order cannot be cancelled after its accept time, even with
two requests at once.

**Order status is simulated from the clock.** `currentStatus()` works out the stage from
the time since placement. No background job is needed. Trade-off: the simulator is not
a real kitchen, and `SIM_SPEED` can speed it up for testing.

**Restaurant text is treated as data.** The search and menu routes return names, prices
and flags, not free-text descriptions. So injected text in restaurant descriptions never
reaches an AI model through these tools.

**Genie chat is a demo layer.** It calls the same REST routes, but its free AI provider
limits made it unreliable during testing. The judged path is the REST API and MCP server.

## Known limits

- The budget is a soft limit: the API flags an over-budget cart (`overBudget: true`) and
  allows the order. The brief's hard stop at ₹2,000 is enforced at preview.
- Spice and price filters are exact server-side filters, not ranked suggestions.
- The simulator does not model real kitchen delays or failed deliveries.
- Eval runs create test users and orders in the live database.