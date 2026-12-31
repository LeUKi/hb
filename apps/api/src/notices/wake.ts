// What a 判定器 says at its times (docs/judge-wake-design.md §4): after the
// nth wake() of a 红包, each it is to notify who still has a 微通知 set aside
// for this 红包 is told by that one, and no other way. Written from what the
// wake left in judge_wake_moves, so a run cut short is made good by the cron.

import { forumHref, type MiniBoardItem } from "@hb/contracts";
import type { ApiBindings } from "../env";
import { readMiniSettings, TIME_TO_ASK_MS } from "./mini";
import { enqueue, NOTIFY_CHUNK, noticeStatement } from "./outbox";
import { hongbaoUrl, judgeWake } from "./templates";

/** Left to whoever ran it for this long, before the cron sees to it. */
const MISSED_MS = 60_000;

/** On the mini app's home for this long after it was told of. */
const JUST_TOLD_MS = 86_400_000;
const JUST_TOLD_MOST = 3;

/** In an order of chance: nobody is told first at every wake. */
function shuffled<T>(items: T[]) {
  const all = [...items];
  for (let at = all.length - 1; at > 0; at -= 1) {
    const other = Math.floor(Math.random() * (at + 1));
    [all[at], all[other]] = [all[other] as T, all[at] as T];
  }
  return all;
}

/** Whom one run, or one submission, has something for, and what. */
type Telling = {
  activityId: string;
  title: string;
  author: string;
  /** Which it is: the end of each one's key, and code_judge_people.notice. */
  key: string;
  /** SQL of `user_id, message`, each it is to notify; ?1 the 红包, ?2 `key`. */
  moves: string;
  /** SQL for whoever of them (`t`) is left to a newer word of it. */
  newer: string;
};

const OF_WAKE = {
  moves: `SELECT user_id, message FROM judge_wake_moves
    WHERE activity_id=?1 AND n=CAST(?2 AS INTEGER) AND notify=1`,
  newer: `EXISTS(SELECT 1 FROM judge_wake_moves l
    WHERE l.activity_id=?1 AND l.user_id=t.user_id AND l.n>CAST(?2 AS INTEGER) AND l.notify=1)
    OR ${newerWord()}`,
};

/** With hooks (docs/judge-hooks-design.md §7) a submission may tell them too. */
const OF_SUBMISSION = {
  moves: `SELECT m.user_id, COALESCE(m.message,j.message) AS message FROM code_judgment_moves m
    JOIN code_judgments j ON j.submission_row_id=m.submission_row_id
    WHERE m.activity_id=?1 AND m.submission_row_id=?2 AND m.notify=1`,
  newer: newerWord(),
};

/** With hooks the newest of all, a submission's or a run's, is kept. */
function newerWord() {
  return `EXISTS(SELECT 1 FROM code_judge_people q
    WHERE q.activity_id=?1 AND q.user_id=t.user_id AND q.notice<>?2)`;
}

/**
 * The 微通知 of a 红包's nth wake, once it is written. Any number of times
 * comes to the same, `notified_at` last. Never throws: one that failed is
 * the cron's (sendMissedWakeNotices).
 */
export async function sendWakeNotices(
  env: ApiBindings,
  activityId: string,
  n: number,
): Promise<void> {
  try {
    const wake = await env.DB.prepare(
      `SELECT a.title, u.username AS author
       FROM judge_wakes w JOIN activities a ON a.id=w.activity_id JOIN users u ON u.id=a.author_id
       WHERE w.activity_id=? AND w.n=? AND w.ran_at IS NOT NULL AND w.notified_at IS NULL`,
    )
      .bind(activityId, n)
      .first<{ title: string; author: string }>();
    if (!wake) return;
    // Text: a number is bound as 1.0.
    await tell(env, { activityId, ...wake, key: String(n), ...OF_WAKE });
    await env.DB.prepare(
      `UPDATE judge_wakes SET notified_at=?
       WHERE activity_id=? AND n=? AND ran_at IS NOT NULL AND notified_at IS NULL`,
    )
      .bind(Date.now(), activityId, n)
      .run();
  } catch (error) {
    console.error("notice.wake_failed", {
      activityId,
      n,
      error: String(error),
    });
  }
}

/**
 * The same of submissions, once they are written: those among these that
 * have something to tell someone (judge_notices_due, taken off last).
 */
export async function sendSubmissionNotices(
  env: ApiBindings,
  submissionRowIds: string[],
): Promise<void> {
  try {
    const { results } = await env.DB.prepare(
      `SELECT d.submission_row_id AS key, d.activity_id AS activityId, a.title, u.username AS author
       FROM judge_notices_due d JOIN activities a ON a.id=d.activity_id JOIN users u ON u.id=a.author_id
       WHERE d.submission_row_id IN (SELECT value FROM json_each(?)) ORDER BY d.created_at, d.rowid`,
    )
      .bind(JSON.stringify(submissionRowIds))
      .all<Omit<Telling, "moves" | "newer">>();
    for (const due of results) {
      await tell(env, { ...due, ...OF_SUBMISSION });
      await env.DB.prepare(
        "DELETE FROM judge_notices_due WHERE submission_row_id=?",
      )
        .bind(due.key)
        .run();
    }
  } catch (error) {
    console.error("notice.submission_failed", { error: String(error) });
  }
}

