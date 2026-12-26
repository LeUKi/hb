import { applyD1Migrations, type D1Migration, env } from "cloudflare:test";
import {
  type AccountHistorySummary,
  ARCHIVE_DELAY_MS,
  encodeActivityEmoji,
  type ParticipationList,
} from "@hb/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import {
  endActivity,
  refreshActivityLifecycle,
} from "../src/activities/lifecycle";
import { registerForDraw } from "../src/activities/registration-service";
import { createActivity, openActivity } from "../src/activities/service";
import { app } from "../src/app";
import { stopCodeActivity } from "../src/judge/stop";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import {
  type Actor,
  actor,
  bindings,
  check,
  coded,
  give,
  judgeSettings,
  origin,
  plus,
  settings,
} from "./code-fixtures";
import { fish, MONEY, bindings as raiseBindings } from "./raise-fixtures";

// 我参与的 with the 代码判定红包 one has played and has no claim of (docs/
// multi-prize-design.md §4.1, 2026-12-27): only for who asks, the list, its
// counts and /me's by one rule.

const GAME = `export function judge(s) {
  const [verb, arg] = s.input.split(" ");
  const n = Number(arg ?? 0);
  if (verb === "add") return { add: n };
  if (verb === "cash") return { settle: true };
  return {};
}`;
const TESTS = JSON.stringify({
  tests: [{ name: "加", input: "add 10", expect: { pending: 10 } }],
});
const MINUTE = 60_000;

let admin: Actor;
let author: Actor;
let player: Actor;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  player = await actor();
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({ enabled: 1, daily_open_limit: 100 });
  await plus(author);
  await give(admin, author, "50.00");
  await check(author, GAME, TESTS);
});

async function open(title = "刮刮乐") {
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: { ...coded({}, { code: GAME, tests: TESTS }), title },
  });
  return openActivity(bindings, saved.id, author.id, saved.version);
}

/** A 口令红包 of the same sender's, claimed by the player: 1.00 🐟. */
async function classic(title: string) {
  const {
    judge: _judge,
    prompt: _prompt,
    ...base
  } = coded() as ReturnType<typeof coded> & { prompt?: string };
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: {
      ...base,
      title,
      participationMode: "password",
      passwords: ["一起玩红包吧"],
      money: { mode: "fixed", totalAmount: "2.00", count: 2 },
    } as ReturnType<typeof coded>,
  });
  await openActivity(bindings, saved.id, author.id, saved.version);
  await claimActivity(bindings, saved.id, player.id, {
    submissionId: crypto.randomUUID(),
    password: "一起玩红包吧",
  });
  await advanceAttemptCooldown(env.DB, player.id);
  return saved.id;
}

async function submit(activityId: string, input: string, who = player) {
  const result = await claimActivity(bindings, activityId, who.id, {
    submissionId: crypto.randomUUID(),
    participationMode: "code",
    input,
  });
  await advanceAttemptCooldown(env.DB, who.id);
  return result;
}

const get = (path: string, who = player) =>
  app.request(
    `${origin}/api${path}`,
    { headers: { Cookie: who.cookie } },
    {
      ...bindings,
      ADMIN_LINUX_DO_IDS: admin.externalId,
    },
  );
async function read<T>(path: string, who = player) {
  const response = await get(path, who);
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}
const list = (query = "", who = player) =>
  read<ParticipationList>(`/me/participations?played=1${query}`, who);
/** What a page or 小程序 from before these rows asks for. */
const oldList = (query = "") =>
  read<ParticipationList>(`/me/participations?type=all${query}`);
const summary = () => read<AccountHistorySummary>("/me/history-summary");

const titles = (page: ParticipationList) =>
  page.items.map((item) =>
    item.kind === "claim"
      ? item.claim.activity.title
      : item.kind === "played"
        ? item.played.activity.title
        : item.registration.activity.title,
  );

