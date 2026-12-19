import { type PublicActivity, publicScopeAllows } from "@hb/contracts";
import type { ParticipationCache } from "./participation-cache";

// Where a viewer stands with a 红包, as its page can tell without asking
// the server (docs/judge-page-design.md §11.11, §11.12): the reason they
// cannot take part now, or null when they can. hb.fill() and hb.me() both
// read it; the server still decides as they send.

export type PageStanding =
  | "login"
  | "not_open"
  | "ended"
  | "paused"
  | "already_claimed"
  | "not_in_scope";

export function pageStanding(
  activity: PublicActivity,
  account: { username: string; trustLevel: number | null } | null,
  participation: ParticipationCache | undefined,
  now = Date.now(),
): PageStanding | null {
  if (!account) return "login";
  if (activity.status === "draft") return "not_open";
  const deadline = activity.draw?.deadlineAt ?? activity.deadlineAt;
  if (activity.status !== "active" || (deadline && Date.parse(deadline) <= now))
    return "ended";
  // As the seal (seal-state.ts): its code failing, or 商户余额不足 for
  // any 红包 (docs/payout-stop-design.md §6; sweep 2026-11-21, F5).
  if (
    activity.fundsPaused ||
    (activity.participationMode === "code" && activity.judge?.paused)
  )
    return "paused";
  // Protocol 5: settled, with or without money (multi-prize §4.1).
  if (
    participation?.claim ||
    participation?.registration ||
    participation?.standing?.settled
  )
    return "already_claimed";
  // 黑名单 reads to a page as outside the range (claim-blocklist §3).
  if (participation?.blocked) return "not_in_scope";
  if (
    !publicScopeAllows(activity.scope, {
      username: account.username,
      trustLevel: account.trustLevel,
    })
  )
    return "not_in_scope";
  return null;
}
