"use client";

import { useMemo, useState } from "react";
import { formatQuantity } from "@/lib/quantity";
import { gramsToVolume, hasConvertibleLines } from "@/lib/volume";
import type { RecipeWithIngredients } from "@/lib/types";

const MULTIPLIERS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3];

const UNIT_MODES = [
  { id: "original", label: "Original" },
  { id: "grams", label: "Grams" },
  { id: "ounces", label: "Ounces" },
  { id: "volume", label: "Cups" },
] as const;

type UnitMode = (typeof UNIT_MODES)[number]["id"];

const GRAMS_PER_OUNCE = 28.3495;

/**
 * A cook day in the words you'd use about it. Parsed as local time rather
 * than through Date(iso), which reads a bare date as UTC and can name
 * yesterday for anyone west of Greenwich.
 */
function cookDayLabel(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
}

/**
 * Amount for one ingredient line at the current scale and unit mode.
 *
 * The weight modes lean on the per-ingredient gram estimates the importer and
 * macro pass already produce. Cups need more than that — a cup of flour and a
 * cup of honey differ by nearly three times — so they go through a density
 * table, and any ingredient missing from it keeps its original measurement
 * rather than being guessed at.
 */
function formatAmount(
  ing: RecipeWithIngredients["recipe_ingredients"][number],
  multiplier: number,
  mode: UnitMode,
): string {
  if (mode === "volume" && ing.grams != null) {
    const measure = gramsToVolume(ing.item, ing.grams * multiplier);
    if (measure) {
      return measure.unit === "pinch"
        ? "a pinch"
        : `${formatQuantity(measure.amount)} ${measure.unit}`;
    }
  }

  if (mode !== "original" && mode !== "volume" && ing.grams != null) {
    const grams = ing.grams * multiplier;
    if (mode === "grams") return `${Math.round(grams)} g`;
    const oz = grams / GRAMS_PER_OUNCE;
    return `${oz < 10 ? oz.toFixed(1) : Math.round(oz)} oz`;
  }

  if (ing.quantity == null) return "";
  return `${formatQuantity(ing.quantity * multiplier)}${ing.unit ? ` ${ing.unit}` : ""}`;
}

