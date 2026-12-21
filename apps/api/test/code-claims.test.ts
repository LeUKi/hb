import { env } from "cloudflare:test";
import type {
  ActivityInput,
  ActivityLiveMessage,
  ClaimDetail,
  ClaimResult,
  JudgeChallengerList,
  JudgeInput,
  MyJudgmentList,
  PublicRecipientList,
} from "@hb/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRandom,
  seedCommitment,
  submissionSeed,
  userSeed,
} from "../../../kit/runtime/index.mjs";
import { claimActivity } from "../src/activities/claim-service";
import { endActivity } from "../src/activities/lifecycle";
import {
  createActivity,
  getPublicActivity,
  openActivity,
} from "../src/activities/service";
import { app } from "../src/app";
import { readAccount } from "../src/balance/ledger";
import type { ApiBindings } from "../src/env";
import { findJudgeRow } from "../src/judge/storage";
import { createMerchant } from "../src/payments/merchants";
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

// Claims on a 代码判定红包 (docs/programmable-hongbao-design.md §2–§4, §6):
// judged one at a time, paused by failing code, and its code and seed
// published once it is over. From protocol 5 (docs/multi-prize-design.md)
// no shares: each person's pending, settled once — { ok: true, amount } is
// an add settled at once.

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

async function open(
  judge: Partial<JudgeInput> = {},
  total = "1.00",
  extra: Partial<ActivityInput> = {},
) {
  const input = { ...coded({ totalAmount: total }, judge), ...extra };
  const passed = await check(author, input.judge?.code, input.judge?.tests);
  expect(passed.body.check.passed).toBe(true);
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: input,
  });
  return openActivity(bindings, saved.id, author.id, saved.version);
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

/** The claim a judgment settled them with (protocol 5), or a claim's. */
function detail(result: ClaimResult) {
  if (result.result !== "judged")
    return (result as { claim: ClaimDetail }).claim;
  const claim = result.settled?.claim;
  if (!claim)
    throw new Error(`Not settled with money: ${JSON.stringify(result)}`);
  return claim;
}

describe("代码判定红包: from a 商户 (2026-10-28)", () => {
  it("pays each settlement by the 商户's payments, up to what the total less those paid holds", async () => {
    const sender = await actor();
    const merchant = await createMerchant(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      clientId: `code_${crypto.randomUUID().replaceAll("-", "")}`,
      label: "代码判定商户",
      secret: "virtual-only-secret",
    });
    const input: ActivityInput = {
      ...coded(),
      funding: "merchant",
      merchantId: merchant.id,
    };
    expect(
      (await check(sender, input.judge?.code, input.judge?.tests)).body.check
        .passed,
    ).toBe(true);
    const saved = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: input,
    });
    const opened = await openActivity(
      bindings,
      saved.id,
      sender.id,
      saved.version,
    );
    expect(opened.status).toBe("active");
    // Nothing locked: it is not a 🐟额红包.
    expect((await readAccount(bindings, sender.id)).unclaimedMinor).toBe(0);
    const amounts = [];
    for (const _ of [1, 2, 3]) {
      const claimed = await submit(opened.id, await actor(), "flag{ok}");
      expect(claimed.result).toBe("judged");
      amounts.push(detail(claimed).amount);
      expect(detail(claimed).payment).toBeTruthy();
    }
    // No last share taking the rest: 0.30 each, 0.10 left.
    expect(amounts).toEqual(["0.30", "0.30", "0.30"]);
    const payments = await env.DB.prepare(
      "SELECT t.amount_minor AS amount FROM payment_tasks t JOIN claims c ON c.id = t.claim_id WHERE c.activity_id = ? ORDER BY c.claimed_at",
    )
      .bind(opened.id)
      .all<{ amount: number }>();
    expect(payments.results.map((row) => row.amount)).toEqual([30, 30, 30]);
    const page = await getPublicActivity(bindings, opened.id);
    expect(page.status).toBe("active");
    expect(page.quantity).toEqual({ mode: "pool", left: "0.10" });
    // The database counts what is left the same way: past it, no share.
    await expect(
      env.DB.prepare(
        "INSERT INTO reward_inventory (id, activity_id, position, kind, amount_minor) VALUES (?, ?, 3, 'ldc', 11)",
      )
        .bind(crypto.randomUUID(), opened.id)
        .run(),
    ).rejects.toThrow();
  });
});

