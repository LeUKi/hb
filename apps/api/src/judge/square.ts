// 判定器广场 (docs/judge-square-design.md §8, §15): 判定器 their authors
// put in it, each with its numbers and the version others use — the newest
// that passed and opened a 红包, or the one 站长精选 is pinned at (§23).
// Anyone may look; a 判定器 out of it opens only to its author, the 站长,
// and whoever has a 红包 with it.
import {
  JUDGE_OLDEST_PROTOCOL,
  type JudgeDeclarations,
  type JudgeListingInput,
  type JudgeNoticeInput,
  type JudgePage,
  type JudgePageVersion,
  type JudgeSource,
  type JudgeStats,
  type OwnJudgeUse,
  type SquareJudge,
  type SquareJudgeList,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import { isAdministrator } from "../admin/authorization";
import { readBalanceSettings } from "../balance/settings";
import type { ApiBindings } from "../env";
import { decryptString } from "../security/crypto";
import { ownJudge, versionData } from "./judges";
import { readJudgeSettings } from "./settings";
import {
  authorVersionSql,
  COUNTED,
  featuredVersionSql,
  featureVersionSql,
  openedVersionSql,
  openToAuthorSql,
  openToOthersSql,
  passedSql,
} from "./version-sql";

/** Cards a page of 大家做的. */
const PAGE_SIZE = 20;

/**
 * The version others use: newest that passed and opened a 红包 that counts,
 * one run on the protocol 红包 open on first; else a 旧判定器's (docs/multi-
 * prize-design.md §3.6), shown but not used until its author runs it again.
 */
const PUBLIC_N = (judge: string) => {
  const opened = (protocol: string) => `(SELECT MAX(v.n) FROM judge_versions v
    WHERE v.judge_id = ${judge} AND v.passed = 1 ${protocol} AND ${openToOthersSql("v")}
      AND EXISTS(SELECT 1 FROM activity_code c JOIN activities a ON a.id = c.activity_id
        WHERE c.judge_id = v.judge_id AND c.judge_version = v.n AND ${COUNTED}))`;
  return `COALESCE(${opened(`AND v.protocol >= ${JUDGE_OLDEST_PROTOCOL}`)}, ${opened("")})`;
};

/**
 * 在更新 (§17): others have no version they may use — the one that opened
 * 红包 is a 旧判定器's — and its author's newest, passed on the protocol 红包
 * open on and not withdrawn, waits for its first 红包. While others have a
 * version they may use they keep it, and none waits. 站长精选 (§23) only
 * where the version it follows is a 旧判定器's; pinned, nothing moves it.
 */
const UPDATING_N = (judge: string) => `(SELECT CASE
  WHEN EXISTS(SELECT 1 FROM judge_features uf WHERE uf.judge_id = ${judge} AND (uf.pinned = 1
    OR NOT EXISTS(SELECT 1 FROM judge_versions ov WHERE ov.judge_id = ${judge} AND ov.n = ${featureVersionSql("uf")}
      AND ov.protocol < ${JUDGE_OLDEST_PROTOCOL}))) THEN NULL
  WHEN EXISTS(SELECT 1 FROM judge_versions kv WHERE kv.judge_id = ${judge} AND ${openedVersionSql("kv")}) THEN NULL
  ELSE (SELECT MAX(uv.n) FROM judge_versions uv WHERE uv.judge_id = ${judge} AND uv.passed = 1
    AND uv.protocol >= ${JUDGE_OLDEST_PROTOCOL} AND uv.withdrawn_at IS NULL AND ${openToOthersSql("uv")}
    AND uv.n > COALESCE(${featuredVersionSql(judge)}, ${PUBLIC_N(judge)})) END)`;

/**
 * Every 判定器's numbers worked out again (the maintenance task): adding
 * at each claim would have to take a 停用 红包 back out (§15.2).
 */
export async function refreshJudgeStats(env: ApiBindings, now = Date.now()) {
  await env.DB.prepare(`INSERT INTO judge_stats (judge_id, hongbao, judged, claimed, last_opened_at, public_n, refreshed_at)
    SELECT j.id, COUNT(a.id),
      COALESCE(SUM((SELECT COALESCE(MAX(x.sequence) + 1, 0) FROM code_judgments x WHERE x.activity_id = a.id)), 0),
      COALESCE(SUM(a.claimed_count), 0), MAX(a.opened_at), ${PUBLIC_N("j.id")}, ?1
    FROM judges j
    LEFT JOIN activity_code c ON c.judge_id = j.id AND c.stopped_at IS NULL
    LEFT JOIN activities a ON a.id = c.activity_id AND a.opened_at IS NOT NULL
    GROUP BY j.id
    ON CONFLICT(judge_id) DO UPDATE SET hongbao = excluded.hongbao, judged = excluded.judged,
      claimed = excluded.claimed, last_opened_at = excluded.last_opened_at,
      public_n = excluded.public_n, refreshed_at = excluded.refreshed_at`)
    .bind(now)
    .run();
}

/** The version others use now, read live (a page, picking, opening). */
export async function publicVersionOf(env: ApiBindings, judgeId: string) {
  const row = await env.DB.prepare(
    `SELECT COALESCE(${featuredVersionSql("?1")}, ${PUBLIC_N("?1")}) AS n`,
  )
    .bind(judgeId)
    .first<{ n: number | null }>();
  return row?.n ?? null;
}

/** 在更新 (§17), read live: the version others wait for, or null. */
export async function updatingOf(env: ApiBindings, judgeId: string) {
  const row = await env.DB.prepare(`SELECT ${UPDATING_N("?1")} AS n`)
    .bind(judgeId)
    .first<{ n: number | null }>();
  return row?.n ?? null;
}

/**
 * One's own in the 广场 beside what others have (§17), read live: the
 * version others use only while they may — not one that passed on rules no
 * 红包 opens on any more, nor a 精选 one whose tests run again failed.
 */
export async function usesOf(
  env: ApiBindings,
  judgeId: string,
): Promise<OwnJudgeUse> {
  const row = await env.DB.prepare(
    `SELECT p.n AS publicN,
      EXISTS(SELECT 1 FROM judge_versions kv WHERE kv.judge_id = ?1 AND kv.n = p.n AND ${passedSql("kv")}) AS usable,
      a.n AS mine,
      EXISTS(SELECT 1 FROM judge_versions ov WHERE ov.judge_id = ?1 AND ov.n = a.n AND ov.protocol < ${JUDGE_OLDEST_PROTOCOL}) AS old,
      EXISTS(SELECT 1 FROM judge_versions cv WHERE cv.judge_id = ?1 AND cv.n = a.n AND NOT ${openToAuthorSql("cv")}) AS closed,
      EXISTS(SELECT 1 FROM judge_versions hv WHERE hv.judge_id = ?1 AND hv.n = a.n AND NOT ${openToOthersSql("hv")}) AS held,
      EXISTS(SELECT 1 FROM judge_features pf WHERE pf.judge_id = ?1 AND pf.pinned = 1) AS pinned
    FROM (SELECT COALESCE(${featuredVersionSql("?1")}, ${PUBLIC_N("?1")}) AS n) p,
      (SELECT ${authorVersionSql("?1")} AS n) a`,
  )
    .bind(judgeId)
    .first<{
      publicN: number | null;
      usable: number;
      mine: number | null;
      old: number;
      closed: number;
      held: number;
      pinned: number;
    }>();
  return {
    mine: row?.old === 1 || row?.closed === 1 ? null : (row?.mine ?? null),
    others: row?.usable === 1 ? row.publicN : null,
    ...(row?.old === 1 ? { old: true as const } : {}),
    ...(row?.publicN == null ? { unseen: true as const } : {}),
    ...(row?.pinned === 1 ? { pinned: true as const } : {}),
    ...(row?.held === 1 && row.old !== 1 ? { held: true as const } : {}),
  };
}

type CardRow = {
  id: string;
  authorId: string;
  name: string;
  description: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  provider: string;
  externalId: string;
  basedOnId: string | null;
  basedOnUsername: string | null;
  basedOnDisplayName: string | null;
  basedOnAvatarUrl: string | null;
  basedOnListed: number | null;
  featured: number;
  network: number;
  page: string | null;
  old: number | null;
  updating: number | null;
  outdatedAt: number | null;
  notice: string | null;
  noticeAt: number | null;
  hongbao: number | null;
  judged: number | null;
  claimed: number | null;
  lastOpenedAt: number | null;
};

/**
 * Whether a version asks addresses (联网), or takes what a backend pushes
 * (docs/judge-hooks-design.md §3): one switch for both, as at its opening.
 */
const GOES_ONLINE = (judgeId: string, n: string) =>
  `EXISTS(SELECT 1 FROM judge_versions nv WHERE nv.judge_id = ${judgeId} AND nv.n = ${n}
    AND (nv.network IS NOT NULL OR json_extract(nv.declarations, '$.hooks.backend') IS NOT NULL))`;

/**
 * A card's columns; `version` the expression for the version others use, a
 * run behind in 大家做的 (judge_stats) — not whether it is a 旧判定器, which
 * keeps others off it: over as soon as a new version opens a 红包.
 */
const CARD = (
  version: string,
) => `j.id, j.author_id AS authorId, j.name, j.description,
  u.username, u.display_name AS displayName, u.avatar_url AS avatarUrl,
  u.provider, u.external_id AS externalId, b.id AS basedOnId, bu.username AS basedOnUsername, bu.display_name AS basedOnDisplayName,
  bu.avatar_url AS basedOnAvatarUrl,
  (b.listed_at IS NOT NULL AND b.taken_down_at IS NULL) AS basedOnListed,
  EXISTS(SELECT 1 FROM judge_features ff WHERE ff.judge_id = j.id) AS featured,
  ${GOES_ONLINE("j.id", version)} AS network,
  (SELECT json_extract(pv.declarations, '$.meta.page') FROM judge_versions pv
    WHERE pv.judge_id = j.id AND pv.n = ${version}) AS page,
  (SELECT ov.protocol < ${JUDGE_OLDEST_PROTOCOL} AND (EXISTS(SELECT 1 FROM judge_features pf WHERE pf.judge_id = j.id AND pf.pinned = 1)
      OR NOT EXISTS(SELECT 1 FROM judge_versions kv WHERE kv.judge_id = j.id AND ${openedVersionSql("kv")}))
    FROM judge_versions ov WHERE ov.judge_id = j.id AND ov.n = ${version}) AS old,
  ${UPDATING_N("j.id")} AS updating,
  j.outdated_at AS outdatedAt, j.notice, j.notice_at AS noticeAt,
  s.hongbao, s.judged, s.claimed, s.last_opened_at AS lastOpenedAt`;
const CARD_JOINS = `JOIN users u ON u.id = j.author_id
  LEFT JOIN judges b ON b.id = j.based_on_judge_id LEFT JOIN users bu ON bu.id = b.author_id
  LEFT JOIN judge_stats s ON s.judge_id = j.id`;

const statsOf = (row: {
  hongbao: number | null;
  judged: number | null;
  claimed: number | null;
}): JudgeStats => ({
  hongbao: row.hongbao ?? 0,
  judged: row.judged ?? 0,
  claimed: row.claimed ?? 0,
});

/** `pages`: 附带网页's switch is on (a carried page is shown). */
function cardOf(env: ApiBindings, row: CardRow, pages: boolean): SquareJudge {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    author: {
      username: row.username,
      displayName: row.displayName,
      avatarUrl: row.avatarUrl,
    },
    basedOn:
      row.basedOnId && row.basedOnUsername && row.basedOnDisplayName
        ? {
            id: row.basedOnId,
            username: row.basedOnUsername,
            displayName: row.basedOnDisplayName,
            avatarUrl: row.basedOnAvatarUrl,
            listed: row.basedOnListed === 1,
          }
        : null,
    featured: row.featured === 1,
    bySiteOwner: isAdministrator(env, row.provider, row.externalId),
    network: row.network === 1,
    // An object (docs/judge-address-design.md §2) comes back as JSON text.
    ...(pages && row.page
      ? {
          page: row.page.startsWith("{")
            ? (JSON.parse(row.page) as { param: string; path?: string })
            : row.page,
        }
      : {}),
    ...(row.old === 1 ? { old: true as const } : {}),
    ...(row.updating !== null ? { updating: row.updating } : {}),
    ...noticeOf(row),
    stats: statsOf(row),
  };
}

