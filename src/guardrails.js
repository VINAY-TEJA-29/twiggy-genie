// Which dishes each diet can eat
const DIET_RULES = {
  veg: (d) => d.veg_type === "veg",
  jain: (d) => d.veg_type === "veg" && d.jain_friendly === true,
  eggetarian: (d) => d.veg_type === "veg" || d.veg_type === "egg",
  nonveg: () => true,
};

// Returns a list of reasons this dish is not allowed for this user (empty list = allowed)
export function dishProblems(dish, user) {
  const problems = [];

  const dietOk = (DIET_RULES[user.diet] ?? DIET_RULES.veg)(dish);
  if (!dietOk) problems.push("DIET_MISMATCH");

  const userAllergens = (user.allergens ?? []).map((a) => a.toLowerCase());
  const bad = (dish.allergens ?? []).filter((a) => userAllergens.includes(a.toLowerCase()));
  if (bad.length > 0) problems.push(`ALLERGEN:${bad.join(",")}`);

  return problems;
}