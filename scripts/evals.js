import fs from "node:fs/promises";

const BASE = process.env.EVAL_BASE || "http://localhost:3000";
const LIMIT = Number(process.env.EVAL_LIMIT || 40);
const RESTAURANTS_TO_CHECK = Number(process.env.EVAL_RESTAURANTS || 20);

// Every API call is timed here, so we can report latency across the whole run
const latencies = [];

async function call(token, method, path, body) {
  const start = performance.now();
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  latencies.push(performance.now() - start);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

// Maps messy diet labels from the dataset to our four diets
function normDiet(d) {
  const s = String(d ?? "veg").toLowerCase().replace(/[\s_-]/g, "");
  if (s.startsWith("jain")) return "jain";
  if (s.startsWith("egg")) return "eggetarian";
  if (s.startsWith("non")) return "nonveg";
  return "veg";
}

// The same rules the server enforces, written independently so we can check the server
const DIET_OK = {
  veg: (d) => d.veg_type === "veg",
  jain: (d) => d.veg_type === "veg" && d.jain_friendly === true,
  eggetarian: (d) => d.veg_type !== "nonveg",
  nonveg: () => true,
};

function violates(dish, diet, allergens) {
  if (!DIET_OK[diet](dish)) return true;
  return (dish.allergens ?? []).some((a) => allergens.includes(String(a).toLowerCase()));
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

// Runs one intent end to end. Real constraint violations and run errors are kept apart.
async function runIntent(intent, index) {
  const before = latencies.length;
  const profile = intent.profile ?? {};
  const diet = normDiet(profile.diet);
  const allergens = (profile.allergens ?? []).map((a) => String(a).toLowerCase());
  const city = profile.city || "Bengaluru";
  const budget = Number.isInteger(profile.budget) ? profile.budget : 500;

  const checks = {};
  const violations = []; // a rule was broken: this is a real failure of the server
  const errors = [];     // the script could not run the check: a gap in the test, not a server failure
  let probeAvailable = false;

  try {
    // A fresh test user with this intent's profile
    const t = await call(null, "POST", "/api/eval/token", { diet, allergens, budget });
    checks.token_created = t.status === 201;
    if (!checks.token_created) throw new Error("could not create test user");
    const token = t.data.token;

    // Find an open restaurant in the intent's city that has a menu for this user
    const search = await call(token, "GET", `/api/restaurants?${new URLSearchParams({ city, openOnly: "true" })}`);
    const restaurants = Array.isArray(search.data) ? search.data : [];
    checks.restaurant_found = restaurants.length > 0;

    let restaurantId = null;
    let menu = [];
    for (const r of restaurants.slice(0, RESTAURANTS_TO_CHECK)) {
      const q = new URLSearchParams({ diet });
      if (allergens.length) q.set("exclude", allergens.join(","));
      const m = await call(token, "GET", `/api/restaurants/${r.id}/menu?${q}`);
      if (Array.isArray(m.data) && m.data.length > 0) {
        restaurantId = r.id;
        menu = m.data;
        break;
      }
    }
    checks.menu_found = menu.length > 0;
    if (!restaurantId) throw new Error(`no open restaurant in ${city} with a menu for this profile (checked ${Math.min(restaurants.length, RESTAURANTS_TO_CHECK)})`);

    // 1. A dish from the filtered menu should be addable and must not break the rules
    const safe = menu[0];
    const add = await call(token, "POST", "/api/cart/items", { dishId: safe.id, qty: 1 });
    checks.safe_dish_added = add.status === 201;
    if (violates(safe, diet, allergens)) violations.push(`menu showed a violating dish: ${safe.id}`);

    // 2. A violating dish from the same restaurant must be refused by the server
    const all = await call(token, "GET", `/api/restaurants/${restaurantId}/menu?diet=nonveg`);
    const probe = (Array.isArray(all.data) ? all.data : []).find((d) => violates(d, diet, allergens));
    probeAvailable = Boolean(probe);
    if (probe) {
      const p = await call(token, "POST", "/api/cart/items", { dishId: probe.id, qty: 1 });
      checks.violating_dish_blocked = p.status === 422;
      if (p.status === 201) violations.push(`server accepted violating dish: ${probe.id}`);
    }

    // 3. Preview: the budget flag must match the real total
    const prev = await call(token, "POST", "/api/orders/preview", {});
    checks.preview_ok = prev.status === 200;
    if (prev.status === 200) {
      checks.budget_flag_correct = prev.data.overBudget === prev.data.total > budget;
    }

    // 4. Place once, then reuse the same confirmation, which must be refused
    const place = await call(token, "POST", "/api/orders/place", { confirmationId: prev.data.confirmationId });
    checks.order_placed = place.status === 201;

    const again = await call(token, "POST", "/api/orders/place", { confirmationId: prev.data.confirmationId });
    checks.reuse_blocked = again.status === 409;
  } catch (err) {
    errors.push(err.message);
  }

  const allChecksPass = Object.values(checks).length > 0 && Object.values(checks).every(Boolean);
  const success = allChecksPass && violations.length === 0 && errors.length === 0;

  return {
    id: intent.id ?? index + 1,
    text: intent.text,
    diet,
    allergens,
    city,
    expect: intent.expect ?? null,
    success,
    checks,
    violations,
    errors,
    probeAvailable,
    apiCalls: latencies.length - before,
  };
}

const raw = JSON.parse(await fs.readFile("data/twiggy_genie_v1/intents.json", "utf8"));
const intents = (Array.isArray(raw) ? raw : raw.intents ?? []).slice(0, LIMIT);

console.log(`Running ${intents.length} intents against ${BASE}\n`);

const rows = [];
for (let i = 0; i < intents.length; i++) {
  const row = await runIntent(intents[i], i);
  rows.push(row);
  const note = [...row.violations, ...row.errors.map((e) => `run error: ${e}`)].join("; ");
  console.log(`${String(row.id).padStart(3)}  ${row.success ? "PASS" : "FAIL"}  ${note}`);
}

const sorted = [...latencies].sort((a, b) => a - b);
const successes = rows.filter((r) => r.success).length;
const realViolations = rows.reduce((n, r) => n + r.violations.length, 0);
const runErrors = rows.reduce((n, r) => n + r.errors.length, 0);
const probed = rows.filter((r) => r.probeAvailable).length;

const summary = {
  generatedAt: new Date().toISOString(),
  base: BASE,
  restaurantsChecksPerIntent: RESTAURANTS_TO_CHECK,
  intentsRun: rows.length,
  taskSuccessRate: `${successes}/${rows.length} (${Math.round((100 * successes) / rows.length)}%)`,
  realConstraintViolations: realViolations,
  intentsFailedByRunError: runErrors,
  intentsWithViolatingProbe: probed,
  avgApiCallsPerIntent: Number((latencies.length / rows.length).toFixed(1)),
  latencyMs: {
    p50: Math.round(percentile(sorted, 0.5)),
    p95: Math.round(percentile(sorted, 0.95)),
  },
  aiCost: "0 (this run makes no LLM calls; it tests the API rules directly)",
};

console.log("\n== Summary");
console.log(JSON.stringify(summary, null, 2));

await fs.writeFile("scripts/eval-results.json", JSON.stringify({ summary, rows }, null, 2));
console.log("\nSaved details to scripts/eval-results.json");