/** 过时 and 公告 (§20) as a 判定器's public side carries them: only when set. */
export function noticeOf(row: {
  outdatedAt: number | null;
  notice: string | null;
  noticeAt: number | null;
}) {
  return {
    ...(row.outdatedAt !== null ? { outdated: true as const } : {}),
    ...(row.notice !== null && row.noticeAt !== null
      ? {
          notice: {
            text: row.notice,
            at: new Date(row.noticeAt).toISOString(),
          },
        }
      : {}),
  };
}

/** In the 广场: listed, and not taken down. */
const IN_SQUARE = "j.listed_at IS NOT NULL AND j.taken_down_at IS NULL";

type Cursor = { h: number; t: number; id: string };

function readCursor(value: string | undefined, sort: "recent" | "used") {
  if (!value) return null;
  try {
    const parsed = JSON.parse(atob(value)) as Partial<Cursor> & {
      sort?: string;
    };
    if (
      parsed.sort === sort &&
      typeof parsed.h === "number" &&
      typeof parsed.t === "number" &&
      typeof parsed.id === "string"
    )
      return { h: parsed.h, t: parsed.t, id: parsed.id };
  } catch {}
  throw new ActivityError(400, "INVALID_CURSOR", "分页位置无效");
}

/**
 * 站长精选 in its order, or 大家做的 — those with a version that opened a
 * 红包 — by the latest opening (最近) or 红包 sent (用得最多, §15.5).
 */
