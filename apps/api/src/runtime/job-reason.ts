import { ADMIN_DIAGNOSTIC_THRESHOLDS } from "@hb/contracts";
import { ActivityError } from "../activities/errors";

// maintenance_runs.reason: what a job's one row says beside its last run
// (docs/admin-operations.md), so that a run that goes on from a bad one does
// not hide it. Either
//
//   job_failed:<ms>:<cause>  it failed then, and no run has ended well since
//   recovered:<ms>:<cause>   it failed then, and one has: kept for a day
//   unfinished:<ms>          every run since <ms> was still going when the
//                            next one began
//
// Never what an error said: that can hold a key, an order or a person's
// name, and this row is shown. A cause is one of the words below, or the
// code of one of this site's own errors.

/** How long a failure is still told of once the job runs well again. */
export const JOB_FAILURE_KEPT_MS = 24 * 3_600_000;

const FAILED = "job_failed";
const RECOVERED = "recovered";
const UNFINISHED = "unfinished";

/**
 * SQL, for a run that begins: the last one has not ended, so none has since
 * the first such run; one that ended leaves what it said.
 */
export const reasonAtStartSql = `CASE
  WHEN maintenance_runs.status<>'running' THEN maintenance_runs.reason
  WHEN maintenance_runs.reason LIKE '${UNFINISHED}:%' THEN maintenance_runs.reason
  ELSE '${UNFINISHED}:'||maintenance_runs.started_at END`;

/** SQL, for a run that ended well (the one bound value: when). */
export const reasonAfterSuccessSql = `CASE
  WHEN (reason LIKE '${FAILED}:%' OR reason LIKE '${RECOVERED}:%')
    AND CAST(substr(reason,instr(reason,':')+1) AS INTEGER)>?-${JOB_FAILURE_KEPT_MS}
  THEN '${RECOVERED}'||substr(reason,instr(reason,':')) END`;

/** For a run that threw. */
export function failureReason(at: number, error: unknown) {
  return `${FAILED}:${at}:${causeOf(error)}`;
}

/** What went wrong, in one of our own words: never the error's. */
export function causeOf(error: unknown): string {
  for (
    let at: unknown = error, depth = 0;
    at instanceof Error && depth < 4;
    at = at.cause, depth += 1
  ) {
    if (at instanceof ActivityError && /^[A-Z][A-Z_]{2,60}$/u.test(at.code))
      return at.code;
    if (at.message.startsWith("D1_")) return "database";
    if (at.name === "TimeoutError" || at.name === "AbortError")
      return "timeout";
  }
  return "other";
}

/** Read back; a plain `job_failed` was written before causes were kept. */
export function parseJobReason(reason: string | null | undefined): {
  failure: { at: number | null; cause: string } | null;
  /** None has ended well since that failure. */
  failing: boolean;
  unfinishedSince: number | null;
} {
  const [kind, at, cause] = (reason ?? "").split(":");
  const time = Number(at);
  const known = Number.isFinite(time) && time > 0 ? time : null;
  return {
    failure:
      kind === FAILED || kind === RECOVERED
        ? { at: known, cause: cause || "other" }
        : null,
    failing: kind === FAILED,
    unfinishedSince: kind === UNFINISHED ? known : null,
  };
}

/** No run of it has ended for so long that something is wrong. */
export function isUnfinished(reason: string | null | undefined, now: number) {
  const { unfinishedSince } = parseJobReason(reason);
  return (
    unfinishedSince !== null &&
    now - unfinishedSince > ADMIN_DIAGNOSTIC_THRESHOLDS.maintenanceStaleMs
  );
}
