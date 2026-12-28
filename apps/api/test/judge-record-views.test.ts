import { env } from "cloudflare:test";
import type {
  ActivityStatistics,
  JudgeChallengerList,
  JudgeRecordFacts,
  JudgeRecordList,
  JudgeRecordPeople,
} from "@hb/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import { payoutSummary } from "../src/activities/payout-summary";
import { createActivity, openActivity } from "../src/activities/service";
import { app } from "../src/app";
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

// 判定记录 (docs/judge-records-design.md): a 代码判定红包's judgments for
// its sender — the timeline with failures among them, 按人 from
// code_judge_people, one person's whole record, the numbers over it all.

let admin: Actor;
let author: Actor;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({ enabled: 1 });
  await plus(author);
  await give(admin, author, "5.00");
});

const GAME = `export function judge(s) {
  if (s.input === "boom") throw new Error("炸了");
  if (s.input === "go")
    return { ok: true, amount: 30, message: "领到了", announce: "有人领到了" };
  return { ok: false, message: "不对" };
}`;

/**
 * Protocol 5 at one table: 加, 拿 (from others, to oneself), 看 (another's
 * state only) and 散 (settles oneself and others).
 */
const TABLE = `export function judge(s) {
  const [verb, arg, ...to] = s.input.split(" ");
  const n = Number(arg ?? 0);
  const others = to.map(Number);
  if (verb === "加") return { add: n, message: "加了" };
  if (verb === "拿")
    return { add: n * others.length, others: others.map((id) => ({ id, add: -n, message: "被拿走了" })) };
  if (verb === "看")
    return { others: others.map((id) => ({ id, state: { seen: s.now }, message: "被看了一眼" })) };
  if (verb === "散")
    return { settle: true, others: others.map((id) => ({ id, settle: true, message: "散了" })) };
  return { message: "没有这个玩法" };
}`;

async function open(
  code = GAME,
  tests: object = { name: "领", input: "go", expect: { ok: true } },
) {
  const input = coded({}, { code, tests: JSON.stringify({ tests: [tests] }) });
  const passed = await check(author, input.judge?.code, input.judge?.tests);
  expect(passed.body.check.passed).toBe(true);
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: input,
  });
  return openActivity(bindings, saved.id, author.id, saved.version);
}

async function submit(activityId: string, user: Actor, input: string) {
  await claimActivity(bindings, activityId, user.id, {
    submissionId: crypto.randomUUID(),
    participationMode: "code",
    input,
  }).catch(() => null);
  await advanceAttemptCooldown(env.DB, user.id);
}

async function get<T>(path: string, user: Actor = author) {
  const response = await app.request(
    `${origin}/api${path}`,
    { headers: { Cookie: user.cookie } },
    bindings,
  );
  return { status: response.status, body: (await response.json()) as T };
}

/** Every page of a list, by its cursor. */
async function all(path: string) {
  const items: JudgeRecordList["items"] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const sep = path.includes("?") ? "&" : "?";
    const read: { status: number; body: JudgeRecordList } = await get(
      cursor ? `${path}${sep}cursor=${encodeURIComponent(cursor)}` : path,
    );
    expect(read.status).toBe(200);
    items.push(...read.body.items);
    cursor = read.body.nextCursor;
    if (!cursor) break;
  }
  return items;
}

/** What a read runs on D1, to look at how it is found. */
async function watched<T>(read: () => Promise<T>) {
  const statements: { sql: string; params: unknown[] }[] = [];
  const prepare = env.DB.prepare.bind(env.DB);
  const spy = vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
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
  const result = await read().finally(() => spy.mockRestore());
  return {
    result,
    /** The plan of the first statement with `part` in it, in one line. */
    planOf: async (part: RegExp) => {
      const statement = statements.find(({ sql }) => part.test(sql));
      return (
        await env.DB.prepare(`EXPLAIN QUERY PLAN ${statement?.sql}`)
          .bind(...(statement?.params ?? []))
          .all<{ detail: string }>()
      ).results
        .map((row) => row.detail)
        .join(" | ");
    },
  };
}

