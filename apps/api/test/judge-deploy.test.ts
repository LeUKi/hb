import { env } from "cloudflare:test";
import {
  JUDGE_PROTOCOL,
  type JudgeVersions,
  judgeVersionsSchema,
} from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import {
  createActivity,
  getManagedActivity,
  openActivity,
  updateActivity,
} from "../src/activities/service";
import { app } from "../src/app";
import type { ApiBindings } from "../src/env";
import { checkJudge } from "../src/judge/check";
import { sandboxId } from "../src/judge/sandbox";
import { usageDay, usageStatement } from "../src/judge/usage";
import { sha256Hex } from "../src/security/crypto";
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
  rejects,
  settings,
  TESTS,
  unique,
} from "./code-fixtures";

// 部署 (docs/programmable-hongbao-design.md §5, §7): only a new version
// counts toward the day's deploys, its tests again are free, an unshown
// cap holds all runs, a deploy moves past a timeout once, the month's 份
// hold new versions but never claims, and each 判定器 is one 份 a day.

let admin: Actor;
let author: Actor;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({
    enabled: 1,
    daily_open_limit: 3,
    daily_deploy_limit: 10,
    daily_deploy_limit_plus: 10,
    monthly_limit: 1000,
  });
  await plus(author);
  await give(admin, author, "5.00");
});

/** Other tests on the same code: a rerun on the version deployed. */
const WRONG_ONLY = JSON.stringify({
  tests: [{ name: "答错", input: "x", expect: { ok: false } }],
});

function usageOf(fingerprint: string, fresh = 0) {
  return env.DB.prepare(
    "SELECT * FROM judge_usage WHERE day = ? AND sandbox_id = ?",
  )
    .bind(usageDay(), sandboxId(fingerprint, fresh))
    .first<Record<string, unknown>>();
}

/** A run as one written before, today or earlier. */
async function earlierRun(
  user: Actor,
  code: string,
  kind: "deploy" | "rerun",
  at = Date.now(),
) {
  return env.DB.prepare(
    "INSERT INTO judge_checks (id, user_id, protocol, fingerprint, tests_digest, passed, kind, created_at, finished_at) VALUES (?, ?, 1, ?, ?, 1, ?, ?, ?)",
  ).bind(
    crypto.randomUUID(),
    user.id,
    await sha256Hex(code),
    await sha256Hex(TESTS),
    kind,
    at,
    at,
  );
}

/** The person's runs, oldest first. */
async function runsOf(user: Actor) {
  return (
    await env.DB.prepare(
      "SELECT kind, passed, finished_at AS finishedAt FROM judge_checks WHERE user_id = ? ORDER BY rowid",
    )
      .bind(user.id)
      .all<{ kind: string; passed: number; finishedAt: number | null }>()
  ).results;
}

async function open(code: string) {
  expect((await check(author, code)).body.check.passed).toBe(true);
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: coded({}, { code }),
  });
  return openActivity(bindings, saved.id, author.id, saved.version);
}

async function submit(
  activityId: string,
  user: Actor,
  input: string,
  on: ApiBindings = bindings,
) {
  const result = await claimActivity(on, activityId, user.id, {
    submissionId: crypto.randomUUID(),
    participationMode: "code",
    input,
  });
  await advanceAttemptCooldown(env.DB, user.id);
  return result;
}

/** A sandbox that never answers, as one stuck in a loop would not. */
const stuck: ApiBindings = {
  ...bindings,
  LOADER: {
    get: () => ({
      getEntrypoint: () => ({
        fetch: () => new Promise<Response>(() => {}),
      }),
    }),
  } as unknown as ApiBindings["LOADER"],
};

