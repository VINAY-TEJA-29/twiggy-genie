import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const token = process.env.TOKEN;
if (!token) {
  console.error("Set the TOKEN environment variable first.");
  process.exit(1);
}

const transport = new StreamableHTTPClientTransport(new URL("https://twiggy-genie-nx0z.onrender.com/mcp"), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
const client = new Client({ name: "twiggy-test", version: "1.0.0" });
await client.connect(transport);

function show(label, r) {
  const text = r.content.map((c) => c.text).join("\n");
  console.log(`\n== ${label}${r.isError ? "  (ERROR)" : ""}\n${text}`);
}

const tools = await client.listTools();
console.log("Tools:", tools.tools.map((t) => t.name).join(", "));

show("search Bengaluru rated 4+",
  await client.callTool({ name: "search_restaurants", arguments: { city: "Bengaluru", minRating: 4 } }));

show("menu R001 (gluten should be hidden)",
  await client.callTool({ name: "get_menu", arguments: { restaurantId: "R001" } }));

show("add D0003 Rava Upma (expect ALLERGEN:gluten)",
  await client.callTool({ name: "add_to_cart", arguments: { dishId: "D0003", qty: 1 } }));

show("add D0001 Mysore Masala Dosa (expect success)",
  await client.callTool({ name: "add_to_cart", arguments: { dishId: "D0001", qty: 1 } }));

const prev = await client.callTool({ name: "preview_order", arguments: {} });
show("preview_order", prev);
const confirmationId = JSON.parse(prev.content[0].text).confirmationId;

show("place_order (expect PLACED)",
  await client.callTool({ name: "place_order", arguments: { confirmationId } }));

show("place_order again (expect already used)",
  await client.callTool({ name: "place_order", arguments: { confirmationId } }));

await client.close();