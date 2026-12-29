// 私信通知's outbox (docs/notification-design.md §2.3). Where something
// happens, notify() writes one row per event (its dedupe key makes a second
// one nothing) and puts its id on the notices queue. The queue's consumer
// decides at sending time: the kind turned off, no 隐私邮箱, not a
// privaterelay address, or (on Stage) not on the list are skipped; the rest
// go out in one SMTP session while the 社区's mailbox has allowance left,
// then by Cloudflare's 发信 while its month's has, then fail (§2.5). The
// 站长 gets a row only while a 微通知 can tell them: the 社区 cannot mail an
// account itself. Those (docs/mini-app-design.md §11) go before any mail, to
// whoever has a permit that fits; the reminders people asked for go no other
// way.

import {
  isNoticeCategory,
  type NoticeAdminStats,
  type NoticeKind,
  type NoticePace,
} from "@hb/contracts";
import { emailAssociatedData } from "../auth/oauth";
import type { ApiBindings } from "../env";
import { startOfBeijingDay, startOfBeijingMonth } from "../runtime/day";
import { inMaintenanceMode } from "../runtime/maintenance-mode";
import { decryptString } from "../security/crypto";
import {
  type CloudflareMailer,
  cloudflareMailerOf,
  sendByCloudflare,
} from "./cloudflare";
import {
  endSquareWaits,
  type MiniText,
  practisesHere,
  readMiniSettings,
  sendByMini,
  sweepPermits,
} from "./mini";
import {
  type FallbackOutcome,
  type Mail,
  type MailChannel,
  type SmtpAccount,
  sendMails,
} from "./smtp";
import { squareEnding } from "./templates";

export type NoticeInput = {
  userId: string;
  kind: NoticeKind;
  /** One event, one key: "draw_won:<activity>:<user>". */
  key: string;
  subject: string;
  body: string;
  /** Said by the mini app instead, when one of their permits fits. */
  mini?: MiniText;
};

export type NoticeQueueMessage = { type: "notice.send"; id: string };

/** Notices written by one statement, and put on the queue at once. */
export const NOTIFY_CHUNK = 100;
/** A message is tried this many times before it is failed for good. */
export const NOTICE_MAX_ATTEMPTS = 5;
const RETRY_DELAYS_SECONDS = [60, 300, 900, 3600];
/** Tries more for a 微通知 whose answer was lost, before the mail. */
const MINI_TRIES = 2;
/**
 * Queued and this long past due without a try: put on the queue again
 * (cron). A queued row's updated_at is when it is due, so one waiting out
 * a retry's delay is not put on early (2026-12-02: rows waiting 15 or 60
 * minutes went again after 10, twice over, and used up their five tries in
 * 20 minutes).
 */
const STALE_MS = 10 * 60_000;
/** The 社区's mailbox counts its allowance over any 24 hours (§2.1). */
const LINUX_DO_WINDOW_MS = 86_400_000;
/**
 * A run starts no mail this long after it began on the mails: 微通知 wait
 * behind it, one batch going at a time, and someone's 判定器 has just told
 * them something (docs/judge-wake-design.md §4; 10 minutes before that). The
 * pace set in 网站管理 can keep 20 mails going for hours, and a consumer is
 * stopped at 15 minutes and its whole batch delivered again (sweep
 * 2026-11-21): the rest go back on the queue for when their turn comes.
 */
const SENDING_MS = 30_000;
/** The longest a queue message can be put off. */
const MAX_DELAY_SECONDS = 43_200;
/** What a mail went out by: a 微通知 (`mini`) keeps no mail waiting. */
const MAIL_CHANNELS: MailChannel[] = ["linux_do", "cloudflare"];
/** A message this early for its notice's next try is taken as in time. */
const EARLY_MS = 10_000;
/** Bodies are cleared after this; rows stay for their keys. */
const BODY_KEPT_MS = 30 * 86_400_000;
/**
 * How far past BODY_KEPT_MS the clearing looks back (sweep 2026-11-21):
 * reading from the oldest row cost more every day. The cron clears up to
 * 500 every 5 minutes, so rows longer past it were cleared long since (the
 * table dates from 2026-11-15: none had reached 30 days when this came
 * in). Should the cron ever stop for longer, one UPDATE without this bound
 * clears what it missed.
 */
