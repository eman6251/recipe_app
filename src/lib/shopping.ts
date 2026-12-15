/**
 * Shopping list generation: aggregate ingredients across a week's planned
 * meals, scaled by servings, then subtract pantry staples — unless the week
 * would run a staple down past its restock point.
 */

import { aisleRank } from "@/lib/aisles";
import { groupIntoBatches } from "@/lib/batches";
import { canonicalKey } from "@/lib/fridge";
import { packagingTare } from "@/lib/pantry";
import { formatQuantity } from "@/lib/quantity";
import type { PantryItem } from "@/lib/types";
import type { PlannedMealWithFullRecipe } from "@/lib/queries/planner";

export type ShoppingIngredientInput = {
  item: string;
  quantity: number | null;
  unit: string | null;
  grams: number | null;
  recipeTitle: string;
};

export type ShoppingLine = {
  key: string;
  item: string;
  /** Total estimated grams, or null if any contributing line lacked one. */
  totalGrams: number | null;
  /** Human-readable quantity, e.g. "3 tbsp + 1 cup" or "2 clove". */
  quantityDisplay: string;
  recipeTitles: string[];
  /** True when this is a pantry staple the week would run low on. */
  restock: boolean;
  /** Grams left after the week, when the staple's stock is tracked. */
  remainingGrams?: number | null;
  /** Why a pantry staple ended up on the buy list. */
  restockNote?: string;
  /** Distinct source names merged into this line, when more than one. */
  mergedFrom?: string[];
};

/**
 * A batch planned for fewer portions than the recipe yields, where the two
 * readings genuinely differ and only the cook knows which is meant.
 */
export type PortionChoice = {
  recipeId: string;
  title: string;
  /** First planned day — identifies which cook this is. */
  cookedOn: string;
  lastDay: string;
  plannedPortions: number;
  recipeServings: number;
  /** False means the list currently holds the full recipe. */
  scaleToPortions: boolean;
};

export type FlattenedPlan = {
  ingredients: ShoppingIngredientInput[];
  /** Why batches were left off, for a one-line account of the omissions. */
  skipped: {
    /** Ticked as cooked. */
    cooked: number;
    /** Due to be cooked on a day that has passed. */
    past: number;
  };
  /** Under-filled batches, for the "whole recipe or just these?" prompt. */
  choices: PortionChoice[];
};

/**
 * Expand every batch you haven't cooked yet into ingredient lines.
 *
 * Not divided by week, deliberately. A shopping list is a trip, and a trip
 * doesn't respect Sunday: prepping on a Saturday with one more dish to cook
 * on the Sunday is one shop, and splitting it across two weekly lists meant
 * going to the shop twice or merging them in your head. What decides whether
 * something is on the list is whether it's been cooked, not which calendar
 * week it landed in.
 *
 * Aggregated per batch rather than per planned day. Scaling each day's portion
 * separately both over-counted (a recipe planned across more days kept adding
 * ingredients) and under-counted (a single portion of a four-serving recipe
 * bought a quarter of the ingredients, when you'd actually cook the whole
 * thing).
 */
export function flattenPlannedMeals(
  planned: PlannedMealWithFullRecipe[],
  /** Today, as YYYY-MM-DD. Cooks before this are behind you. */
  today: string,
): FlattenedPlan {
  const out: ShoppingIngredientInput[] = [];
  const choices: PortionChoice[] = [];
  const skipped = { cooked: 0, past: 0 };

  // Rows with no recipe attached can't contribute ingredients, and would
  // otherwise open a batch that nothing could be read from.
  for (const batch of groupIntoBatches(planned.filter((m) => m.recipes))) {
    if (batch.cooked) {
      skipped.cooked++;
      continue;
    }

    /*
     * A cook day that has already gone is behind you whether or not anyone
     * ticked it, and the tick has only ever been optional. Without this, a
     * history of not ticking things off piles every meal ever planned onto
     * the list, which is worse than useless — it buries the fortnight you
     * actually need to shop for.
     *
     * Judged on the cook day rather than the last day it's eaten: you shop
     * for a cook, and a cook in the past is either done or abandoned.
     */
    if (batch.cookedOn < today) {
      skipped.past++;
      continue;
    }

    const recipe = batch.meals[0].recipes!;
    const baseServings = recipe.servings || 1;
    const planned = batch.portions / baseServings;

    /*
     * Scaling up is unambiguous — eight portions of a four-serving recipe is
     * two batches, so buy twice.
     *
     * Scaling down isn't, and defaults to the whole recipe. Planning one
     * dinner from a recipe that makes four rarely means buying a quarter of
     * the ingredients; you cook the pot and eat the rest. But some recipes
     * genuinely halve — seven of fourteen sandwiches — and only the cook
     * knows which this is, so the reduction is offered rather than assumed.
     */
    const underFilled = planned < 1;
    if (underFilled) {
      choices.push({
        recipeId: batch.recipeId,
        title: recipe.title,
        cookedOn: batch.cookedOn,
        lastDay: batch.lastDay,
        plannedPortions: batch.portions,
        recipeServings: baseServings,
        scaleToPortions: batch.scaleToPortions,
      });
    }

    const scale = underFilled && !batch.scaleToPortions ? 1 : planned;
    const title =
      scale !== 1 ? `${recipe.title} ×${formatQuantity(scale)}` : recipe.title;

    for (const ing of recipe.recipe_ingredients) {
      if (!ing.item?.trim()) continue;
      out.push({
        item: ing.item,
        quantity: ing.quantity != null ? ing.quantity * scale : null,
        unit: ing.unit,
        grams: ing.grams != null ? ing.grams * scale : null,
        recipeTitle: title,
      });
    }
  }

  return { ingredients: out, skipped, choices };
}

