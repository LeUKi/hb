// Why a 代码判定红包's claims wait for its code: so many judgments failed in a
// row (docs/programmable-hongbao-design.md §3), or one 到点执行 did, which
// pauses it at once (docs/judge-wake-design.md §2.4). No judgment comes after
// either, so the count tells which. It never starts again by itself.

/** Failures in a row that pause claims (§3). */
export const FAILURES_TO_PAUSE = 5;

/** Paused by its wake(), not by its judgments. */
export const pausedByWake = (row: {
  pausedAt: number | null;
  failuresInRow: number;
}) => row.pausedAt !== null && row.failuresInRow < FAILURES_TO_PAUSE;

/** SQL: the same of an activity_code row under this name. */
export const pausedByWakeSql = (code: string) =>
  `(${code}.paused_at IS NOT NULL AND ${code}.failures_in_row < ${FAILURES_TO_PAUSE})`;
