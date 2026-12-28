import { RateLimitedError } from "../balance/errors";
import type { ApiBindings } from "../env";

/**
 * What has this Worker call another site for one signed-in person (sweep
 * 2026-11-21): 附带网页's frame check (docs/attached-page-design.md §2.1), a
 * sender's 三方积分 额度 (docs/third-party-points-design.md §8), and opening
 * or timing a 红包 whose 判定器 has a page to fill its params on (docs/judge-
 * wake-design.md §7.2), which its author chose. Each has its own budget a person in OUTBOUND_CHECKS (20 a
 * minute); the pages ask every 30–60 s at most, so only a loop is turned
 * away, before it makes this site a free caller of someone else's or fills
 * an issuer's calls a second (§5). The other checks made on the server, at
 * opening and before a draw, never come through here.
 */
export async function limitOutboundCheck(
  env: ApiBindings,
  check: "page" | "balance" | "form",
  userId: string,
) {
  // Optional, like the other limiters: tests and local runs may have none.
  const outcome = await env.OUTBOUND_CHECKS?.limit({
    key: `${check}:${userId}`,
  });
  if (outcome && !outcome.success) throw new RateLimitedError(60);
}