describe("代码判定红包: claims", () => {
  it("settles what the code says on a right answer, and answers a wrong one with its reply", async () => {
    const opened = await open();
    expect((await getPublicActivity(bindings, opened.id)).judge?.judged).toBe(
      0,
    );
    const claimant = await actor();
    expect(await submit(opened.id, claimant, "nope")).toEqual({
      result: "judged",
      message: "不对",
      moved: { added: "0.00", pending: "0.00" },
      view: null,
      link: null,
    });
    const claimed = await submit(opened.id, claimant, "flag{ok}");
    expect(claimed).toMatchObject({
      result: "judged",
      moved: { added: "0.30", pending: "0.30" },
    });
    expect(detail(claimed)).toMatchObject({
      amount: "0.30",
      judge: { input: "flag{ok}", message: "对了" },
    });
    expect((await readAccount(bindings, claimant.id)).availableMinor).toBe(30);
    expect((await readAccount(bindings, author.id)).unclaimedMinor).toBe(70);
    // 已判定 2 次: the turn-down and the payment.
    expect((await getPublicActivity(bindings, opened.id)).judge?.judged).toBe(
      2,
    );
    // The roster says, for everyone, on which judgment it came.
    expect(detail(claimed).judge?.attempt).toBe(2);
    const recipients = await app.request(
      `${origin}/api/activities/${opened.id}/recipients`,
      {},
      bindings,
    );
    expect(
      ((await recipients.json()) as PublicRecipientList).items.map(
        (item) => item.attempt,
      ),
    ).toEqual([2]);
    // Once claimed, again is the same claim. The sender's own right
    // answer is 自领: a share back to their 🐟额 (docs/self-claim-design.md).
    expect((await submit(opened.id, claimant, "flag{ok}")).result).toBe(
      "already_claimed",
    );
    expect(await submit(opened.id, author, "flag{ok}")).toMatchObject({
      result: "judged",
      settled: { claim: { self: true } },
    });
    // Every input is in the sender's 尝试统计, the claims' marked.
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n, COUNT(claim_id) AS claimed FROM attempt_events WHERE activity_id = ?",
      )
        .bind(opened.id)
        .first(),
    ).toEqual({ n: 3, claimed: 2 });
  });

  it("gives the code each person's attempts, the claims so far and its own state", async () => {
    const opened = await open({
      code: `export function judge(s) {
  const seen = (s.state?.seen ?? 0) + 1;
  const reply = \`第\${s.user.attempts}次 \${s.claims.length} 人领过 看过\${seen}次 Lv\${s.user.level}\`;
  if (s.input === "go") return { ok: true, amount: 10, message: reply, state: { seen } };
  return { ok: false, message: reply, state: { seen } };
}`,
      tests: JSON.stringify({
        tests: [{ name: "领", input: "go", expect: { ok: true, amount: 10 } }],
      }),
    });
    const first = await actor();
    const second = await actor();
    expect(await submit(opened.id, first, "no")).toMatchObject({
      message: "第0次 0 人领过 看过1次 Lv2",
    });
    expect(await submit(opened.id, first, "no")).toMatchObject({
      message: "第1次 0 人领过 看过2次 Lv2",
    });
    expect(detail(await submit(opened.id, first, "go")).judge).toMatchObject({
      message: "第2次 0 人领过 看过3次 Lv2",
    });
    expect(await submit(opened.id, second, "no")).toMatchObject({
      message: "第0次 1 人领过 看过4次 Lv2",
    });
  });

  it("adds no more than the pool holds, and ends it, everyone settled, once it is taken", async () => {
    const opened = await open({
      code: `export const judge = () => ({ ok: true, amount: 5000 });`,
      tests: JSON.stringify({
        tests: [
          { name: "要 50.00", input: "x", expect: { ok: true, amount: 5000 } },
        ],
      }),
    });
    const people = [await actor(), await actor()];
    // 50.00 asked of 1.00: 1.00 added, settled; the pool is taken.
    expect(
      detail(await submit(opened.id, people[0] as Actor, "x")),
    ).toMatchObject({
      amount: "1.00",
    });
    expect(await submit(opened.id, people[1] as Actor, "x")).toMatchObject({
      result: "ended",
    });
    expect(await readAccount(bindings, author.id)).toMatchObject({
      availableMinor: 400,
      lockedMinor: 0,
    });
    const moves = await env.DB.prepare(
      "SELECT add_minor AS added, before_minor AS before, after_minor AS after, settles FROM code_judgment_moves WHERE activity_id = ?",
    )
      .bind(opened.id)
      .all();
    expect(moves.results).toEqual([
      { added: 5000, before: 0, after: 100, settles: 1 },
    ]);
    const page = await getPublicActivity(bindings, opened.id);
    expect(page.status).toBe("ended");
    expect(page.quantity).toEqual({ mode: "pool", left: "0.00" });
  });

  it("does not count a failing judgment, and pauses after five in a row", async () => {
    const opened = await open({
      code: `export function judge(s) {
  if (s.input === "boom") throw new Error("炸了");
  if (s.input === "bad") return { ok: true };
  return { ok: false, message: "再试" };
}`,
      tests: JSON.stringify({
        tests: [{ name: "错", input: "x", expect: { ok: false } }],
      }),
    });
    const claimant = await actor();
    await rejects(submit(opened.id, claimant, "boom"), "JUDGE_FAILED");
    await rejects(submit(opened.id, claimant, "bad"), "JUDGE_FAILED");
    // A good judgment in between starts the count again.
    expect((await submit(opened.id, claimant, "x")).result).toBe("judged");
    for (let failures = 0; failures < 4; failures += 1)
      await rejects(submit(opened.id, claimant, "boom"), "JUDGE_FAILED");
    expect((await getPublicActivity(bindings, opened.id)).judge?.paused).toBe(
      undefined,
    );
    await rejects(submit(opened.id, claimant, "bad"), "JUDGE_FAILED");
    expect((await getPublicActivity(bindings, opened.id)).judge?.paused).toBe(
      true,
    );
    await rejects(submit(opened.id, claimant, "x"), "CODE_PAUSED");
    // Failures were not judgments: only the one turn-down counts.
    expect((await getPublicActivity(bindings, opened.id)).judge?.judged).toBe(
      1,
    );
    const failures = await env.DB.prepare(
      "SELECT kind, detail FROM code_failures WHERE activity_id = ? ORDER BY created_at",
    )
      .bind(opened.id)
      .all<{ kind: string; detail: string }>();
    expect(failures.results.map((row) => row.kind)).toEqual([
      "threw",
      "invalid",
      "threw",
      "threw",
      "threw",
      "threw",
      "invalid",
    ]);
    expect(failures.results[0]?.detail).toContain("炸了");
  });

  it("keeps each claimant's own judged submissions for them to look back on, and no one else's", async () => {
    const opened = await open({
      code: `export function judge(s) {
  if (s.input === "boom") throw new Error("炸了");
  if (s.input === "flag{ok}") return { ok: true, amount: 30, message: "对了" };
  if (s.input === "quiet") return { ok: false };
  return { ok: false, message: "不对" };
}`,
      tests: JSON.stringify({
        tests: [{ name: "错", input: "x", expect: { ok: false } }],
      }),
    });
    const claimant = await actor();
    const other = await actor();
    const read = async (user: Actor, cursor?: string) => {
      const response = await app.request(
        `${origin}/api/activities/${opened.id}/judgments${cursor ? `?cursor=${cursor}` : ""}`,
        { headers: { Cookie: user.cookie } },
        bindings,
      );
      expect(response.status).toBe(200);
      return (await response.json()) as MyJudgmentList;
    };
    for (let index = 0; index < 20; index += 1)
      await submit(opened.id, claimant, `guess ${index}`);
    // Twenty a second is all one 红包 takes.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await rejects(submit(opened.id, claimant, "boom"), "JUDGE_FAILED");
    await submit(opened.id, claimant, "quiet");
    await submit(opened.id, claimant, "flag{ok}");
    await submit(opened.id, other, "nope");
    const first = await read(claimant);
    expect(first.total).toBe(22);
    expect(first.items).toHaveLength(20);
    // Newest first; a failure was no judgment, so it is not here.
    expect(first.items.slice(0, 3)).toEqual([
      {
        attempt: 22,
        at: expect.any(String),
        input: "flag{ok}",
        message: "对了",
        amount: "0.30",
        // Protocol 5: what each moved (docs/multi-prize-design.md §4.1).
        moved: { added: "0.30", pending: "0.30", settled: true },
      },
      {
        attempt: 21,
        at: expect.any(String),
        input: "quiet",
        moved: { added: "0.00", pending: "0.00", settled: false },
      },
      {
        attempt: 20,
        at: expect.any(String),
        input: "guess 19",
        message: "不对",
        moved: { added: "0.00", pending: "0.00", settled: false },
      },
    ]);
    expect(first.nextCursor).toMatch(/^\d+-0-[\w-]+$/);
    const rest = await read(claimant, first.nextCursor ?? "");
    expect(rest.items.map((item) => item.input)).toEqual([
      "guess 1",
      "guess 0",
    ]);
    expect(rest.nextCursor).toBeNull();
    const theirs = await read(other);
    expect(theirs.total).toBe(1);
    expect(theirs.items.map((item) => item.input)).toEqual(["nope"]);
    expect(
      (
        await app.request(
          `${origin}/api/activities/${opened.id}/judgments`,
          {},
          bindings,
        )
      ).status,
    ).toBe(401);
  });

  it("pages 我的记录 off its own indexes, judgments of the same millisecond each once across pages (sweep 2026-11-21)", async () => {
    const opened = await open();
    const claimant = await actor();
    const statements: { sql: string; params: unknown[] }[] = [];
    const read = async (cursor?: string) => {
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
      try {
        const response = await app.request(
          `${origin}/api/activities/${opened.id}/judgments${cursor ? `?cursor=${cursor}` : ""}`,
          { headers: { Cookie: claimant.cookie } },
          bindings,
        );
        expect(response.status).toBe(200);
        return (await response.json()) as MyJudgmentList;
      } finally {
        spy.mockRestore();
      }
    };
    // Three judged at one instant, where the first page ends.
    const at = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(at);
    for (let index = 0; index < 3; index += 1)
      await submit(opened.id, claimant, `tie ${index}`);
    clock.mockRestore();
    // Twenty a second is all one 红包 takes.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    for (let index = 0; index < 19; index += 1)
      await submit(opened.id, claimant, `later ${index}`);
    const first = await read();
    expect(first).toMatchObject({ total: 22, attempts: 22 });
    expect(first.nextCursor).toMatch(new RegExp(`^${at}-0-`));
    const rest = await read(first.nextCursor ?? "");
    expect(rest.nextCursor).toBeNull();
    const items = [...first.items, ...rest.items];
    expect(items.map((item) => item.attempt).slice(0, 19)).toEqual(
      Array.from({ length: 19 }, (_, index) => 22 - index),
    );
    expect(
      items
        .slice(19)
        .map((item) => item.attempt)
        .sort(),
    ).toEqual([1, 2, 3]);
    expect(new Set(items.slice(19).map((item) => item.at))).toEqual(
      new Set([new Date(at).toISOString()]),
    );
    // Each half of the page reads off its own index (migration 0075).
    const page = statements.find(({ sql }) => /UNION ALL/.test(sql));
    const plan = (
      await env.DB.prepare(`EXPLAIN QUERY PLAN ${page?.sql}`)
        .bind(...(page?.params ?? []))
        .all<{ detail: string }>()
    ).results
      .map((row) => row.detail)
      .join(" | ");
    expect(plan).toMatch(/code_judgments_user_time_idx/);
    expect(plan).toMatch(/code_judgment_moves_others_idx/);
  });

  it("lists everyone the code judged for 参与名单's 挑战, the latest first, public, without what they typed", async () => {
    const opened = await open();
    const first = await actor();
    const second = await actor();
    await submit(opened.id, first, "nope");
    await submit(opened.id, first, "still nope");
    await submit(opened.id, first, "flag{ok}");
    await submit(opened.id, second, "nope");
    const read = async (query = "") =>
      app.request(
        `${origin}/api/activities/${opened.id}/challengers${query}`,
        {},
        bindings,
      );
    const response = await read();
    expect(response.status).toBe(200);
    const list = (await response.json()) as JudgeChallengerList;
    expect(list.total).toBe(2);
    expect(list.nextCursor).toBeNull();
    expect(list.items).toEqual([
      {
        username: `code_${second.id.slice(0, 8)}`,
        displayName: expect.any(String),
        avatarUrl: null,
        judged: 1,
        lastAt: expect.any(String),
        claimed: false,
      },
      {
        username: `code_${first.id.slice(0, 8)}`,
        displayName: expect.any(String),
        avatarUrl: null,
        judged: 3,
        lastAt: expect.any(String),
        claimed: true,
      },
    ]);
    expect(JSON.stringify(list)).not.toMatch(/nope|flag|不对|对了/);
    // Past the first: the rest, by its latest judgment and id.
    const after = `${Date.parse(list.items[0]?.lastAt ?? "")}:${second.id}`;
    const rest = (await (
      await read(`?cursor=${encodeURIComponent(after)}`)
    ).json()) as JudgeChallengerList;
    expect(rest.items.map((item) => item.username)).toEqual([
      `code_${first.id.slice(0, 8)}`,
    ]);
    expect((await read("?cursor=nonsense")).status).toBe(400);
  });

  it("tells its live viewers how many times the code has judged, at most once in 300 ms (multi-prize §4.3), each push numbered one up", async () => {
    const opened = await open();
    const viewer = await actor();
    const response = await app.request(
      `${origin}/api/activities/${opened.id}/live`,
      {
        headers: {
          Upgrade: "websocket",
          Origin: origin,
          Cookie: viewer.cookie,
        },
      },
      bindings,
    );
    expect(response.status).toBe(101);
    const socket = response.webSocket;
    if (!socket) throw new Error("no WebSocket");
    const heard: { message: ActivityLiveMessage; at: number }[] = [];
    socket.addEventListener("message", (event) => {
      const data = String(event.data);
      if (data !== "pong")
        heard.push({ message: JSON.parse(data), at: Date.now() });
    });
    socket.accept();
    await vi.waitFor(() =>
      expect(heard[0]?.message).toMatchObject({
        type: "activity",
        activity: { judge: { judged: 0 } },
      }),
    );
    const counts = () =>
      heard.flatMap(({ message, at }) =>
        message.type === "judged" ? [{ count: message.count, at }] : [],
      );
    const claimant = await actor();
    for (const input of ["a", "b", "flag{ok}"]) {
      const claimed = await app.request(
        `${origin}/api/activities/${opened.id}/claim`,
        {
          method: "POST",
          headers: {
            Origin: origin,
            Cookie: claimant.cookie,
            "X-CSRF-Token": claimant.csrf,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            submissionId: crypto.randomUUID(),
            participationMode: "code",
            input,
          }),
        },
        bindings,
      );
      expect(claimed.status).toBe(200);
      await advanceAttemptCooldown(env.DB, claimant.id);
      // Turn-downs alone are pushed: nothing else public moved for them.
      if (input === "b")
        await vi.waitFor(() => expect(counts().at(-1)?.count).toBe(2), {
          timeout: 3000,
        });
    }
    await vi.waitFor(() => expect(counts().at(-1)?.count).toBe(3), {
      timeout: 3000,
    });
    // Each count larger than the last, 300 ms or so apart however busy.
    for (const [index, { count, at }] of counts().entries()) {
      const before = counts()[index - 1];
      if (!before) continue;
      expect(count).toBeGreaterThan(before.count);
      expect(at - before.at).toBeGreaterThanOrEqual(250);
    }
    // Everything to everyone numbered, one up each time, none skipped.
    const numbers = heard.flatMap(({ message }) =>
      "seq" in message ? [message.seq] : [],
    );
    const pushed = numbers.slice(2);
    expect(pushed).toEqual(
      pushed.map((_, index) => (numbers[1] ?? 0) + 1 + index),
    );
    socket.close();
  });

  it("tells the one judged on their other tabs that their own part moved (multi-prize §4.3)", async () => {
    const opened = await open();
    const claimant = await actor();
    const response = await app.request(
      `${origin}/api/activities/${opened.id}/live`,
      {
        headers: {
          Upgrade: "websocket",
          Origin: origin,
          Cookie: claimant.cookie,
        },
      },
      bindings,
    );
    const socket = response.webSocket;
    if (!socket) throw new Error("no WebSocket");
    const heard: ActivityLiveMessage[] = [];
    socket.addEventListener("message", (event) => {
      const data = String(event.data);
      if (data !== "pong") heard.push(JSON.parse(data));
    });
    socket.accept();
    await vi.waitFor(() => expect(heard[0]?.type).toBe("activity"));
    const claimed = await app.request(
      `${origin}/api/activities/${opened.id}/claim`,
      {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: claimant.cookie,
          "X-CSRF-Token": claimant.csrf,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          submissionId: crypto.randomUUID(),
          participationMode: "code",
          input: "nope",
        }),
      },
      bindings,
    );
    expect(claimed.status).toBe(200);
    await vi.waitFor(() => expect(heard).toContainEqual({ type: "mine" }));
    socket.close();
  });

  it("moves to another sandbox after a judgment runs too long", async () => {
    const opened = await open();
    // A sandbox that never answers, as one stuck in a loop would not.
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
    const claimant = await actor();
    await expect(
      claimActivity(stuck, opened.id, claimant.id, {
        submissionId: crypto.randomUUID(),
        participationMode: "code",
        input: "flag{ok}",
      }),
    ).rejects.toMatchObject({ code: "JUDGE_FAILED" });
    expect(await findJudgeRow(bindings, opened.id)).toMatchObject({
      sandbox: 1,
      failuresInRow: 1,
    });
    expect(
      await env.DB.prepare(
        "SELECT kind FROM code_failures WHERE activity_id = ?",
      )
        .bind(opened.id)
        .first("kind"),
    ).toBe("timeout");
    // The next one runs in the next sandbox and pays.
    expect(detail(await submit(opened.id, claimant, "flag{ok}")).amount).toBe(
      "0.30",
    );
  });

  it("asks for the human check at every submission, before the code runs", async () => {
    const opened = await open({}, "1.00", { humanCheck: true });
    const claimant = await actor();
    const input = (text: string) => ({
      submissionId: crypto.randomUUID(),
      participationMode: "code" as const,
      input: text,
    });
    await rejects(
      claimActivity(bindings, opened.id, claimant.id, input("nope")),
      "HUMAN_CHECK_REQUIRED",
    );
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM code_judgments WHERE activity_id = ?",
      )
        .bind(opened.id)
        .first("n"),
    ).toBe(0);
    expect(
      await claimActivity(
        bindings,
        opened.id,
        claimant.id,
        input("nope"),
        undefined,
        true,
      ),
    ).toMatchObject({ result: "judged" });
    await advanceAttemptCooldown(env.DB, claimant.id);
    // A turn-down passed the check once; the next try asks again.
    await rejects(
      claimActivity(bindings, opened.id, claimant.id, input("flag{ok}")),
      "HUMAN_CHECK_REQUIRED",
    );
  });

  it("may end early once paused, with claims in, and gives back the rest", async () => {
    const opened = await open({
      code: `export function judge(s) {
  if (s.input === "boom") throw new Error("炸了");
  return { ok: true, amount: 20 };
}`,
      tests: JSON.stringify({
        tests: [{ name: "领", input: "x", expect: { ok: true, amount: 20 } }],
      }),
    });
    expect(detail(await submit(opened.id, await actor(), "x")).amount).toBe(
      "0.20",
    );
    await rejects(
      endActivity(bindings, opened.id, author.id, opened.version),
      "INVALID_ACTIVITY",
    );
    const claimant = await actor();
    for (let failures = 0; failures < 5; failures += 1)
      await rejects(submit(opened.id, claimant, "boom"), "JUDGE_FAILED");
    const version = await env.DB.prepare(
      "SELECT version FROM activities WHERE id = ?",
    )
      .bind(opened.id)
      .first<number>("version");
    const ended = await endActivity(
      bindings,
      opened.id,
      author.id,
      version ?? 0,
    );
    expect(ended.status).toBe("ended");
    expect(await readAccount(bindings, author.id)).toMatchObject({
      availableMinor: 480,
      lockedMinor: 0,
    });
  });

  it("publishes the code and the seed once it is over, and they check out", async () => {
    const opened = await open({
      code: `export function judge(s, tools) {
  return { ok: false, message: \`\${tools.random.int(1, 1000000)} \${tools.userRandom.int(1, 1000000)} \${Math.random()}\` };
}`,
      tests: JSON.stringify({
        tests: [{ name: "随", input: "x", expect: { ok: false } }],
      }),
    });
    const before = await getPublicActivity(bindings, opened.id);
    expect(before.judge).toMatchObject({
      protocol: 5,
      prompt: "输入 flag",
      seedCommitment: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(before.judge?.code).toBeUndefined();
    expect(before.judge?.seed).toBeUndefined();
    const claimant = await actor();
    const replies = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await submit(opened.id, claimant, "x");
      replies.push((result as { message: string }).message);
    }
    await env.DB.prepare("UPDATE activities SET deadline = ? WHERE id = ?")
      .bind(Date.now() - 1000, opened.id)
      .run();
    const after = await getPublicActivity(bindings, opened.id);
    const seed = after.judge?.seed ?? "";
    expect(after.judge?.code).toContain("tools.random.int");
    expect(seedCommitment(opened.id, seed)).toBe(before.judge?.seedCommitment);
    expect(after.judge?.fingerprint).toBe(before.judge?.fingerprint);
    // With the seed out, the claimant can work out what they drew.
    const user = await env.DB.prepare(
      "SELECT external_id FROM users WHERE id = ?",
    )
      .bind(claimant.id)
      .first<string>("external_id");
    const expected = [0, 1].map((attempts) => {
      const random = createRandom(
        submissionSeed(opened.id, seed, Number(user), attempts),
      ).api;
      const fixed = createRandom(userSeed(opened.id, seed, Number(user))).api;
      return `${random.int(1, 1000000)} ${fixed.int(1, 1000000)} ${random.next()}`;
    });
    expect(replies).toEqual(expected);
    // Written out once.
    const row = await findJudgeRow(bindings, opened.id);
    expect(row?.revealedAt).not.toBeNull();
    expect(row?.code).toBe(after.judge?.code);
    // Nothing anyone typed is on the page.
    expect(JSON.stringify(after)).not.toContain('"x"');
  });
});
