"use client";

import { useOptimistic, useState, useTransition } from "react";
import Link from "next/link";
import {
  Check,
  ChefHat,
  ChevronLeft,
  ChevronRight,
  Flame,
  Plus,
  ShoppingCart,
  X,
} from "lucide-react";
import { addDays, dayLabel, fromISODate, isSameDay, toISODate } from "@/lib/dates";
import { MealDialog, SLOT_ORDER, SLOT_STYLES } from "@/components/meal-dialog";
import {
  ZERO_MACROS as ZERO,
  macrosForServings,
  sumMacros as sum,
} from "@/lib/macros";
import {
  deletePlannedMeal,
  setRecipeCookedForWeek,
} from "../calendar/actions";
import type {
  PlannedMealWithRecipe,
  RecipeOption,
} from "@/lib/queries/planner";
import type { Macros } from "@/lib/types";
import { useToast } from "@/components/toast";
import { MacroDonut } from "@/components/macro-donut";
import type { BatchRef } from "@/lib/batches";
import { dailyFiberGoal } from "@/lib/macros";

function mealMacros(meal: PlannedMealWithRecipe): Macros | null {
  return macrosForServings(meal.recipes.macros_per_serving, meal.servings);
}

function MacroStrip({
  m,
  label,
  fiberTarget,
}: {
  m: Macros;
  label?: string;
  /**
   * When given, fibre is shown against it rather than on its own. Grams
   * alone don't answer the question — 18g of fibre is good or poor
   * depending entirely on what you were aiming for.
   */
  fiberTarget?: number;
}) {
  const fiber = m.fiber_g;
  const short = fiberTarget != null && fiber != null && fiber < fiberTarget;

  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400">
      {label ? <span className="font-medium">{label}</span> : null}
      <span className="font-semibold text-zinc-700 dark:text-zinc-200">
        {Math.round(m.kcal)} kcal
      </span>
      <span>{Math.round(m.protein_g)}g protein</span>
      <span>{Math.round(m.carbs_g)}g carbs</span>
      <span>{Math.round(m.fat_g)}g fat</span>
      {fiber != null ? (
        fiberTarget != null ? (
          <span
            className={
              short
                ? "text-amber-600 dark:text-amber-400"
                : "text-emerald-600 dark:text-emerald-400"
            }
          >
            {Math.round(fiber)}/{fiberTarget}g fibre
          </span>
        ) : (
          <span>{Math.round(fiber)}g fibre</span>
        )
      ) : null}
    </span>
  );
}

