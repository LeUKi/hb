import { env } from "cloudflare:test";
import type { JudgeInput } from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { paramsCommitment } from "../../../kit/runtime/index.mjs";
import { claimActivity } from "../src/activities/claim-service";
import { openScheduled, scheduleActivity } from "../src/activities/schedule";
import {
  createActivity,
  getPublicActivity,
  openActivity,
} from "../src/activities/service";
import { findActivity } from "../src/activities/storage";
import { app } from "../src/app";
import { updateMyJudge } from "../src/judge/judges";
import { judgeRecords } from "../src/judge/records";
import { findJudgeRow } from "../src/judge/storage";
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
} from "./code-fixtures";

// A 代码判定红包's params from opening on (docs/judge-square-design.md §3,
// §10): held to the declarations and check() as it opens, the secret ones
// sealed, every judgment given them, and the secret ones out once it is over.

let admin: Actor;
let author: Actor;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({ enabled: 1, daily_deploy_limit: 20 });
  await plus(author);
  await give(admin, author, "5.00");
});

const GUESS = `export const params = [
  { key: "max", label: "最大", type: "integer", min: 2, default: 100 },
  { key: "answer", label: "答案", type: "integer", secret: true },
];
export function check(params) {
  return params.answer > params.max
    ? [{ key: "answer", message: \`答案不能大于 \${params.max}\` }]
    : [];
}
export function judge(submission) {
  return Number(submission.input) === submission.params.answer
    ? { ok: true, amount: submission.share.min, message: "猜中了" }
    : { ok: false, message: \`不对，范围 1–\${submission.params.max}\` };
}
`;
const TESTS = JSON.stringify({
  params: { answer: 7 },
  tests: [{ name: "猜中", input: "7", expect: { ok: true } }],
});

/** Deployed into a 判定器, then a draft of it with these params. */
async function draft(params: Record<string, unknown>) {
  const code = `${GUESS}// ${crypto.randomUUID()}`;
  const made = await check(author, code, TESTS, { name: "猜数字" });
  expect(made.body.check.passed).toBe(true);
  const judge: Partial<JudgeInput> = {
    code,
    tests: TESTS,
    judgeId: made.body.check.judge?.id,
    params,
  };
  return createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: coded({}, judge),
  });
}

async function submit(activityId: string, user: Actor, input: string) {
  const result = await claimActivity(bindings, activityId, user.id, {
    submissionId: crypto.randomUUID(),
    participationMode: "code",
    input,
  });
  await advanceAttemptCooldown(env.DB, user.id);
  return result;
}

