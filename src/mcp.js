import express from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { requireAuth } from "./auth.js";

export const mcpRouter = express.Router();
mcpRouter.use(requireAuth);

const BASE = `http://localhost:${process.env.PORT || 3000}/api`;

// Calls our own REST API with this user's token. All business rules live there.
async function api(token, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function toResult(r) {
  return {
    content: [{ type: "text", text: JSON.stringify(r.data) }],
    isError: r.status >= 400,
  };
}

// Builds one MCP server for one request, bound to the caller's token
function buildServer(token) {
  const server = new McpServer({ name: "twiggy-genie-mcp", version: "1.0.0" });

  server.registerTool(
    "search_restaurants",
    {
      description: "Search open restaurants by city, cuisine and minimum rating",
      inputSchema: {
        city: z.string().optional(),
        cuisine: z.string().optional(),
        minRating: z.number().min(0).max(5).optional(),
      },
    },
    async (args) => {
      const q = new URLSearchParams({ openOnly: "true" });
      if (args.city) q.set("city", args.city);
      if (args.cuisine) q.set("cuisine", args.cuisine);
      if (args.minRating !== undefined) q.set("minRating", String(args.minRating));
      return toResult(await api(token, "GET", `/restaurants?${q}`));
    }
  );

  server.registerTool(
    "get_menu",
    {
      description: "List dishes at a restaurant that fit the user's saved diet and allergens",
      inputSchema: {
        restaurantId: z.string(),
        maxPrice: z.number().optional(),
        maxSpice: z.number().int().min(1).max(5).optional(),
      },
    },
    async (args) => {
      // Diet and allergens come from the user's profile, never from the caller
      const me = await api(token, "GET", "/auth/me");
      const q = new URLSearchParams({ diet: me.data.diet });
      if (me.data.allergens?.length) q.set("exclude", me.data.allergens.join(","));
      if (args.maxPrice !== undefined) q.set("maxPrice", String(args.maxPrice));
      if (args.maxSpice !== undefined) q.set("maxSpice", String(args.maxSpice));
      return toResult(
        await api(token, "GET", `/restaurants/${encodeURIComponent(args.restaurantId)}/menu?${q}`)
      );
    }
  );

  server.registerTool(
    "add_to_cart",
    {
      description: "Add a dish to the cart by dish id. Blocked server-side if it breaks the user's diet or allergens.",
      inputSchema: {
        dishId: z.string(),
        qty: z.number().int().min(1).max(10).default(1),
      },
    },
    async (args) => toResult(await api(token, "POST", "/cart/items", args))
  );

  server.registerTool(
    "view_cart",
    {
      description: "Show the current cart with totals and budget status",
      inputSchema: {},
    },
    async () => toResult(await api(token, "GET", "/cart"))
  );

  server.registerTool(
    "preview_order",
    {
      description: "Create an order preview of the cart. Returns a confirmationId that expires in 5 minutes. Show the total to the user and ask for approval first.",
      inputSchema: {
        confirmHighValue: z.boolean().optional(),
      },
    },
    async (args) => toResult(await api(token, "POST", "/orders/preview", args))
  );

  server.registerTool(
    "place_order",
    {
      description: "Place an order. Requires a valid, unused, unexpired confirmationId from preview_order for the same cart.",
      inputSchema: {
        confirmationId: z.string().uuid(),
      },
    },
    async (args) => toResult(await api(token, "POST", "/orders/place", args))
  );

  server.registerTool(
    "track_order",
    {
      description: "Get the current status and items of one of the user's orders",
      inputSchema: {
        orderId: z.string().uuid(),
      },
    },
    async (args) => toResult(await api(token, "GET", `/orders/${args.orderId}`))
  );

  server.registerTool(
    "cancel_order",
    {
      description: "Cancel one of the user's orders. Only allowed before the restaurant accepts it.",
      inputSchema: {
        orderId: z.string().uuid(),
      },
    },
    async (args) => toResult(await api(token, "POST", `/orders/${args.orderId}/cancel`))
  );

  return server;
}

// POST /mcp: stateless Streamable HTTP. A new server is built for each request.
mcpRouter.post("/", async (req, res) => {
  const token = req.headers.authorization.slice(7);
  const server = buildServer(token);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  res.on("close", () => {
    transport.close();
    server.close();
  });

  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

// Stateless mode does not support GET or DELETE on /mcp
mcpRouter.all("/", (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST for MCP requests" });
  }
});