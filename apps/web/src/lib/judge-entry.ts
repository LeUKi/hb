import type { PublicJudge } from "@hb/contracts";

/**
 * How this viewer goes on with a 代码判定红包 (docs/judge-hooks-design.md
 * §2, §3): `page`, in its 附带网页 alone (meta.pageOnly), nothing typed
 * here; `join`, by taking part first, with nothing typed; `type`, into the
 * box; `done`, in and with nothing more to submit.
 */
export type JudgeEntry = "page" | "join" | "type" | "done";

export function judgeEntry(
  judge: Pick<PublicJudge, "joins" | "joinOnly" | "pageOnly"> | undefined,
  /** It has a page to open: none, or stopped, and pageOnly says nothing. */
  hasPage: boolean,
  /** The code has judged them, their 参加 among those. */
  joined: boolean,
): JudgeEntry {
  if (judge?.pageOnly && hasPage) return "page";
  if (judge?.joins && !joined) return "join";
  return judge?.joinOnly ? "done" : "type";
}