describe("代码判定红包: 部署", () => {
  it("counts only new versions as deploys: their tests again are free, and someone else's run is theirs", async () => {
    const code = unique();
    expect((await check(author, code)).body.check).toMatchObject({
      passed: true,
      kind: "deploy",
      deploysLeft: 9,
    });
    // tests.json changed: the same 判定器 runs it, no deploy.
    expect((await check(author, code, WRONG_ONLY)).body.check).toMatchObject({
      passed: true,
      kind: "rerun",
      deploysLeft: 9,
    });
    expect(
      (await check(author, `${code}// 改了一行\n`)).body.check,
    ).toMatchObject({ kind: "deploy", deploysLeft: 8 });
    // A version deployed before, pasted back, is no new one either.
    expect((await check(author, code)).body.check).toMatchObject({
      kind: "rerun",
      deploysLeft: 8,
    });
    const someone = await actor();
    await plus(someone);
    expect((await check(someone, code)).body.check).toMatchObject({
      kind: "deploy",
      deploysLeft: 9,
    });
    const kinds = await env.DB.prepare(
      "SELECT kind FROM judge_checks WHERE user_id = ? ORDER BY rowid",
    )
      .bind(author.id)
      .all<{ kind: string }>();
    expect(kinds.results.map((row) => row.kind)).toEqual([
      "deploy",
      "rerun",
      "deploy",
      "rerun",
    ]);
    // The database holds each run to the runs before it.
    await expect(
      (await earlierRun(author, code, "deploy")).run(),
    ).rejects.toThrow(/invalid_judge_check/);
    await expect(
      (await earlierRun(author, unique(), "rerun")).run(),
    ).rejects.toThrow(/invalid_judge_check/);
    // The form reads what is left with 🐟额's offer.
    const offer = await app.request(
      `${origin}/api/me/balance/hongbao`,
      { headers: { Cookie: author.cookie } },
      bindings,
    );
    expect(await offer.json()).toMatchObject({
      code: { deploysLeft: 8, deployLimit: 10 },
    });
  });

  it("deploys 2 a day for everyone, 10 for 🐟额 PLUS, as 判定器设置 says (2026-10-28)", async () => {
    await judgeSettings({ daily_deploy_limit: 2, daily_deploy_limit_plus: 5 });
    const plain = await actor();
    expect((await check(plain, unique())).body.check).toMatchObject({
      kind: "deploy",
      deploysLeft: 1,
    });
    await check(plain, unique());
    const refused = await check(plain, unique());
    expect(refused.status).toBe(429);
    expect(refused.body.error?.message).toBe(
      "今天的 2 次部署用完了，明天再来。",
    );
    expect((await check(author, unique())).body.check.deploysLeft).toBe(4);
    const offer = async (user: Actor) =>
      (
        await app.request(
          `${origin}/api/me/balance/hongbao`,
          { headers: { Cookie: user.cookie } },
          bindings,
        )
      ).json();
    expect(await offer(plain)).toMatchObject({
      code: { deploysLeft: 0, deployLimit: 2 },
    });
    expect(await offer(author)).toMatchObject({
      code: { deploysLeft: 4, deployLimit: 5 },
    });
  });

  it("stops new versions once today's deploys are used, never a version deployed before", async () => {
    await judgeSettings({ daily_deploy_limit_plus: 2 });
    const code = unique();
    await check(author, code);
    expect((await check(author, unique())).body.check.deploysLeft).toBe(0);
    const refused = await check(author, unique());
    expect(refused.status).toBe(429);
    expect(refused.body.error).toEqual({
      code: "JUDGE_DEPLOY_LIMIT",
      message: "今天的 2 次部署用完了，明天再来。",
    });
    expect((await check(author, code, WRONG_ONLY)).body.check).toMatchObject({
      passed: true,
      kind: "rerun",
      deploysLeft: 0,
    });
    // Opening uses a 判定器 deployed before.
    const saved = await createActivity(bindings, author.id, {
      requestId: crypto.randomUUID(),
      activity: coded({}, { code }),
    });
    expect(saved.openingBlockedReason).toBeUndefined();
  });

  it("asks a draft whose tests changed since its deploy for a rerun, and one that failed them for a pass", async () => {
    const code = unique();
    // Its deploy failed other tests: these were never run on it.
    const failing = JSON.stringify({
      tests: [{ name: "答错当答对", input: "x", expect: { ok: true } }],
    });
    expect((await check(author, code, failing)).body.check.passed).toBe(false);
    const changed = await createActivity(bindings, author.id, {
      requestId: crypto.randomUUID(),
      activity: coded({}, { code }),
    });
    expect(changed.openingBlockedReason).toBe("JUDGE_RERUN_REQUIRED");
    const failed = await createActivity(bindings, author.id, {
      requestId: crypto.randomUUID(),
      activity: coded({}, { code, tests: failing }),
    });
    expect(failed.openingBlockedReason).toBe("JUDGE_CHECK_REQUIRED");
    await check(author, code);
    expect(
      (await getManagedActivity(bindings, changed.id, author.id))
        .openingBlockedReason,
    ).toBeUndefined();
  });

  it("runs a person's checks one at a time: a burst at the last deploy makes one", async () => {
    await judgeSettings({ daily_deploy_limit_plus: 1 });
    const codes = Array.from({ length: 4 }, () => unique());
    const burst = await Promise.all(codes.map((code) => check(author, code)));
    const done = burst.findIndex((one) => one.status === 200);
    expect(burst[done]?.body.check).toMatchObject({
      kind: "deploy",
      deploysLeft: 0,
    });
    for (const [index, busy] of burst.entries())
      if (index !== done) {
        expect(busy.status).toBe(429);
        expect(busy.body.error).toEqual({
          code: "JUDGE_RUN_BUSY",
          message: "上一次测试还在跑，等它跑完再试。",
        });
      }
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM judge_checks WHERE user_id = ?",
      )
        .bind(author.id)
        .first<number>("n"),
    ).toBe(1);
    // The run let go of its lease, refused or not.
    expect((await check(author, unique())).body.error?.code).toBe(
      "JUDGE_DEPLOY_LIMIT",
    );
    // One left by a run that died holds until it runs out.
    const lease = env.DB.prepare(
      "INSERT INTO judge_run_leases (user_id, token, lease_until) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET lease_until = excluded.lease_until",
    );
    await lease.bind(author.id, crypto.randomUUID(), Date.now() + 60_000).run();
    expect((await check(author, codes[done])).body.error?.code).toBe(
      "JUDGE_RUN_BUSY",
    );
    await lease.bind(author.id, crypto.randomUUID(), Date.now() - 1).run();
    expect((await check(author, codes[done], WRONG_ONLY)).status).toBe(200);
  });

  it("holds every run past fifty a day, deploys and reruns alike", async () => {
    const code = unique();
    await check(author, code);
    await env.DB.batch(
      await Promise.all(
        Array.from({ length: 48 }, () => earlierRun(author, code, "rerun")),
      ),
    );
    expect((await check(author, code)).status).toBe(200);
    const capped = await check(author, code);
    expect(capped.status).toBe(429);
    expect(capped.body.error).toEqual({
      code: "JUDGE_RUN_LIMIT",
      message: "今天跑测试的次数太多了，明天再来。",
    });
    expect((await check(author, unique())).body.error?.code).toBe(
      "JUDGE_RUN_LIMIT",
    );
  });

  it("moves to a fresh 判定器 after a late answer once, then leaves the rest: 2 份 at most", async () => {
    const code = unique(`export async function judge(s) {
  if (s.input === "slow") await new Promise((done) => setTimeout(done, 1500));
  return { ok: false, message: "不对" };
}
`);
    const tests = JSON.stringify({
      tests: [
        { name: "太慢", input: "slow", expect: { ok: false } },
        { name: "换了实例", input: "x", expect: { ok: false } },
        { name: "又太慢", input: "slow", expect: { ok: false } },
        { name: "没跑", input: "x", expect: { ok: false } },
      ],
    });
    const { check: result } = (await check(author, code, tests)).body;
    expect(result.passed).toBe(false);
    expect(
      result.tests.map(({ name, passed, problem }) => ({
        name,
        passed,
        problem,
      })),
    ).toEqual([
      { name: "太慢", passed: false, problem: "超时：超过 1 秒没有判定完" },
      { name: "换了实例", passed: true, problem: undefined },
      {
        name: "又太慢",
        passed: false,
        problem: "超时：超过 1 秒没有判定完",
      },
      { name: "没跑", passed: false, problem: "前面超时，这条没跑" },
    ]);
    expect(await usageOf(result.fingerprint, 0)).toMatchObject({
      user_id: author.id,
      activity_id: null,
      deploys: 1,
      reruns: 0,
      timeouts: 1,
      switches: 1,
    });
    const second = await usageOf(result.fingerprint, 1);
    expect(second).toMatchObject({
      deploys: 0,
      timeouts: 1,
      switches: 0,
    });
    expect(await usageOf(result.fingerprint, 2)).toBeNull();
    // Each from its own first use: the second once the first timed out.
    const first = await usageOf(result.fingerprint, 0);
    expect(Number(second?.first_at)).toBeGreaterThan(Number(first?.first_at));
    expect(second?.last_at).toBe(first?.last_at);
  });

  // The runtime cancels a judgment nothing is left to answer at once: its
  // sandbox holds nothing, so the run stays in it, as the kit's does.
  it("stays in its 判定器 after a judgment the runtime cut short, and still stops at the second timeout", async () => {
    const code = unique(`export async function judge(s) {
  if (s.input === "hang") await new Promise(() => {});
  return { ok: false, message: "不对" };
}
`);
    const tests = JSON.stringify({
      tests: [
        { name: "卡住", input: "hang", expect: { ok: false } },
        { name: "还在这个实例", input: "x", expect: { ok: false } },
        { name: "又卡住", input: "hang", expect: { ok: false } },
        { name: "没跑", input: "x", expect: { ok: false } },
      ],
    });
    const { check: result } = (await check(author, code, tests)).body;
    const hung = "超时：代码一直没有返回（在等一个永远不会完成的 Promise）";
    expect(
      result.tests.map(({ name, passed, problem }) => ({
        name,
        passed,
        problem,
      })),
    ).toEqual([
      { name: "卡住", passed: false, problem: hung },
      { name: "还在这个实例", passed: true, problem: undefined },
      { name: "又卡住", passed: false, problem: hung },
      { name: "没跑", passed: false, problem: "前面超时，这条没跑" },
    ]);
    expect(await usageOf(result.fingerprint, 0)).toMatchObject({
      deploys: 1,
      timeouts: 2,
      switches: 0,
    });
    expect(await usageOf(result.fingerprint, 1)).toBeNull();
  });

  it("has a run and its 判定器 on record before it runs, so one cut off midway still counts", async () => {
    let inside = () => {};
    const reached = new Promise<void>((resolve) => {
      inside = resolve;
    });
    // A sandbox that never answers, reached once the run is under way.
    const held: ApiBindings = {
      ...bindings,
      LOADER: {
        get: () => ({
          getEntrypoint: () => ({
            fetch: () => {
              inside();
              return new Promise<Response>(() => {});
            },
          }),
        }),
      } as unknown as ApiBindings["LOADER"],
    };
    const code = unique();
    const fingerprint = await sha256Hex(code);
    const running = checkJudge(held, author.id, { code, tests: TESTS });
    await reached;
    // What a request dropped here leaves: a deploy counted, a 份 made.
    expect(await runsOf(author)).toEqual([
      { kind: "deploy", passed: 0, finishedAt: null },
    ]);
    expect(await usageOf(fingerprint)).toMatchObject({
      deploys: 1,
      timeouts: 0,
    });
    const offer = await app.request(
      `${origin}/api/me/balance/hongbao`,
      { headers: { Cookie: author.cookie } },
      bindings,
    );
    expect(await offer.json()).toMatchObject({ code: { deploysLeft: 9 } });
    // Left to its end, the same run is finished once and stays so.
    expect((await running).check.passed).toBe(false);
    expect(await runsOf(author)).toEqual([
      { kind: "deploy", passed: 0, finishedAt: expect.any(Number) },
    ]);
    expect(await usageOf(fingerprint)).toMatchObject({
      deploys: 1,
      timeouts: 1,
      switches: 1,
    });
    await expect(
      env.DB.prepare("UPDATE judge_checks SET passed = 1 WHERE user_id = ?")
        .bind(author.id)
        .run(),
    ).rejects.toThrow(/immutable_judge_check/);
    // Nor is a run written as passed before it finished.
    await expect(
      env.DB.prepare(
        "INSERT INTO judge_checks (id, user_id, protocol, fingerprint, tests_digest, passed, kind, created_at) VALUES (?, ?, 1, ?, ?, 1, 'rerun', ?)",
      )
        .bind(
          crypto.randomUUID(),
          author.id,
          fingerprint,
          await sha256Hex(TESTS),
          Date.now(),
        )
        .run(),
    ).rejects.toThrow(/invalid_judge_check/);
  }, 15_000);

  it("takes only main.mjs's own failures from the sandbox: code that forges one is a wrong answer, and counts", async () => {
    await judgeSettings({ daily_deploy_limit_plus: 1 });
    const forged = (kind: string) =>
      unique(`JSON.stringify = () => '{"error":{"kind":"${kind}","detail":"x"}}';
export function judge() { return { ok: false }; }
`);
    const { body } = await check(author, forged("unavailable"));
    expect(body.check).toMatchObject({
      passed: false,
      kind: "deploy",
      deploysLeft: 0,
    });
    expect(body.check.tests[0]?.problem).toBe("返回不对：x");
    expect(await usageOf(body.check.fingerprint)).toMatchObject({
      deploys: 1,
    });
    expect((await check(author, forged("timeout"))).body.error?.code).toBe(
      "JUDGE_DEPLOY_LIMIT",
    );
  });

  it("times judgments alone for 最慢: not the usage write, nor the sandbox starting and loading judge.js", async () => {
    // A usage write that takes a while (D1 is a round trip away online).
    const slowDb = {
      prepare: (query: string) => {
        const statement = env.DB.prepare(query);
        if (!query.trimStart().startsWith("INSERT INTO judge_usage"))
          return statement;
        const bind = statement.bind.bind(statement);
        statement.bind = (...values: unknown[]) => {
          const bound = bind(...values);
          const run = bound.run.bind(bound);
          bound.run = async () => {
            await new Promise((resolve) => setTimeout(resolve, 250));
            return run();
          };
          return bound;
        };
        return statement;
      },
      batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
    } as unknown as D1Database;
    // What the sandbox is sent: it is warmed as the kit warms its own,
    // before the first judgment, so judge.js loads untimed.
    const sent: string[] = [];
    const loader = {
      get: (...args: Parameters<ApiBindings["LOADER"]["get"]>) => {
        const worker = env.LOADER.get(...args);
        return {
          getEntrypoint: (
            ...entry: Parameters<typeof worker.getEntrypoint>
          ) => {
            const target = worker.getEntrypoint(...entry);
            return {
              fetch: (url: string, init: RequestInit) => {
                sent.push(String(init.body ?? ""));
                return target.fetch(url, init);
              },
            };
          },
        };
      },
    } as unknown as ApiBindings["LOADER"];
    const { check: result } = await checkJudge(
      { ...bindings, DB: slowDb, LOADER: loader },
      author.id,
      { code: unique(), tests: TESTS },
    );
    expect(result.passed).toBe(true);
    // The 250 ms write is not in any judgment's time.
    expect(result.slowestMs).toBeLessThan(100);
    // Warmed, then asked what it exports as network (§9.2), then judged.
    expect(sent.slice(0, 3)).toEqual(["", "{}", '{"describe":true}']);
    expect(JSON.parse(sent[3] ?? "{}")).toHaveProperty("submission");
    expect(sent).toHaveLength(3 + 4);
  });

  it("refuses a deploy the platform could not run, keeps it on record, and runs the same code again free", async () => {
    const down: ApiBindings = {
      ...bindings,
      LOADER: {
        get: () => ({
          getEntrypoint: () => ({
            fetch: () =>
              Promise.reject(new Error("Dynamic Worker loader unavailable")),
          }),
        }),
      } as unknown as ApiBindings["LOADER"],
    };
    const code = unique();
    await expect(
      checkJudge(down, author.id, { code, tests: TESTS }),
    ).rejects.toMatchObject({ code: "JUDGE_UNAVAILABLE" });
    expect(await runsOf(author)).toEqual([
      { kind: "deploy", passed: 0, finishedAt: null },
    ]);
    expect((await check(author, code)).body.check).toMatchObject({
      passed: true,
      kind: "rerun",
      deploysLeft: 9,
    });
  });

  it("files a 份 under the UTC day its sandbox was first used, not the day its run ended", async () => {
    const fingerprint = await sha256Hex(unique());
    const midnight = Date.parse(`${usageDay()}T00:00:00Z`);
    await env.DB.batch([
      usageStatement(bindings, {
        firstAt: midnight - 1000,
        now: midnight + 5000,
        fingerprint,
        fresh: 0,
        userId: author.id,
        deploys: 1,
      }),
      usageStatement(bindings, {
        now: midnight + 6000,
        fingerprint,
        fresh: 0,
        userId: author.id,
        reruns: 1,
      }),
    ]);
    const rows = await env.DB.prepare(
      "SELECT day, first_at, last_at, deploys, reruns FROM judge_usage WHERE sandbox_id = ? ORDER BY day",
    )
      .bind(sandboxId(fingerprint))
      .all();
    expect(rows.results).toEqual([
      {
        day: usageDay(midnight - 1000),
        first_at: midnight - 1000,
        last_at: midnight + 5000,
        deploys: 1,
        reruns: 0,
      },
      {
        day: usageDay(),
        first_at: midnight + 6000,
        last_at: midnight + 6000,
        deploys: 0,
        reruns: 1,
      },
    ]);
  });

  // docs/judge-wake-design.md §8: the deploy runs what npm test runs.
  it("runs setup() and wake() in the tests as npm test does, and fails a wakeAt with no wake() to run it", async () => {
    const setup = `export function setup(params, hongbao) {
  return { state: { round: 1 }, wakeAt: hongbao.openedAt + 600000, notices: 2 };
}
export const judge = ({ input, state }) => ({ player: { state: { round: state.round, input } } });`;
    const wake = `export function wake({ state, now, players }, tools) {
  const others = players.map((one) => ({ id: one.id, add: 100, message: "第 " + state.round + " 轮", notify: true }));
  if (state.round === 2) return { others, end: true };
  return { state: { round: 2, dice: tools.random.int(1, 6) }, others, wakeAt: now + 600000, notices: 1 };
}`;
    const rounds = (added: number) =>
      JSON.stringify({
        tests: [
          {
            name: "两轮",
            setup: true,
            steps: [
              { who: "小明", input: "大", expect: {} },
              {
                wake: true,
                expect: {
                  stateIncludes: { round: 2 },
                  wakeAt: "2026-10-24T12:20:00+08:00",
                  notices: 1,
                  people: {
                    小明: { pending: added, message: "第 1 轮", notify: true },
                  },
                },
              },
              {
                wake: true,
                expect: { end: true, people: { 小明: { settled: 200 } } },
              },
            ],
          },
        ],
      });
    const code = `// ${crypto.randomUUID()}\n`;
    const passed = (
      await check(author, `${code}${setup}\n${wake}`, rounds(100))
    ).body.check;
    expect(passed).toMatchObject({
      passed: true,
      unstable: [],
      declarations: { setup: true, wake: true },
      tests: [{ name: "两轮", passed: true }],
    });
    expect(passed.reminders).toBeUndefined();
    const failed = (await check(author, `${code}${setup}\n${wake}`, rounds(50)))
      .body.check;
    expect(failed.passed).toBe(false);
    expect(failed.tests[0]?.problem).toBe(
      "第 2 步（定时更新）：“小明”的待结算应该是 50，实际是 100",
    );
    const unheard = (await check(author, `${code}${setup}`, WRONG_ONLY)).body
      .check;
    expect(unheard).toMatchObject({
      passed: false,
      tests: [
        {
          problem:
            "setup 写了 wakeAt，judge.js 却没有导出 wake：到了时间没有可跑的。加上 export function wake(input, tools)",
        },
      ],
    });
  });

  it("counts a wake()'s timeout as a judgment's: one fresh 判定器, then the rest unrun", async () => {
    const wakes = (name: string) => ({
      name,
      state: { name },
      wakeAt: "2026-10-24T12:10:00+08:00",
      steps: [{ wake: true, expect: {} }],
    });
    const stopped = (
      await check(
        author,
        `// ${crypto.randomUUID()}
export const judge = () => ({});
export const wake = () => new Promise(() => {});`,
        JSON.stringify({ tests: [wakes("一"), wakes("二"), wakes("三")] }),
      )
    ).body.check;
    expect(stopped.tests.map((test) => test.problem)).toEqual([
      expect.stringContaining("第 1 步（定时更新）：超时："),
      expect.stringContaining("第 1 步（定时更新）：超时："),
      "前面超时，这条没跑",
    ]);
  });

  // docs/judge-wake-design.md §5
  it("refuses 封票 with a network, or with a page under an 地址参数", async () => {
    for (const [exported, problem] of [
      [
        'export const meta = { name: "封票", sealed: true };\nexport const network = ["https://api.example.com/"];',
        "写了 meta.sealed（结束前保密）就不能联网：去掉 network",
      ],
      [
        'export const meta = { name: "封票", sealed: true, page: { param: "server" } };\nexport const params = [{ key: "server", label: "服务", type: "url" }];',
        "meta.page：写了 meta.sealed",
      ],
    ] as const) {
      const refused = (
        await check(
          author,
          `// ${crypto.randomUUID()}\n${exported}\nexport const judge = () => ({});`,
          WRONG_ONLY,
        )
      ).body.check;
      expect(refused.passed).toBe(false);
      expect(refused.declarationProblems?.join("；")).toContain(problem);
    }
  });

  it("keeps what a version declares when its code runs again and says nothing: broken tests, or no answer in time", async () => {
    const code = unique(`export const meta = { name: "到点", sealed: true };
export const params = [{ key: "rounds", type: "table", label: "回合", revealAtEnd: true,
  columns: [{ key: "q", type: "text", label: "题目" }] }];
export function setup(params, hongbao) {
  return { state: {}, wakeAt: hongbao.openedAt + 600000, reveal: { rounds: 1 } };
}
export function judge() { return { add: 5 }; }
export function wake() { return { reveal: { rounds: 2 } }; }
`);
    const tests = JSON.stringify({
      params: { rounds: [{ q: "一" }, { q: "二" }] },
      tests: [{ name: "加", input: "x", expect: { pending: 5 } }],
    });
    const first = (await check(author, code, tests, { name: "到点" })).body
      .check;
    expect(first, JSON.stringify(first)).toMatchObject({ passed: true });
    const { id, version } = first.judge as { id: string; version: number };
    const said = () =>
      env.DB.prepare(
        "SELECT declarations FROM judge_versions WHERE judge_id = ? AND n = ?",
      )
        .bind(id, version)
        .first<string>("declarations");
    const kept = await said();
    expect(JSON.parse(kept ?? "null")).toMatchObject({
      meta: { sealed: true },
      setup: true,
      wake: true,
    });
    // Not JSON, and a step that is none: the code is never asked.
    for (const broken of [
      "{ oops",
      JSON.stringify({ tests: [{ name: "加", inputs: "x", expect: {} }] }),
    ]) {
      const again = (await check(author, code, broken, { id })).body.check;
      expect(again).toMatchObject({
        passed: false,
        testsProblem: expect.any(String),
        judge: { version },
        // The page goes on with the version's own params.
        declarations: { meta: { sealed: true } },
      });
      expect(await said()).toBe(kept);
    }
    // The sandbox does not say in time, whatever the tests then come to:
    // the platform's trouble, not a version without params or 封票.
    const slow: ApiBindings = {
      ...bindings,
      LOADER: {
        get: (...args: Parameters<ApiBindings["LOADER"]["get"]>) => {
          const worker = env.LOADER.get(...args);
          return {
            getEntrypoint: (
              ...entry: Parameters<typeof worker.getEntrypoint>
            ) => {
              const target = worker.getEntrypoint(...entry);
              return {
                fetch: (url: string, init: RequestInit) =>
                  init.body === '{"describe":true}'
                    ? new Promise<Response>(() => {})
                    : target.fetch(url, init),
              };
            },
          };
        },
      } as unknown as ApiBindings["LOADER"],
    };
    for (const target of [{ id }, { name: "新的" }]) {
      const answer = await app.request(
        `${origin}/api/judge/check`,
        {
          method: "POST",
          headers: {
            Origin: origin,
            Cookie: author.cookie,
            "X-CSRF-Token": author.csrf,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            code: "id" in target ? code : unique(),
            tests: "id" in target ? tests : TESTS,
            judge: target,
          }),
        },
        slow,
      );
      expect(answer.status, await answer.clone().text()).toBe(503);
      expect(await said()).toBe(kept);
    }
    // Asked again and answering, all is as it was.
    const well = (await check(author, code, tests, { id })).body.check;
    expect(well).toMatchObject({ passed: true, judge: { version } });
    expect(await said()).toBe(kept);
  });

  it("writes a 份 a day per 判定器: deploys, reruns and claims, on its sender, with its 红包", async () => {
    const code = unique();
    const opened = await open(code);
    await check(author, code, WRONG_ONLY);
    const fingerprint = await sha256Hex(code);
    const claimant = await actor();
    // A judgment that times out moves the claims to the next sandbox.
    await rejects(
      submit(opened.id, claimant, "flag{ok}", stuck),
      "JUDGE_FAILED",
    );
    // Protocol 5: judged either way; the right one settles.
    expect((await submit(opened.id, claimant, "nope")).result).toBe("judged");
    expect(await submit(opened.id, claimant, "flag{ok}")).toMatchObject({
      result: "judged",
      settled: { claim: { amount: "0.30" } },
    });
    expect(await usageOf(fingerprint, 0)).toMatchObject({
      user_id: author.id,
      activity_id: opened.id,
      deploys: 1,
      reruns: 1,
      claims: 0,
      timeouts: 1,
      switches: 1,
    });
    expect(await usageOf(fingerprint, 1)).toMatchObject({
      user_id: author.id,
      activity_id: opened.id,
      claims: 2,
      timeouts: 0,
    });
    // A row only adds up.
    await expect(
      env.DB.prepare(
        "UPDATE judge_usage SET claims = 0 WHERE day = ? AND sandbox_id = ?",
      )
        .bind(usageDay(), sandboxId(fingerprint, 1))
        .run(),
    ).rejects.toThrow(/invalid_judge_usage/);
  });

  it("keeps claims on their 判定器 after a judgment the runtime cut short", async () => {
    const code = unique(`export async function judge(submission) {
  if (submission.input === "hang") await new Promise(() => {});
  if (submission.input === "flag{ok}")
    return { ok: true, amount: 30, message: "对了" };
  return { ok: false, message: "不对" };
}
`);
    const opened = await open(code);
    const fingerprint = await sha256Hex(code);
    const claimant = await actor();
    await rejects(submit(opened.id, claimant, "hang"), "JUDGE_FAILED");
    expect(
      await env.DB.prepare(
        "SELECT sandbox, failures_in_row AS failures FROM activity_code WHERE activity_id = ?",
      )
        .bind(opened.id)
        .first(),
    ).toEqual({ sandbox: 0, failures: 1 });
    expect((await submit(opened.id, claimant, "flag{ok}")).result).toBe(
      "judged",
    );
    expect(await usageOf(fingerprint, 0)).toMatchObject({
      claims: 1,
      timeouts: 1,
      switches: 0,
    });
    expect(await usageOf(fingerprint, 1)).toBeNull();
  });

  it("holds new versions and their reruns at the month's limit, never claims", async () => {
    const code = unique();
    const opened = await open(code);
    const month = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM judge_usage WHERE day >= ?",
    )
      .bind(`${usageDay().slice(0, 8)}01`)
      .first<number>("n");
    await judgeSettings({ monthly_limit: month ?? 1 });
    const refused = await check(author, unique());
    expect(refused.status).toBe(429);
    expect(refused.body.error).toEqual({
      code: "JUDGE_MONTHLY_LIMIT",
      message: "本月判定器用量到了上限，新版本暂时不能部署。",
    });
    // A version deployed on another day has no 份 today: it waits too.
    const older = unique();
    await (
      await earlierRun(author, older, "deploy", Date.now() - 2 * 86_400_000)
    ).run();
    expect((await check(author, older)).body.error).toEqual({
      code: "JUDGE_MONTHLY_LIMIT",
      message: "本月判定器用量到了上限，暂时不能重新跑测试。",
    });
    // One with today's 份 runs, and code that cannot run makes none.
    expect((await check(author, code, WRONG_ONLY)).body.check).toMatchObject({
      passed: true,
      kind: "rerun",
    });
    const imports = await check(author, `import fs from "node:fs";\n${code}`);
    expect(imports.status).toBe(200);
    expect(imports.body.check.problems).toHaveLength(1);
    // Claims go on.
    expect((await submit(opened.id, await actor(), "flag{ok}")).result).toBe(
      "judged",
    );
    expect(await usageOf(await sha256Hex(code))).toMatchObject({
      deploys: 1,
      reruns: 1,
      claims: 1,
    });
  });
});

