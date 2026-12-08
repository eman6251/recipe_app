import Link from "next/link";
import { notFound } from "next/navigation";
import { Clock, ExternalLink, Flame, Pencil } from "lucide-react";
import { currentUserId, getRecipe } from "@/lib/queries/recipes";
import { listPlannedMealsForRecipe } from "@/lib/queries/planner";
import {
  BATCH_PADDING_DAYS,
  currentOrNextBatch,
  groupIntoBatches,
} from "@/lib/batches";
import { addDays, toISODate } from "@/lib/dates";
import { createClient } from "@/lib/supabase/server";
import { InfoTip } from "@/components/info-tip";
import { RecipeSocial } from "./recipe-social";
import { RecipeView } from "./recipe-view";
import { DeleteRecipeButton } from "./delete-button";
import { CalendarPlus } from "lucide-react";
import { MacroButton } from "./macro-button";
import { RecipeImage } from "./recipe-image";

export default async function RecipeDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ portions?: string }>;
}) {
  const [{ id }, { portions }] = await Promise.all([params, searchParams]);
  const recipe = await getRecipe(id);
  if (!recipe) notFound();

  /*
   * Scale to the cook you're in the middle of, without being told.
   *
   * The page used to learn its portions only from a ?portions= link, so
   * opening a recipe any other way — a search, a bookmark, the recipe box —
   * showed the recipe's own yield while the fridge held a batch of seven.
   * Standing in the kitchen on the Monday you're cooking, the number you
   * want is the one you planned, and the page can work that out for itself.
   *
   * The link's number still wins when there is one: it names a specific meal
   * you clicked, which is a more direct statement of intent than the date.
   */
  const today = toISODate(new Date());
  const plannedBatch = currentOrNextBatch(
    groupIntoBatches(
      await listPlannedMealsForRecipe(
        id,
        toISODate(addDays(new Date(), -BATCH_PADDING_DAYS)),
        toISODate(addDays(new Date(), 60)),
      ),
    ),
    today,
  );

  const linked = portions ? Number(portions) : undefined;
  const plannedPortions =
    linked && Number.isFinite(linked) && linked > 0
      ? linked
      : (plannedBatch?.portions ?? undefined);

  const macros = recipe.macros_per_serving;

  const supabase = await createClient();
  const [userId, { data: ratings }, { data: favorite }] = await Promise.all([
    currentUserId(),
    supabase.from("recipe_ratings").select("rating, user_id").eq("recipe_id", id),
    supabase
      .from("recipe_favorites")
      .select("recipe_id")
      .eq("recipe_id", id)
      .maybeSingle(),
  ]);

  const isOwner = recipe.user_id === userId;
  const ratingCount = ratings?.length ?? 0;
  const avgRating = ratingCount
    ? ratings!.reduce((s, r) => s + r.rating, 0) / ratingCount
    : null;
  const myRating = ratings?.find((r) => r.user_id === userId)?.rating ?? null;

  return (
    <article>
      <RecipeImage
        recipeId={recipe.id}
        imageUrl={recipe.image_url}
        title={recipe.title}
      />

      <header className="mb-6 rounded-xl border border-black/10 bg-surface p-6 dark:border-white/10">
        <div className="flex items-start justify-between gap-4">
          <h1 className="text-3xl font-semibold tracking-tight md:text-4xl">
            {recipe.title}
          </h1>
          <div className="flex shrink-0 items-center gap-2">
            <Link
              href={`/recipes/${recipe.id}/edit`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-black/10 px-3 py-1.5 text-sm font-medium transition-colors hover:bg-black/5 dark:border-white/10 dark:hover:bg-white/5"
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit
            </Link>
            <DeleteRecipeButton id={recipe.id} title={recipe.title} />
          </div>
        </div>

        {recipe.description ? (
          <p className="mt-3 max-w-2xl text-zinc-600 dark:text-zinc-400">
            {recipe.description}
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-zinc-500 dark:text-zinc-400">
          {recipe.prep_minutes || recipe.cook_minutes ? (
            <span className="inline-flex items-center gap-1.5">
              <Clock className="h-4 w-4" />
              {recipe.prep_minutes ? `${recipe.prep_minutes} min prep` : null}
              {recipe.prep_minutes && recipe.cook_minutes ? " · " : null}
              {recipe.cook_minutes ? `${recipe.cook_minutes} min cook` : null}
            </span>
          ) : null}
          {macros ? (
            <span className="inline-flex items-center gap-1.5">
              <Flame className="h-4 w-4" />
              {Math.round(macros.kcal)} kcal · {Math.round(macros.protein_g)}g
              protein · {Math.round(macros.carbs_g)}g carbs ·{" "}
              {Math.round(macros.fat_g)}g fat
              {/* Only when there's a figure: a recipe computed before fibre
                  was tracked has none, and printing 0g would be a claim. */}
              {macros.fiber_g != null
                ? ` · ${Math.round(macros.fiber_g)}g fibre`
                : null}
              <span className="text-zinc-400 dark:text-zinc-500">
                / serving (estimated)
              </span>
              <InfoTip>
                Macros are an <strong>estimate, not a measurement</strong>, and
                this part of the app is still being worked on. Each ingredient
                is matched to a USDA food and scaled by an estimated weight, so
                a rough gram estimate or an imperfect match can move the
                numbers. Treat them as a guide rather than a precise count.
              </InfoTip>
            </span>
          ) : null}
          {recipe.source_url ? (
            <a
              href={recipe.source_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-amber-600 hover:underline dark:text-amber-400"
            >
              <ExternalLink className="h-4 w-4" />
              {recipe.source_note || "Source"}
            </a>
          ) : recipe.source_note ? (
            <span>{recipe.source_note}</span>
          ) : null}
        </div>

        {recipe.tags.length > 0 ? (
          <div className="mt-4 flex flex-wrap gap-1.5">
            {recipe.tags.map((tag) => (
              <span
                key={tag}
                className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs text-amber-700 dark:bg-amber-950 dark:text-amber-400"
              >
                {tag}
              </span>
            ))}
          </div>
        ) : null}

        <RecipeSocial
          recipeId={recipe.id}
          isOwner={isOwner}
          isPublic={recipe.is_public}
          myRating={myRating}
          avgRating={avgRating}
          ratingCount={ratingCount}
          isFavorite={!!favorite}
        />

        {/*
          Only your own recipes: the planner picker lists what you've written
          or saved, so sending someone here from a recipe they can read but
          haven't kept would open the calendar on a recipe it can't offer.
        */}
        {isOwner ? (
          <Link
            href={`/calendar?add=${recipe.id}`}
            className="mt-4 inline-flex items-center gap-2 rounded-lg bg-amber-400 px-4 py-2 text-sm font-medium text-zinc-950 transition-colors hover:bg-amber-300"
          >
            <CalendarPlus className="h-4 w-4" />
            Add to meal prep
          </Link>
        ) : null}

        {isOwner ? <MacroButton recipeId={recipe.id} hasMacros={!!macros} /> : null}
      </header>

      <RecipeView
        recipe={recipe}
        plannedPortions={plannedPortions}
        plannedCookOn={linked ? undefined : plannedBatch?.cookedOn}
        plannedUpcoming={!linked && (plannedBatch?.cookedOn ?? "") > today}
      />
    </article>
  );
}