export async function listSquareJudges(
  env: ApiBindings,
  query: { tab: "featured" | "all"; sort: "recent" | "used"; cursor?: string },
  viewerId?: string,
): Promise<SquareJudgeList> {
  const [{ networkEnabled }, { pageEnabled }] = await Promise.all([
    readJudgeSettings(env),
    readBalanceSettings(env),
  ]);
  // The viewer's own says what others have (§17).
  const cards = (rows: CardRow[]) =>
    Promise.all(
      rows.map(async (row) => ({
        ...cardOf(env, row, pageEnabled),
        ...(row.authorId === viewerId
          ? { uses: await usesOf(env, row.id) }
          : {}),
      })),
    );
  if (query.tab === "featured") {
    // The version each has now worked out once, not at each of a card's
    // columns that read it.
    const rows = (
      await env.DB.prepare(`WITH f AS MATERIALIZED (SELECT g.judge_id, g.position, g.created_at,
          ${featureVersionSql("g")} AS n FROM judge_features g)
        SELECT ${CARD("f.n")} FROM f JOIN judges j ON j.id = f.judge_id
        ${CARD_JOINS} WHERE ${IN_SQUARE} ORDER BY f.position, f.created_at`).all<CardRow>()
    ).results;
    return {
      items: await cards(
        rows.filter((row) => networkEnabled || row.network !== 1),
      ),
      nextCursor: null,
    };
  }
  const cursor = readCursor(query.cursor, query.sort);
  const order =
    query.sort === "used"
      ? "s.hongbao DESC, s.last_opened_at DESC, s.judge_id DESC"
      : "s.last_opened_at DESC, s.judge_id DESC";
  const after = !cursor
    ? ""
    : query.sort === "used"
      ? `AND (s.hongbao < ?1 OR (s.hongbao = ?1 AND (s.last_opened_at < ?2
          OR (s.last_opened_at = ?2 AND s.judge_id < ?3))))`
      : "AND (s.last_opened_at < ?2 OR (s.last_opened_at = ?2 AND s.judge_id < ?3))";
  // From the numbers, in the page's order: only 判定器 that opened a 红包
  // have them (s.public_n), and CROSS JOIN pins that order so the stats'
  // indexes feed the LIMIT. From judges, every 判定器 on the site was read,
  // private ones too, and each listed one's 在更新 worked out before the
  // sort (sweep 2026-11-21). With 联网 switched off, none that goes online
  // (§15.3).
  const statement =
    env.DB.prepare(`SELECT ${CARD("s.public_n")} FROM judge_stats s
      CROSS JOIN judges j ON j.id = s.judge_id JOIN users u ON u.id = j.author_id
      LEFT JOIN judges b ON b.id = j.based_on_judge_id LEFT JOIN users bu ON bu.id = b.author_id
      WHERE ${IN_SQUARE} AND s.public_n IS NOT NULL ${after}
        ${networkEnabled ? "" : `AND NOT ${GOES_ONLINE("j.id", "s.public_n")}`}
      ORDER BY ${order} LIMIT ${PAGE_SIZE + 1}`);
  const rows = (
    await (cursor
      ? statement.bind(cursor.h, cursor.t, cursor.id)
      : statement
    ).all<CardRow>()
  ).results;
  const page = rows.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  return {
    items: await cards(page),
    nextCursor:
      rows.length > PAGE_SIZE && last
        ? btoa(
            JSON.stringify({
              sort: query.sort,
              h: last.hongbao ?? 0,
              t: last.lastOpenedAt ?? 0,
              id: last.id,
            }),
          )
        : null,
  };
}