/** When their first submission was, as if so long ago. */
const began = (activityId: string, ago: number) =>
  env.DB.prepare(
    "UPDATE code_judge_people SET first_at=? WHERE activity_id=? AND user_id=?",
  )
    .bind(Date.now() - ago, activityId, player.id)
    .run();
const claimedAgo = (activityId: string, ago: number) =>
  env.DB.prepare(
    "UPDATE claims SET claimed_at=? WHERE activity_id=? AND user_id=?",
  )
    .bind(Date.now() - ago, activityId, player.id)
    .run();

/** So many more like it, nothing pending, each two a minute further back. */
async function copies(of: string, count: number) {
  const guard = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE name='activity_code_insert_guard'",
  ).first<string>("sql");
  await env.DB.prepare("DROP TRIGGER activity_code_insert_guard").run();
  const columns = async (table: string, change: Record<string, string>) => {
    const { results } = await env.DB.prepare(
      `SELECT name FROM pragma_table_info('${table}')`,
    ).all<{ name: string }>();
    return {
      names: results.map(({ name }) => `"${name}"`).join(","),
      values: results.map(({ name }) => change[name] ?? `"${name}"`).join(","),
    };
  };
  const [row, code, part] = await Promise.all([
    columns("activities", { id: "?1", creation_request_id: "?1" }),
    columns("activity_code", { activity_id: "?1" }),
    columns("code_judge_people", {
      activity_id: "?1",
      first_at: "first_at-?3*60000",
    }),
  ]);
  for (let index = 0; index < count; index++) {
    const id = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO activities (${row.names}) SELECT ${row.values} FROM activities WHERE id=?2`,
      ).bind(id, of),
      env.DB.prepare(
        `INSERT INTO activity_code (${code.names}) SELECT ${code.values} FROM activity_code WHERE activity_id=?2`,
      ).bind(id, of),
      env.DB.prepare(
        `INSERT INTO code_judge_people (${part.names}) SELECT ${part.values} FROM code_judge_people WHERE activity_id=?2`,
      ).bind(id, of, Math.ceil((index + 1) / 2)),
    ]);
  }
  await env.DB.prepare(guard ?? "").run();
}

/** As the ones opened before protocol 5 are kept (activity_code.protocol). */
async function beforeFive(activityId: string) {
  // Nothing changes it once open.
  const guard = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE name='activity_code_update_guard'",
  ).first<string>("sql");
  await env.DB.prepare("DROP TRIGGER activity_code_update_guard").run();
  await env.DB.prepare(
    "UPDATE activity_code SET protocol=4 WHERE activity_id=?",
  )
    .bind(activityId)
    .run();
  await env.DB.prepare(guard ?? "").run();
}

/** The list, its counts and /me's, all saying the same. */
async function agrees(all: number) {
  const page = await list();
  const counts = await summary();
  expect(page.total).toBe(all);
  expect(page.statusCounts?.all).toBe(all);
  expect(page.items).toHaveLength(all);
  expect(counts.participatedCount + (counts.playedCount ?? 0)).toBe(all);
  // An older page's number beside its own list.
  const before = await oldList();
  expect(before.items.map((item) => item.kind)).not.toContain("played");
  expect(before.total).toBe(before.items.length);
  expect(before.statusCounts?.all).toBe(before.items.length);
  expect(counts.participatedCount).toBe(before.items.length);
  return page;
}

describe("我参与的: a 代码判定红包 one has played", () => {
  it("is there from the first submission, among the others by when they began, for who asks", async () => {
    const later = await classic("后领的");
    const game = await open();
    const earlier = await classic("先领的");
    await submit(game.id, "add 30");
    await claimedAgo(earlier, 30 * MINUTE);
    await began(game.id, 20 * MINUTE);
    await claimedAgo(later, 10 * MINUTE);
    const page = await agrees(3);
    expect(titles(page)).toEqual(["后领的", "刮刮乐", "先领的"]);
    expect(page.items[1]).toMatchObject({
      kind: "played",
      played: {
        id: game.id,
        activity: {
          id: game.id,
          title: "刮刮乐",
          participationMode: "code",
          funding: "balance",
          status: "active",
          author: { id: author.id },
        },
        pending: "0.30",
        settled: false,
      },
    });
    // A later submission moves what is pending, not where it is.
    await submit(game.id, "add 5");
    const next = await agrees(3);
    expect(titles(next)).toEqual(titles(page));
    expect(next.items[1]).toMatchObject({ played: { pending: "0.35" } });
    // Someone else's list has none of it, its sender's neither.
    for (const other of [await actor(), author])
      expect((await list("", other)).items).toEqual([]);
  });

  it("stays when settled with nothing, and is the claim alone once settled with a prize", async () => {
    const nothing = await open("什么都没有");
    await submit(nothing.id, "look");
    expect((await agrees(1)).items[0]).toMatchObject({
      played: { pending: "0.00", settled: false },
    });
    await submit(nothing.id, "cash");
    expect((await agrees(1)).items[0]).toMatchObject({
      kind: "played",
      played: { pending: "0.00", settled: true },
    });

    const prize = await open("中了的");
    await submit(prize.id, "add 40");
    expect((await agrees(2)).items[0]).toMatchObject({
      played: { pending: "0.40" },
    });
    // Not theirs yet: in no sum.
    expect(await summary()).toMatchObject({
      participatedCount: 0,
      playedCount: 2,
      receivedAmount: "0.00",
      pendingAmount: "0.00",
      pendingCount: 0,
    });
    await submit(prize.id, "cash");
    const page = await agrees(2);
    expect(page.items[0]).toMatchObject({
      kind: "claim",
      claim: { amount: "0.40", activity: { id: prize.id } },
    });
    expect(await summary()).toMatchObject({
      participatedCount: 1,
      playedCount: 1,
      receivedAmount: "0.40",
    });
  });

  it("never says 没有领到 of a prize settled while the list is read", async () => {
    const game = await open();
    await submit(game.id, "add 40");
    const prepare = env.DB.prepare.bind(env.DB);
    let settled = false;
    // Between the rows and what is pending of them, the 红包 settles theirs.
    vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
      const statement = prepare(sql);
      if (settled || !/ from "code_judge_people" inner join/.test(sql))
        return statement;
      settled = true;
      const late = (one: D1PreparedStatement): D1PreparedStatement =>
        new Proxy(one, {
          get(target, name) {
            if (name === "bind")
              return (...values: unknown[]) => late(target.bind(...values));
            if (name !== "raw" && name !== "all")
              return Reflect.get(target, name);
            return async () => {
              await submit(game.id, "cash");
              return target[name]();
            };
          },
        });
      return late(statement);
    });
    let page: ParticipationList;
    try {
      page = await list();
    } finally {
      vi.restoreAllMocks();
    }
    expect(settled).toBe(true);
    expect(page.items).toMatchObject([
      { kind: "played", played: { pending: "0.40", settled: false } },
    ]);
    expect((await list()).items).toMatchObject([
      { kind: "claim", claim: { amount: "0.40" } },
    ]);
  });

  it("is settled as the 红包 ends, and its 红包 opens whatever its state", async () => {
    const game = await open();
    const other = await open("没加过钱的");
    await submit(game.id, "add 30");
    await submit(other.id, "look");
    expect(await list("&status=active")).toMatchObject({ total: 2 });
    expect(await list("&status=finished")).toMatchObject({
      total: 0,
      items: [],
      statusCounts: { all: 2, active: 2, ended: 0, archived: 0 },
    });
    const opens = async (id: string, status: string) =>
      expect(await read(`/activities/${id}`)).toMatchObject({
        activity: { id, status },
      });
    await opens(other.id, "active");
    // Past its deadline, nobody settled yet: still 待结算, of 已结束.
    for (const { id } of [game, other])
      await env.DB.prepare("UPDATE activities SET deadline=? WHERE id=?")
        .bind(Date.now() - 1000, id)
        .run();
    expect(await list("&status=finished")).toMatchObject({
      total: 2,
      statusCounts: { active: 0, ended: 2 },
    });
    expect((await list("&status=finished&q=刮刮乐")).items[0]).toMatchObject({
      played: {
        pending: "0.30",
        settled: false,
        activity: { status: "ended" },
      },
    });
    await opens(other.id, "ended");
    for (const { id } of [game, other])
      await refreshActivityLifecycle(bindings, id);
    const settled = await agrees(2);
    expect(settled.items.map((item) => item.kind).sort()).toEqual([
      "claim",
      "played",
    ]);
    expect(settled.items.find((item) => item.kind === "played")).toMatchObject({
      played: { id: other.id, settled: true },
    });
    // Archived, and one the 站长 stopped or its sender ended.
    await env.DB.prepare(
      "UPDATE activities SET ended_at=ended_at-?1 WHERE id=?2",
    )
      .bind(ARCHIVE_DELAY_MS, other.id)
      .run();
    await refreshActivityLifecycle(bindings, other.id);
    expect(await list("&status=archived")).toMatchObject({
      total: 1,
      items: [{ played: { id: other.id, activity: { status: "archived" } } }],
    });
    await opens(other.id, "archived");
    const stopped = await open("停用的");
    await submit(stopped.id, "look");
    await stopCodeActivity(bindings, stopped.id, admin.id);
    const ended = await open("提前结束的");
    await submit(ended.id, "look");
    await endActivity(bindings, ended.id, author.id, ended.version);
    for (const { id } of [stopped, ended]) await opens(id, "ended");
    await agrees(4);
  });

  it("is none of 还没到账", async () => {
    const game = await open();
    await submit(game.id, "add 30");
    expect(await list("&payout=waiting")).toMatchObject({
      total: 0,
      items: [],
      statusCounts: { all: 1, active: 1 },
    });
  });

  it("is found by title, 红包作者 and link, and kept by the reward filter as claims are", async () => {
    const game = await open("刮刮乐第二期");
    await submit(game.id, "add 30");
    await submit((await open("猜数字")).id, "look");
    await env.DB.prepare(
      "UPDATE users SET display_name='小满', username='xiaoman' WHERE id=?",
    )
      .bind(author.id)
      .run();
    const found = async (q: string) => {
      const page = await list(`&q=${encodeURIComponent(q)}`);
      expect(page.total).toBe(page.items.length);
      expect(page.statusCounts?.all).toBe(page.items.length);
      return titles(page).sort();
    };
    expect(await found("第二期")).toEqual(["刮刮乐第二期"]);
    expect(await found("小满")).toEqual(["刮刮乐第二期", "猜数字"]);
    expect(await found("@XiaoMan")).toHaveLength(2);
    for (const link of [
      game.id,
      `${origin}/🧧/${encodeActivityEmoji(game.id)}`,
    ])
      expect(await found(link)).toEqual(["刮刮乐第二期"]);
    expect(await found("没有这个")).toEqual([]);
    expect(await list("&type=ldc")).toMatchObject({ total: 2 });
    for (const type of ["fixed", "random", "timed_draw"])
      expect(await list(`&type=${type}`)).toMatchObject({
        total: 0,
        items: [],
        statusCounts: { all: 0 },
      });
  });

  it("has no part in one of an earlier protocol, where who never passed took nothing", async () => {
    const game = await open();
    await submit(game.id, "look");
    await agrees(1);
    await beforeFive(game.id);
    await agrees(0);
  });

  it("counts every filter as long as its list, each row once, and gives an older page what it had", async () => {
    // Every kind at once, past one page of them. (None is deleted: the
    // database lets no 红包 go that has opened.)
    const draws = await createActivity(raiseBindings, author.id, {
      requestId: crypto.randomUUID(),
      activity: {
        ...fish(MONEY.draw("2.00", 2), { allowRaise: false }),
        title: "限时开奖",
      },
    });
    await openActivity(raiseBindings, draws.id, author.id, draws.version);
    await registerForDraw(raiseBindings, draws.id, player.id, {
      submissionId: crypto.randomUUID(),
      password: "RaisePassword",
    });
    await advanceAttemptCooldown(env.DB, player.id);
    await classic("领到的");
    const over = await classic("领到的，过期了");
    const pending = await open("待结算的");
    await submit(pending.id, "add 10");
    const nothing = await open("什么都没有的");
    await submit(nothing.id, "look");
    await copies(nothing.id, 18);
    const zero = await open("结算是 0 的");
    await submit(zero.id, "cash");
    const prize = await open("结算到金额的");
    await submit(prize.id, "add 20");
    await submit(prize.id, "cash");
    const ended = await open("过期了，还没结算的");
    await submit(ended.id, "add 10");
    const old = await open("第 4 版的");
    await submit(old.id, "look");
    await beforeFive(old.id);
    const passed = await open("第 4 版通过了的");
    await submit(passed.id, "add 20");
    await submit(passed.id, "cash");
    await beforeFive(passed.id);
    for (const id of [over, ended.id])
      await env.DB.prepare("UPDATE activities SET deadline=? WHERE id=?")
        .bind(Date.now() - 1000, id)
        .run();

    const idOf = (item: ParticipationList["items"][number]) =>
      item.kind === "claim"
        ? item.claim.activity.id
        : item.kind === "played"
          ? item.played.activity.id
          : item.registration.activity.id;
    const all = async (query: string) => {
      const items: ParticipationList["items"] = [];
      let cursor: string | null = null;
      let first: ParticipationList | undefined;
      do {
        const page: ParticipationList = await read<ParticipationList>(
          `/me/participations?${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        );
        first ??= page;
        items.push(...page.items);
        expect(page.total, query).toBe(first.total);
        cursor = page.nextCursor;
      } while (cursor);
      expect(items, query).toHaveLength(first.total);
      expect(new Set(items.map(idOf)).size, query).toBe(items.length);
      return { items, counts: first.statusCounts };
    };
    const kinds = (items: ParticipationList["items"]) => {
      const found = { registration: 0, claim: 0, played: 0 };
      for (const item of items) found[item.kind]++;
      return found;
    };
    for (const type of ["all", "ldc", "fixed", "random", "timed_draw"])
      for (const q of ["", "&q=的"]) {
        const lists = new Map<string, ParticipationList["items"]>();
        for (const status of [
          "all",
          "active",
          "finished",
          "ended",
          "archived",
        ]) {
          const query = `type=${type}&status=${status}${q}`;
          const now = await all(`played=1&${query}`);
          const before = await all(query);
          // What an older page asks for has the same rows but those, as they
          // were, and counts them alone.
          expect(before.items, query).toEqual(
            now.items.filter((item) => item.kind !== "played"),
          );
          lists.set(status, now.items);
          for (const { counts, list } of [
            { counts: now.counts, list: now.items },
            { counts: before.counts, list: before.items },
          ])
            expect(
              status === "all"
                ? counts?.all
                : status === "finished"
                  ? (counts?.ended ?? 0) + (counts?.archived ?? 0)
                  : counts?.[status as "active" | "ended" | "archived"],
              query,
            ).toBe(list.length);
        }
        // 进行中 and 已结束 are 全部 between them.
        const ids = (status: string) => (lists.get(status) ?? []).map(idOf);
        expect([...ids("active"), ...ids("finished")].sort()).toEqual(
          ids("all").sort(),
        );
      }
    const everything = await all("played=1");
    expect(kinds(everything.items)).toEqual({
      registration: 1,
      claim: 4,
      played: 22,
    });
    expect(everything.items.map(idOf)).not.toContain(old.id);
    expect(everything.counts).toMatchObject({ active: 25, ended: 2 });
    expect(await summary()).toMatchObject({
      participatedCount: 5,
      playedCount: 22,
    });
  });

  it("pages through both kinds, each row once, and only by its own cursor", async () => {
    const game = await open();
    await submit(game.id, "look");
    await copies(game.id, 23);
    const middle = await classic("中间领的");
    await claimedAgo(middle, 10.5 * MINUTE);

    const first = await list();
    expect(first).toMatchObject({ total: 25, statusCounts: { all: 25 } });
    expect(first.items).toHaveLength(20);
    const cursor = encodeURIComponent(first.nextCursor ?? "");
    const rest = await list(`&cursor=${cursor}`);
    expect(rest.items).toHaveLength(5);
    expect(rest.nextCursor).toBeNull();
    const ids = [...first.items, ...rest.items].map((item) =>
      item.kind === "played" ? item.played.id : "claim",
    );
    expect(new Set(ids).size).toBe(25);
    // A page goes on only in the list it came from.
    expect(
      (await get(`/me/participations?type=all&cursor=${cursor}`)).status,
    ).toBe(400);
    expect((await get("/me/participations?played=yes")).status).toBe(400);
  });
});

