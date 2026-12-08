import { PageHeader } from "@/components/page-header";
import { addDays, fromISODate, startOfWeek, toISODate } from "@/lib/dates";
import { BATCH_PADDING_DAYS, indexByMeal } from "@/lib/batches";
import { listPlannedMeals, listRecipeOptions } from "@/lib/queries/planner";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUser } from "@/lib/supabase/user";
import { WeekView } from "./week-view";

export default async function WeekPage({
  searchParams,
}: {
  searchParams: Promise<{ start?: string }>;
}) {
  const { start } = await searchParams;

  const weekStart =
    start && /^\d{4}-\d{2}-\d{2}$/.test(start)
      ? startOfWeek(fromISODate(start))
      : startOfWeek(new Date());

  const from = toISODate(weekStart);
  const to = toISODate(addDays(weekStart, 6));

  const supabase = await createClient();
  const user = await getCurrentUser();

  /*
   * Padded by a batch's reach either side of the week, so portions can be
   * counted per cook rather than per week. A batch started on the Monday and
   * eaten into the next week is one cook of seven, not a cook of five plus a
   * cook of two, and the prep list exists to tell you what to cook.
   *
   * The week's own macros still come from the week's own meals — you eat five
   * of those portions this week — so only the padded copy is batched.
   *
   * The profile read is deliberately tolerant, unlike the profile page: a goal
   * that can't be read means no goal line, which costs nothing. Failing the
   * whole week's plan over an optional target would be the wrong trade.
   */
  const [padded, recipes, { data: profile }] = await Promise.all([
    listPlannedMeals(
      toISODate(addDays(weekStart, -BATCH_PADDING_DAYS)),
      toISODate(addDays(weekStart, 6 + BATCH_PADDING_DAYS)),
    ),
    listRecipeOptions(),
    supabase
      .from("profiles")
      .select("daily_calorie_goal")
      .eq("id", user?.id ?? "")
      .maybeSingle(),
  ]);

  const batches = indexByMeal(padded);
  const meals = padded.filter((m) => m.planned_on >= from && m.planned_on <= to);

  return (
    <>
      <PageHeader
        title="This Week"
        description="Your meal-prep plan and macro breakdown."
        info={
          <>
            The <strong>prep list</strong> at the top has one row per cook,
            however many days it&apos;s spread across — you cook a batch once, so
            you check it off once. Its portion count is the whole cook, including
            any portions that fall into the next week, since that&apos;s what you
            stand at the stove and make. Macros come from each recipe&apos;s computed
            per-serving values times the portions planned. The{" "}
            <strong>daily average</strong> counts only days with three or more
            meals on them — a day with a single lunch planned isn&apos;t a light
            day of eating, it&apos;s a day you haven&apos;t finished planning, and
            averaging it in reports the week as leaner than you intend to eat.
            Three rather than four because dessert isn&apos;t an everyday thing.
            Week totals still count everything. <strong>Fibre</strong> is
            measured against 14g per 1,000 calories of your goal, which is how
            the dietary reference is actually written — someone eating 3,000
            calories needs more than someone eating 1,800. Recipes computed
            before fibre was tracked carry no figure and don&apos;t count
            toward it; recompute them from your profile to fill them in. Recipes without computed macros are
            called out rather than silently counted as zero. Macros are
            estimates and this part of the app is still being refined, so treat
            weekly totals as a guide. Set a{" "}
            <strong>daily calorie goal</strong> in your profile and the week&apos;s
            prepped calories are shown against seven days of it, with whatever
            is left over — the room you have for snacks, drinks and meals out.
          </>
        }
      />
      <WeekView
        weekStart={from}
        meals={meals}
        batches={batches}
        recipes={recipes}
        dailyCalorieGoal={profile?.daily_calorie_goal ?? null}
      />
    </>
  );
}