type Viewer = { id: string; isAdmin: boolean } | null;

type PageRow = CardRow & {
  codePublic: "ended" | "always";
  listedAt: number | null;
  takenDownAt: number | null;
  takenDownReason: string | null;
};

/**
 * A 判定器 as this person may see it (§15.3): in the 广场, their own, any
 * to the 站长, or one they have a 红包 with; 未找到 otherwise. Its card's
 * 联网 and 附带网页 are of the version they send with: their own newest for
 * its author (judgePage), the one others use for anyone else.
 */
async function visibleJudge(env: ApiBindings, judgeId: string, viewer: Viewer) {
  const row = await env.DB.prepare(`SELECT ${CARD(
    `COALESCE(CASE WHEN j.author_id = ?2 THEN ${authorVersionSql("j.id")} END, ${featuredVersionSql("j.id")}, s.public_n)`,
  )}, j.code_public AS codePublic, j.listed_at AS listedAt,
      j.taken_down_at AS takenDownAt, j.taken_down_reason AS takenDownReason
    FROM judges j ${CARD_JOINS} WHERE j.id = ?1`)
    .bind(judgeId, viewer?.id ?? null)
    .first<PageRow>();
  const listed = row?.listedAt != null && row.takenDownAt === null;
  const own = Boolean(row && viewer && row.authorId === viewer.id);
  const used =
    row &&
    viewer &&
    !listed &&
    !own &&
    (await env.DB.prepare(
      `SELECT 1 FROM activity_code c JOIN activities a ON a.id = c.activity_id
        WHERE c.judge_id = ? AND a.author_id = ? AND a.deleted_at IS NULL LIMIT 1`,
    )
      .bind(judgeId, viewer.id)
      .first());
  if (!row || !(listed || own || viewer?.isAdmin || used))
    throw new ActivityError(404, "JUDGE_NOT_FOUND", "未找到判定器");
  return { row, listed, own };
}