describe("what it reads", () => {
  /** Every statement prepared meanwhile, with what it was bound to. */
  async function statementsDuring(work: () => Promise<unknown>) {
    const statements: { sql: string; params: unknown[] }[] = [];
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
      const entry = { sql, params: [] as unknown[] };
      statements.push(entry);
      const statement = prepare(sql);
      const bind = statement.bind.bind(statement);
      statement.bind = (...values: unknown[]) => {
        entry.params = values;
        return bind(...values);
      };
      return statement;
    });
    try {
      await work();
    } finally {
      vi.restoreAllMocks();
    }
    return statements;
  }

  it("finds them by who played, never by reading everyone's or every 红包, on each 15 s read and in /me's count", async () => {
    const game = await open();
    await submit(game.id, "add 30");
    await classic("领过的");
    const plans: string[] = [];
    const statements = await statementsDuring(async () => {
      await list();
      await list("&status=finished");
      await list("&payout=waiting");
      await list("&q=刮刮乐");
      await summary();
    });
    for (const { sql, params } of statements) {
      if (!/code_judge_people/.test(sql)) continue;
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...params)
        .all<{ detail: string }>();
      plans.push(...plan.results.map((row) => row.detail));
    }
    // The counts and the rows of each list, its page's own parts, the count.
    expect(plans.length).toBeGreaterThan(0);
    expect(
      plans.filter((detail) =>
        /^SCAN (p|k|a|c|r|activities|code_judge_people|activity_code|claims|activity_registrations)\b/.test(
          detail,
        ),
      ),
    ).toEqual([]);
    const own = plans.filter((detail) =>
      /^SEARCH p USING .*user_id/.test(detail),
    );
    expect(own.length).toBeGreaterThanOrEqual(9);
    expect(new Set(own)).toEqual(
      new Set([
        "SEARCH p USING COVERING INDEX code_judge_people_user_idx (user_id=?)",
      ]),
    );
    // What is pending, for the page's rows alone: by their key.
    const parts = plans.filter((detail) =>
      /^SEARCH code_judge_people\b/.test(detail),
    );
    expect(new Set(parts)).toEqual(
      new Set([
        "SEARCH code_judge_people USING INDEX sqlite_autoindex_code_judge_people_1 (activity_id=? AND user_id=?)",
      ]),
    );
  });

  it("costs who has only claims nothing more, and three rows a read for each one played", async () => {
    const rowsOf = async (query: string) => {
      let rows = 0;
      const statement = Object.getPrototypeOf(env.DB.prepare("SELECT 1"));
      const all = statement.all as D1PreparedStatement["all"];
      vi.spyOn(statement, "all").mockImplementation(async function (
        this: D1PreparedStatement,
      ) {
        const result = await all.call(this);
        rows += result.meta.rows_read ?? 0;
        return result;
      });
      try {
        await read(`/me/participations?type=all${query}`);
      } finally {
        vi.restoreAllMocks();
      }
      return rows;
    };
    for (let index = 0; index < 5; index++) await classic(`领的 ${index}`);
    const claimed = await rowsOf("");
    // Settled with a prize they are claims, and out of the index.
    expect(await rowsOf("&played=1")).toBe(claimed);
    for (let index = 0; index < 5; index++)
      await submit((await open(`玩的 ${index}`)).id, "look");
    const played = (await rowsOf("&played=1")) - claimed;
    expect(await rowsOf("")).toBe(claimed);
    expect(played).toBeGreaterThan(0);
    // Three rows of each (its index entry, its protocol, its 红包) in the
    // counts and three in the page, and the sort: never everyone's.
    expect(played).toBeLessThanOrEqual(5 * 8);
  });
});

