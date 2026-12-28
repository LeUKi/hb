import { env } from "cloudflare:test";
import type {
  ActivityStatistics,
  AuthorClaimList,
  CodeFailureList,
  JudgeRecordList,
  JudgeRecordRow,
  MyJudgmentList,
  PublicActivity,
} from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import { endActivity } from "../src/activities/lifecycle";
import { getCurrentParticipation } from "../src/activities/registration-queries";
import { scheduleActivity } from "../src/activities/schedule";
import {
  createActivity,
  getManagedActivity,
  openActivity,
  updateActivity,
} from "../src/activities/service";
import { app } from "../src/app";
import { leaksSealed, sealedRecord } from "../src/judge/sealed";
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
  rejects,
  seal,
  settings,
  unique,
} from "./code-fixtures";

// 封票 (docs/judge-wake-design.md §5): until it is over its sender gets
// nobody else's submission from anywhere, and once others are in they can
// neither stop it nor keep anyone out.

let admin: Actor;
let author: Actor;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1, page_enabled: 1 });
  await judgeSettings({ enabled: 1 });
  await plus(author);
  await give(admin, author, "20.00");
});

/** Every word it says or throws quotes what was typed. */
const BID = `export function judge(s) {
  const [verb, arg, to] = s.input.split(" ");
  if (verb === "出") return { add: Number(arg), message: "你出了 " + arg };
  if (verb === "拿")
    return { add: Number(arg), others: [{ id: Number(to), add: -Number(arg), message: "被拿走 " + arg }] };
  if (verb === "领") return { settle: true, message: "领走 " + arg };
  if (verb === "错") throw new Error("不认识 " + s.input);
  return { message: "记下 " + s.input };
}`;
const BID_TESTS = JSON.stringify({
  tests: [{ name: "出", input: "出 1", expect: { pending: 1 } }],
});

async function draft(exports = "") {
  const code = unique(`${exports}\n${BID}`);
  const passed = await check(author, code, BID_TESTS, { name: "封票测试" });
  expect(passed.body.check.passed).toBe(true);
  return createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: coded(
      {},
      { code, tests: BID_TESTS, judgeId: passed.body.check.judge?.id },
    ),
  });
}

async function open(sealed = true) {
  const saved = await draft();
  if (sealed) await seal(saved.id, {});
  return openActivity(bindings, saved.id, author.id, saved.version);
}

async function submit(activityId: string, user: Actor, input: string) {
  const result = await claimActivity(bindings, activityId, user.id, {
    submissionId: crypto.randomUUID(),
    participationMode: "code",
    input,
  }).catch((error: { code?: string }) => ({ refused: error.code }));
  await advanceAttemptCooldown(env.DB, user.id);
  return result;
}

async function get<T>(path: string, user: Actor = author) {
  const response = await app.request(
    `${origin}/api${path}`,
    { headers: { Cookie: user.cookie } },
    bindings,
  );
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as T };
}

/** Its deadline passed: over, as nothing its sender did made it. */
const expire = (activityId: string) =>
  env.DB.prepare(
    "UPDATE activities SET ended_at = ?, end_reason = 'expired', version = version + 1 WHERE id = ?",
  )
    .bind(Date.now(), activityId)
    .run();

const versionOf = async (activityId: string) =>
  (await getManagedActivity(bindings, activityId, author.id)).version;

/** Everything a sender can read of who submitted what. */
const senderReads = (activityId: string, person: Actor) =>
  [
    "judge-timeline",
    "judge-timeline?filter=claimed",
    "judge-timeline?filter=failed",
    "judge-people",
    "judge-people?q=",
    `judge-people/${person.id}`,
    "judge-facts",
    "judge-records",
    "code-failures",
    "claims",
    "statistics",
    "statistics?filter=hit",
    "registrations",
    "",
  ].map((path) => `/me/activities/${activityId}${path && "/"}${path}`);

