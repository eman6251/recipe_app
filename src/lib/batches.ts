/**
 * Batches: the portions of one recipe that come out of a single cook.
 *
 * Meal prep cooks once and eats across days, so almost everything the app
 * wants to say about "how much" is a fact about the cook, not about the day
 * or the week you happen to be looking at. Seven portions started on a Monday
 * are seven portions whether or not the seventh lands past Saturday, and the
 * recipe page should open at seven.
 *
 * This lived inside the shopping list, which was the first screen to need it.
 * The calendar and the week view each counted portions per display window
 * instead — per calendar week, within whatever range the grid had fetched —
 * so a batch that crossed a boundary was quietly reported short, and clicking
 * through to the recipe scaled it to the visible fragment rather than the
 * cook. One definition now, used by all of them.
 */

import { daysBetween } from "@/lib/dates";

/**
 * How long one cook feeds you. Portions of a recipe within this many days of
 * the first one are that same batch; a portion further out is a fresh cook
 * that needs its own ingredients.
 *
 * Measured from the batch's start rather than portion to portion, so dragging
 * a meal past a couple of nights out doesn't split one cook into two — the
 * holes in a week are the whole reason drag-and-drop exists. The cost is that
 * cooking the same recipe twice inside a week reads as one batch; a week is
 * about as long as prepped food keeps, so that's the rarer case.
 */
export const BATCH_SPAN_DAYS = 6;

/**
 * How far either side of a display window a batch can reach, and therefore
 * how much padding a query needs before its portion counts can be trusted.
 *
 * A batch is only ever as long as its span, so a cook can start at most that
 * many days before the window and run at most that many days past its end.
 */
export const BATCH_PADDING_DAYS = BATCH_SPAN_DAYS + 1;

/** The least a planned meal has to carry to be grouped into a cook. */
export type BatchableMeal = {
  id: string;
  recipe_id: string;
  planned_on: string;
  servings: number;
  cooked: boolean;
  scale_to_portions?: boolean;
};

/** One cook: the portions of a recipe eaten across consecutive-ish days. */
export type Batch<T extends BatchableMeal> = {
  recipeId: string;
  /** The day it's assumed to have been cooked — its first planned portion. */
  cookedOn: string;
  /** The last day a portion of it is eaten. */
  lastDay: string;
  /** Every portion in the batch, wherever it falls. */
  portions: number;
  /** Ticked off as cooked on the calendar or week view. */
  cooked: boolean;
  /** Buy for the portions planned rather than for the whole recipe. */
  scaleToPortions: boolean;
  /** The planned rows that make it up, earliest first. */
  meals: T[];
};

/**
 * Group planned portions into batches, one per trip to the stove.
 *
 * Portions of the same recipe on consecutive-ish days are one batch; a longer
 * gap starts another.
 */
export function groupIntoBatches<T extends BatchableMeal>(
  planned: T[],
): Batch<T>[] {
  const byRecipe = new Map<string, T[]>();
  for (const meal of planned) {
    const list = byRecipe.get(meal.recipe_id) ?? [];
    list.push(meal);
    byRecipe.set(meal.recipe_id, list);
  }

  const batches: Batch<T>[] = [];

  for (const meals of byRecipe.values()) {
    const sorted = [...meals].sort((a, b) =>
      a.planned_on.localeCompare(b.planned_on),
    );

    let current: Batch<T> | null = null;

    for (const meal of sorted) {
      if (
        !current ||
        daysBetween(current.cookedOn, meal.planned_on) > BATCH_SPAN_DAYS
      ) {
        current = {
          recipeId: meal.recipe_id,
          cookedOn: meal.planned_on,
          lastDay: meal.planned_on,
          portions: 0,
          cooked: false,
          scaleToPortions: false,
          meals: [],
        };
        batches.push(current);
      }
      current.lastDay = meal.planned_on; // sorted, so the latest so far
      current.portions += meal.servings || 1;
      current.meals.push(meal);
      // Cooking is one event for the whole batch, so any portion marked
      // cooked means the ingredients were already bought.
      current.cooked ||= meal.cooked;
      // The choice belongs to the cook, so any row carrying it sets it for
      // the whole batch — that's how the action writes it back, too.
      current.scaleToPortions ||= meal.scale_to_portions ?? false;
    }
  }

  return batches;
}

/** What a screen needs to know about the cook a planned row belongs to. */
export type BatchRef = {
  /** Identifies the cook, for grouping rows that share one. */
  key: string;
  /** Portions in the whole cook, wherever they fall. */
  portions: number;
  cookedOn: string;
  lastDay: string;
  /** Days the cook is eaten across, counting both ends. */
  days: number;
};

/**
 * The cook each planned row belongs to, looked up by the row's id.
 *
 * What a screen wants when it has a meal in hand and needs to say how much
 * you're making: the answer is the batch's total, not the row's own servings
 * and not the part of it that happens to fall inside the window on screen.
 */
export function indexByMeal(planned: BatchableMeal[]): Record<string, BatchRef> {
  const out: Record<string, BatchRef> = {};
  for (const batch of groupIntoBatches(planned)) {
    const ref: BatchRef = {
      key: `${batch.recipeId}|${batch.cookedOn}`,
      portions: batch.portions,
      cookedOn: batch.cookedOn,
      lastDay: batch.lastDay,
      days: daysBetween(batch.cookedOn, batch.lastDay) + 1,
    };
    for (const meal of batch.meals) out[meal.id] = ref;
  }
  return out;
}

/**
 * The batch a given day belongs to — the cook you're in the middle of eating.
 *
 * Inclusive of both ends: the day you cook and the day you finish it are both
 * days that batch is the answer.
 */
export function batchOn<T extends BatchableMeal>(
  batches: Batch<T>[],
  day: string,
): Batch<T> | null {
  return (
    batches.find((b) => b.cookedOn <= day && day <= b.lastDay) ?? null
  );
}

/**
 * The cook a recipe page should open at, given everything planned for it.
 *
 * The one you're eating now if there is one, otherwise the next one coming
 * up. Past cooks are deliberately ignored: opening last month's recipe at
 * last month's scale would be a worse guess than the recipe's own yield.
 */
export function currentOrNextBatch<T extends BatchableMeal>(
  batches: Batch<T>[],
  today: string,
): Batch<T> | null {
  const live = batchOn(batches, today);
  if (live) return live;

  const upcoming = batches
    .filter((b) => b.cookedOn > today)
    .sort((a, b) => a.cookedOn.localeCompare(b.cookedOn));
  return upcoming[0] ?? null;
}