describe("migration 0095", () => {
  it("indexes who was judged and has no claim, and changes none of the rows", async () => {
    const testEnv = env as typeof env & {
      TEST_LEGACY_DB: D1Database;
      TEST_MIGRATIONS: D1Migration[];
    };
    const db = testEnv.TEST_LEGACY_DB;
    await applyD1Migrations(
      db,
      testEnv.TEST_MIGRATIONS.filter((one) => one.name < "0095"),
    );
    const now = Date.now();
    await db.batch([
      ...["sender", "passed", "tried"].map((id, index) =>
        db
          .prepare(
            "INSERT INTO users(id,provider,external_id,username,display_name,created_at,updated_at,last_login_at) VALUES(?,'linux_do',?,?,?,?,?,?)",
          )
          .bind(id, `74009${index}`, id, id, now, now, now),
      ),
      db
        .prepare(
          `INSERT INTO activities(id,author_id,creation_request_id,creation_digest,title,reward_type,participation_mode,
            payment_mode,funding,force_dedicated,join_square,topic_id,allocation,config,total_count,created_at,updated_at)
            VALUES('game','sender','request','digest','代码判定','ldc','code','simulation','balance',1,1,NULL,'sequential',
              '{"participationMode":"code","money":{"mode":"code"}}',3,?,?)`,
        )
        .bind(now, now),
      db
        .prepare(
          `INSERT INTO code_judge_people(activity_id,user_id,judged,claimed,paid_minor,first_at,last_at)
            VALUES('game','passed',2,1,30,?1,?1+5),('game','tried',4,0,NULL,?1+1,?1+9)`,
        )
        .bind(now),
    ]);
    const rows = async () =>
      (
        await db
          .prepare("SELECT * FROM code_judge_people ORDER BY user_id")
          .all()
      ).results;
    const before = await rows();
    expect(before).toHaveLength(2);
    await applyD1Migrations(
      db,
      testEnv.TEST_MIGRATIONS.filter((one) => one.name.startsWith("0095")),
    );
    expect(await rows()).toEqual(before);
    // Only what has no claim: a prize is written there by no settlement.
    const played = await db
      .prepare(
        "SELECT user_id FROM code_judge_people INDEXED BY code_judge_people_user_idx WHERE claimed=0 AND user_id IN ('passed','tried')",
      )
      .all();
    expect(played.results).toEqual([{ user_id: "tried" }]);
    await expect(
      db
        .prepare(
          "SELECT 1 FROM code_judge_people INDEXED BY code_judge_people_user_idx WHERE user_id='passed'",
        )
        .all(),
    ).rejects.toThrow(/no query solution/);
  });
});