/** Merge same-unit quantity fragments; different units are shown side by side. */
function formatFragments(
  fragments: { qty: number | null; unit: string | null }[],
): string {
  const byUnit = new Map<string, { qty: number; display: string }>();
  let hasUnquantified = false;

  for (const f of fragments) {
    if (f.qty == null) {
      hasUnquantified = true;
      continue;
    }
    const key = (f.unit ?? "").trim().toLowerCase();
    const existing = byUnit.get(key);
    if (existing) existing.qty += f.qty;
    else byUnit.set(key, { qty: f.qty, display: f.unit?.trim() ?? "" });
  }

  const parts = [...byUnit.values()].map(({ qty, display }) => {
    const q = formatQuantity(qty);
    return display ? `${q} ${display}` : q;
  });

  if (parts.length === 0) return hasUnquantified ? "as needed" : "";
  return parts.join(" + ") + (hasUnquantified ? " + more to taste" : "");
}

export function buildShoppingList(
  lines: ShoppingIngredientInput[],
  pantry: PantryItem[],
  /** key → canonical key, so synonyms land in one group (see queries/aliases). */
  aliases?: Map<string, string>,
): { toBuy: ShoppingLine[]; covered: ShoppingLine[] } {
  type Group = {
    item: string;
    totalGrams: number;
    gramsKnownForAll: boolean;
    fragments: { qty: number | null; unit: string | null }[];
    recipeTitles: Set<string>;
    sourceNames: Set<string>;
    spellings: string[];
  };

  const groups = new Map<string, Group>();

  for (const line of lines) {
    const rawKey = canonicalKey(line.item);
    if (!rawKey) continue;
    const key = aliases?.get(rawKey) ?? rawKey;

    let g = groups.get(key);
    if (!g) {
      g = {
        // Replaced below with the plainest of the merged spellings.
        item: key === rawKey ? line.item : key,
        totalGrams: 0,
        gramsKnownForAll: true,
        fragments: [],
        recipeTitles: new Set(),
        sourceNames: new Set(),
        spellings: [],
      };
      groups.set(key, g);
    }

    if (line.grams != null) g.totalGrams += line.grams;
    else g.gramsKnownForAll = false;

    g.fragments.push({ qty: line.quantity, unit: line.unit });
    g.recipeTitles.add(line.recipeTitle);
    g.sourceNames.add(line.item.trim().toLowerCase());
    g.spellings.push(line.item.trim());
  }

  const toBuy: ShoppingLine[] = [];
  const covered: ShoppingLine[] = [];

  for (const [key, g] of groups) {
    const totalGrams = g.gramsKnownForAll ? g.totalGrams : null;
    // Fewest words wins, so a merged group is labelled by its plain form
    // rather than by whichever recipe happened to be read first.
    const plainest = [...g.spellings].sort(
      (a, b) => a.split(/\s+/).length - b.split(/\s+/).length || a.length - b.length,
    )[0];
    const line: ShoppingLine = {
      key,
      item: plainest ?? g.item,
      totalGrams,
      quantityDisplay: formatFragments(g.fragments),
      recipeTitles: [...g.recipeTitles],
      restock: false,
      mergedFrom: g.sourceNames.size > 1 ? [...g.sourceNames] : undefined,
    };

    /*
     * A staple counts only if it's the same product this line groups under.
     *
     * This used to ask fridge.ts's `covers`, which is forgiving by design:
     * any staple whose words all appear in the line was taken to cover it.
     * For a pantry that is exactly backwards. "Pepper" — the peppercorns
     * everyone keeps — swallowed "bell peppers", and the same rule hid
     * coconut milk behind milk, almond flour behind flour, peanut butter
     * behind butter and balsamic vinegar behind vinegar. The modifier is
     * the product, not a detail, and the line vanished from the list with
     * nothing to show it ever existed.
     *
     * The two matchers cost different things when wrong. A false positive
     * in "what can I make?" offers a recipe you're an ingredient short of,
     * and you find out while cooking. A false positive here deletes food
     * from your shopping list, and you find out at dinner. So this one is
     * exact, and the standard is the one the list already groups by: if two
     * names would merge into a single line to buy, a staple of one is a
     * staple of the other, and otherwise they're separate things. Plurals
     * and size words still match, since canonicalKey folds those.
     *
     * Run through the same alias map as the line itself, so a synonym you
     * taught the app — "scallions" for "green onions" — still works, while
     * a relationship the app inferred on its own never does.
     */
    const match = pantry.find((p) => {
      const pantryKey = canonicalKey(p.name);
      return (aliases?.get(pantryKey) ?? pantryKey) === key;
    });

    if (!match) {
      toBuy.push(line);
      continue;
    }
    if (match.on_hand_g == null) {
      covered.push(line); // stock untracked — assumed always available
      continue;
    }
    if (totalGrams == null) {
      // Stock is tracked but this week's need can't be estimated, so there's
      // nothing to compare against; trust the pantry rather than guess.
      covered.push(line);
      continue;
    }

    // The weighed figure includes the jar or bag, so discount it before
    // deciding whether the week runs this staple out.
    const tare = packagingTare(match.category_name ?? null);
    const usable = Math.max(0, match.on_hand_g - tare);
    const remainingGrams = usable - totalGrams;

    if (remainingGrams <= 0) {
      toBuy.push({
        ...line,
        restock: true,
        remainingGrams,
        restockNote: `Pantry staple — about ${Math.round(usable)}g usable (${Math.round(match.on_hand_g)}g weighed, less ~${tare}g packaging) and this week needs ${Math.round(totalGrams)}g.`,
      });
    } else {
      covered.push({ ...line, remainingGrams });
    }
  }

  /*
   * Shop order, not dictionary order. Alphabetical sends you from apples to
   * bacon to carrots to cheddar and back again; grouping by aisle walks the
   * store once. Alphabetical inside each aisle, so a long one is still
   * scannable.
   */
  const byAisle = (a: ShoppingLine, b: ShoppingLine) =>
    aisleRank(a.item) - aisleRank(b.item) || a.item.localeCompare(b.item);

  toBuy.sort(byAisle);
  covered.sort(byAisle);

  return { toBuy, covered };
}