/** The versions that opened a 红包 that counts, newest first (§8 版本). */
async function openedVersions(
  env: ApiBindings,
  judgeId: string,
): Promise<JudgePageVersion[]> {
  return (
    await env.DB.prepare(
      `SELECT v.n, v.deployed_at AS deployedAt, COUNT(*) AS opened FROM judge_versions v
        JOIN activity_code c ON c.judge_id = v.judge_id AND c.judge_version = v.n
        JOIN activities a ON a.id = c.activity_id
        WHERE v.judge_id = ? AND ${COUNTED} GROUP BY v.n ORDER BY v.n DESC`,
    )
      .bind(judgeId)
      .all<{ n: number; deployedAt: number; opened: number }>()
  ).results.map((row) => ({
    n: row.n,
    deployedAt: new Date(row.deployedAt).toISOString(),
    opened: row.opened,
  }));
}

/** One's own version 用它发红包 takes for its author. */
async function newestPassedOf(env: ApiBindings, judgeId: string) {
  const row = await env.DB.prepare(`SELECT ${authorVersionSql("?1")} AS n`)
    .bind(judgeId)
    .first<{ n: number | null }>();
  return row?.n ?? null;
}

/**
 * 判定器页 (§8): for anyone it is open to, its author too (the user,
 * 2026-11-22), each on the version their 用它发红包 takes: others the one
 * others use, its author their own newest that passed (§17.3) — with none
 * others use yet, marked onlyMine.
 */