describe("判定记录", () => {
  it("lays every judgment and failure along one timeline, the newest first, with what each typed and got; filters by share, none, failure", async () => {
    const opened = await open();
    const first = await actor();
    const second = await actor();
    await submit(opened.id, first, "no 1");
    await submit(opened.id, second, "boom");
    await submit(opened.id, first, "go");
    await submit(opened.id, second, "no 2");
    const items = await all(`/me/activities/${opened.id}/judge-timeline`);
    const who = (id: string) => (id === first.id ? "甲" : "乙");
    expect(
      items.map((item) =>
        item.kind === "judged"
          ? `${who(item.user.id)}#${item.attempt} ${item.input} ${item.claimed ? item.amount : "-"} ${item.message ?? ""}`
          : item.kind === "failed"
            ? `${who(item.user.id)} 出错 ${item.failure}`
            : item.kind,
      ),
    ).toEqual([
      "乙#1 no 2 - 不对",
      "甲#2 go 0.30 领到了",
      "乙 出错 threw",
      "甲#1 no 1 - 不对",
    ]);
    const claimed = items[1];
    expect(claimed).toMatchObject({
      kind: "judged",
      announce: "有人领到了",
      amount: "0.30",
      // Protocol 5 (docs/multi-prize-design.md §4.2): what it moved.
      moved: { added: "0.30", pending: "0.30", settled: true },
    });
    const shares = await all(
      `/me/activities/${opened.id}/judge-timeline?filter=claimed`,
    );
    expect(shares.map((item) => item.kind === "judged" && item.input)).toEqual([
      "go",
    ]);
    const none = await all(
      `/me/activities/${opened.id}/judge-timeline?filter=unclaimed`,
    );
    expect(none.map((item) => item.kind === "judged" && item.input)).toEqual([
      "no 2",
      "no 1",
    ]);
    const failed = await all(
      `/me/activities/${opened.id}/judge-timeline?filter=failed`,
    );
    expect(failed.map((item) => item.kind)).toEqual(["failed"]);
  });

  it("pages twenty at a time, judgments and failures each from where it stopped: nothing twice, nothing lost", async () => {
    const opened = await open();
    const people = await Promise.all([actor(), actor(), actor()]);
    let n = 0;
    for (let round = 0; round < 9; round += 1)
      for (const person of people) {
        n += 1;
        await submit(opened.id, person, n % 7 === 0 ? "boom" : `no ${n}`);
        // Twenty a second per 红包 at most (CODE_BUSY): a pause between.
        if (n % 15 === 0) await new Promise((done) => setTimeout(done, 1100));
      }
    const items = await all(`/me/activities/${opened.id}/judge-timeline`);
    expect(items).toHaveLength(27);
    expect(items.filter((item) => item.kind === "failed")).toHaveLength(3);
    const times = items.map((item) => Date.parse(item.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const inputs = items.flatMap((item) =>
      item.kind === "judged" ? [item.input] : [],
    );
    expect(new Set(inputs).size).toBe(24);
    const read = await get<{ error: { code: string } }>(
      `/me/activities/${opened.id}/judge-timeline?cursor=nope`,
    );
    expect(read.status).toBe(400);
  });

  it("lists people from code_judge_people — the latest, the most, those with a share first — and one person's whole record, the oldest first; the numbers over it all", async () => {
    const opened = await open();
    const quick = await actor();
    const busy = await actor();
    const lucky = await actor();
    await submit(opened.id, busy, "no a");
    await submit(opened.id, quick, "no b");
    await submit(opened.id, busy, "boom");
    await submit(opened.id, busy, "no c");
    await submit(opened.id, lucky, "go");
    const names = async (sort: string) =>
      (
        await get<JudgeRecordPeople>(
          `/me/activities/${opened.id}/judge-people?sort=${sort}`,
        )
      ).body.items.map((item) => item.user.id);
    expect(await names("recent")).toEqual([lucky.id, busy.id, quick.id]);
    expect((await names("most"))[0]).toBe(busy.id);
    expect((await names("claimed"))[0]).toBe(lucky.id);
    const people = await get<JudgeRecordPeople>(
      `/me/activities/${opened.id}/judge-people`,
    );
    expect(
      people.body.items.find((item) => item.user.id === lucky.id),
    ).toMatchObject({ judged: 1, amount: "0.30", settled: true });
    const record = await all(
      `/me/activities/${opened.id}/judge-people/${busy.id}`,
    );
    expect(
      record.map((item) =>
        item.kind === "failed"
          ? `出错 ${item.failure}`
          : item.kind === "judged"
            ? item.input
            : "",
      ),
    ).toEqual(["no a", "出错 threw", "no c"]);
    const facts = await get<JudgeRecordFacts>(
      `/me/activities/${opened.id}/judge-facts`,
    );
    expect(facts.body).toEqual({
      judged: 4,
      people: 3,
      claimedPeople: 1,
      paid: "0.30",
      pending: "0.00",
      failed: 1,
      wakes: 0,
    });
    // 参与名单 · 挑战 reads the same table: the same people, publicly.
    const challengers = await get<JudgeChallengerList>(
      `/activities/${opened.id}/challengers`,
    );
    expect(challengers.body.total).toBe(3);
    // A failure is not a judgment: busy was judged twice.
    expect(challengers.body.items.map((item) => item.judged)).toEqual([
      1, 2, 1,
    ]);
  });

  const table = () =>
    open(TABLE, { name: "加", input: "加 10", expect: { pending: 10 } });

  /** A row in few words: what it did to the one it is about. */
  const said = (row: JudgeRecordList["items"][number]) =>
    row.kind === "failed"
      ? "出错"
      : `${row.kind === "moved" ? "别人" : row.kind === "wake" ? "到点" : row.input?.split(" ")[0]} ${row.moved?.added} → ${row.moved?.pending}${row.moved?.settled ? " 结算" : ""}`;

  it("on protocol 5 filters by what was added, taken off and settled — by the one judged or for anyone — and tells whom else each one moved", async () => {
    const opened = await table();
    const [one, two, three] = [await actor(), await actor(), await actor()];
    for (const person of [one, two, three])
      await submit(opened.id, person, "加 10");
    await submit(opened.id, one, `拿 4 ${two.externalId} ${three.externalId}`);
    await submit(opened.id, two, `看 0 ${one.externalId}`);
    await submit(opened.id, three, "不会");
    // The last hand: three settled by one submission, its own with 0.18.
    await submit(opened.id, one, `散 0 ${two.externalId} ${three.externalId}`);
    const timeline = (filter: string) =>
      all(`/me/activities/${opened.id}/judge-timeline?filter=${filter}`);
    const whole = await timeline("all");
    expect(whole.map(said)).toEqual([
      "散 0.00 → 0.18 结算",
      "不会 0.00 → 0.06",
      "看 0.00 → 0.06",
      "拿 0.08 → 0.18",
      "加 0.10 → 0.10",
      "加 0.10 → 0.10",
      "加 0.10 → 0.10",
    ]);
    const others = (index: number) => {
      const row = whole[index];
      return row?.kind === "judged"
        ? row.others?.map(
            (other) =>
              `${other.name} ${other.moved.added} → ${other.moved.pending}${other.moved.settled ? ` 结算 ${other.amount}` : ""}`,
          )
        : null;
    };
    const name = (person: Actor) => `Code ${person.id.slice(0, 4)}`;
    expect(others(0)).toEqual([
      `${name(two)} 0.00 → 0.06 结算 0.06`,
      `${name(three)} 0.00 → 0.06 结算 0.06`,
    ]);
    // Only a state written: nothing to tell.
    expect(others(2)).toBeUndefined();
    expect(others(3)).toEqual([
      `${name(two)} -0.04 → 0.06`,
      `${name(three)} -0.04 → 0.06`,
    ]);
    expect((await timeline("added")).map(said)).toEqual([
      "拿 0.08 → 0.18",
      "加 0.10 → 0.10",
      "加 0.10 → 0.10",
      "加 0.10 → 0.10",
    ]);
    // What was taken off here was others': the one judged lost nothing.
    expect(await timeline("deducted")).toEqual([]);
    await submit(opened.id, await actor(), "加 1");
    const loser = await actor();
    await submit(opened.id, loser, "加 5");
    await submit(opened.id, loser, "加 -2");
    expect((await timeline("deducted")).map(said)).toEqual(["加 -0.02 → 0.03"]);
    expect((await timeline("settled")).map(said)).toEqual([
      "散 0.00 → 0.18 结算",
    ]);
  });

  it("puts others' judgments that moved a person in their record, in order, and says how they stand", async () => {
    const opened = await table();
    const [one, two] = [await actor(), await actor()];
    await submit(opened.id, one, "加 10");
    await submit(opened.id, two, "加 10");
    await submit(opened.id, one, `拿 3 ${two.externalId}`);
    await submit(opened.id, one, `看 0 ${two.externalId}`);
    await submit(opened.id, two, "加 1");
    const path = `/me/activities/${opened.id}/judge-people/${two.id}`;
    const before = await get<JudgeRecordList>(path);
    expect(before.body.items.map(said)).toEqual([
      "加 0.10 → 0.10",
      "别人 -0.03 → 0.07",
      "加 0.01 → 0.08",
    ]);
    expect(before.body.items[1]).toMatchObject({
      kind: "moved",
      user: { id: one.id },
      attempt: 2,
      message: "被拿走了",
    });
    expect(before.body.person).toMatchObject({
      user: { id: two.id, level: 2 },
      judged: 2,
      pending: "0.08",
    });
    await submit(opened.id, one, `散 0 ${two.externalId}`);
    const after = await get<JudgeRecordList>(path);
    expect(after.body.items.map(said).at(-1)).toBe("别人 0.00 → 0.08 结算");
    expect(after.body.items.at(-1)).toMatchObject({
      amount: "0.08",
      message: "散了",
    });
    expect(after.body.person).toMatchObject({ amount: "0.08", settled: true });
  });

  it("pages a person's record with others' moves off their own index: none twice, none lost, each 待结算 going on from the one before, judged in one millisecond too", async () => {
    const opened = await table();
    const [one, two] = [await actor(), await actor()];
    await submit(opened.id, one, "加 40");
    await submit(opened.id, two, "加 20");
    const at = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(at);
    for (let index = 0; index < 4; index += 1) {
      await submit(opened.id, one, `拿 1 ${two.externalId}`);
      await submit(opened.id, two, "加 2");
    }
    clock.mockRestore();
    await new Promise((done) => setTimeout(done, 1100));
    for (let index = 0; index < 7; index += 1) {
      await submit(opened.id, one, `拿 1 ${two.externalId}`);
      await submit(opened.id, two, "加 2");
    }
    const { result: items, planOf } = await watched(() =>
      all(`/me/activities/${opened.id}/judge-people/${two.id}`),
    );
    // 1 of their own, then 11 rounds of one taken and two added.
    expect(items).toHaveLength(23);
    let pending = 0;
    for (const item of items) {
      if (item.kind === "failed" || !item.moved) throw new Error("NOT_MOVED");
      pending += Math.round(Number(item.moved.added) * 100);
      expect(Math.round(Number(item.moved.pending) * 100)).toBe(pending);
    }
    expect(pending).toBe(31);
    const plans = await Promise.all(
      [/m\.position > 0/, /json_group_array/].map(planOf),
    );
    expect(plans[0]).toMatch(/code_judgment_moves_others_idx/);
    // Whom each judgment moved comes by its own key.
    expect(plans[1]).toMatch(
      /SEARCH o USING .*\(submission_row_id=\? AND position>\?\)/,
    );
    for (const plan of plans) expect(plan).not.toMatch(/\bSCAN [mjo]\b/);
  });

  it("finds a person by a part of their 昵称 or 用户名, @ or not, whatever is in it", async () => {
    const opened = await open();
    const [one, two] = [await actor(), await actor()];
    await env.DB.prepare(
      "UPDATE users SET display_name = '林间有风100%的人' WHERE id = ?",
    )
      .bind(one.id)
      .run();
    await submit(opened.id, one, "no");
    await submit(opened.id, two, "no");
    const find = async (q: string) =>
      (
        await get<JudgeRecordPeople>(
          `/me/activities/${opened.id}/judge-people?q=${encodeURIComponent(q)}`,
        )
      ).body.items.map((item) => item.user.id);
    expect(await find("有风100%")).toEqual([one.id]);
    expect(await find(`@CODE_${two.id.slice(0, 8)}`)).toEqual([two.id]);
    expect(await find("%")).toEqual([one.id]);
    expect(await find("没有这个人")).toEqual([]);
    // Longer than a LIKE pattern may be on D1 (50 bytes).
    expect(await find("林间有风".repeat(16))).toEqual([]);
    expect(await find("  ")).toHaveLength(2);
  });

  it("counts, for each text of 按内容, the submissions that added to 待结算 on protocol 5", async () => {
    const opened = await table();
    const [one, two] = [await actor(), await actor()];
    await submit(opened.id, one, "加 5");
    await submit(opened.id, two, "加 5");
    await submit(opened.id, one, "加 -1");
    await submit(opened.id, one, "加 5");
    await submit(opened.id, one, "散 0");
    const { result: read, planOf } = await watched(() =>
      get<ActivityStatistics>(`/me/activities/${opened.id}/statistics`),
    );
    expect(
      read.body.items
        .map((row) => [
          row.password,
          row.attempts,
          row.addedAttempts,
          row.matchedAttempts,
        ])
        .sort(),
    ).toEqual([
      ["加 -1", 1, 0, 0],
      ["加 5", 3, 3, 0],
      ["散 0", 1, 0, 1],
    ]);
    // Each text's own submissions, then a move by its key: no others.
    const plan = await planOf(/addedAttempts/);
    expect(plan).toMatch(
      /SEARCH x USING INDEX attempt_events_activity_digest_idx \(activity_id=\? AND digest=\?\)/,
    );
    expect(plan).toMatch(
      /SEARCH m USING .*\(submission_row_id=\? AND position=\?\)/,
    );
  });

  it("counts 发出 without the sender's own share, the number their 红包 page has", async () => {
    const opened = await open();
    await submit(opened.id, await actor(), "go");
    await submit(opened.id, author, "go");
    const facts = await get<JudgeRecordFacts>(
      `/me/activities/${opened.id}/judge-facts`,
    );
    expect(facts.body).toMatchObject({
      claimedPeople: 2,
      paid: "0.30",
      selfClaimed: true,
    });
    const payouts = await payoutSummary(bindings, opened.id, author.id);
    expect(payouts.confirmed.amount).toBe(facts.body.paid);
  });

  it("is its sender's only", async () => {
    const opened = await open();
    const other = await actor();
    await submit(opened.id, other, "no");
    for (const path of [
      "judge-timeline",
      "judge-people",
      "judge-facts",
      `judge-people/${other.id}`,
    ])
      expect(
        (await get(`/me/activities/${opened.id}/${path}`, other)).status,
      ).toBe(404);
  });
});
