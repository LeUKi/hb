// Which version of a 判定器 others use, as SQL (docs/judge-square-design.md
// §15.3, §23): shared by the 广场, 站长精选 and one's own 判定器, so a
// version one of them names is one the others take.
import { JUDGE_OLDEST_PROTOCOL } from "@hb/contracts";

/** 红包 that count (§15.3): opened, and not stopped by the 站长. */
export const COUNTED = `a.opened_at IS NOT NULL AND c.stopped_at IS NULL`;

/**
 * SQL: whether anyone besides the 站长 may open a 红包 with judge_versions
 * row `v`, as it is written: with hooks, from the level that lets them (docs/
 * judge-hooks-design.md §9). Until then the others go on with the one before.
 */
export const openToOthersSql = (v: string) =>
  `(json_type(${v}.declarations, '$.hooks') IS NULL
    OR (SELECT hooks_level FROM judge_settings WHERE id = 'global') >= 2)`;

/**
 * SQL: whether its author may open a 红包 with judge_versions row `v`, as it
 * is written: with hooks, the 站长 one level sooner (opening.ts
 * CODE_OPENING_ALLOWED).
 */
export const openToAuthorSql = (v: string) =>
  `(json_type(${v}.declarations, '$.hooks') IS NULL
    OR (SELECT hooks_level FROM judge_settings WHERE id = 'global') >=
      CASE WHEN EXISTS(SELECT 1 FROM judges oj JOIN merchants op ON op.author_id = oj.author_id
        WHERE oj.id = ${v}.judge_id AND op.kind = 'platform' AND op.usage_status = 'current') THEN 1 ELSE 2 END)`;

/** SQL: judge_versions row `v` passed on a protocol 红包 still open on. */
export const passedSql = (v: string) =>
  `${v}.passed = 1 AND ${v}.protocol >= ${JUDGE_OLDEST_PROTOCOL} AND ${openToOthersSql(v)}`;

/**
 * SQL: the version of a 判定器 (its id an expression) its author opens a
 * 红包 with: the newest that passed, not withdrawn — one they may open
 * first, then one on a protocol 红包 still open on, else a 旧判定器's, whose
 * tests run again before.
 */
export const authorVersionSql = (judge: string) =>
  `(SELECT av.n FROM judge_versions av WHERE av.judge_id = ${judge} AND av.passed = 1 AND av.withdrawn_at IS NULL
    ORDER BY av.protocol >= ${JUDGE_OLDEST_PROTOCOL} AND ${openToAuthorSql("av")} DESC,
      av.protocol >= ${JUDGE_OLDEST_PROTOCOL} DESC, av.n DESC LIMIT 1)`;

/** SQL: judge_versions row `v` opened a 红包 that counts. */
const openedSql = (v: string) =>
  `EXISTS(SELECT 1 FROM activity_code c JOIN activities a ON a.id = c.activity_id
    WHERE c.judge_id = ${v}.judge_id AND c.judge_version = ${v}.n AND ${COUNTED})`;

/**
 * SQL: others may use judge_versions row `v`: it passed on a protocol 红包
 * still open on, and opened one.
 */
export const openedVersionSql = (v: string) =>
  `${passedSql(v)} AND ${openedSql(v)}`;

/**
 * SQL: the version judge_features row `f` has now (§23). Pinned, the one it
 * is pinned at. Else the newest others may use, or the one it started from
 * while that is newer (the 站长's own goes in before it opens a 红包). With
 * neither usable — a 旧判定器 — still the one it started from.
 */
export const featureVersionSql = (f: string) =>
  `(CASE WHEN ${f}.pinned = 1 THEN ${f}.n ELSE COALESCE((SELECT MAX(fv.n) FROM judge_versions fv
    WHERE fv.judge_id = ${f}.judge_id AND ${passedSql("fv")} AND fv.withdrawn_at IS NULL
      AND (fv.n = ${f}.n OR ${openedSql("fv")})), ${f}.n) END)`;

/** SQL: the version 站长精选 has of a 判定器 (its id an expression), or null. */
export const featuredVersionSql = (judge: string) =>
  `(SELECT ${featureVersionSql("jf")} FROM judge_features jf WHERE jf.judge_id = ${judge})`;

/**
 * SQL: the versions judge_features row `f`, at version `n`, may be pinned
 * at, a JSON list: those others may use, the one it has, and any that passed
 * where `own` (the 站长's own 判定器).
 */
export const pinnableVersionsSql = (f: string, n: string, own: string) =>
  `(SELECT json_group_array(pv.n) FROM judge_versions pv WHERE pv.judge_id = ${f}.judge_id
    AND ${passedSql("pv")} AND pv.withdrawn_at IS NULL
    AND (pv.n = ${n} OR ${own} OR ${openedSql("pv")}))`;

/**
 * SQL: for judge_features row `f` at version `n`, its author's newest that
 * passed and was not withdrawn, when newer: it takes over once it opens a
 * 红包.
 */
export const waitingVersionSql = (f: string, n: string) =>
  `(SELECT MAX(wv.n) FROM judge_versions wv WHERE wv.judge_id = ${f}.judge_id
    AND ${passedSql("wv")} AND wv.withdrawn_at IS NULL AND wv.n > ${n})`;
