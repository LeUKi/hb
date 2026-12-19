import { atom, type createStore } from "jotai";

// 领取范围 (docs/claim-scope-design.md §5): someone outside who presses the
// seal (or whose claim the server turned away) is told who may; someone on
// its 黑名单 is told that (docs/claim-blocklist-design.md §3).

/** The 红包 whose 领取范围 is being shown (`blocked`: its 黑名单), or none. */
export const scopeNoticeAtom = atom<{
  activityId: string;
  blocked?: true;
} | null>(null);

export function noteOutOfScope(
  store: ReturnType<typeof createStore>,
  activityId: string,
) {
  store.set(scopeNoticeAtom, { activityId });
}

export function noteBlocked(
  store: ReturnType<typeof createStore>,
  activityId: string,
) {
  store.set(scopeNoticeAtom, { activityId, blocked: true });
}