export function WeekView({
  weekStart,
  meals,
  batches,
  recipes,
  dailyCalorieGoal,
}: {
  weekStart: string; // YYYY-MM-DD of week start
  meals: PlannedMealWithRecipe[];
  /**
   * Meal id → the cook it belongs to. Computed on the server, which reads a
   * batch's reach past both ends of the week: a cook that starts on the
   * Monday and runs into next week is one batch of seven, not this week's
   * five.
   */
  batches: Record<string, BatchRef>;
  recipes: RecipeOption[];
  /** From the profile; null when nobody has set one. */
  dailyCalorieGoal: number | null;
}) {
  const [dialogDate, setDialogDate] = useState<string | null>(null);
  /**
   * Which basis the macro panel reads on. Note the ring looks the same in
   * both: a daily average is the week divided through, so the proportions
   * don't move — what changes is the grams, the calories and what they're
   * measured against.
   */
  const [scope, setScope] = useState<"week" | "day">("week");
  const [, startTransition] = useTransition();
  const toast = useToast();

  /*
   * Ticking a batch off used to wait for the write *and* the page
   * revalidation behind it before the box filled in — a second or two of a
   * checkbox that looks broken. The tick shows at once now and the write
   * follows; useOptimistic holds it only until the server's own answer
   * arrives, so a failed write corrects itself rather than leaving a tick
   * that was never saved.
   */
  const [optimisticMeals, markCooked] = useOptimistic(
    meals,
    (current, { recipeId, cooked }: { recipeId: string; cooked: boolean }) =>
      current.map((m) => (m.recipe_id === recipeId ? { ...m, cooked } : m)),
  );

  const toggleCooked = (recipeId: string, cooked: boolean, title: string) => {
    startTransition(async () => {
      markCooked({ recipeId, cooked });
      const result = await setRecipeCookedForWeek(
        recipeId,
        weekStart,
        toISODate(addDays(fromISODate(weekStart), 6)),
        cooked,
      );
      if (result?.error) {
        toast(
          `Couldn't mark ${title} as ${cooked ? "cooked" : "not cooked"}. It's been put back.`,
        );
      }
    });
  };

  const start = fromISODate(weekStart);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const today = new Date();

  const byDate = new Map<string, PlannedMealWithRecipe[]>();
  for (const meal of optimisticMeals) {
    const list = byDate.get(meal.planned_on) ?? [];
    list.push(meal);
    byDate.set(meal.planned_on, list);
  }
  for (const list of byDate.values()) {
    list.sort((a, b) => SLOT_ORDER[a.meal_slot] - SLOT_ORDER[b.meal_slot]);
  }

  /*
   * What counts as a day worth averaging.
   *
   * Filled meal slots rather than planned rows, and three rather than four,
   * because dessert isn't an everyday thing — breakfast, lunch and dinner is
   * a complete day. Two dishes at the same dinner is still one meal.
   *
   * A day with a single lunch on it isn't a light day of eating, it's a day
   * that hasn't been planned yet, and averaging it in reports the week as
   * leaner than anyone intends to eat.
   */
  const FULL_DAY_SLOTS = 3;

  const isFullDay = (dayMeals: PlannedMealWithRecipe[]) =>
    new Set(dayMeals.map((m) => m.meal_slot)).size >= FULL_DAY_SLOTS;

  // Week totals cover everything planned — you eat the partial days too.
  // Only the average is restricted to the days that represent a full one.
  let weekTotal = ZERO;
  let fullDayTotal = ZERO;
  let fullDays = 0;
  let daysWithMeals = 0;
  let missingMacros = 0;
  for (const day of days) {
    const dayMeals = byDate.get(toISODate(day)) ?? [];
    if (dayMeals.length > 0) daysWithMeals++;
    const counts = isFullDay(dayMeals);
    if (counts) fullDays++;
    for (const meal of dayMeals) {
      const m = mealMacros(meal);
      if (m) {
        weekTotal = sum(weekTotal, m);
        if (counts) fullDayTotal = sum(fullDayTotal, m);
      } else {
        missingMacros++;
      }
    }
  }
  const avg =
    fullDays > 0
      ? {
          kcal: fullDayTotal.kcal / fullDays,
          protein_g: fullDayTotal.protein_g / fullDays,
          carbs_g: fullDayTotal.carbs_g / fullDays,
          fat_g: fullDayTotal.fat_g / fullDays,
        }
      : ZERO;

  /*
   * Prepped calories against the week's target.
   *
   * The goal is stored per day because that's the number people are given,
   * and multiplied by seven here rather than by days-with-meals: the question
   * being answered is "how much of my week have I already cooked", and the
   * days you haven't planned still count against the week's budget.
   *
   * Leftover room is the point, not an afterthought — meals out, snacks and
   * drinks all come out of the same allowance, so the difference is what
   * tells you whether the plan leaves space for them.
   */
  const perWeek = scope === "week";
  const scoped = perWeek ? weekTotal : avg;

  // Each basis is compared against its own target: the week against seven
  // days of the goal, a planned day against one. Mixing them — a daily
  // average against a weekly budget — is the kind of number that reassures
  // nobody correctly.
  const goal =
    dailyCalorieGoal != null ? (perWeek ? dailyCalorieGoal * 7 : dailyCalorieGoal) : null;
  const prepped = Math.round(scoped.kcal);
  const leeway = goal != null ? goal - prepped : null;

  /*
   * Fibre against its target, on the same basis as the calories.
   *
   * A shortfall here reads the opposite way to calories: under the target is
   * the problem, over it is fine, so it's shown as a shortfall rather than
   * leeway and only goes amber when you're short.
   */
  const fiberTarget = dailyFiberGoal(dailyCalorieGoal);
  const scopedFiberTarget = perWeek ? fiberTarget * 7 : fiberTarget;
  const fiber = scoped.fiber_g;

  /*
   * One entry per cook, with the portions and days of that whole cook.
   *
   * Both figures come from the batch rather than from the rows visible this
   * week, because the prep list answers "what do I stand at the stove and
   * make" — and you make the whole batch on the Monday whether or not the
   * last portion is eaten the following Sunday. Counting only this week's
   * rows reported seven portions as five, and sent the recipe link along
   * with the same undercount.
   *
   * A recipe still counts as cooked once every portion on screen is checked
   * off, which is the week view's own convention for the tick.
   */
  const prepMap = new Map<
    string,
    { key: string; recipeId: string; title: string; portions: number; days: number; cooked: boolean }
  >();
  for (const meal of optimisticMeals) {
    // An optimistically added meal has no batch yet — the server computes
    // those — so it falls back to describing just itself until the refresh.
    const batch = batches[meal.id];
    const key = batch?.key ?? meal.recipe_id;
    const existing = prepMap.get(key);
    if (existing) {
      // With a batch in hand the totals are already whole; without one,
      // they're accumulated row by row as before.
      if (!batch) {
        existing.portions += meal.servings;
        existing.days += 1;
      }
      existing.cooked = existing.cooked && meal.cooked;
    } else {
      prepMap.set(key, {
        key,
        recipeId: meal.recipe_id,
        title: meal.recipes.title,
        portions: batch?.portions ?? meal.servings,
        days: batch?.days ?? 1,
        cooked: meal.cooked,
      });
    }
  }
  const prepList = [...prepMap.values()].sort((a, b) =>
    a.title.localeCompare(b.title),
  );

  const prevWeekStart = toISODate(addDays(start, -7));
  const nextWeekStart = toISODate(addDays(start, 7));
  const weekRangeLabel = `${start.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${addDays(start, 6).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;

  return (
    <>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold">{weekRangeLabel}</h2>
        <div className="flex items-center gap-1">
          <Link
            href={`/week?start=${prevWeekStart}`}
            aria-label="Previous week"
            className="rounded-lg p-2 text-zinc-500 hover:bg-black/5 dark:hover:bg-white/5"
          >
            <ChevronLeft className="h-4 w-4" />
          </Link>
          <Link
            href="/week"
            className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-600 hover:bg-black/5 dark:text-zinc-400 dark:hover:bg-white/5"
          >
            This week
          </Link>
          <Link
            href={`/week?start=${nextWeekStart}`}
            aria-label="Next week"
            className="rounded-lg p-2 text-zinc-500 hover:bg-black/5 dark:hover:bg-white/5"
          >
            <ChevronRight className="h-4 w-4" />
          </Link>
          <Link
            href="/shopping"
            className="ml-2 inline-flex items-center gap-1.5 rounded-lg border border-black/10 px-3 py-1.5 text-sm font-medium text-zinc-600 hover:bg-black/5 dark:border-white/10 dark:text-zinc-400 dark:hover:bg-white/5"
          >
            <ShoppingCart className="h-3.5 w-3.5" />
            Shopping list
          </Link>
        </div>
      </div>

      {/* Week macro summary */}
      <section className="mb-6 rounded-xl border border-black/10 bg-surface p-5 dark:border-white/10">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex items-center gap-2">
            <Flame className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            <h3 className="text-sm font-semibold">
              {perWeek ? "Week macros" : "Daily macros"}
            </h3>
            <label className="sr-only" htmlFor="macro-scope">
              Show macros per
            </label>
            <select
              id="macro-scope"
              value={scope}
              onChange={(e) => setScope(e.target.value as "week" | "day")}
              className="rounded-lg border border-black/15 bg-canvas px-2 py-1 text-xs outline-none focus:border-amber-500 dark:border-white/15"
            >
              <option value="week">Per week</option>
              <option value="day">Per day</option>
            </select>
          </div>

          {goal != null && leeway != null ? (
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-lg font-semibold tabular-nums">
                {prepped.toLocaleString()}
                <span className="text-zinc-400 dark:text-zinc-500">
                  /{goal.toLocaleString()}
                </span>
              </span>
              <span
                className={`text-xs font-medium ${
                  leeway >= 0
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-red-600 dark:text-red-400"
                }`}
              >
                {leeway >= 0
                  ? `${leeway.toLocaleString()} left`
                  : `${Math.abs(leeway).toLocaleString()} over`}
              </span>
              {fiber != null ? (
                <span className="w-full text-xs">
                  <span className="text-zinc-500 dark:text-zinc-400">
                    Fibre{" "}
                  </span>
                  <span className="font-medium tabular-nums">
                    {Math.round(fiber)}
                    <span className="text-zinc-400 dark:text-zinc-500">
                      /{scopedFiberTarget}g
                    </span>
                  </span>{" "}
                  <span
                    className={
                      fiber >= scopedFiberTarget
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-amber-600 dark:text-amber-400"
                    }
                  >
                    {fiber >= scopedFiberTarget
                      ? "target met"
                      : `${Math.round(scopedFiberTarget - fiber)}g short`}
                  </span>
                </span>
              ) : null}
              <span className="w-full text-[11px] text-zinc-400 dark:text-zinc-500">
                {perWeek
                  ? `prepped kcal vs ${dailyCalorieGoal!.toLocaleString()}/day × 7`
                  : `prepped kcal per fully planned day vs ${dailyCalorieGoal!.toLocaleString()}/day`}
              </span>
            </div>
          ) : null}
        </div>
        <div className="mt-4 flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
          <MacroDonut
            macros={scoped}
            caption={
              perWeek
                ? "Across the whole week"
                : `Averaged over ${fullDays} fully planned ${
                    fullDays === 1 ? "day" : "days"
                  } (3+ meals)`
            }
          />
          <div className="flex flex-col gap-1.5">
            <MacroStrip
              m={scoped}
              label={perWeek ? "Week total:" : "Daily average:"}
              fiberTarget={scopedFiberTarget}
            />
            <MacroStrip
              m={perWeek ? avg : weekTotal}
              label={perWeek ? "Daily average:" : "Week total:"}
              fiberTarget={perWeek ? fiberTarget : fiberTarget * 7}
            />
          </div>
        </div>
        {!perWeek && fullDays === 0 ? (
          <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
            {daysWithMeals === 0
              ? "Nothing planned this week yet."
              : `No day this week has ${FULL_DAY_SLOTS} or more meals on it, so there's no full day to average. Week totals still count everything planned.`}
          </p>
        ) : null}

        {goal == null ? (
          <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
            <Link
              href="/profile"
              className="text-amber-600 underline-offset-2 hover:underline dark:text-amber-400"
            >
              Set a daily calorie goal
            </Link>{" "}
            and this week&apos;s prep will be shown against it.
          </p>
        ) : null}

        {missingMacros > 0 ? (
          <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
            {missingMacros} planned {missingMacros === 1 ? "meal has" : "meals have"}{" "}
            no macro data — open the recipe and hit “Compute macros” to include{" "}
            {missingMacros === 1 ? "it" : "them"}.
            {goal != null
              ? " Until then the total above is low, so there's less room left than it says."
              : ""}
          </p>
        ) : null}
      </section>

      {/* Prep list: one row per distinct recipe, since a batch is cooked once
          however many days it's eaten across. */}
      {prepList.length > 0 ? (
        <section className="mb-6 rounded-xl border border-black/10 bg-surface p-5 dark:border-white/10">
          <div className="flex items-center gap-2">
            <ChefHat className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            <h3 className="text-sm font-semibold">Prep list</h3>
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              {prepList.filter((p) => p.cooked).length}/{prepList.length} cooked
            </span>
          </div>

          <ul className="mt-3 flex flex-col gap-2">
            {prepList.map((entry) => (
              <li key={entry.key} className="flex items-center gap-3">
                <button
                  onClick={() =>
                    toggleCooked(entry.recipeId, !entry.cooked, entry.title)
                  }
                  aria-label={
                    entry.cooked
                      ? `Mark ${entry.title} not cooked`
                      : `Mark ${entry.title} cooked`
                  }
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors ${
                    entry.cooked
                      ? "border-amber-400 bg-amber-400 text-zinc-950"
                      : "border-black/20 hover:border-amber-500 dark:border-white/20"
                  }`}
                >
                  {entry.cooked ? <Check className="h-3.5 w-3.5" /> : null}
                </button>

                <Link
                  href={`/recipes/${entry.recipeId}?portions=${entry.portions}`}
                  className={`truncate text-sm hover:underline ${
                    entry.cooked
                      ? "text-zinc-400 line-through dark:text-zinc-500"
                      : ""
                  }`}
                >
                  {entry.title}
                </Link>

                <span className="ml-auto whitespace-nowrap text-xs text-zinc-500 dark:text-zinc-400">
                  {entry.portions} {entry.portions === 1 ? "portion" : "portions"}
                  {entry.days > 1 ? ` · ${entry.days} days` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Days */}
      <div className="flex flex-col gap-4">
        {days.map((day) => {
          const iso = toISODate(day);
          const dayMeals = byDate.get(iso) ?? [];
          const isToday = isSameDay(day, today);

          let dayTotal: Macros | null = null;
          for (const meal of dayMeals) {
            const m = mealMacros(meal);
            if (m) dayTotal = dayTotal ? sum(dayTotal, m) : m;
          }

          return (
            <section
              key={iso}
              className={`rounded-xl border bg-surface p-4 dark:border-white/10 ${
                isToday
                  ? "border-amber-500/50"
                  : "border-black/10"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">
                  {dayLabel(day)}
                  {isToday ? (
                    <span className="ml-2 rounded-full bg-amber-400 px-2 py-0.5 text-xs font-semibold text-zinc-950">
                      today
                    </span>
                  ) : null}
                </h3>
                <div className="flex items-center gap-3">
                  {dayTotal ? (
                    <MacroStrip m={dayTotal} fiberTarget={fiberTarget} />
                  ) : null}
                  <button
                    onClick={() => setDialogDate(iso)}
                    className="inline-flex items-center gap-1 rounded-lg border border-black/10 px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-black/5 dark:border-white/10 dark:text-zinc-400 dark:hover:bg-white/5"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add
                  </button>
                </div>
              </div>

              {dayMeals.length > 0 ? (
                <ul className="mt-3 flex flex-col gap-2">
                  {dayMeals.map((meal) => {
                    const m = mealMacros(meal);
                    return (
                      <li
                        key={meal.id}
                        className="flex items-center gap-3 rounded-lg border border-black/5 px-3 py-2 dark:border-white/5"
                      >
                        {/* Read-only here — cooking is checked off once per
                            recipe in the prep list above. */}
                        <span
                          title={meal.cooked ? "Cooked" : "Not cooked yet"}
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            meal.cooked
                              ? "bg-amber-400"
                              : "bg-black/15 dark:bg-white/20"
                          }`}
                        />

                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-medium capitalize ${SLOT_STYLES[meal.meal_slot]}`}
                        >
                          {meal.meal_slot}
                        </span>

                        <Link
                          href={`/recipes/${meal.recipe_id}?portions=${
                            batches[meal.id]?.portions ?? meal.servings
                          }`}
                          className={`truncate text-sm hover:underline ${
                            meal.cooked ? "text-zinc-400 line-through dark:text-zinc-500" : ""
                          }`}
                        >
                          {meal.recipes.title}
                        </Link>
                        {meal.servings !== 1 ? (
                          <span className="text-xs text-zinc-400">
                            ×{meal.servings}
                          </span>
                        ) : null}

                        {/*
                          Per-meal macros, so a day's shape is readable
                          without adding it up: the same 600 kcal is a very
                          different lunch at 45g of protein than at 8g.

                          Abbreviated to P/C/F rather than spelled out — the
                          day header above already names them in full, and at
                          five rows a day the long form is a wall. The grams
                          drop below md and the lot below sm, where the title
                          needs the width more than the breakdown does.
                        */}
                        <span className="ml-auto hidden shrink-0 items-baseline gap-2 whitespace-nowrap text-xs text-zinc-500 sm:flex dark:text-zinc-400">
                          {m ? (
                            <>
                              <span className="hidden md:inline" title="Protein">
                                P {Math.round(m.protein_g)}g
                              </span>
                              <span className="hidden md:inline" title="Carbs">
                                C {Math.round(m.carbs_g)}g
                              </span>
                              <span className="hidden md:inline" title="Fat">
                                F {Math.round(m.fat_g)}g
                              </span>
                              {m.fiber_g != null ? (
                                <span
                                  className="hidden md:inline"
                                  title="Fibre"
                                >
                                  Fib {Math.round(m.fiber_g)}g
                                </span>
                              ) : null}
                              <span className="font-medium text-zinc-700 dark:text-zinc-200">
                                {Math.round(m.kcal)} kcal
                              </span>
                            </>
                          ) : (
                            "no macros"
                          )}
                        </span>

                        <button
                          onClick={() =>
                            startTransition(async () => {
                              const result = await deletePlannedMeal(meal.id);
                              if (result?.error) {
                                toast(`Couldn't remove ${meal.recipes.title}.`);
                              }
                            })
                          }
                          aria-label="Remove"
                          className="shrink-0 rounded p-1 text-zinc-400 hover:bg-black/5 hover:text-red-600 dark:hover:bg-white/10"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-zinc-400 dark:text-zinc-500">
                  Nothing planned.
                </p>
              )}
            </section>
          );
        })}
      </div>

      {dialogDate ? (
        <MealDialog
          date={dialogDate}
          recipes={recipes}
          onClose={() => setDialogDate(null)}
        />
      ) : null}
    </>
  );
}