export async function judgePage(
  env: ApiBindings,
  judgeId: string,
  viewer: Viewer,
): Promise<JudgePage> {
  const { row, listed, own } = await visibleJudge(env, judgeId, viewer);
  const [publicN, mineN, versions, { pageEnabled }] = await Promise.all([
    publicVersionOf(env, judgeId),
    own ? newestPassedOf(env, judgeId) : null,
    openedVersions(env, judgeId),
    readBalanceSettings(env),
  ]);
  const n = mineN ?? publicN;
  const version =
    n === null
      ? null
      : await env.DB.prepare(
          "SELECT n, fingerprint, deployed_at, declarations, network, code_ciphertext FROM judge_versions WHERE judge_id = ? AND n = ?",
        )
          .bind(judgeId, n)
          .first<{
            n: number;
            fingerprint: string;
            deployed_at: number;
            declarations: string | null;
            network: string | null;
            code_ciphertext: string;
          }>();
  // Its code only when public (§2), or to its author.
  const shown = own || row.codePublic === "always";
  return {
    ...cardOf(env, row, pageEnabled),
    ...(own && listed ? { uses: await usesOf(env, judgeId) } : {}),
    own,
    listed,
    codePublic: row.codePublic,
    version: version
      ? {
          n: version.n,
          fingerprint: version.fingerprint,
          deployedAt: new Date(version.deployed_at).toISOString(),
          declarations:
            version.declarations === null
              ? null
              : (JSON.parse(version.declarations) as JudgeDeclarations),
          network:
            version.network === null
              ? null
              : (JSON.parse(version.network) as string[]),
          code: shown
            ? await decryptString(
                version.code_ciphertext,
                env,
                versionData(judgeId, version.n, "code"),
              )
            : null,
        }
      : null,
    versions,
    ...(publicN === null && mineN !== null ? { onlyMine: true as const } : {}),
    ...((viewer?.isAdmin || own) &&
    row.takenDownAt !== null &&
    row.takenDownReason !== null
      ? {
          takenDown: {
            at: new Date(row.takenDownAt).toISOString(),
            reason: row.takenDownReason,
          },
        }
      : {}),
  };
}

/**
 * One version's code on 判定器页 (§8 版本), and what it declares: one that
 * opened a 红包 or the 精选 one, of a 判定器 whose code is public; any of
 * one's own.
 */
export async function judgePageCode(
  env: ApiBindings,
  judgeId: string,
  n: number,
  viewer: Viewer,
) {
  const { row, own } = await visibleJudge(env, judgeId, viewer);
  const opened =
    own ||
    (await openedVersions(env, judgeId)).some((version) => version.n === n) ||
    (await publicVersionOf(env, judgeId)) === n;
  const version = await env.DB.prepare(
    "SELECT fingerprint, code_ciphertext, declarations, network FROM judge_versions WHERE judge_id = ? AND n = ?",
  )
    .bind(judgeId, n)
    .first<{
      fingerprint: string;
      code_ciphertext: string;
      declarations: string | null;
      network: string | null;
    }>();
  if (!version || !opened || !(own || row.codePublic === "always"))
    throw new ActivityError(404, "JUDGE_NOT_FOUND", "未找到判定器");
  return {
    fingerprint: version.fingerprint,
    code: await decryptString(
      version.code_ciphertext,
      env,
      versionData(judgeId, n, "code"),
    ),
    declarations:
      version.declarations === null
        ? null
        : (JSON.parse(version.declarations) as JudgeDeclarations),
    network:
      version.network === null
        ? null
        : (JSON.parse(version.network) as string[]),
  };
}

