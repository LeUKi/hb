import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { seedCommitment } from "../../../kit/runtime/index.mjs";
import { deleteActivity } from "../src/activities/deletion";
import {
  createActivity,
  getManagedActivity,
  getPublicActivity,
  openActivity,
  updateActivity,
} from "../src/activities/service";
import { readAccount } from "../src/balance/ledger";
import { CODE_OPENING_ALLOWED, codeOpeningDay } from "../src/judge/opening";
import { findJudgeRow, readSeed } from "../src/judge/storage";
import { sha256Hex } from "../src/security/crypto";
import {
  type Actor,
  actor,
  bindings,
  check,
  coded,
  give,
  JUDGE,
  judgeSettings,
  plus,
  rejects,
  settings,
  TESTS,
} from "./code-fixtures";

// 代码判定红包 (docs/programmable-hongbao-design.md): who may send one, how its
// code is kept, 部署, and opening with a sealed seed and a locked pool.

const draft = (input = coded()) =>
  createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: input,
  });

let admin: Actor;
let author: Actor;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({ enabled: 1, daily_open_limit: 3 });
  await plus(author);
  await give(admin, author, "5.00");
});

describe("代码判定红包: sending one", () => {
  it("is for anyone signed in while its switch is on, PLUS or not (2026-10-28)", async () => {
    const stranger = await actor();
    await give(admin, stranger, "1.00");
    const saved = await createActivity(bindings, stranger.id, {
      requestId: crypto.randomUUID(),
      activity: coded(),
    });
    expect(saved.config.money.mode).toBe("code");
    await judgeSettings({ enabled: 0 });
    await rejects(draft(), "CODE_HONGBAO_PAUSED");
    await rejects(
      createActivity(bindings, stranger.id, {
        requestId: crypto.randomUUID(),
        activity: coded(),
      }),
      "CODE_HONGBAO_PAUSED",
    );
  });

  it("keeps the code to its sender: encrypted, back in their own read, never on the page", async () => {
    const saved = await draft();
    expect(saved.config.judge).toEqual({
      prompt: "输入 flag",
      code: JUDGE,
      tests: TESTS,
    });
    const row = await env.DB.prepare(
      "SELECT * FROM activity_code WHERE activity_id = ?",
    )
      .bind(saved.id)
      .first<Record<string, unknown>>();
    expect(row?.fingerprint).toBe(await sha256Hex(JUDGE));
    expect(String(row?.code_ciphertext)).not.toContain("flag{ok}");
    expect(row?.seed_commitment).toBeNull();
    const config = await env.DB.prepare(
      "SELECT config FROM activities WHERE id = ?",
    )
      .bind(saved.id)
      .first<string>("config");
    expect(config).not.toContain("flag{ok}");
    const own = await getPublicActivity(bindings, saved.id, author.id);
    expect(JSON.stringify(own)).not.toContain("flag{ok}");
    expect(own.judge?.fingerprint).toBe(await sha256Hex(JUDGE));
    // Anyone with its link (05 §5): the prompt, but no fingerprint while
    // the code may still change, nor why it cannot open yet.
    const shown = await getPublicActivity(bindings, saved.id);
    expect(shown.status).toBe("draft");
    expect(shown.judge?.prompt).toBe("输入 flag");
    expect(shown.judge).not.toHaveProperty("fingerprint");
    expect(shown).not.toHaveProperty("openingBlockedReason");
    expect(JSON.stringify(shown)).not.toContain("flag{ok}");

    // A draft may change its code, or stop being 代码判定.
    const changed = await updateActivity(bindings, saved.id, author.id, {
      version: saved.version,
      activity: coded({}, { code: `${JUDGE}// v2\n` }),
    });
    expect(changed.config.judge?.code).toContain("// v2");
    const { judge: _judge, ...rest } = coded();
    const fixed = await updateActivity(bindings, saved.id, author.id, {
      version: changed.version,
      activity: {
        ...rest,
        participationMode: "direct",
        forceDedicated: false,
        money: { mode: "fixed", totalAmount: "0.03", count: 3 },
      },
    });
    expect(fixed.config.judge).toBeUndefined();
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM activity_code WHERE activity_id = ?",
      )
        .bind(saved.id)
        .first("n"),
    ).toBe(0);
  });

  it("deploys the code and runs its tests by the kit's rules", async () => {
    const passed = await check(author);
    expect(passed.status).toBe(200);
    expect(passed.body.check).toMatchObject({
      fingerprint: await sha256Hex(JUDGE),
      testsDigest: await sha256Hex(TESTS),
      passed: true,
      problems: [],
      unstable: [],
      kind: "deploy",
      deploysLeft: 9,
    });
    expect(passed.body.check.tests.map((test) => test.passed)).toEqual([
      true,
      true,
    ]);

    const failing = await check(
      author,
      JUDGE,
      JSON.stringify({
        tests: [
          { name: "答对", input: "flag{ok}", expect: { ok: true, amount: 50 } },
        ],
      }),
    );
    expect(failing.body.check.passed).toBe(false);
    expect(failing.body.check.tests[0]?.problem).toBe(
      "应该领到 50，实际领到 30",
    );

    const imports = await check(author, `import fs from "node:fs";\n${JUDGE}`);
    expect(imports.body.check).toMatchObject({
      passed: false,
      problems: [{ line: 1 }],
      tests: [],
    });
    const broken = await check(author, "export function judge( {");
    expect(broken.body.check.passed).toBe(false);
    expect(broken.body.check.loadProblem).toContain("代码加载不了");
    // tests.json given as the code, its tests with params: it says the code
    // will not load, not that the params are unknown.
    const testsText = JSON.stringify({
      params: { answer: 42 },
      tests: [{ name: "猜中", input: "42", expect: { ok: true } }],
    });
    const swapped = await check(author, testsText, testsText);
    expect(swapped.status).toBe(200);
    expect(swapped.body.check).toMatchObject({
      passed: false,
      loadProblem: expect.stringMatching(
        /^代码加载不了：.*SyntaxError: Unexpected token/s,
      ),
      tests: [],
    });
    const badTests = await check(
      author,
      JUDGE,
      JSON.stringify({ tests: [{}] }),
    );
    expect(badTests.body.check.testsProblem).toContain("第 1 条测试");

    const random = await check(
      author,
      `export function judge() {
  return { ok: false, message: String(crypto.getRandomValues(new Uint32Array(1))[0]) };
}`,
      JSON.stringify({
        tests: [{ name: "随便", input: "x", expect: { ok: false } }],
      }),
    );
    expect(random.body.check.unstable).toEqual(["随便"]);

    // Not PLUS: deploys all the same (2026-10-28).
    const stranger = await actor();
    expect((await check(stranger)).status).toBe(200);
  });

  it("runs a multi-step test step by step as the claims would go, and the whole of it twice", async () => {
    const code = `export function judge(s) {
  const tries = (s.state?.tries ?? 0) + 1;
  if (s.input === "flag{ok}")
    return { ok: true, amount: 30, message: \`\${s.user.username} 第 \${s.user.attempts + 1} 次答对，\${s.claims.length} 人领过\` };
  return { ok: false, message: "不对", state: { tries } };
}`;
    const scenario = (last: Record<string, unknown>, who = "小红") =>
      JSON.stringify({
        tests: [
          {
            name: "两个人",
            hongbao: { total: 100 },
            steps: [
              {
                who: "小明",
                input: "x",
                expect: { ok: false, state: { tries: 1 } },
              },
              {
                who: "小明",
                input: "flag{ok}",
                expect: {
                  ok: true,
                  amount: 30,
                  message: "小明 第 2 次答对，0 人领过",
                },
              },
              { who, input: "flag{ok}", expect: last },
            ],
          },
        ],
      });
    const passed = await check(
      author,
      code,
      scenario({
        ok: true,
        messageIncludes: "1 人领过",
        stateIncludes: { tries: 1 },
      }),
    );
    expect(passed.body.check).toMatchObject({
      passed: true,
      unstable: [],
      tests: [
        { name: "两个人", passed: true, actual: { ok: true, amount: 30 } },
      ],
    });
    const failing = await check(
      author,
      code,
      scenario({ ok: true, amount: 50 }),
    );
    expect(failing.body.check.tests[0]?.problem).toBe(
      "第 3 步（小红）：应该领到 50，实际领到 30",
    );
    const twice = await check(author, code, scenario({ ok: true }, "小明"));
    expect(twice.body.check.tests[0]?.problem).toBe(
      "第 3 步（小明）：已经结算了，线上不会交给代码",
    );

    const random = await check(
      author,
      `export function judge(s) {
  if (s.input === "a") return { ok: false };
  return { ok: false, message: String(crypto.getRandomValues(new Uint32Array(1))[0]) };
}`,
      JSON.stringify({
        tests: [
          {
            name: "第二步真随机",
            steps: [
              { who: "小明", input: "a", expect: { ok: false } },
              { who: "小红", input: "b", expect: { ok: false } },
            ],
          },
        ],
      }),
    );
    expect(random.body.check).toMatchObject({
      passed: true,
      unstable: ["第二步真随机"],
    });
  });

  it("opens only with code and tests that passed, sealing a seed and locking the pool", async () => {
    const saved = await draft();
    expect(saved.openingBlockedReason).toBe("JUDGE_CHECK_REQUIRED");
    await expect(
      openActivity(bindings, saved.id, author.id, saved.version),
    ).rejects.toMatchObject({
      code: "JUDGE_CHECK_REQUIRED",
      message: "还没有测试全过的判定器，草稿已保存。",
    });
    // A pass for other tests is not a pass for these: they changed since,
    // and want a rerun (redesign/07 §5).
    await check(
      author,
      JUDGE,
      JSON.stringify({
        tests: [{ name: "答错", input: "x", expect: { ok: false } }],
      }),
    );
    expect(
      (await getManagedActivity(bindings, saved.id, author.id))
        .openingBlockedReason,
    ).toBe("JUDGE_RERUN_REQUIRED");
    await expect(
      openActivity(bindings, saved.id, author.id, saved.version),
    ).rejects.toMatchObject({
      code: "JUDGE_RERUN_REQUIRED",
      message: "测试改过了，要重新跑一遍，草稿已保存。",
    });
    await check(author);
    expect(
      (await getManagedActivity(bindings, saved.id, author.id))
        .openingBlockedReason,
    ).toBeUndefined();

    const opened = await openActivity(
      bindings,
      saved.id,
      author.id,
      saved.version,
    );
    expect(opened.status).toBe("active");
    expect(await readAccount(bindings, author.id)).toMatchObject({
      availableMinor: 400,
      lockedMinor: 100,
    });
    const row = await findJudgeRow(bindings, saved.id);
    if (!row) throw new Error("No code row");
    const seed = await readSeed(bindings, row);
    expect(row.seedCommitment).toBe(seedCommitment(saved.id, seed));
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM reward_inventory WHERE activity_id = ?",
      )
        .bind(saved.id)
        .first("n"),
    ).toBe(0);

    // From now on the code, tests and prompt stay as they were.
    await rejects(
      updateActivity(bindings, saved.id, author.id, {
        version: opened.version,
        activity: coded({}, { code: `${JUDGE}// v2\n` }),
      }),
      "INVALID_ACTIVITY",
    );
    const edited = await updateActivity(bindings, saved.id, author.id, {
      version: opened.version,
      activity: { ...opened.config, title: "改个标题" },
    });
    expect(edited.title).toBe("改个标题");
    await expect(
      env.DB.prepare(
        "UPDATE activity_code SET prompt = '换个提示' WHERE activity_id = ?",
      )
        .bind(saved.id)
        .run(),
    ).rejects.toThrow(/immutable_activity_code/);
  });

  it("opens as many a day as 判定器设置 says, more for PLUS (2026-11-07)", async () => {
    await judgeSettings({ daily_open_limit: 1, daily_open_limit_plus: 2 });
    const stranger = await actor();
    await give(admin, stranger, "2.00");
    await check(author);
    await check(stranger);
    const draftOf = (user: Actor) =>
      createActivity(bindings, user.id, {
        requestId: crypto.randomUUID(),
        activity: coded(),
      });
    // The opening write holds the same number (judge/opening.ts).
    const allowed = async (id: string) =>
      (
        await env.DB.prepare(
          `SELECT ${CODE_OPENING_ALLOWED} AS ok FROM activities WHERE id = ?`,
        )
          .bind(codeOpeningDay(), id)
          .first<{ ok: number }>()
      )?.ok;

    // Not PLUS: one a day.
    const theirs = await draftOf(stranger);
    await openActivity(bindings, theirs.id, stranger.id, theirs.version);
    const theirSecond = await draftOf(stranger);
    expect(theirSecond.openingBlockedReason).toBe("CODE_HONGBAO_DAILY_LIMIT");
    expect(await allowed(theirSecond.id)).toBe(0);
    await rejects(
      openActivity(bindings, theirSecond.id, stranger.id, theirSecond.version),
      "CODE_HONGBAO_DAILY_LIMIT",
    );

    // PLUS: two.
    const first = await draft();
    await openActivity(bindings, first.id, author.id, first.version);
    const second = await draft();
    expect(second.openingBlockedReason).toBeUndefined();
    expect(await allowed(second.id)).toBe(1);
    await openActivity(bindings, second.id, author.id, second.version);
    const third = await draft();
    expect(third.openingBlockedReason).toBe("CODE_HONGBAO_DAILY_LIMIT");
    expect(await allowed(third.id)).toBe(0);
    await rejects(
      openActivity(bindings, third.id, author.id, third.version),
      "CODE_HONGBAO_DAILY_LIMIT",
    );
  });

  it("deletes a draft of one, its code and 密钥 with it (2026-11-07)", async () => {
    await check(author);
    const saved = await draft();
    await env.DB.prepare(
      "INSERT INTO activity_keys (activity_id, names, ciphertext, updated_at) VALUES (?, '[\"token\"]', 'c', ?)",
    )
      .bind(saved.id, Date.now())
      .run();
    const deleted = await deleteActivity(
      bindings,
      author.id,
      saved.id,
      saved.version,
    );
    expect(deleted).toMatchObject({ id: saved.id, deleted: true });
    // Still listed as every 代码判定红包 is; the square never shows it.
    const row = await env.DB.prepare(
      `SELECT join_square, title, config,
        (SELECT COUNT(*) FROM activity_code WHERE activity_id = a.id) AS code,
        (SELECT COUNT(*) FROM activity_keys WHERE activity_id = a.id) AS keys
        FROM activities a WHERE id = ?`,
    )
      .bind(saved.id)
      .first();
    expect(row).toEqual({
      join_square: 1,
      title: "",
      config: "{}",
      code: 0,
      keys: 0,
    });
    // Asked again with the version it had: the same answer.
    await expect(
      deleteActivity(bindings, author.id, saved.id, saved.version),
    ).resolves.toMatchObject({ deleted: true });
  });

  it("holds its rules in the database too", async () => {
    await check(author);
    const saved = await draft();
    const opened = await openActivity(
      bindings,
      saved.id,
      author.id,
      saved.version,
    );
    // No 口令; a share (protocol 5: a settlement) of 0.01 up to what the
    // pool holds, and a claim only for someone settled with their pending.
    await expect(
      env.DB.prepare(
        "INSERT INTO activity_passwords (id, activity_id, digest, ciphertext, position, created_at) VALUES (?, ?, 'd', 'c', 0, 0)",
      )
        .bind(crypto.randomUUID(), opened.id)
        .run(),
    ).rejects.toThrow(/direct_activity_has_no_passwords/);
    for (const amount of [0, 101])
      await expect(
        env.DB.prepare(
          "INSERT INTO reward_inventory (id, activity_id, position, kind, amount_minor, created_at) VALUES (?, ?, 0, 'ldc', ?, 0)",
        )
          .bind(crypto.randomUUID(), opened.id, amount)
          .run(),
      ).rejects.toThrow();
    const share = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO reward_inventory (id, activity_id, position, kind, amount_minor, created_at) VALUES (?, ?, 0, 'ldc', 98, 0)",
    )
      .bind(share, opened.id)
      .run();
    // Nobody here has 0.98 pending: no claim takes it.
    await expect(
      env.DB.prepare(
        "INSERT INTO claims (id, activity_id, user_id, inventory_id, password_id, claimed_at) VALUES (?, ?, ?, ?, NULL, 0)",
      )
        .bind(crypto.randomUUID(), opened.id, author.id, share)
        .run(),
    ).rejects.toThrow(/invalid_claim_participation/);
    // Nor can anyone's pending outgrow the pool.
    await expect(
      env.DB.prepare(
        "INSERT INTO code_judge_people (activity_id, user_id, judged, claimed, first_at, last_at, pending_minor) VALUES (?, ?, 1, 0, 0, 0, 101)",
      )
        .bind(opened.id, author.id)
        .run(),
    ).rejects.toThrow(/immutable_activity_code/);
    await expect(
      env.DB.prepare(
        "UPDATE reward_inventory SET amount_minor = 1 WHERE activity_id = ?",
      )
        .bind(opened.id)
        .run(),
    ).rejects.toThrow(/immutable_code_share/);
  });
});
