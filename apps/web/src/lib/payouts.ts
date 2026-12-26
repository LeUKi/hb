import type { RosterPlace } from "@hb/contracts";
import { useQuery } from "@tanstack/react-query";
import { readResponse } from "./activities";

/**
 * The viewer's own place in the 名单 (05 §7), while their row is not in
 * what was read of it: once as it opens, and once more when it is drawn.
 */
export function useRosterPlace(
  userId: string,
  activityId: string,
  { enabled, stage }: { enabled: boolean; stage: string },
) {
  return (
    useQuery({
      queryKey: ["activity-place", activityId, userId, stage],
      enabled,
      queryFn: async ({ signal }) =>
        readResponse<RosterPlace>(
          await fetch(
            `/api/activities/${encodeURIComponent(activityId)}/place`,
            { signal, cache: "no-store" },
          ),
        ),
      // Claims only ever come after theirs, and a drawn 名单 does not change.
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
    }).data ?? null
  );
}