/**
 * How long a tick survives on its own, with nothing else to vouch for it.
 *
 * Long enough to walk a supermarket and get home — including the case where
 * you stand in the aisle, remember a meal, and plan it there, which would
 * otherwise clear the basket you're halfway through filling.
 */
const SHOP_GRACE_MS = 4 * 60 * 60 * 1000;

/**
 * Which ticks still belong to the shop you're looking at.
 *
 * A tick is a fact about one trip — "the avocado is in the basket" — but it
 * was stored as a fact about the account, keyed by item name and cleared only
 * by the Reset button. So an avocado ticked a fortnight ago stayed ticked, and
 * any new recipe that happened to call for one arrived pre-bought. The list
 * came up with most of it crossed off and had to be unpicked by hand, which is
 * worse than no ticks at all: an unticked list is merely unhelpful, a wrongly
 * ticked one tells you to skip something you need.
 *
 * A tick survives if either still holds:
 *
 *  - nothing has been planned since it was made. The list hasn't moved, so
 *    the basket hasn't either, and what you bought on Sunday is still bought
 *    on Tuesday.
 *  - it was made in the last few hours. You're on the trip now, and planning
 *    a meal from the car park shouldn't empty your basket.
 *
 * Planning something new is what retires the rest, rather than a clock alone,
 * because that's the moment the list stops being the one you shopped.
 */
export function liveChecks(
  rows: { item_key: string; checked_at: string }[],
  /** When the most recent meal was added to the plan, or null if none is. */
  latestPlannedAt: string | null,
  now: Date,
): string[] {
  const cutoff = staleCheckCutoff(latestPlannedAt, now);
  if (cutoff == null) return rows.map((r) => r.item_key);
  return rows
    .filter((r) => Date.parse(r.checked_at) > cutoff)
    .map((r) => r.item_key);
}

/**
 * The instant at or before which a tick is dead, for sweeping the rows away.
 * null means none of them are — there's nothing planned to have retired them.
 *
 * A tick dies only when both rules above fail it, so the cutoff is the earlier
 * of the two: it has to be older than the newest plan *and* out of grace.
 */
export function staleCheckCutoff(
  latestPlannedAt: string | null,
  now: Date,
): number | null {
  if (latestPlannedAt == null) return null;
  return Math.min(Date.parse(latestPlannedAt), now.getTime() - SHOP_GRACE_MS);
}
