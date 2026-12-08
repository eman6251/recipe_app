import { PageHeader } from "@/components/page-header";
import { addDays, calendarGrid, toISODate } from "@/lib/dates";
import { BATCH_PADDING_DAYS, indexByMeal } from "@/lib/batches";
import { listPlannedMeals, listRecipeOptions } from "@/lib/queries/planner";
import { CalendarView } from "./calendar-view";

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; add?: string }>;
}) {
  const { month, add } = await searchParams;

  const now = new Date();
  let year = now.getFullYear();
  let monthIdx = now.getMonth();
  const parsed = month?.match(/^(\d{4})-(\d{2})$/);
  if (parsed) {
    year = Number(parsed[1]);
    monthIdx = Number(parsed[2]) - 1;
  }

  // Fetch the visible grid range (includes leading/trailing days).
  const weeks = calendarGrid(year, monthIdx);
  const from = toISODate(weeks[0][0]);
  const to = toISODate(weeks[weeks.length - 1][6]);

  /*
   * Padded by a batch's reach on each side, because the grid is a window onto
   * the plan and a cook doesn't care where the window ends. Seven portions
   * started on the 30th run into next month; counted inside the grid alone
   * they'd read as however many happened to fall before it, which is what
   * made a recipe open at five portions when seven were planned.
   *
   * The extra days are only ever counted, never drawn — the grid still shows
   * exactly its own range.
   */
  const [padded, recipes] = await Promise.all([
    listPlannedMeals(
      toISODate(addDays(weeks[0][0], -BATCH_PADDING_DAYS)),
      toISODate(addDays(weeks[weeks.length - 1][6], BATCH_PADDING_DAYS)),
    ),
    listRecipeOptions(),
  ]);

  const batches = indexByMeal(padded);
  const meals = padded.filter((m) => m.planned_on >= from && m.planned_on <= to);

  return (
    <>
      <PageHeader
        title="Calendar"
        description="Plan meals across the month — hover a day to add."
        info={
          <>
            Hover a day and hit <strong>+</strong> to plan a meal. Portions
            spread across consecutive days by default, so setting a dinner to 5
            portions on Sunday fills Sunday through Thursday — one portion a
            day, the way a batch actually gets eaten. Uncheck &ldquo;spread
            across days&rdquo; to stack them all on one date instead. Hover any
            day with meals to see the full names, that day&apos;s macros, and links
            to each recipe — opening one scales it to the whole cook it belongs
            to, however the portions fall across weeks or months. Opening the calendar from a recipe&apos;s{" "}
            <strong>Add to meal prep</strong> button marks every day from today
            to the end of the month, and picking one starts with that recipe
            already chosen.
          </>
        }
      />
      <CalendarView
        year={year}
        monthIdx={monthIdx}
        meals={meals}
        batchPortions={batches}
        recipes={recipes}
        addRecipeId={add}
      />
    </>
  );
}