describe("封票", () => {
  it("gives its sender nobody else's submission, reply or failure from any read of theirs until it is over, and all of it after", async () => {
    const opened = await open();
    const [one, two] = [await actor(), await actor()];
    await submit(opened.id, one, "出 7");
    await submit(opened.id, two, "拿 3 0");
    await submit(opened.id, two, `拿 3 ${one.externalId}`);
    await submit(opened.id, one, "错 秘密七七");
    await submit(opened.id, one, "记 秘密八八");
    await submit(opened.id, one, "领 秘密九九");
    await submit(opened.id, author, "我的提交");
    const words = /秘密|出 7|拿 3|出了 7|拿走 3|记下 记/;
    const paths = senderReads(opened.id, one);
    const unread: string[] = [];
    for (const path of [
      ...paths,
      `/activities/${opened.id}`,
      `/activities/${opened.id}/recipients`,
      `/activities/${opened.id}/challengers`,
      `/activities/${opened.id}/people`,
    ]) {
      const { status, text } = await get(path);
      if (status !== 200) unread.push(path.replace(/^.*\//, ""));
      expect(text, path).not.toMatch(words);
    }
    // The rest are there and answered; 下载 is refused.
    expect(unread).toEqual(["judge-records"]);
    await expire(opened.id);
    const seen = new Set<string>();
    for (const path of paths) {
      const { text } = await get(path);
      for (const word of ["秘密七七", "秘密八八", "领走 秘密九九", "被拿走 3"])
        if (text.includes(word)) seen.add(word);
    }
    expect([...seen].sort()).toEqual(
      ["秘密七七", "秘密八八", "领走 秘密九九", "被拿走 3"].sort(),
    );
  });

  it("keeps who, when and what moved in 判定记录, and the sender's own rows whole", async () => {
    const opened = await open();
    const one = await actor();
    await submit(opened.id, one, "出 7");
    await submit(opened.id, author, "出 9");
    await submit(opened.id, one, "错 1");
    const timeline = (
      await get<JudgeRecordList>(`/me/activities/${opened.id}/judge-timeline`)
    ).body.items;
    expect(timeline).toHaveLength(3);
    expect(timeline[0]).toMatchObject({
      kind: "failed",
      failure: "threw",
      detail: "封票，红包结束后才能看到具体原因。",
    });
    expect(timeline[1]).toMatchObject({
      user: { id: author.id },
      input: "出 9",
      message: "你出了 9",
    });
    expect(timeline[2]).toEqual({
      kind: "judged",
      at: expect.any(String),
      user: expect.objectContaining({ id: one.id }),
      attempt: 1,
      claimed: false,
      moved: { added: "0.07", pending: "0.07", settled: false },
    });
    // Another's judgment that moved them: what it said to them is theirs.
    await submit(opened.id, author, `拿 2 ${one.externalId}`);
    await submit(opened.id, one, `拿 1 ${author.externalId}`);
    const theirs = (
      await get<JudgeRecordList>(
        `/me/activities/${opened.id}/judge-people/${one.id}`,
      )
    ).body.items;
    const moved = theirs.find((row) => row.kind === "moved");
    expect(moved).toMatchObject({ moved: { added: "-0.02" } });
    expect(moved).not.toHaveProperty("message");
    const own = (
      await get<JudgeRecordList>(
        `/me/activities/${opened.id}/judge-people/${author.id}`,
      )
    ).body.items;
    expect(own.find((row) => row.kind === "moved")).toMatchObject({
      message: "被拿走 1",
    });
    // A player still looks back on their own, as in any 红包.
    const mine = await get<MyJudgmentList>(
      `/activities/${opened.id}/judgments`,
      one,
    );
    expect(mine.text).toContain("出 7");
    const failures = await get<CodeFailureList>(
      `/me/activities/${opened.id}/code-failures`,
    );
    expect(failures.body.items[0]?.detail).toBe(
      "封票，红包结束后才能看到具体原因。",
    );
  });

  it("says what is closed: 下载 waits for the end, 按内容 only counts, 参与名单 has no 输入", async () => {
    const opened = await open();
    const one = await actor();
    await submit(opened.id, one, "出 7");
    await submit(opened.id, one, "领 7");
    const download = await get<{ error: { code: string; message: string } }>(
      `/me/activities/${opened.id}/judge-records`,
    );
    expect(download).toMatchObject({
      status: 409,
      body: {
        error: {
          code: "JUDGE_SEALED",
          message: "这个红包封票，结束以后才能下载判定记录。",
        },
      },
    });
    const statistics = await get<ActivityStatistics>(
      `/me/activities/${opened.id}/statistics`,
    );
    expect(statistics.body).toMatchObject({
      totalAttempts: 2,
      uniqueUsers: 1,
      items: [],
      sealed: true,
      nextCursor: null,
    });
    const claims = await get<AuthorClaimList>(
      `/me/activities/${opened.id}/claims`,
    );
    expect(claims.body.items[0]).toMatchObject({
      amount: "0.07",
      judge: { attempt: 2 },
    });
    expect(claims.body.items[0]?.judge).not.toHaveProperty("input");
    expect(claims.body.items[0]?.judge).not.toHaveProperty("message");
    // Everyone is told, now and after.
    const page = await get<{ activity: PublicActivity }>(
      `/activities/${opened.id}`,
      one,
    );
    expect(page.body.activity.judge?.sealed).toBe(true);
    await expire(opened.id);
    expect(
      (await get(`/me/activities/${opened.id}/judge-records`)).status,
    ).toBe(200);
    const after = await get<AuthorClaimList>(
      `/me/activities/${opened.id}/claims`,
    );
    expect(after.body.items[0]?.judge?.input).toBe("领 7");
    // One that is not 封票 says nothing of it.
    const plain = await open(false);
    const other = await get<{ activity: PublicActivity }>(
      `/activities/${plain.id}`,
    );
    expect(other.body.activity.judge).toBeDefined();
    expect(other.body.activity.judge).not.toHaveProperty("sealed");
  });

  it("closes a 到点执行's own words the same way", () => {
    const wake: JudgeRecordRow = {
      kind: "wake",
      at: "2027-01-01T00:00:00.000Z",
      n: 1,
      dueAt: "2027-01-01T00:00:00.000Z",
      people: 1,
      notified: 0,
      message: "他出了 7",
      failure: "threw",
      detail: "他出了 7",
    };
    expect(sealedRecord(wake, "author", "someone")).toEqual({
      ...wake,
      message: undefined,
      detail: "封票，红包结束后才能看到具体原因。",
    });
    expect(sealedRecord(wake, "author", "author")).toMatchObject({
      message: "他出了 7",
      detail: "封票，红包结束后才能看到具体原因。",
    });
  });

  it("is not its sender's to end once anyone else was judged, unless its code paused or the 站长 stopped it", async () => {
    const held = async (id: string) =>
      (await getManagedActivity(bindings, id, author.id)).judgeSealed;
    const alone = await open();
    await submit(alone.id, author, "记");
    expect(await held(alone.id)).toEqual({ held: false });
    expect(
      (
        await endActivity(
          bindings,
          alone.id,
          author.id,
          await versionOf(alone.id),
        )
      ).status,
    ).toBe("ended");
    expect(await held(alone.id)).toBeUndefined();

    const opened = await open();
    const one = await actor();
    // Nothing pending, nothing claimed: any other 红包 could end now.
    await submit(opened.id, one, "记");
    expect(await held(opened.id)).toEqual({ held: true });
    await expect(
      endActivity(bindings, opened.id, author.id, await versionOf(opened.id)),
    ).rejects.toMatchObject({
      code: "JUDGE_SEALED",
      message:
        "这个红包封票，已经有别人提交过，不能提前结束。判定器出错暂停了才可以。",
    });
    // Its sender cannot make it fail until it pauses, to end it and look.
    for (let index = 0; index < 6; index += 1)
      await submit(opened.id, author, "错");
    expect(await held(opened.id)).toEqual({ held: true });
    for (let index = 0; index < 5; index += 1)
      await submit(opened.id, one, "错");
    expect(await held(opened.id)).toEqual({ held: false });
    expect(
      (
        await endActivity(
          bindings,
          opened.id,
          author.id,
          await versionOf(opened.id),
        )
      ).status,
    ).toBe("ended");

    const plain = await open(false);
    await submit(plain.id, one, "记");
    expect(await held(plain.id)).toBeUndefined();
    expect(
      (
        await endActivity(
          bindings,
          plain.id,
          author.id,
          await versionOf(plain.id),
        )
      ).status,
    ).toBe("ended");

    const stopped = await open();
    await submit(stopped.id, one, "记");
    await stopCodeActivity(bindings, stopped.id, admin.id);
    expect(
      (await getManagedActivity(bindings, stopped.id, author.id)).status,
    ).toBe("ended");
  });

  it("keeps those judged in: a 黑名单 or a level since bars only newcomers, and no 人机验证 is asked halfway", async () => {
    const opened = await open();
    const [one, two] = [await actor(), await actor()];
    await submit(opened.id, one, "记 1");
    const managed = await getManagedActivity(bindings, opened.id, author.id);
    const barred = await updateActivity(bindings, opened.id, author.id, {
      version: managed.version,
      activity: {
        ...managed.config,
        blocked: [one, two].map(({ id, externalId }) => ({
          username: `code_${id.slice(0, 8)}`,
          linuxDoId: externalId,
        })),
      },
    });
    expect(barred.config.blocked).toHaveLength(2);
    const standing = async (user: Actor) =>
      (await getCurrentParticipation(bindings, opened.id, user.id)).blocked;
    expect(await standing(one)).toBeUndefined();
    expect(await standing(two)).toBe(true);
    expect(await submit(opened.id, one, "记 2")).not.toHaveProperty("refused");
    expect(await submit(opened.id, two, "记 2")).toEqual({
      refused: "CLAIM_BLOCKED",
    });
    await expect(
      updateActivity(bindings, opened.id, author.id, {
        version: barred.version,
        activity: { ...barred.config, humanCheck: true },
      }),
    ).rejects.toMatchObject({
      message: "这个红包封票，开放后不能再打开人机验证，也不能换一种",
    });
    // In a 红包 that is not 封票 both are as they were.
    const plain = await open(false);
    await submit(plain.id, one, "记 1");
    const before = await getManagedActivity(bindings, plain.id, author.id);
    const after = await updateActivity(bindings, plain.id, author.id, {
      version: before.version,
      activity: {
        ...before.config,
        humanCheck: true,
        blocked: [
          { username: `code_${one.id.slice(0, 8)}`, linuxDoId: one.externalId },
        ],
      },
    });
    expect(after.config.humanCheck).toBe(true);
    expect(await submit(plain.id, one, "记 2")).toEqual({
      refused: "CLAIM_BLOCKED",
    });
  });

  it("opens, and is timed, only with its 判定器's own page; never one that goes online or has its sender fill the page in", async () => {
    // Saved as https://game.example.com/, the same page.
    const page = "https://game.example.com";
    const saved = await draft();
    await seal(saved.id, { page });
    expect(
      (await getManagedActivity(bindings, saved.id, author.id))
        .openingBlockedReason,
    ).toBe("JUDGE_SEALED_PAGE");
    await rejects(
      openActivity(bindings, saved.id, author.id, saved.version),
      "JUDGE_SEALED_PAGE",
    );
    await rejects(
      scheduleActivity(bindings, saved.id, author.id, {
        version: saved.version,
        at: new Date(Date.now() + 3_600_000).toISOString(),
      }),
      "JUDGE_SEALED_PAGE",
    );
    const other = await updateActivity(bindings, saved.id, author.id, {
      version: saved.version,
      activity: {
        ...saved.config,
        pageUrl: "https://elsewhere.example.com/",
      },
    });
    await seal(saved.id, { page });
    await rejects(
      openActivity(bindings, saved.id, author.id, other.version),
      "JUDGE_SEALED_PAGE",
    );
    const right = await updateActivity(bindings, saved.id, author.id, {
      version: other.version,
      activity: { ...other.config, pageUrl: page },
    });
    await seal(saved.id, { page });
    const opened = await openActivity(
      bindings,
      saved.id,
      author.id,
      right.version,
    );
    expect(opened.status).toBe("active");
    // Fixed from then on, as any 附带网页.
    await rejects(
      updateActivity(bindings, saved.id, author.id, {
        version: opened.version,
        activity: { ...opened.config, pageUrl: "" },
      }),
      "PAGE_LOCKED",
    );

    const filled = await draft();
    await seal(filled.id, { page: { param: "server" } });
    await rejects(
      openActivity(bindings, filled.id, author.id, filled.version),
      "JUDGE_SEALED_INVALID",
    );
    await judgeSettings({ network_enabled: 1 });
    const online = await draft(
      'export const network = ["https://example.com"];',
    );
    await seal(online.id, {});
    await rejects(
      openActivity(bindings, online.id, author.id, online.version),
      "JUDGE_SEALED_INVALID",
    );
  });

  it("refuses at 部署 what a 封票 判定器 may not declare", async () => {
    await judgeSettings({ network_enabled: 1 });
    for (const code of [
      `export const meta = { name: "封票", sealed: true };
export const network = ["https://example.com"];`,
      `export const meta = { name: "封票", sealed: true, page: { param: "server" } };
export const params = [{ key: "server", type: "url", label: "服务器" }];`,
    ]) {
      const { body } = await check(
        author,
        unique(`${code}\n${BID}`),
        BID_TESTS,
        { name: "封票" },
      );
      expect(body.check.passed).toBe(false);
      expect(JSON.stringify(body.check)).toMatch(/meta[^"]*sealed/);
    }
    const declared = (meta: object) =>
      ({
        meta: { name: "封票", ...meta },
        params: [],
        hongbao: null,
        check: false,
      }) as Parameters<typeof leaksSealed>[0];
    const asked = { param: "server" };
    expect(leaksSealed(declared({ sealed: true }), true)).toBe(true);
    expect(leaksSealed(declared({ sealed: true, page: asked }), false)).toBe(
      true,
    );
    expect(
      leaksSealed(declared({ sealed: true, page: "https://a.cn/" }), false),
    ).toBe(false);
    expect(leaksSealed(declared({ page: asked }), true)).toBe(false);
  });
});