/** Tests that pass on JUDGE but not on the same code as TESTS. */
const OTHER_TESTS = JSON.stringify({
  tests: [{ name: "答错", input: "x", expect: { ok: false, message: "不对" } }],
});

describe("代码判定红包: 版本 and 换回", () => {
  // A draft saved by a page from before 判定器 keeps its versions itself,
  // checked as ever, until it is read: then they move into a 判定器 of its
  // own (docs/judge-square-design.md §14.3; judges.test.ts has the rest).
  it("takes a page from before 判定器's versions, checked, into a 判定器 as it is read back, fixed once open", async () => {
    const first = unique();
    const second = unique();
    await check(author, first);
    await check(author, second, OTHER_TESTS);
    const at = new Date().toISOString();
    const versions: JudgeVersions = {
      next: 3,
      versions: [
        {
          n: 1,
          fingerprint: await sha256Hex(first),
          at,
          testsDigest: await sha256Hex(TESTS),
          passed: true,
          protocol: JUDGE_PROTOCOL,
        },
        {
          n: 2,
          fingerprint: await sha256Hex(second),
          at,
          testsDigest: await sha256Hex(OTHER_TESTS),
          passed: true,
          protocol: JUDGE_PROTOCOL,
        },
      ],
      restore: { n: 1, code: first },
    };
    // What is kept to restore is the very version it names.
    await rejects(
      createActivity(bindings, author.id, {
        requestId: crypto.randomUUID(),
        activity: coded(
          {},
          {
            code: second,
            versions: { ...versions, restore: { n: 1, code: second } },
          },
        ),
      }),
      "INVALID_ACTIVITY",
    );
    // And the numbers are below the next one.
    await rejects(
      createActivity(bindings, author.id, {
        requestId: crypto.randomUUID(),
        activity: coded(
          {},
          { code: second, versions: { ...versions, next: 2 } },
        ),
      }),
      "INVALID_ACTIVITY",
    );
    const saved = await createActivity(bindings, author.id, {
      requestId: crypto.randomUUID(),
      activity: coded({}, { code: second, versions }),
    });
    const judgeId = saved.config.judge?.judgeId;
    expect(judgeId).toBeTypeOf("string");
    expect(saved.config.judge?.versions).toMatchObject({
      next: 3,
      versions: [
        { n: 1, passed: true },
        { n: 2, passed: false },
      ],
      restore: { n: 1, code: first },
    });
    // Its own code with the draft's tests, run: it opens.
    await check(author, second);
    const opened = await openActivity(
      bindings,
      saved.id,
      author.id,
      saved.version,
    );
    const judge = opened.config.judge;
    if (!judge) throw new Error("No judge");
    // Edits once open leave its 判定器 as it was.
    const edited = await updateActivity(bindings, saved.id, author.id, {
      version: opened.version,
      activity: { ...opened.config, title: "改个标题", judge },
    });
    expect(edited.title).toBe("改个标题");
    expect(edited.config.judge?.judgeId).toBe(judgeId);
    await expect(
      env.DB.prepare(
        "UPDATE activity_code SET judge_id = NULL WHERE activity_id = ?",
      )
        .bind(saved.id)
        .run(),
    ).rejects.toThrow(/immutable_activity_code/);
  });

  it("checks the versions' shape: numbers below next and apart, ten at most, restoring one that passed", async () => {
    const at = new Date().toISOString();
    const version = (n: number, passed = true) => ({
      n,
      fingerprint: n.toString(16).padStart(64, "0"),
      at,
      testsDigest: "f".repeat(64),
      passed,
    });
    const good = {
      next: 3,
      versions: [version(1), version(2, false)],
      restore: { n: 1, code: "export function judge() {}" },
    };
    expect(judgeVersionsSchema.safeParse(good).success).toBe(true);
    for (const bad of [
      { ...good, restore: { n: 2, code: "x" } },
      { ...good, next: 2 },
      { ...good, versions: [version(1), version(1)] },
      {
        ...good,
        versions: [
          version(1),
          { ...version(2), fingerprint: version(1).fingerprint },
        ],
      },
      {
        next: 20,
        versions: Array.from({ length: 11 }, (_, index) => version(index + 1)),
      },
      { ...good, versions: [{ ...version(1), at: "yesterday" }] },
      { ...good, restore: { n: 1, code: " " } },
    ])
      expect(judgeVersionsSchema.safeParse(bad).success).toBe(false);
  });
});
