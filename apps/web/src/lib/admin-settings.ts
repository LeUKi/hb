import type { AdminSettingsSummary } from "@hb/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { adminKey, readAdmin, useAdminIdentity } from "./admin";

// 网站设置 (redesign/07 §10): how each group stands, for the list of them.
// Each group's own settings are read by its own hook (lib/admin.ts,
// admin-balance.ts, notices.ts, personal-tokens.ts).

/**
 * Read as the page opens, when its window comes back, and after a save
 * (`useSettingsSaved`); never on a timer.
 */
export function useAdminSettingsSummary() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: adminKey(identity, "settings-summary"),
    queryFn: ({ signal }) =>
      readAdmin<AdminSettingsSummary>("settings", {}, signal),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

/** After a save: the list of groups and 操作记录 read again. */
export function useSettingsSaved() {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  return () => {
    for (const read of ["settings-summary", "audit"])
      void queryClient.invalidateQueries({
        queryKey: adminKey(identity, read),
      });
  };
}