async function tell(
  env: ApiBindings,
  { activityId, title, author, key, moves, newer }: Telling,
) {
  const { noticesOn, kinds } = await readMiniSettings(env);
  if (!noticesOn || !kinds.judge) return;
  const now = Date.now();
  const people = await env.DB.prepare(
    `SELECT t.user_id AS userId, t.message FROM (${moves}) t
     WHERE NOT (${newer})
       AND EXISTS(SELECT 1 FROM mini_permits p WHERE p.user_id=t.user_id AND p.state='ready'
         AND p.reserved_for='judge:'||?1 AND p.expires_at>?3)`,
  )
    .bind(activityId, key, now + TIME_TO_ASK_MS)
    .all<{ userId: string; message: string }>();
  const notices = shuffled(people.results).map(({ userId, message }) => ({
    userId,
    kind: "judge_wake" as const,
    key: `judge:${activityId}:${userId}:${key}`,
    ...judgeWake(env, { activityId, title, author, message }),
  }));
  if (!notices.length) return;
  const statements = [
    // What an earlier one had for them and nobody was asked to send: this
    // takes its place. One a permit is held for (or went by) is left.
    // `+`: by each one's keys, not every queued notice of the site for each.
    env.DB.prepare(
      `UPDATE notifications SET status='skipped',reason='replaced',updated_at=?4 WHERE id IN (
         SELECT o.id FROM json_each(?1) j CROSS JOIN notifications o
           ON o.dedupe_key>='judge:'||?2||':'||j.value||':' AND o.dedupe_key<'judge:'||?2||':'||j.value||';'
         WHERE +o.status='queued' AND o.dedupe_key<>'judge:'||?2||':'||j.value||':'||?3
           AND NOT EXISTS(SELECT 1 FROM mini_permits p WHERE p.notice_id=o.id AND p.state<>'ready'))`,
    ).bind(
      JSON.stringify(notices.map(({ userId }) => userId)),
      activityId,
      key,
      now,
    ),
  ];
  for (let start = 0; start < notices.length; start += NOTIFY_CHUNK)
    statements.push(
      noticeStatement(env, notices.slice(start, start + NOTIFY_CHUNK), now),
    );
  await env.DB.batch(statements);
  // Those written by a run cut short before this are put on now too.
  const waiting = await env.DB.prepare(
    `SELECT o.id FROM (${moves}) t
     JOIN notifications o ON o.dedupe_key='judge:'||?1||':'||t.user_id||':'||?2
     WHERE o.status='queued' AND o.attempts=0
     ORDER BY o.rowid`,
  )
    .bind(activityId, key)
    .all<{ id: string }>();
  const ids = waiting.results.map(({ id }) => id);
  for (let start = 0; start < ids.length; start += NOTIFY_CHUNK)
    await enqueue(env, ids.slice(start, start + NOTIFY_CHUNK));
}

/**
 * Cron: wakes that ran, and submissions written, whose 微通知 were not seen
 * to, the oldest first.
 */
export async function sendMissedWakeNotices(
  env: ApiBindings,
  now = Date.now(),
): Promise<number> {
  const [missed, submitted] = await Promise.all([
    env.DB.prepare(
      `SELECT activity_id AS activityId, n FROM judge_wakes
       WHERE ran_at IS NOT NULL AND notified_at IS NULL AND ran_at<? ORDER BY ran_at, n LIMIT 50`,
    )
      .bind(now - MISSED_MS)
      .all<{ activityId: string; n: number }>(),
    env.DB.prepare(
      `SELECT submission_row_id AS id FROM judge_notices_due WHERE created_at<? ORDER BY created_at, activity_id LIMIT 50`,
    )
      .bind(now - MISSED_MS)
      .all<{ id: string }>(),
  ]);
  for (const { activityId, n } of missed.results)
    await sendWakeNotices(env, activityId, n);
  if (submitted.results.length > 0)
    await sendSubmissionNotices(
      env,
      submitted.results.map(({ id }) => id),
    );
  return missed.results.length + submitted.results.length;
}

/**
 * 刚通知你的红包, first on the mini app's home (docs/judge-wake-design.md
 * §4): the 社区's button under a 微通知 opens the app there, never at the
 * 红包 (it drops `?hb=`). As 公告, which every version since 0.3.0 shows; the
 * button leads to the 红包 on 红包站, where one submits.
 */
export async function justTold(
  env: ApiBindings,
  userId: string,
  now = Date.now(),
): Promise<MiniBoardItem[]> {
  // Its run may be on the mails still, the notice not yet written down as
  // sent: then the permit it went by says so. Told within the day, it was
  // written at most a few hours before that.
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.title, MAX(COALESCE(n.sent_at,n.updated_at)) AS at
     FROM notifications n JOIN activities a ON a.id=substr(n.dedupe_key,instr(n.dedupe_key,':')+1,36)
     WHERE n.user_id=?1 AND n.created_at>=?2-${JUST_TOLD_MS} AND n.kind IN ('judge_wake','judge_reminder')
       AND (n.status='sent' OR (n.status='queued' AND EXISTS(SELECT 1 FROM mini_permits p WHERE p.notice_id=n.id AND p.state='used')))
       AND COALESCE(n.sent_at,n.updated_at)>=?2
       AND a.ended_at IS NULL AND a.deleted_at IS NULL
     GROUP BY a.id ORDER BY at DESC LIMIT ${JUST_TOLD_MOST}`,
  )
    .bind(userId, now - JUST_TOLD_MS)
    .all<{ id: string; title: string }>();
  return results.map(({ id, title }) => ({
    id: `judge-${id}`,
    text: `刚通知你的红包：“${title}”`,
    button: {
      label: "打开红包",
      to: new URL(forumHref(hongbaoUrl(env, id))).pathname,
    },
  }));
}