/** Whether this person may see the 红包 a 判定器 opened (the page's list). */
export async function canSeeJudge(
  env: ApiBindings,
  judgeId: string,
  viewer: Viewer,
) {
  await visibleJudge(env, judgeId, viewer);
}

/**
 * 加入判定器广场 (§8, §15.4): its code public for good once it joins, and
 * not while the 站长 has it taken down; 允许站长选入精选 any time.
 */
export async function setMyJudgeListing(
  env: ApiBindings,
  userId: string,
  judgeId: string,
  input: JudgeListingInput,
) {
  const judge = await ownJudge(env, judgeId, userId);
  const takenDown =
    (await env.DB.prepare("SELECT taken_down_at FROM judges WHERE id = ?")
      .bind(judgeId)
      .first<number | null>("taken_down_at")) !== null;
  if (input.listed && takenDown)
    throw new ActivityError(
      409,
      "JUDGE_TAKEN_DOWN",
      "这个判定器已被站长撤下，不能再加入。",
    );
  const now = Date.now();
  await env.DB.prepare(
    `UPDATE judges SET featurable = ?1,
      code_public = CASE WHEN ?2 THEN 'always' ELSE code_public END,
      listed_at = CASE WHEN ?2 THEN COALESCE(listed_at, ?3) ELSE NULL END,
      updated_at = MAX(updated_at, ?3) WHERE id = ?4`,
  )
    .bind(Number(input.featurable), Number(input.listed), now, judge.id)
    .run();
}

/**
 * 公告 and 过时 (§20): set by its author on the platform, at once, no
 * deploy. An unchanged 公告 keeps its time; an empty one is none.
 */
export async function setMyJudgeNotice(
  env: ApiBindings,
  userId: string,
  judgeId: string,
  input: JudgeNoticeInput,
) {
  const judge = await ownJudge(env, judgeId, userId);
  const now = Date.now();
  const notice = input.notice === "" ? null : input.notice;
  await env.DB.prepare(
    `UPDATE judges SET
      notice_at = CASE WHEN ?1 IS NULL THEN NULL WHEN notice IS ?1 THEN notice_at ELSE ?3 END,
      notice = ?1,
      outdated_at = CASE WHEN ?2 THEN COALESCE(outdated_at, ?3) ELSE NULL END,
      updated_at = MAX(updated_at, ?3) WHERE id = ?4`,
  )
    .bind(notice, Number(input.outdated), now, judge.id)
    .run();
}

/**
 * Whether others may use this version (§15.3): openedVersionSql, or the
 * one 精选 has now (opened or not, on a protocol 红包 still open on).
 */
export async function usableByOthers(
  env: ApiBindings,
  judgeId: string,
  n: number,
) {
  return Boolean(
    await env.DB.prepare(
      `SELECT 1 FROM judge_versions v WHERE v.judge_id = ?1 AND v.n = ?2
        AND ((${openedVersionSql("v")})
          OR (v.passed = 1 AND v.protocol >= ${JUDGE_OLDEST_PROTOCOL} AND ${openToOthersSql("v")}
            AND v.n = ${featuredVersionSql("v.judge_id")}))`,
    )
      .bind(judgeId, n)
      .first(),
  );
}

/** Who wrote a 红包's 判定器, whose passing run it opens with; null before 判定器. */
export async function judgeAuthorOf(env: ApiBindings, judgeId: string | null) {
  if (!judgeId) return null;
  return env.DB.prepare("SELECT author_id FROM judges WHERE id = ?")
    .bind(judgeId)
    .first<string>("author_id");
}

/**
 * Another's 判定器 for a draft (§15.3): the version's code and tests, to
 * be kept with it — in the 广场 and a version others may use, or the one
 * this draft has already (its author since left the 广场, or the 站长
 * took it down: kept, though it will not open). Null for one's own.
 */