export function RecipeView({
  recipe,
  plannedPortions,
  plannedCookOn,
  plannedUpcoming,
}: {
  recipe: RecipeWithIngredients;
  /** Portions in the cook this page is scaled to, however it was arrived at. */
  plannedPortions?: number;
  /** The day that cook starts, when the page worked it out from your plan. */
  plannedCookOn?: string;
  /** True when that cook hasn't started yet, so the wording can look ahead. */
  plannedUpcoming?: boolean;
}) {
  // Cooking for a planned week means cooking a scaled batch, so open at that
  // scale rather than the recipe's own yield.
  const plannedMultiplier =
    plannedPortions && plannedPortions > 0
      ? plannedPortions / (recipe.servings || 1)
      : null;

  const [multiplier, setMultiplier] = useState(plannedMultiplier ?? 1);
  /*
   * What's in the servings box while you're typing in it.
   *
   * Held apart from the multiplier so a half-typed number is still a number
   * you can finish: without it, clearing the field to type "12" reads as 0
   * and the whole recipe collapses to nothing between the two keystrokes.
   */
  const [servingsDraft, setServingsDraft] = useState<string | null>(null);
  const [unitMode, setUnitMode] = useState<UnitMode>("original");
  const [checkedSteps, setCheckedSteps] = useState<Set<number>>(new Set());

  const anyGrams = recipe.recipe_ingredients.some((i) => i.grams != null);
  // No point offering cups for a recipe of nothing but meat and vegetables.
  const anyVolume = hasConvertibleLines(recipe.recipe_ingredients);

  const multiplierOptions =
    plannedMultiplier && !MULTIPLIERS.includes(plannedMultiplier)
      ? [...MULTIPLIERS, plannedMultiplier].sort((a, b) => a - b)
      : MULTIPLIERS;

  const scaled = multiplier !== 1;

  const baseServings = recipe.servings || 1;
  const scaledServings = baseServings * multiplier;

  /*
   * Scaling is stated in servings, not in multiples.
   *
   * Meal prep is planned as "seven portions", and a recipe that makes four
   * puts that at 1.75× — a number nobody reaches for, and one the old
   * quarter-step buttons could only stumble onto. The multiple is still the
   * thing being applied underneath; it just stopped being the thing you have
   * to do arithmetic in.
   */
  const setServings = (n: number) => setMultiplier(Math.max(0.05, n / baseServings));
  const stepServings = (by: number) =>
    setServings(Math.max(1, Math.round(scaledServings + by)));

  // Preserve ingredient-group ordering while bucketing rows.
  const groups = useMemo(() => {
    const out: { name: string | null; items: typeof recipe.recipe_ingredients }[] =
      [];
    for (const ing of recipe.recipe_ingredients) {
      const last = out[out.length - 1];
      if (last && last.name === (ing.group_name ?? null)) {
        last.items.push(ing);
      } else {
        out.push({ name: ing.group_name ?? null, items: [ing] });
      }
    }
    return out;
  }, [recipe.recipe_ingredients]);

  const toggleStep = (index: number) => {
    setCheckedSteps((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      {/* Ingredients column */}
      <section className="rounded-xl border border-black/10 bg-surface p-6 dark:border-white/10">
        <h2 className="text-lg font-semibold">Ingredients</h2>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-xs text-zinc-500 dark:text-zinc-400">Makes</span>

          {/*
            The servings box, which is both the readout and the control — the
            number you read is the number you can change. 16px on purpose:
            anything smaller and iOS zooms the page when you tap into it.
          */}
          <div className="flex items-center rounded-lg border border-black/10 dark:border-white/10">
            <button
              onClick={() => stepServings(-1)}
              disabled={scaledServings <= 1}
              aria-label="One fewer serving"
              className="px-2.5 py-1 text-zinc-600 transition-colors hover:bg-black/5 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-white/5"
            >
              −
            </button>
            <input
              type="text"
              inputMode="decimal"
              aria-label="Servings to make"
              value={servingsDraft ?? formatQuantity(scaledServings)}
              onChange={(e) => {
                setServingsDraft(e.target.value);
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n > 0) setServings(n);
              }}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={() => setServingsDraft(null)}
              className="w-12 border-x border-black/10 bg-transparent py-1 text-center text-base font-medium tabular-nums outline-none focus:bg-amber-400/10 dark:border-white/10"
            />
            <button
              onClick={() => stepServings(1)}
              aria-label="One more serving"
              className="px-2.5 py-1 text-zinc-600 transition-colors hover:bg-black/5 dark:text-zinc-400 dark:hover:bg-white/5"
            >
              +
            </button>
          </div>
          <span className="text-xs text-zinc-500 dark:text-zinc-400">
            {scaledServings === 1 ? "serving" : "servings"}
          </span>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-xs text-zinc-500 dark:text-zinc-400">Scale</span>

          <div className="flex flex-wrap items-center rounded-lg border border-black/10 p-0.5 dark:border-white/10">
            {multiplierOptions.map((m) => (
              <button
                key={m}
                onClick={() => setMultiplier(m)}
                className={`rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                  multiplier === m
                    ? "bg-amber-400 text-zinc-950"
                    : "text-zinc-600 hover:bg-black/5 dark:text-zinc-400 dark:hover:bg-white/5"
                }`}
              >
                {formatQuantity(m)}×
              </button>
            ))}
          </div>

          {/*
            The multiple, as a readout rather than a control. The servings box
            above reaches any value the old quarter-step buttons could and
            plenty they couldn't; what's left worth showing is how far the
            recipe has been pushed, which is what tells you a tray won't fit.
          */}
          {scaled ? (
            <span className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
              = {formatQuantity(multiplier)}× the recipe
            </span>
          ) : null}
        </div>

        {anyGrams ? (
          <div className="mt-3 flex items-center gap-2">
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              Measure in
            </span>
            <div className="flex items-center rounded-lg border border-black/10 p-0.5 dark:border-white/10">
              {UNIT_MODES.filter(
                (m) => m.id !== "volume" || anyVolume,
              ).map((m) => (
                <button
                  key={m.id}
                  onClick={() => setUnitMode(m.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    unitMode === m.id
                      ? "bg-amber-400 text-zinc-950"
                      : "text-zinc-600 hover:bg-black/5 dark:text-zinc-400 dark:hover:bg-white/5"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {unitMode === "volume" ? (
          <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
            Approximate — flour spooned and flour scooped differ by a fifth,
            and cups can&apos;t tell them apart. Anything not convertible keeps
            its original measurement; switch to Grams for baking you care about.
          </p>
        ) : null}

        {scaled ? (
          <p className="mt-3 rounded-lg bg-amber-400/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
            {plannedMultiplier === multiplier && plannedPortions ? (
              <>
                Scaled for the <strong>{formatQuantity(plannedPortions)}</strong>{" "}
                {plannedPortions === 1 ? "portion" : "portions"} you have
                planned
                {plannedCookOn
                  ? plannedUpcoming
                    ? ` for the cook starting ${cookDayLabel(plannedCookOn)}`
                    : ` for the cook you're on, started ${cookDayLabel(plannedCookOn)}`
                  : ""}{" "}
                — the recipe itself makes {formatQuantity(recipe.servings)}.
              </>
            ) : (
              <>
                Amounts are scaled to {formatQuantity(multiplier)}× the recipe.
              </>
            )}{" "}
            <button
              onClick={() => setMultiplier(1)}
              className="underline underline-offset-2"
            >
              Show recipe amounts
            </button>
          </p>
        ) : null}

        <div className="mt-4 flex flex-col gap-5">
          {groups.map((group, gi) => (
            <div key={gi}>
              {group.name ? (
                <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  {group.name}
                </h3>
              ) : null}
              <ul className="flex flex-col gap-2.5">
                {group.items.map((ing) => (
                  <li key={ing.id} className="flex gap-2 text-[15px] leading-snug">
                    <span>
                      {formatAmount(ing, multiplier, unitMode) ? (
                        <strong
                          className={`font-semibold ${
                            scaled ? "text-amber-600 dark:text-amber-400" : ""
                          }`}
                        >
                          {formatAmount(ing, multiplier, unitMode)}
                        </strong>
                      ) : null}{" "}
                      {ing.item}
                      {ing.note ? (
                        <span className="text-zinc-500 dark:text-zinc-400">
                          , {ing.note}
                        </span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      {/* Instructions column */}
      <section className="rounded-xl border border-black/10 bg-surface p-6 dark:border-white/10">
        <h2 className="text-lg font-semibold">Preparation</h2>
        <ol className="mt-4 flex flex-col gap-5">
          {recipe.instructions.map((step, i) => {
            const done = checkedSteps.has(i);
            return (
              <li key={i}>
                <button
                  onClick={() => toggleStep(i)}
                  className="group flex w-full gap-3 text-left"
                >
                  <span
                    className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold transition-colors ${
                      done
                        ? "bg-amber-400 text-zinc-950"
                        : "bg-black/5 text-zinc-600 group-hover:bg-black/10 dark:bg-white/10 dark:text-zinc-300"
                    }`}
                  >
                    {i + 1}
                  </span>
                  <span
                    className={`text-[15px] leading-relaxed transition-colors ${
                      done
                        ? "text-zinc-400 line-through dark:text-zinc-600"
                        : ""
                    }`}
                  >
                    {step}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>

        {recipe.notes ? (
          <div className="mt-8 rounded-xl bg-amber-50 p-4 dark:bg-amber-950/40">
            <h3 className="text-sm font-semibold text-amber-800 dark:text-amber-400">
              Notes
            </h3>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-amber-900/80 dark:text-amber-200/80">
              {recipe.notes}
            </p>
          </div>
        ) : null}
      </section>
    </div>
  );
}
