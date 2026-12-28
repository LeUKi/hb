import type { JudgePeoplePage, JudgeRosterPerson } from "@hb/contracts";
import { readResponse } from "../../lib/activities";

/**
 * hb.people() (docs/judge-wake-design.md §6): everyone judged in a 红包, by
 * when they first were. Who is in stays in, in the same place, so what was
 * read is kept and only those after it are asked for: a page may ask each
 * time somebody submits.
 */
type Kept = {
  items: JudgeRosterPerson[];
  /** Where the last page ended; null before the first. */
  cursor: number | null;
  /** The read under way, or the last one. */
  reading: Promise<void>;
  /** The one after it, for everybody who asked since it began. */
  next: Promise<void> | null;
};

const kept = new Map<string, Kept>();

/** On from where the last ended, a page at a time, to the end. */
async function readOn(activityId: string, people: Kept) {
  for (;;) {
    const after = people.cursor === null ? "" : `?after=${people.cursor}`;
    const page = await readResponse<JudgePeoplePage>(
      await fetch(
        `/api/activities/${encodeURIComponent(activityId)}/people${after}`,
        { cache: "no-store" },
      ),
    );
    people.items.push(...page.items);
    people.cursor = page.cursor;
    if (!page.more) return;
  }
}

/**
 * All of them as of now: a read already under way may have missed the one
 * who just submitted, so an ask waits for one that begins after it.
 */
export async function peopleOf(
  activityId: string,
): Promise<JudgeRosterPerson[]> {
  const people = kept.get(activityId) ?? {
    items: [],
    cursor: null,
    reading: Promise.resolve(),
    next: null,
  };
  kept.set(activityId, people);
  people.next ??= people.reading
    // Its own askers were told; what it did read is kept.
    .catch(() => {})
    .then(() => {
      people.next = null;
      people.reading = readOn(activityId, people);
      return people.reading;
    });
  await people.next;
  return [...people.items];
}