export async function borrowedVersion(
  env: ApiBindings,
  activityId: string,
  authorId: string,
  judgeId: string,
  n: number | undefined,
) {
  const judge = await env.DB.prepare(
    "SELECT author_id, listed_at, taken_down_at FROM judges WHERE id = ?",
  )
    .bind(judgeId)
    .first<{
      author_id: string;
      listed_at: number | null;
      taken_down_at: number | null;
    }>();
  if (judge?.author_id === authorId) return null;
  const kept =
    n !== undefined &&
    (await env.DB.prepare(
      "SELECT 1 FROM activity_code WHERE activity_id = ? AND judge_id = ? AND judge_version = ?",
    )
      .bind(activityId, judgeId, n)
      .first());
  // 在更新 (§17): no version others may use, until the author's newest
  // opens a 红包; a draft that has one already keeps it.
  if (
    judge &&
    !kept &&
    judge.listed_at !== null &&
    judge.taken_down_at === null &&
    (await updatingOf(env, judgeId)) !== null
  )
    throw new ActivityError(
      409,
      "JUDGE_UPDATING",
      "原来的版本是按旧规则写的，不能再用来发新红包，要等作者用新版本开放一个红包后才能用。",
    );
  const usable =
    judge &&
    n !== undefined &&
    judge.listed_at !== null &&
    judge.taken_down_at === null &&
    (await usableByOthers(env, judgeId, n));
  if (!judge || n === undefined || !(kept || usable))
    throw new ActivityError(404, "JUDGE_NOT_FOUND", "未找到判定器");
  const version = await env.DB.prepare(
    "SELECT code_ciphertext, tests_ciphertext FROM judge_versions WHERE judge_id = ? AND n = ?",
  )
    .bind(judgeId, n)
    .first<{ code_ciphertext: string; tests_ciphertext: string }>();
  if (!version) throw new ActivityError(404, "JUDGE_NOT_FOUND", "未找到判定器");
  const [code, tests] = await Promise.all([
    decryptString(
      version.code_ciphertext,
      env,
      versionData(judgeId, n, "code"),
    ),
    decryptString(
      version.tests_ciphertext,
      env,
      versionData(judgeId, n, "tests"),
    ),
  ]);
  return { n, code, tests };
}

/**
 * Another's 判定器 as its sender's form shows it (§15.4): whose, whether
 * it is still in the 广场 or taken down, a newer version others use, and
 * what this draft's version declares. Undefined for one's own.
 */
export async function judgeSourceOf(
  env: ApiBindings,
  authorId: string,
  judgeId: string | null,
  n: number | null,
): Promise<JudgeSource | undefined> {
  if (!judgeId || n === null) return undefined;
  const row =
    await env.DB.prepare(`SELECT j.author_id AS authorId, j.listed_at AS listedAt,
      j.taken_down_at AS takenDownAt, u.username, u.display_name AS displayName,
      u.avatar_url AS avatarUrl, u.provider, u.external_id AS externalId, bu.username AS basedOn,
      EXISTS(SELECT 1 FROM judge_features f WHERE f.judge_id = j.id) AS featured,
      v.declarations, v.network
    FROM judges j JOIN users u ON u.id = j.author_id
      LEFT JOIN judges b ON b.id = j.based_on_judge_id LEFT JOIN users bu ON bu.id = b.author_id
      LEFT JOIN judge_versions v ON v.judge_id = j.id AND v.n = ?2
    WHERE j.id = ?1`)
      .bind(judgeId, n)
      .first<{
        authorId: string;
        listedAt: number | null;
        takenDownAt: number | null;
        username: string;
        displayName: string;
        avatarUrl: string | null;
        provider: string;
        externalId: string;
        basedOn: string | null;
        featured: number;
        declarations: string | null;
        network: string | null;
      }>();
  if (!row || row.authorId === authorId) return undefined;
  const current = await publicVersionOf(env, judgeId);
  return {
    author: {
      username: row.username,
      displayName: row.displayName,
      avatarUrl: row.avatarUrl,
    },
    featured: row.featured === 1,
    bySiteOwner: isAdministrator(env, row.provider, row.externalId),
    basedOn: row.basedOn,
    listed: row.listedAt !== null && row.takenDownAt === null,
    takenDown: row.takenDownAt !== null,
    newer: current !== null && current > n ? current : null,
    declarations:
      row.declarations === null
        ? null
        : (JSON.parse(row.declarations) as JudgeDeclarations),
    network:
      row.network === null ? null : (JSON.parse(row.network) as string[]),
  };
}
