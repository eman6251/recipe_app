import { createClient } from "@/lib/supabase/server";
import { getCurrentUser } from "@/lib/supabase/user";
import type { Macros, MealSlot } from "@/lib/types";

export type PlannedMealWithRecipe = {
  id: string;
  recipe_id: string;
  planned_on: string;
  meal_slot: MealSlot;
  servings: number;
  cooked: boolean;
  recipes: {
    title: string;
    macros_per_serving: Macros | null;
  };
};

/** Planned meals in [from, to], inclusive, with recipe title + macros. */
export async function listPlannedMeals(
  from: string,
  to: string,
): Promise<PlannedMealWithRecipe[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("planned_meals")
    .select(
      "id, recipe_id, planned_on, meal_slot, servings, cooked, recipes (title, macros_per_serving)",
    )
    .gte("planned_on", from)
    .lte("planned_on", to)
    .order("planned_on");

  if (error) throw new Error(`Failed to load meal plan: ${error.message}`);
  return (data ?? []) as unknown as PlannedMealWithRecipe[];
}

export type PlannedMealWithFullRecipe = {
  id: string;
  recipe_id: string;
  planned_on: string;
  servings: number;
  cooked: boolean;
  scale_to_portions: boolean;
  recipes: {
    title: string;
    servings: number;
    recipe_ingredients: {
      item: string;
      quantity: number | null;
      unit: string | null;
      grams: number | null;
    }[];
  } | null;
};

/**
 * Planned meals in [from, to] with every ingredient of the recipe attached
 * (heavier than listPlannedMeals — only the shopping list needs this).
 *
 * The shopping list asks for a window wider than the week it's building, so
 * it can see whether a run of portions started before the week (already
 * cooked, already shopped for) or spills past the end of it.
 */
export async function listPlannedMealsWithIngredients(
  from: string,
  to: string,
): Promise<PlannedMealWithFullRecipe[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("planned_meals")
    .select(
      "id, recipe_id, planned_on, servings, cooked, scale_to_portions, recipes (title, servings, recipe_ingredients (item, quantity, unit, grams))",
    )
    .gte("planned_on", from)
    .lte("planned_on", to)
    .order("planned_on");

  if (error) throw new Error(`Failed to load meal plan: ${error.message}`);
  return (data ?? []) as unknown as PlannedMealWithFullRecipe[];
}

export type RecipeOption = {
  id: string;
  title: string;
  /** Drives the meal-type and tag filters in the recipe picker. */
  tags: string[];
  /** What one batch makes — sets how far the portions list needs to run. */
  servings: number;
};

export async function listRecipeOptions(): Promise<RecipeOption[]> {
  const supabase = await createClient();
  const user = await getCurrentUser();
  if (!user) return [];

  // Own recipes only — RLS also exposes other users' shared recipes, which
  // don't belong in the meal-planner picker.
  const { data, error } = await supabase
    .from("recipes")
    .select("id, title, tags, servings")
    .eq("user_id", user.id)
    .order("title");

  if (error) throw new Error(`Failed to load recipes: ${error.message}`);
  return data ?? [];
}

export type PlannedMealLite = {
  id: string;
  recipe_id: string;
  planned_on: string;
  servings: number;
  cooked: boolean;
};

/**
 * Every portion of one recipe planned in [from, to] — enough to work out
 * which cook you're in the middle of, and nothing else.
 *
 * Lets a recipe page scale itself to the batch you're actually making without
 * being told the number by whatever link you followed. RLS keeps this to your
 * own plan, so opening someone else's shared recipe shows your plan of it.
 */
export async function listPlannedMealsForRecipe(
  recipeId: string,
  from: string,
  to: string,
): Promise<PlannedMealLite[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("planned_meals")
    .select("id, recipe_id, planned_on, servings, cooked")
    .eq("recipe_id", recipeId)
    .gte("planned_on", from)
    .lte("planned_on", to)
    .order("planned_on");

  // Tolerant: the recipe itself is the point of the page, and failing to read
  // the plan only costs the scale defaulting to the recipe's own yield.
  if (error) return [];
  return data ?? [];
}