describe("判定器's params as it opens", () => {
  it("opens only with params as declared and past check(), and is timed only so", async () => {
    const missing = await draft({ max: 10 });
    await expect(
      openActivity(bindings, missing.id, author.id, missing.version),
    ).rejects.toMatchObject({
      code: "JUDGE_PARAMS_INVALID",
      message: "判定器的参数还没填好，草稿已保存。",
    });
    const tooBig = await draft({ max: 10, answer: 20 });
    await expect(
      openActivity(bindings, tooBig.id, author.id, tooBig.version),
    ).rejects.toMatchObject({
      code: "JUDGE_PARAMS_REJECTED",
      message: "参数没通过判定器的检查：答案不能大于 10，草稿已保存。",
    });
    await rejects(
      scheduleActivity(bindings, tooBig.id, author.id, {
        version: tooBig.version,
        at: new Date(Date.now() + 3_600_000).toISOString(),
      }),
      "JUDGE_PARAMS_REJECTED",
    );
  });

  it("asks check() about the time it opens at: now, or as timed, also once that time has come", async () => {
    // docs/judge-wake-design.md §7. A first round, which closes when the
    // 红包 opens or later, and before it ends.
    const code = `export const params = [{
  key: "rounds", label: "回合", type: "table", minRows: 1,
  columns: [
    { key: "question", label: "题目", type: "text" },
    { key: "closesAt", label: "收答案到", type: "time" },
  ],
  default: [{ question: null, closesAt: null }],
}];
export function check(params, hongbao) {
  const at = params.rounds[0].closesAt;
  return at < hongbao.openedAt
    ? [{ key: "rounds", message: "早于开放" }]
    : at >= hongbao.endsAt
      ? [{ key: "rounds", message: "晚于截止" }]
      : [];
}
export function judge() {
  return { ok: false, message: "不对" };
}
// ${crypto.randomUUID()}`;
    const tests = JSON.stringify({
      params: { rounds: [{ question: "几点", closesAt: 1792843200000 }] },
      tests: [
        {
          name: "不对",
          input: "7",
          now: 1792843200000,
          expect: { ok: false },
        },
      ],
    });
    const made = await check(author, code, tests, { name: "答题" });
    expect(made.body.check.passed).toBe(true);
    const drafted = (rounds?: unknown) =>
      createActivity(bindings, author.id, {
        requestId: crypto.randomUUID(),
        activity: coded(
          {},
          {
            code,
            tests,
            judgeId: made.body.check.judge?.id,
            params: rounds ? { rounds } : {},
          },
        ),
      });
    const hour = 3_600_000;
    const at = Math.ceil(Date.now() / hour) * hour + hour;
    const time = (ms: number) => new Date(ms).toISOString();

    // The default's empty cells are the sender's to fill.
    const empty = await drafted();
    await rejects(
      openActivity(bindings, empty.id, author.id, empty.version),
      "JUDGE_PARAMS_INVALID",
    );

    // Opened now, its default day: too late, or already past.
    for (const [closesAt, message] of [
      [at + 48 * hour, "晚于截止"],
      [at - 3 * hour, "早于开放"],
    ] as const) {
      const saved = await drafted([{ question: "几点", closesAt }]);
      await expect(
        openActivity(bindings, saved.id, author.id, saved.version),
      ).rejects.toMatchObject({
        code: "JUDGE_PARAMS_REJECTED",
        message: `参数没通过判定器的检查：${message}，草稿已保存。`,
      });
    }

    // Timed: about the time it is timed to, and each it is changed to.
    const saved = await drafted([{ question: "几点", closesAt: at }]);
    await rejects(
      scheduleActivity(bindings, saved.id, author.id, {
        version: saved.version,
        at: time(at + hour),
      }),
      "JUDGE_PARAMS_REJECTED",
    );
    const timed = await scheduleActivity(bindings, saved.id, author.id, {
      version: saved.version,
      at: time(at),
    });
    await rejects(
      scheduleActivity(bindings, saved.id, author.id, {
        version: timed.version,
        at: time(at + hour),
      }),
      "JUDGE_PARAMS_REJECTED",
    );

    // That time come, a little late: still the time it was timed to, which
    // is when the round closes, and not a moment after it.
    const due = Math.floor(Date.now() / 60_000) * 60_000 - 60_000;
    await env.DB.prepare(
      `UPDATE activities SET scheduled_open_at = ?,
         config = json_set(config, '$.judge.params.rounds[0].closesAt', ?)
       WHERE id = ?`,
    )
      .bind(due, due, saved.id)
      .run();
    expect(await openScheduled(bindings, saved.id)).toEqual({
      kind: "opened",
    });
  });

  it("seals the secret ones, gives every judgment all of them, and publishes them once it is over", async () => {
    // One left from another version is let go.
    const saved = await draft({ answer: 42, old: "x" });
    const opened = await openActivity(
      bindings,
      saved.id,
      author.id,
      saved.version,
    );
    const before = (await getPublicActivity(bindings, opened.id)).judge;
    expect(before?.judge).toMatchObject({ name: "猜数字", version: 1 });
    // Everyone sees 最大; 答案 only as a 封存值.
    expect(before?.params).toEqual([
      {
        param: {
          key: "max",
          label: "最大",
          type: "integer",
          min: 2,
          default: 100,
        },
        value: 100,
      },
    ]);
    expect(before?.sealedParams).toEqual({
      count: 1,
      commitment: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const row = await findJudgeRow(env, opened.id);
    expect(row?.paramsPublic).toBe('{"max":100}');
    // The code gets them all, as declared.
    const wrong = (await submit(opened.id, await actor(), "7")) as {
      message: string;
    };
    expect(wrong.message).toBe("不对，范围 1–100");
    // Protocol 5: judged, and settled at once ({ ok: true, amount }).
    expect(await submit(opened.id, await actor(), "42")).toMatchObject({
      result: "judged",
      settled: { claim: { amount: "0.01" } },
    });
    // Its sender's records carry them, and the seal.
    const records = await judgeRecords(bindings, opened.id, author.id);
    expect(records.params).toEqual({ max: 100, answer: 42 });
    expect(records.paramsSealed).toEqual({
      keys: ["answer"],
      commitment: before?.sealedParams?.commitment,
      salt: null,
    });
    await env.DB.prepare("UPDATE activities SET deadline = ? WHERE id = ?")
      .bind(Date.now() - 1000, opened.id)
      .run();
    const after = (await getPublicActivity(bindings, opened.id)).judge;
    expect(
      after?.params?.map(({ param, value }) => [param.key, value]),
    ).toEqual([
      ["max", 100],
      ["answer", 42],
    ]);
    const salt = after?.sealedParams?.salt ?? "";
    expect(salt).toMatch(/^[0-9a-f]{64}$/);
    // Anyone can check them: SHA-256 of the sorted JSON, a newline, the salt.
    expect(paramsCommitment({ answer: 42 }, salt)).toBe(
      before?.sealedParams?.commitment,
    );
    expect(
      (await judgeRecords(bindings, opened.id, author.id)).paramsSealed?.salt,
    ).toBe(salt);
  });

  it("tells a server about it (judge-address §13.2): a draft whose it is and its page, no params; then its 判定器 and the params everyone sees, the sealed ones once it is over", async () => {
    const read = async (id: string) => {
      const response = await app.request(
        `${origin}/api/hongbao/${id}`,
        {},
        bindings,
      );
      return {
        status: response.status,
        open: response.headers.get("Access-Control-Allow-Origin"),
        body: (await response.json()) as Record<string, unknown>,
      };
    };
    const saved = await draft({ answer: 42 });
    expect(await read(saved.id)).toEqual({
      status: 200,
      open: "*",
      // Whose and its page; no params, they may still change.
      body: {
        id: saved.id,
        status: "draft",
        sender: author.externalId,
        page: null,
        pageAt: null,
      },
    });
    const opened = await openActivity(
      bindings,
      saved.id,
      author.id,
      saved.version,
    );
    const shown = await getPublicActivity(bindings, opened.id);
    const by = shown.judge;
    const running = await read(opened.id);
    expect(running.body).toEqual({
      id: opened.id,
      status: "active",
      paused: false,
      sender: author.externalId,
      judge: { id: by?.judge?.id, version: 1 },
      fingerprint: by?.fingerprint,
      params: { max: 100 },
      // Its money and times (§13.7), as the 红包 page shows them: a 🐟额红包,
      // nobody judged yet, so all of it still unclaimed.
      unit: "🐟",
      // 三方积分 (third-party-points §10): LDC's and 🐟's step is 0.01.
      step: "0.01",
      points: null,
      pool: "1.00",
      raised: "0.00",
      raises: null,
      unclaimed: "1.00",
      units: { pool: 100, raised: 0, unclaimed: 100 },
      openedAt: shown.openedAt,
      deadlineAt: shown.deadlineAt,
      page: null,
      pageAt: null,
      scope: null,
    });
    // Its 领取范围 (2026-11-07): the levels and the people by their names
    // now, so a game's own server turns away those who could never claim.
    await env.DB.prepare(
      "UPDATE activities SET config = json_set(config, '$.scope', json(?)) WHERE id = ?",
    )
      .bind(
        JSON.stringify({
          levels: { min: 1, max: 2 },
          users: [{ username: "Someone", linuxDoId: null }],
        }),
        opened.id,
      )
      .run();
    expect((await read(opened.id)).body.scope).toEqual({
      levels: [1, 2],
      users: [{ username: "Someone" }],
    });
    // To the millisecond, as its judge is given them.
    expect(Date.parse(String(running.body.openedAt))).toBe(
      (await findActivity(env, opened.id))?.openedAt,
    );
    await env.DB.prepare("UPDATE activities SET deadline = ? WHERE id = ?")
      .bind(Date.now() - 1000, opened.id)
      .run();
    expect((await read(opened.id)).body).toMatchObject({
      status: "ended",
      params: { max: 100, answer: 42 },
    });
    expect((await read(crypto.randomUUID())).status).toBe(404);
  });

  it("shows the code from opening on once its 判定器 is made 一直公开 (§2), the seed still at the end", async () => {
    const saved = await draft({ answer: 42 });
    const opened = await openActivity(
      bindings,
      saved.id,
      author.id,
      saved.version,
    );
    const before = (await getPublicActivity(bindings, opened.id)).judge;
    expect(before?.code).toBeUndefined();
    const judgeId = (await findJudgeRow(env, opened.id))?.judgeId ?? "";
    await updateMyJudge(bindings, author.id, judgeId, {
      name: "猜数字",
      description: "",
      codePublic: "always",
    });
    const after = (await getPublicActivity(bindings, opened.id)).judge;
    expect(after?.code).toContain("export function judge");
    expect(after?.seed).toBeUndefined();
    expect(after?.seedCommitment).toMatch(/^[0-9a-f]{64}$/);
    expect(after?.sealedParams?.salt).toBeUndefined();
  });
});