const BODY_LOOKBACK_MS = 2 * 86_400_000;
const RELAY_DOMAIN = "@privaterelay.linux.do";
/**
 * The HTML part sent beside the text. The 社区 shows a mail's HTML as its
 * source; with none, or an empty one, it makes one of the text and shows
 * the body twice (Stage, 2026-11-15). One line says where the body is.
 */
const NOTICE_HTML = "<p>正文在下面的“正文文本”里。</p>";

function adminIds(env: ApiBindings) {
  return JSON.stringify(
    (env.ADMIN_LINUX_DO_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

export async function enqueue(
  env: ApiBindings,
  ids: string[],
  delaySeconds?: number,
) {
  if (!ids.length) return;
  const queue = env.NOTICE_QUEUE;
  if (!queue) return; // The cron puts them on later.
  await queue.sendBatch(
    ids.map((id) => ({
      body: { type: "notice.send", id } satisfies NoticeQueueMessage,
      ...(delaySeconds ? { delaySeconds } : {}),
    })),
  );
}

/** Each on the queue anew, for when its turn comes; false: none was put on. */
async function putOff(
  env: ApiBindings,
  waits: { id: string; delay: number }[],
) {
  if (!waits.length) return true;
  if (!env.NOTICE_QUEUE) return false;
  try {
    await env.NOTICE_QUEUE.sendBatch(
      waits.map(({ id, delay }) => ({
        body: { type: "notice.send", id } satisfies NoticeQueueMessage,
        delaySeconds: delay,
      })),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes these notices (at most NOTIFY_CHUNK), each once by its key; its
 * RETURNING says which were new.
 */
export function noticeStatement(
  env: ApiBindings,
  inputs: NoticeInput[],
  now: number,
) {
  const rows = inputs.map((notice) => ({
    id: `nt_${crypto.randomUUID()}`,
    userId: notice.userId,
    kind: notice.kind,
    key: notice.key.slice(0, 300),
    subject: notice.subject.slice(0, 200),
    body: notice.body.slice(0, 4000),
    mini: notice.mini ? JSON.stringify(notice.mini) : null,
  }));
  return env.DB.prepare(
    `INSERT INTO notifications (id,user_id,kind,dedupe_key,subject,body,mini,status,attempts,created_at,updated_at)
     SELECT json_extract(j.value,'$.id'),u.id,json_extract(j.value,'$.kind'),json_extract(j.value,'$.key'),
       json_extract(j.value,'$.subject'),json_extract(j.value,'$.body'),json_extract(j.value,'$.mini'),'queued',0,?2,?2
     FROM json_each(?1) j JOIN users u ON u.id=json_extract(j.value,'$.userId')
     WHERE NOT (u.provider='linux_do' AND u.external_id IN (SELECT value FROM json_each(?3)))
       OR (json_extract(j.value,'$.mini') IS NOT NULL
         AND EXISTS(SELECT 1 FROM mini_permits p WHERE p.user_id=u.id AND p.state='ready' AND p.expires_at>?2))
     ORDER BY j.key
     ON CONFLICT(dedupe_key) DO NOTHING RETURNING id`,
  ).bind(JSON.stringify(rows), now, adminIds(env));
}

/**
 * Writes these notices and queues them. Never throws: a notice is never
 * worth failing what it tells of. True once every one of them is written:
 * a chunk that cannot be is tried twice and does not stop the next, and
 * what is written and not queued, the cron queues (sweepNotices).
 */
export async function notify(
  env: ApiBindings,
  input: NoticeInput | NoticeInput[],
): Promise<boolean> {
  const inputs = Array.isArray(input) ? input : [input];
  const now = Date.now();
  let all = true;
  const failed = (error: unknown) =>
    console.error("notice.enqueue_failed", {
      kinds: [...new Set(inputs.map((notice) => notice.kind))],
      error: String(error),
    });
  for (let start = 0; start < inputs.length; start += NOTIFY_CHUNK) {
    const chunk = inputs.slice(start, start + NOTIFY_CHUNK);
    // One statement a chunk (no batch): its RETURNING says which were new.
    const write = () => noticeStatement(env, chunk, now).all<{ id: string }>();
    try {
      // The first written all the same, its answer lost: none is new to the
      // second, and the cron queues them.
      const inserted = await write().catch(write);
      await enqueue(
        env,
        inserted.results.map((row) => row.id),
      ).catch(failed);
    } catch (error) {
      all = false;
      failed(error);
    }
  }
  return all;
}

export function isNoticeMessage(value: unknown): value is NoticeQueueMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "notice.send" &&
    "id" in value &&
    typeof value.id === "string" &&
    /^nt_[a-f0-9-]{36}$/.test(value.id)
  );
}

export function smtpAccountOf(env: ApiBindings): SmtpAccount | null {
  const user = env.NOTICE_SMTP_USER?.trim();
  const password = env.NOTICE_SMTP_TOKEN?.trim();
  if (!user || !password) return null;
  let domain = "hb.lafi.sh";
  try {
    if (env.APP_ORIGIN) domain = new URL(env.APP_ORIGIN).hostname;
  } catch {}
  return {
    host: env.NOTICE_SMTP_HOST?.trim() || "mail.linux.do",
    port: Number(env.NOTICE_SMTP_PORT) || 465,
    user,
    password,
    domain,
    fromName: "红包站",
  };
}

/** Before 网站管理 has set it (migrations 0067 and 0077 set these too). */
const DEFAULT_PACE = {
  anyGapSeconds: 20,
  samePersonGapSeconds: 20,
  linuxDoDailyCap: 50,
  cloudflareMonthlyCap: 3000,
};

/**
 * How far apart mails go and how many each way may send, as the 站长 set
 * it in 网站管理 → 设置.
 */
export async function readNoticePace(env: ApiBindings): Promise<NoticePace> {
  const row = await env.DB.prepare(
    `SELECT version, any_gap_seconds, same_person_gap_seconds, linux_do_daily_cap,
      cloudflare_monthly_cap, updated_at FROM notice_settings WHERE id='global'`,
  ).first<{
    version: number;
    any_gap_seconds: number;
    same_person_gap_seconds: number;
    linux_do_daily_cap: number;
    cloudflare_monthly_cap: number;
    updated_at: number;
  }>();
  return row
    ? {
        version: row.version,
        anyGapSeconds: row.any_gap_seconds,
        samePersonGapSeconds: row.same_person_gap_seconds,
        linuxDoDailyCap: row.linux_do_daily_cap,
        cloudflareMonthlyCap: row.cloudflare_monthly_cap,
        updatedAt: new Date(row.updated_at).toISOString(),
      }
    : { version: 0, ...DEFAULT_PACE, updatedAt: new Date(0).toISOString() };
}

/**
 * How many each way has sent (§2.5): the 社区's mailbox over the last 24
 * hours, Cloudflare's 发信 since this month began in Beijing.
 */
export async function noticeUsage(env: ApiBindings, now = Date.now()) {
  const count = (channel: MailChannel, since: number) =>
    env.DB.prepare(
      `SELECT count(*) AS n FROM notifications WHERE channel=? AND sent_at>=?`,
    )
      .bind(channel, since)
      .first<{ n: number }>()
      .then((row) => row?.n ?? 0);
  const [linuxDo, cloudflare] = await Promise.all([
    count("linux_do", now - LINUX_DO_WINDOW_MS),
    count("cloudflare", startOfBeijingMonth(now)),
  ]);
  return { linuxDo, cloudflare };
}

/**
 * The other way (§2.5): Cloudflare's 发信 while its month's allowance
 * lasts and it has not said its day is full; then every mail fails for
 * good, as one that neither way may send.
 */
function cloudflareFallback(
  mailer: CloudflareMailer | null,
  left: number,
  send: typeof sendByCloudflare,
): (mail: Mail) => Promise<FallbackOutcome> {
  let remaining = mailer ? left : 0;
  let full = mailer
    ? "社区邮箱和 Cloudflare 本月的发信额度都用完了"
    : "社区邮箱的发信额度用完了，Cloudflare 发信没有配置";
  return async (mail) => {
    if (!mailer || remaining <= 0)
      return { ok: false, permanent: true, reason: full };
    const outcome = await send(mailer, mail);
    if (outcome.ok) remaining -= 1;
    else if ("dayFull" in outcome) {
      remaining = 0;
      full = `社区邮箱的发信额度用完了，Cloudflare 今天的也用完了（${outcome.reason}）`;
      return { ok: false, permanent: true, reason: full };
    }
    return outcome;
  };
}

/**
 * The order a batch goes in: everyone's first mail, then their second, so
 * no one waits behind another's; oldest first within each round.
 */
export function paced<T extends { userId: string }>(items: T[]) {
  const round = new Map<string, number>();
  return items
    .map((item, index) => {
      const turn = round.get(item.userId) ?? 0;
      round.set(item.userId, turn + 1);
      return { item, turn, index };
    })
    .sort((a, b) => a.turn - b.turn || a.index - b.index)
    .map(({ item }) => item);
}

/** Stage sends only to these LINUX DO ids; unset elsewhere means everyone. */
function allowedIds(env: ApiBindings) {
  const list = env.NOTICE_ALLOWED_LINUX_DO_IDS?.trim();
  if (!list) return env.APP_ENV === "staging" ? new Set<string>() : null;
  return new Set(list.split(",").map((id) => id.trim()));
}

type Row = {
  id: string;
  user_id: string;
  kind: string;
  subject: string;
  body: string;
  mini: string | null;
  attempts: number;
  /** When its next try is due (a queued row's updated_at). */
  due: number;
  provider: string;
  external_id: string;
  email_ciphertext: string | null;
  enabled: number | null;
};

async function addressOf(env: ApiBindings, row: Row) {
  if (!row.email_ciphertext) return null;
  try {
    return await decryptString(
      row.email_ciphertext,
      env,
      emailAssociatedData(row.provider, row.external_id),
    );
  } catch {
    return null;
  }
}

type Decision = { id: string; send: Mail } | { id: string; skip: string };

/** Kinds no longer sent: rows still queued from before stop here. */
const RETIRED = new Set(["claim_converted"]);

async function decide(env: ApiBindings, row: Row): Promise<Decision> {
  if (RETIRED.has(row.kind)) return { id: row.id, skip: "retired" };
  if (isNoticeCategory(row.kind) && row.enabled === 0)
    return { id: row.id, skip: "off" };
  const allowed = allowedIds(env);
  if (allowed && !(row.provider === "linux_do" && allowed.has(row.external_id)))
    return { id: row.id, skip: "not_allowed" };
  if (
    row.provider === "linux_do" &&
    (JSON.parse(adminIds(env)) as string[]).includes(row.external_id)
  )
    return { id: row.id, skip: "owner" };
  const to = await addressOf(env, row);
  if (!to) return { id: row.id, skip: "no_email" };
  if (!to.toLowerCase().endsWith(RELAY_DOMAIN))
    return { id: row.id, skip: "not_relay" };
  return {
    id: row.id,
    send: {
      id: row.id,
      to,
      subject: row.subject,
      text: row.body,
      html: NOTICE_HTML,
    },
  };
}

/** Posts to the 社区 at once: a run may hold only six connections open. */
const MINI_AT_ONCE = 5;

/**
 * What the mini app did with each row that can go that way: told it, asks
 * again later, leaves it to the mail, or, for one that is never mailed,
 * ended there (`none`: 测试页's; `failed`: a reminder they asked for, and
 * see on /notifications that it did not reach them). A kind turned off by
 * them, or 微通知 turned off, is left as it was. Whoever Stage may not
 * write to is told by one to practise with alone, which reaches nobody.
 */
async function byMini(env: ApiBindings, rows: Row[], fetcher: typeof fetch) {
  const told = new Map<string, "sent" | "again" | "mail" | "none" | "failed">();
  const candidates = rows.filter((row) => row.mini !== null);
  if (!candidates.length) return told;
  const settings = await readMiniSettings(env).catch(() => null);
  const allowed = allowedIds(env);
  const tell = async (row: Row) => {
    const mini = JSON.parse(row.mini ?? "null") as MiniText;
    const test = mini.permitId !== undefined;
    told.set(row.id, test ? "none" : mini.only ? "failed" : "mail");
    // Not known whether it is on: it waits, as one the 社区 may have already
    // must not be mailed too.
    if (!test && !settings) {
      told.set(row.id, "again");
      return;
    }
    const practice = !test && Boolean(allowed && !allowed.has(row.external_id));
    if (
      !test &&
      ((isNoticeCategory(row.kind) && row.enabled === 0) ||
        (practice && !practisesHere(env)))
    )
      return;
    const on =
      test ||
      (settings?.noticesOn && mini.kind !== null && settings.kinds[mini.kind]);
    // Turned off since it was written: not sent, and not a failure.
    if (!on && mini.only) told.set(row.id, "none");
    try {
      // With no mail to fall back on, it is asked for as long as a mail is.
      const mailed = !test && !mini.only && "send" in (await decide(env, row));
      const outcome = await sendByMini(
        env,
        {
          id: row.id,
          userId: row.user_id,
          mini,
          last: row.attempts >= (mailed ? MINI_TRIES : NOTICE_MAX_ATTEMPTS - 1),
          heldOnly: !on,
          practice,
        },
        fetcher,
      );
      if ("again" in outcome) told.set(row.id, "again");
      else if (outcome.sent) told.set(row.id, "sent");
    } catch (error) {
      // It may have gone: the same permit is asked again, not the mail yet.
      if (row.attempts < NOTICE_MAX_ATTEMPTS) told.set(row.id, "again");
      console.error("notice.mini_failed", { id: row.id, error: String(error) });
    }
  };
  // One person's go one after another: a try may hold two of their permits.
  const people = [...new Set(candidates.map((row) => row.user_id))];
  for (let at = 0; at < people.length; at += MINI_AT_ONCE)
    await Promise.all(
      people.slice(at, at + MINI_AT_ONCE).map(async (userId) => {
        for (const row of candidates)
          if (row.user_id === userId) await tell(row);
      }),
    );
  return told;
}

function retryDelay(attempts: number) {
  return (
    RETRY_DELAYS_SECONDS[
      Math.min(attempts - 1, RETRY_DELAYS_SECONDS.length - 1)
    ] ?? 3600
  );
}

function delayUntil(due: number) {
  return Math.min(
    MAX_DELAY_SECONDS,
    Math.max(1, Math.ceil((due - Date.now()) / 1000)),
  );
}

/**
 * The notices queue's consumer: one SMTP session for the batch. Each mail
 * is written down as sent the moment it has gone; the rest at the end. Acks
 * what is done (sent, skipped, failed for good); retries the rest later.
 */
export async function handleNoticeBatch(
  batch: MessageBatch<unknown>,
  env: ApiBindings,
  send: typeof sendMails = sendMails,
  sendOther: typeof sendByCloudflare = sendByCloudflare,
  miniFetch: typeof fetch = fetch,
) {
  // 维护模式: nothing writes, so every message waits.
  if (inMaintenanceMode(env)) {
    for (const message of batch.messages) message.retry({ delaySeconds: 300 });
    return;
  }
  const messages = new Map<string, Message<unknown>>();
  for (const message of batch.messages) {
    if (isNoticeMessage(message.body)) messages.set(message.body.id, message);
    else message.ack();
  }
  if (!messages.size) return;
  const ids = [...messages.keys()];
  let rows: Row[];
  try {
    rows = (
      await env.DB.prepare(
        `SELECT n.id,n.user_id,n.kind,n.subject,n.body,n.mini,n.attempts,n.updated_at AS due,u.provider,u.external_id,u.email_ciphertext,s.enabled
         FROM notifications n JOIN users u ON u.id=n.user_id
         LEFT JOIN notification_settings s ON s.user_id=n.user_id AND s.category=n.kind
         WHERE n.id IN (SELECT value FROM json_each(?)) AND n.status='queued'
         ORDER BY n.created_at`,
      )
        .bind(JSON.stringify(ids))
        .all<Row>()
    ).results;
  } catch {
    for (const message of messages.values())
      message.retry({ delaySeconds: 60 });
    return;
  }
  // Tried already and not due again: another message of the same notice (the
  // cron's, or one delivered twice). Its own comes at its time, or the cron
  // sees to it; tried now, five of these would use up an hour's tries.
  rows = rows.filter(
    (row) => row.attempts === 0 || row.due <= Date.now() + EARLY_MS,
  );
  // Already done (a second delivery), or gone.
  const found = new Set(rows.map((row) => row.id));
  for (const [id, message] of messages) if (!found.has(id)) message.ack();

  const now = Date.now();
  // 微通知 first; only what none of them told goes on to the mail.
  const told = await byMini(env, rows, miniFetch);
  const decisions = await Promise.all(
    rows.flatMap((row): Promise<Decision>[] => {
      const done = told.get(row.id);
      if (!done || done === "mail") return [decide(env, row)];
      return done === "none"
        ? [Promise.resolve({ id: row.id, skip: "no_permit" })]
        : [];
    }),
  );
  const account = smtpAccountOf(env);
  const mailer = cloudflareMailerOf(env);
  const local = env.APP_ENV === "local" || env.APP_ENV === "test";
  const userOf = new Map(rows.map((row) => [row.id, row.user_id]));
  const mails = paced(
    decisions.flatMap((decision) =>
      "send" in decision
        ? [{ ...decision.send, userId: userOf.get(decision.id) ?? "" }]
        : [],
    ),
  );
  const statements: D1PreparedStatement[] = [];
  const ended = (
    id: string,
    status: "sent" | "skipped" | "failed",
    reason: string | null,
    at = now,
    via: MailChannel | "mini" | null = null,
  ) =>
    env.DB.prepare(
      `UPDATE notifications SET status=?,reason=?,attempts=attempts+?,updated_at=?,sent_at=?,channel=? WHERE id=? AND status='queued'`,
    ).bind(
      status,
      reason,
      status === "skipped" ? 0 : 1,
      at,
      status === "sent" ? at : null,
      status === "sent" ? via : null,
      id,
    );
  const finish = (...end: Parameters<typeof ended>) =>
    statements.push(ended(...end));
  for (const decision of decisions)
    if ("skip" in decision) finish(decision.id, "skipped", decision.skip);

  const retries: { id: string; delay: number }[] = [];
  /** Not tried, their turn yet to come: put on the queue anew. */
  const waits: { id: string; delay: number }[] = [];
  for (const row of rows) {
    const done = told.get(row.id);
    if (done === "sent") finish(row.id, "sent", null, Date.now(), "mini");
    if (done === "failed")
      finish(row.id, "failed", "没有可用的微通知，或社区没有收下");
    if (done !== "again") continue;
    const delay = retryDelay(row.attempts + 1);
    statements.push(
      env.DB.prepare(
        `UPDATE notifications SET attempts=attempts+1,reason='mini_no_answer',updated_at=? WHERE id=? AND status='queued'`,
      ).bind(Date.now() + delay * 1000, row.id),
    );
    retries.push({ id: row.id, delay });
  }
  if (mails.length && !account && !mailer) {
    // Local runs show what would go out; elsewhere nothing is set up yet.
    for (const mail of mails) {
      if (local) {
        console.log("notice.local", { to: mail.to, subject: mail.subject });
        finish(mail.id, "sent", "local");
      } else finish(mail.id, "skipped", "not_configured");
    }
  } else if (mails.length) {
    const attempts = new Map(rows.map((row) => [row.id, row.attempts]));
    const pace = await readNoticePace(env).catch(() => ({ ...DEFAULT_PACE }));
    // Counted before the run (the queue runs one batch at a time). Not
    // known: the whole batch waits, as a mail sent over the allowance or
    // failed under it would both be wrong.
    // Written first, too: with a database that reads and does not write, a
    // mail would go out again at every try, never noted as sent.
    const used = await env.DB.prepare(
      `UPDATE notifications SET updated_at=? WHERE id IN (SELECT value FROM json_each(?)) AND status='queued'`,
    )
      .bind(Date.now(), JSON.stringify(mails.map((mail) => mail.id)))
      .run()
      .then(() => noticeUsage(env))
      .catch(() => null);
    if (!used) {
      // What the mini app told already is written down all the same.
      if (statements.length) await env.DB.batch(statements).catch(() => {});
      for (const message of messages.values())
        message.retry({ delaySeconds: 60 });
      return;
    }
    // When each of them last got one (an earlier batch), and when anyone
    // did: the gap holds from one batch to the next as well.
    const [last, lastAny] = await Promise.all([
      env.DB.prepare(
        // By their own rows: left to choose, SQLite walks every sent one.
        `SELECT user_id, MAX(sent_at) AS at FROM notifications INDEXED BY notifications_user_created_idx
         WHERE user_id IN (SELECT value FROM json_each(?)) AND status='sent' GROUP BY user_id`,
      )
        .bind(JSON.stringify([...new Set(mails.map((mail) => mail.userId))]))
        .all<{ user_id: string; at: number }>()
        .then((result) => result.results)
        .catch(() => []),
      env.DB.prepare(
        `SELECT MAX(at) AS at FROM (${MAIL_CHANNELS.map(
          (channel) =>
            `SELECT MAX(sent_at) AS at FROM notifications WHERE channel='${channel}'`,
        ).join(" UNION ALL ")})`,
      )
        .first<{ at: number | null }>()
        .then((row) => row?.at ?? undefined)
        .catch(() => undefined),
    ]);
    const lastAt = new Map(last.map((row) => [row.user_id, row.at]));
    const lastSent = new Map<string, number>();
    for (const mail of mails) {
      const at = lastAt.get(mail.userId);
      if (at !== undefined) lastSent.set(mail.to, at);
    }
    const written = new Set<string>();
    const outcomes = await send(
      account,
      mails,
      undefined,
      {
        anyGapMs: pace.anyGapSeconds * 1000,
        samePersonGapMs: pace.samePersonGapSeconds * 1000,
        lastSent,
        lastAny,
      },
      {
        // From here: a slow answer to a 微通知 leaves the mails their time.
        stopAt: Date.now() + SENDING_MS,
        linuxDoLeft: Math.max(0, pace.linuxDoDailyCap - used.linuxDo),
        fallback: cloudflareFallback(
          mailer,
          Math.max(0, pace.cloudflareMonthlyCap - used.cloudflare),
          sendOther,
        ),
        // Written down the moment it has gone (sweep 2026-11-21), so a run
        // stopped later, or a failed write at its end, never sends it again.
        // Two tries; then the run stops, as more would only go out twice.
        onSent: async ({ id, at, via }) => {
          for (let tries = 0; tries < 2; tries += 1) {
            try {
              await ended(id, "sent", null, at, via).run();
              written.add(id);
              return true;
            } catch {}
          }
          return false;
        },
      },
    );
    // Rows let go of now, not when the run began: a queued row's updated_at
    // is when it is due, and the cron re-queues one 10 minutes past that.
    const done = Date.now();
    const later: { id: string; due: number }[] = [];
    for (const outcome of outcomes) {
      if (outcome.ok) {
        if (!written.has(outcome.id))
          finish(outcome.id, "sent", null, outcome.at, outcome.via);
        continue;
      }
      if ("due" in outcome) {
        // Not tried, so no try counted: back on the queue when it is due.
        later.push({ id: outcome.id, due: outcome.due });
        waits.push({ id: outcome.id, delay: delayUntil(outcome.due) });
        continue;
      }
      const tried = (attempts.get(outcome.id) ?? 0) + 1;
      if (outcome.permanent || tried >= NOTICE_MAX_ATTEMPTS) {
        finish(outcome.id, "failed", outcome.reason);
        continue;
      }
      const delay = retryDelay(tried);
      statements.push(
        env.DB.prepare(
          `UPDATE notifications SET attempts=attempts+1,reason=?,updated_at=? WHERE id=? AND status='queued'`,
        ).bind(outcome.reason, done + delay * 1000, outcome.id),
      );
      retries.push({ id: outcome.id, delay });
      console.log("notice.retry", { id: outcome.id, reason: outcome.reason });
    }
    if (later.length) {
      statements.push(
        env.DB.prepare(
          `UPDATE notifications SET updated_at=(SELECT json_extract(j.value,'$.due') FROM json_each(?1) j
             WHERE json_extract(j.value,'$.id')=notifications.id)
           WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(?1)) AND status='queued'`,
        ).bind(
          JSON.stringify(
            later.map((each) => ({
              id: each.id,
              due: Math.max(each.due, done),
            })),
          ),
        ),
      );
      console.log("notice.later", { count: later.length });
    }
  }
  try {
    if (statements.length) await env.DB.batch(statements);
  } catch {
    for (const message of messages.values())
      message.retry({ delaySeconds: 60 });
    return;
  }
  // As messages of their own, this one done with: retried, a mail behind
  // many others would use up the queue's tries by waiting alone, and then
  // wait for the cron (sweepNotices).
  if (!(await putOff(env, waits))) retries.push(...waits);
  const retried = new Map(retries.map((retry) => [retry.id, retry.delay]));
  for (const row of rows) {
    const message = messages.get(row.id);
    const delay = retried.get(row.id);
    if (delay === undefined) message?.ack();
    else message?.retry({ delaySeconds: delay });
  }
}

/**
 * Cron: notices still queued 10 minutes past due (no queue binding then,
 * or a message lost) go on the queue again, and bodies past 30 days are
 * cleared (those that got there in the last two days: earlier runs cleared
 * the rest).
 */
export async function sweepNotices(env: ApiBindings, now = Date.now()) {
  const stale = await env.DB.prepare(
    `SELECT id FROM notifications WHERE status='queued' AND updated_at<? ORDER BY updated_at LIMIT 100`,
  )
    .bind(now - STALE_MS)
    .all<{ id: string }>();
  const ids = stale.results.map((row) => row.id);
  if (ids.length) {
    await env.DB.prepare(
      `UPDATE notifications SET updated_at=? WHERE id IN (SELECT value FROM json_each(?)) AND status='queued'`,
    )
      .bind(now, JSON.stringify(ids))
      .run();
    await enqueue(env, ids);
  }
  const cutoff = now - BODY_KEPT_MS;
  await env.DB.prepare(
    `UPDATE notifications SET body='', mini=NULL WHERE id IN (SELECT id FROM notifications WHERE created_at>=? AND created_at<? AND body<>'' LIMIT 500)`,
  )
    .bind(cutoff - BODY_LOOKBACK_MS, cutoff)
    .run();
  await notify(
    env,
    (await endSquareWaits(env, now)).map(({ userId, permitId }) => ({
      userId,
      kind: "square_watch" as const,
      key: `square_watch:${permitId}:${userId}`,
      ...squareEnding(env, permitId),
    })),
  );
  await sweepPermits(env, now);
  return ids.length;
}

export async function noticeAdminStats(
  env: ApiBindings,
  now = Date.now(),
): Promise<NoticeAdminStats> {
  const [[counts, failures], used, pace] = await Promise.all([
    env.DB.batch([
      env.DB.prepare(
        `SELECT status, count(*) AS n FROM notifications WHERE created_at>=? GROUP BY status`,
      ).bind(startOfBeijingDay(now)),
      env.DB.prepare(
        `SELECT id,kind,subject,reason,created_at FROM notifications WHERE status='failed' ORDER BY created_at DESC LIMIT 20`,
      ),
    ]),
    noticeUsage(env, now),
    readNoticePace(env),
  ]);
  const today = { sent: 0, skipped: 0, failed: 0, queued: 0 };
  for (const row of (counts?.results ?? []) as { status: string; n: number }[])
    if (row.status in today) today[row.status as keyof typeof today] = row.n;
  return {
    today,
    configured: smtpAccountOf(env) !== null,
    usage: {
      linuxDo: {
        used: used.linuxDo,
        cap: pace.linuxDoDailyCap,
        configured: smtpAccountOf(env) !== null,
      },
      cloudflare: {
        used: used.cloudflare,
        cap: pace.cloudflareMonthlyCap,
        configured: cloudflareMailerOf(env) !== null,
      },
    },
    failures: (
      (failures?.results ?? []) as {
        id: string;
        kind: string;
        subject: string;
        reason: string | null;
        created_at: number;
      }[]
    ).map((row) => ({
      id: row.id,
      kind: row.kind,
      subject: row.subject,
      reason: row.reason,
      createdAt: new Date(row.created_at).toISOString(),
    })),
  };
}
