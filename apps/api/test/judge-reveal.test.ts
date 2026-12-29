import {
  env,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import {
  type ActivityInput,
  type AdminJudgeUsage,
  encodeActivityEmoji,
  type HongbaoInfo,
} from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Params } from "../../../kit/judge";
import { paramsCommitment } from "../../../kit/runtime/index.mjs";
import {
  endActivity,
  sweepActivityLifecycle,
} from "../src/activities/lifecycle";
import {
  createActivity,
  getManagedActivity,
  getPublicActivity,
  listActivities,
} from "../src/activities/service";
import { app } from "../src/app";
import type { ApiBindings } from "../src/env";
import { judgeTimeline } from "../src/judge/record-views";
import { judgeRecords } from "../src/judge/records";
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
  settings,
} from "./code-fixtures";
import { forum, miniForum } from "./mini-fixtures";

// 先公开几行 (docs/judge-wake-design.md §7.1): setup() and wake() show the
// first rows of a 结束后公开 table or list to everyone, more of them each
// time, and nobody but its sender reads any of the rest before the end.

const MINUTE = 60_000;

const game = (setup: string, wake: string) => `export const params = [
  { key: "lives", label: "几条命", type: "integer", default: 2 },
  { key: "rounds", label: "回合", type: "table", revealAtEnd: true, minRows: 1, maxRows: 10, columns: [
    { key: "question", label: "题目", type: "text", maxLength: 40 },
    { key: "background", label: "背景故事", type: "textarea", maxLength: 300, required: false },
  ] },
  { key: "clues", label: "线索", type: "list", revealAtEnd: true },
  { key: "answer", label: "答案", type: "text", revealAtEnd: true },
  { key: "note", label: "说明", type: "text" },
];
export function setup(params, hongbao) {
  return { state: { n: 1, due: hongbao.openedAt + 120000 }, wakeAt: hongbao.openedAt + 120000, ${setup} };
}
export function judge(s) {
  if (s.input === "boom") throw new Error("炸了");
  return { add: 1, message: "记下了", view: { summary: "第 " + (s.hongbao.judged ?? 0) + " 次" } };
}
export function wake({ state, now }) {
  const n = state.n + 1;
  ${wake}
}
// ${crypto.randomUUID()}`;
const NEXT = `return { state: { n }, wakeAt: now + 60000, reveal: { rounds: n } };`;

/** Every text of its own, so a search of an answer finds any of them. */
const paramsOf = (count: number, background = 0) => {
  const mark = crypto.randomUUID().slice(0, 8);
  return {
    lives: 3,
    rounds: Array.from({ length: count }, (_, index) => ({
      question: `题目${mark}第${index + 1}`,
      background: `背景${mark}第${index + 1}`.padEnd(background, "长"),
    })),
    clues: [1, 2, 3].map((n) => `线索${mark}第${n}`),
    answer: `答案${mark}`,
    note: `说明${mark}`,
  };
};
type Filled = ReturnType<typeof paramsOf>;
/** What is not shown while its first `rounds` and `clues` rows are. */
const unshown = (params: Filled, rounds: number, clues = 0) => [
  ...params.rounds.slice(rounds).flatMap((row) => Object.values(row)),
  ...params.clues.slice(clues),
  params.answer,
];

let admin: Actor;
let author: Actor;
let player: Actor;
/** How far the clock is ahead of the machine's: alarms are run by hand. */
let ahead = 0;
const opened: string[] = [];
let logged: unknown[][] = [];

beforeEach(async () => {
  ahead = 0;
  const real = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
  logged = [];
  for (const level of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...line) => {
      logged.push(line);
    });
  [admin, author, player] = await Promise.all([actor(), actor(), actor()]);
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({
    enabled: 1,
    daily_deploy_limit_plus: 50,
    monthly_limit: 100_000,
  });
  await plus(author);
  await give(admin, author, "50.00");
});

afterEach(async () => {
  for (const id of opened.splice(0))
    await runInDurableObject(object(id), async (_instance, state) => {
      await state.storage.deleteAlarm();
    });
  vi.restoreAllMocks();
});

const object = (id: string) =>
  env.ACTIVITY_DO.get(env.ACTIVITY_DO.idFromName(id));
const alarm = (id: string) => runDurableObjectAlarm(object(id));
const alarmAt = (id: string) =>
  runInDurableObject(object(id), (_instance, state) =>
    state.storage.getAlarm(),
  );
/** The 红包's object as if it had been deployed with `other`. */
const within = (id: string, other: ApiBindings) =>
  runInDurableObject(object(id), (instance) => {
    (instance as unknown as { env: ApiBindings }).env = other;
  });

const asAdmin: ApiBindings = { ...bindings };
function call(user: Actor | null, path: string, body?: unknown) {
  return app.request(
    `${origin}${path}`,
    {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(user ? { Cookie: user.cookie, "X-CSRF-Token": user.csrf } : {}),
        Origin: origin,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    { ...asAdmin, ADMIN_LINUX_DO_IDS: admin.externalId },
  );
}

/** Deployed into a 判定器 of its own, listed in the 广场, and drafted. */
async function draft(
  parts: {
    setup?: string;
    wake?: string;
    params?: Filled;
    /** Its rounds are the code's own default ones too. */
    asDefault?: boolean;
  } = {},
  extra: Partial<ActivityInput> = {},
) {
  const { setup = "reveal: { rounds: 1 }", wake = NEXT } = parts;
  const params = parts.params ?? paramsOf(4);
  const plain = game(setup, wake);
  const code = parts.asDefault
    ? plain.replace(
        "revealAtEnd: true, minRows",
        `revealAtEnd: true, default: ${JSON.stringify(params.rounds)}, minRows`,
      )
    : plain;
  const tests = JSON.stringify({
    params: paramsOf(1),
    tests: [{ name: "加", input: "1", expect: { pending: 1 } }],
  });
  const { body } = await check(author, code, tests, {
    name: "先公开",
    listing: { listed: true, featurable: true },
  });
  expect(body.check).toMatchObject({ passed: true });
  const judgeId = body.check.judge?.id ?? "";
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: {
      ...coded(
        {},
        {
          code,
          tests,
          judgeId,
          version: body.check.judge?.version,
          params,
        },
      ),
      ...extra,
    } as ActivityInput,
  });
  return { saved, params, judgeId };
}

async function open(...given: Parameters<typeof draft>) {
  const made = await draft(...given);
  const response = await call(
    author,
    `/api/me/activities/${made.saved.id}/open`,
    { version: made.saved.version },
  );
  expect(response.status, await response.clone().text()).toBe(200);
  opened.push(made.saved.id);
  return { ...made, id: made.saved.id };
}

async function send(id: string, user: Actor, input: string) {
  await advanceAttemptCooldown(env.DB, user.id);
  return call(user, `/api/activities/${id}/claim`, {
    submissionId: crypto.randomUUID(),
    participationMode: "code",
    input,
  });
}

/** The time it waits for has come, and it ran. */
async function wake(id: string) {
  const waiting = await env.DB.prepare(
    "SELECT due_at AS dueAt FROM judge_wakes WHERE activity_id = ? AND ran_at IS NULL",
  )
    .bind(id)
    .first<{ dueAt: number }>();
  ahead += (waiting?.dueAt ?? 0) - Date.now() + 5;
  expect(await alarm(id)).toBe(true);
}

const publicOf = async (id: string) =>
  (await getPublicActivity(bindings, id)).judge;
/** Its params as everyone has them: key, value, and whether more follow. */
const shownOf = async (id: string) =>
  ((await publicOf(id))?.params ?? []).map(({ param, value, partial }) => [
    param.key,
    value,
    partial ?? false,
  ]);
const row = (id: string) =>
  env.DB.prepare(
    `SELECT c.params_shown AS shown, c.paused_at AS pausedAt, a.opened_at AS openedAt,
        a.config FROM activity_code c JOIN activities a ON a.id = c.activity_id WHERE a.id = ?`,
  )
    .bind(id)
    .first<{
      shown: string | null;
      pausedAt: number | null;
      openedAt: number | null;
    }>();

/** Every place that tells others of it, each asked as they ask it. */
async function everywhere(id: string, judgeId: string) {
  const read = async (user: Actor | null, path: string) => {
    const response = await call(user, path);
    const text = await response.text();
    expect([path, response.status, text.slice(0, 200)]).toEqual([
      path,
      200,
      text.slice(0, 200),
    ]);
    return [path, text] as const;
  };
  const token = await call(player, "/api/me/personal-tokens", {
    name: "脚本",
    lifetimeDays: 30,
  });
  const { token: secret } = (await token.json()) as { token: string };
  const mini = await miniForum(bindings, origin);
  const byToken = await app.request(
    `${origin}/api/activities/${id}`,
    { headers: { Authorization: `Bearer ${secret}` } },
    bindings,
  );
  expect(byToken.status).toBe(200);
  const inForum = await app.request(
    `${origin}/api/mini/hongbao?id=${id}`,
    {
      headers: {
        Origin: forum,
        Authorization: `Bearer ${await mini.token("/api/mini/hongbao", { query_keys: ["id"] })}`,
      },
    },
    mini.bindings,
  );
  expect(inForum.status).toBe(200);
  const found = await Promise.all([
    ...[null, player].flatMap((user) =>
      [
        `/api/activities/${id}`,
        `/api/hongbao/${id}`,
        `/api/activities/${id}/recipients`,
        `/api/activities/${id}/announcements`,
        `/api/activities/${id}/challengers`,
        `/api/activities/${id}/people`,
        "/api/discovery/activities",
        "/api/judges?tab=all",
        `/api/judges/${judgeId}`,
        `/api/judges/${judgeId}/versions/1`,
        `/api/judges/${judgeId}/activities`,
      ].map((path) => read(user, path)),
    ),
    read(player, `/api/activities/${id}/participation`),
    read(player, `/api/activities/${id}/judgments`),
    read(
      null,
      `/api/${encodeURIComponent("🧧")}/${encodeURIComponent(encodeActivityEmoji(id))}/${encodeURIComponent("🖼️.svg")}`,
    ),
    read(admin, `/api/admin/activities/${id}`),
    read(admin, "/api/admin/activities"),
    read(admin, "/api/admin/judge/usage"),
  ]);
  const notices = await env.DB.prepare("SELECT * FROM notifications").all();
  return new Map<string, string>([
    ...found,
    ["令牌", await byToken.text()],
    ["小程序", await inForum.text()],
    ["通知", JSON.stringify(notices.results)],
    ["日志", logged.map((line) => line.map(String).join(" ")).join("\n")],
  ]);
}

/** Where any of these texts is said, for a failure to name it. */
const saying = (places: Map<string, string>, texts: string[]) =>
  [...places].flatMap(([place, said]) =>
    texts.some((text) => said.includes(text)) ? [place] : [],
  );

async function listen(id: string, user: Actor) {
  const live = await app.request(
    `${origin}/api/activities/${id}/live`,
    { headers: { Upgrade: "websocket", Origin: origin, Cookie: user.cookie } },
    bindings,
  );
  const socket = live.webSocket;
  if (!socket) throw new Error("no WebSocket");
  const heard: string[] = [];
  socket.addEventListener("message", (event) => {
    if (String(event.data) !== "pong") heard.push(String(event.data));
  });
  socket.accept();
  await vi.waitFor(() => expect(heard[0]).toContain('"type":"activity"'));
  return { heard, close: () => socket.close() };
}

describe("reveal", () => {
  it("leaves out the declaration's own default rows with the rest of them", async () => {
    const params = paramsOf(3);
    const { id } = await open({ params, asDefault: true });
    const [rounds] =
      (await publicOf(id))?.params?.filter(
        ({ param }) => param.key === "rounds",
      ) ?? [];
    expect(rounds).toMatchObject({
      param: { label: "回合", type: "table" },
      value: params.rounds.slice(0, 1),
      partial: true,
    });
    expect(
      saying(new Map([["它", JSON.stringify(rounds)]]), unshown(params, 1)),
    ).toEqual([]);
  });

  it("shows a row as it opens, one more each wake, never fewer, and all of it once over", async () => {
    const { id, params, judgeId } = await open({
      setup: "reveal: { rounds: 1, clues: 0 }",
      // The second asks for fewer, the third for more than there are, the
      // fourth for none, and the fifth ends it.
      wake: `const reveal = [{ rounds: 2, clues: 1 }, { rounds: 1 }, { rounds: 99 }][state.n - 1];
        if (n > 5) return { state: { n }, end: true };
        return { state: { n }, wakeAt: now + 60000, ...(reveal ? { reveal } : {}) };`,
    });
    const first = (rounds: number, clues = 0) => [
      ["lives", 3, false],
      ["rounds", params.rounds.slice(0, rounds), true],
      ...(clues > 0 ? [["clues", params.clues.slice(0, clues), true]] : []),
      ["note", params.note, false],
    ];
    expect(await shownOf(id)).toEqual(first(1));
    await send(id, player, "1");
    const page = await listen(id, player);
    const places = await everywhere(id, judgeId);
    expect(saying(places, unshown(params, 1))).toEqual([]);
    // The row that is shown is where a 红包 is read, and nowhere else.
    expect(new Set(saying(places, unshown(params, 0)))).toEqual(
      new Set([
        `/api/activities/${id}`,
        `/api/hongbao/${id}`,
        "令牌",
        "小程序",
      ]),
    );
    expect(saying(new Map([["推送", page.heard.join()]]), unshown(params, 1)))
      // The first read has what is shown already.
      .toEqual([]);
    expect(page.heard.join()).toContain(params.rounds[0]?.question);

    page.heard.length = 0;
    await wake(id);
    expect(await shownOf(id)).toEqual(first(2, 1));
    // The push after it brings the new row to a page that is open.
    await vi.waitFor(() =>
      expect(page.heard.join()).toContain(params.rounds[1]?.question),
    );
    expect(
      saying(
        new Map([
          ...(await everywhere(id, judgeId)),
          ["推送", page.heard.join()],
        ]),
        unshown(params, 2, 1),
      ),
    ).toEqual([]);
    // What a page's own server reads.
    const info = (await (
      await call(null, `/api/hongbao/${id}`)
    ).json()) as Extract<HongbaoInfo, { status: "active" | "ended" }>;
    expect(info.params).toEqual({
      lives: 3,
      rounds: params.rounds.slice(0, 2),
      clues: params.clues.slice(0, 1),
      note: params.note,
    });

    await wake(id);
    expect(await shownOf(id)).toEqual(first(2, 1));
    await wake(id);
    // Every row, and still not said to be the whole of it.
    expect(await shownOf(id)).toEqual(first(4, 1));
    await wake(id);
    expect(await shownOf(id)).toEqual(first(4, 1));
    // Not taken back by anything (0099's guard).
    await expect(
      env.DB.prepare(
        "UPDATE activity_code SET params_shown = NULL WHERE activity_id = ?",
      )
        .bind(id)
        .run(),
    ).rejects.toThrow("invalid_activity_code");

    // 判定记录 and the download have them as the code wrote them.
    const timeline = await judgeTimeline(bindings, id, author.id, "all", null);
    expect(
      timeline?.items.flatMap((item) =>
        item.kind === "wake" ? [[item.n, item.reveal]] : [],
      ),
    ).toEqual([
      [4, undefined],
      [3, [{ label: "回合", rows: 4 }]],
      [2, [{ label: "回合", rows: 1 }]],
      [
        1,
        [
          { label: "回合", rows: 2 },
          { label: "线索", rows: 1 },
        ],
      ],
    ]);
    const records = await judgeRecords(bindings, id, author.id);
    expect(records.setup?.reveal).toEqual({ rounds: 1, clues: 0 });
    expect(records.wakes?.map(({ answer }) => answer.reveal)).toEqual([
      { rounds: 2, clues: 1 },
      { rounds: 1 },
      { rounds: 99 },
      undefined,
    ]);

    // Over: whole, with no mark, and the seal is over the whole of it.
    await wake(id);
    expect(await shownOf(id)).toEqual([
      ["lives", 3, false],
      ["rounds", params.rounds, false],
      ["clues", params.clues, false],
      ["answer", params.answer, false],
      ["note", params.note, false],
    ]);
    const sealed = (await publicOf(id))?.sealedParams;
    expect(sealed).toMatchObject({ count: 3 });
    const { rounds, clues, answer } = params;
    expect(
      paramsCommitment({ rounds, clues, answer } as Params, sealed?.salt ?? ""),
    ).toBe(sealed?.commitment);
    page.close();
  }, 60_000);

  it("says nothing of them where setup() shows none", async () => {
    const { id, params, judgeId } = await open({ setup: "notices: 0" });
    expect((await row(id))?.shown).toBeNull();
    expect((await shownOf(id)).map(([key]) => key)).toEqual(["lives", "note"]);
    await send(id, player, "1");
    expect(saying(await everywhere(id, judgeId), unshown(params, 0))).toEqual(
      [],
    );
    expect(
      (await judgeRecords(bindings, id, author.id)).setup,
    ).not.toHaveProperty("reveal");
  });

  it.each([
    ["one everyone sees", "reveal: { lives: 1 }", "lives"],
    ["one neither table nor list", "reveal: { answer: 1 }", "answer"],
    ["none it has", "reveal: { round: 1 }", "round"],
  ])(
    "does not open when setup() names %s, and says so",
    async (_name, setup, key) => {
      const { saved, params } = await draft({ setup });
      const response = await call(
        author,
        `/api/me/activities/${saved.id}/open`,
        { version: saved.version },
      );
      expect(response.status).toBe(409);
      const said = await response.text();
      expect(JSON.parse(said)).toMatchObject({
        error: {
          code: "JUDGE_SETUP_FAILED",
          message: `判定器开放时出错：setup 的 reveal 的 ${key} 要是结束后公开（revealAtEnd）的表格或列表，草稿已保存。`,
        },
      });
      expect(
        saying(new Map([["回答", said]]), [...unshown(params, 0), params.note]),
      ).toEqual([]);
      expect(await row(saved.id)).toMatchObject({
        openedAt: null,
        shown: null,
      });
    },
  );

  it("pauses the 红包 when wake() names a wrong one, and says which did it wherever it is told", async () => {
    const { id, params, judgeId } = await open({
      wake: "return { state: { n }, reveal: { rounds: 2, lives: 1 } };",
    });
    await send(id, player, "1");
    const before = await row(id);
    await wake(id);
    // Nothing of that answer counted.
    expect(await row(id)).toMatchObject({ shown: before?.shown });
    expect((await row(id))?.pausedAt).not.toBeNull();
    expect(await publicOf(id)).toMatchObject({
      paused: true,
      pausedByWake: true,
    });
    const places = await everywhere(id, judgeId);
    expect(saying(places, unshown(params, 1))).toEqual([]);
    expect(
      [...places].flatMap(([place, said]) =>
        said.includes("判定器出错，暂停领取") ? [place] : [],
      ),
    ).toEqual([
      expect.stringContaining(encodeURIComponent("🖼️.svg")),
      // The subject of its sender's mail; its body says which failure it was.
      "通知",
    ]);

    // Its sender: why, in 判定记录, and which of the two everywhere else.
    const failed = await judgeTimeline(bindings, id, author.id, "failed", null);
    expect(failed?.items).toMatchObject([
      {
        kind: "wake",
        n: 1,
        failure: "invalid",
        detail:
          "wake 的 reveal 的 lives 要是结束后公开（revealAtEnd）的表格或列表",
      },
    ]);
    expect(await getManagedActivity(bindings, id, author.id)).toMatchObject({
      judgePaused: true,
      judgePausedByWake: true,
    });
    const mine = await listActivities(bindings, author.id);
    expect(mine.items.find((item) => item.id === id)).toMatchObject({
      claimsPaused: "judge",
      claimsPausedByWake: true,
    });
    // The 站长.
    const usage = JSON.parse(
      places.get("/api/admin/judge/usage") ?? "",
    ) as AdminJudgeUsage;
    expect(
      usage.paused.find(({ activity }) => activity.id === id),
    ).toMatchObject({ pausedByWake: true });
    expect(
      JSON.parse(places.get(`/api/admin/activities/${id}`) ?? "").activity.code,
    ).toMatchObject({ failuresInRow: 0, pausedByWake: true });
  }, 60_000);

  it("does not say so of one five judgments paused", async () => {
    const { id, judgeId } = await open();
    for (let n = 0; n < 5; n += 1)
      expect((await send(id, await actor(), "boom")).status).toBe(503);
    const judge = await publicOf(id);
    expect(judge).toMatchObject({ paused: true });
    expect(judge).not.toHaveProperty("pausedByWake");
    expect(
      await getManagedActivity(bindings, id, author.id),
    ).not.toHaveProperty("judgePausedByWake");
    const places = await everywhere(id, judgeId);
    // The 站长's list has those of other tests beside it.
    const usage: AdminJudgeUsage = JSON.parse(
      places.get("/api/admin/judge/usage") ?? "",
    );
    places.delete("/api/admin/judge/usage");
    expect(
      usage.paused.find(({ activity }) => activity.id === id),
    ).not.toHaveProperty("pausedByWake");
    expect(saying(places, ["pausedByWake"])).toEqual([]);
    // The picture says which of the two it was.
    expect(saying(places, ["判定器连续出错，暂停领取"])).toEqual([
      expect.stringContaining(encodeURIComponent("🖼️.svg")),
    ]);
  }, 60_000);

  it("keeps ten rounds of 300 characters in bounds, and a judgment neither writes nor pushes them again", async () => {
    const params = paramsOf(10, 300);
    expect(new Set(params.rounds.map((r) => r.background.length))).toEqual(
      new Set([300]),
    );
    const { id } = await open({
      params,
      wake: `return { state: { n }, reveal: { rounds: 10 }, wakeAt: now + 60000 };`,
    });
    await wake(id);
    expect(await shownOf(id)).toContainEqual(["rounds", params.rounds, true]);
    const size = (text: string) => new TextEncoder().encode(text).length;
    expect(size((await row(id))?.shown ?? "")).toBeLessThan(16_384);
    const page = await listen(id, player);
    // The object's first count of who was paid goes out with the whole 红包.
    expect((await send(id, await actor(), "1")).status).toBe(200);
    await vi.waitFor(() => expect(page.heard.join()).toContain("第 0 次"));
    await new Promise((resolve) => setTimeout(resolve, 700));
    page.heard.length = 0;

    const written: string[] = [];
    const statement = (sql: string, made: D1PreparedStatement) =>
      new Proxy(made, {
        get(target, key) {
          if (key === "bind")
            return (...values: unknown[]) => {
              if (!/^\s*SELECT/i.test(sql))
                written.push(`${sql} ${values.map(String).join(" ")}`);
              return target.bind(...values);
            };
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    const db = new Proxy(env.DB, {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) => statement(sql, target.prepare(sql));
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await within(id, { ...bindings, DB: db });
    const answer = await send(id, await actor(), "1");
    expect(answer.status).toBe(200);
    await vi.waitFor(() =>
      expect(page.heard.join()).toContain('"type":"judged"'),
    );
    await new Promise((resolve) => setTimeout(resolve, 700));
    await within(id, bindings);
    page.close();
    const texts = params.rounds.flatMap((round) => Object.values(round));
    expect(written.length).toBeGreaterThan(5);
    expect(
      saying(
        new Map([
          ["写入", written.join("\n")],
          ["推送", page.heard.join("\n")],
          ["回答", await answer.text()],
        ]),
        [...texts, "params_shown"],
      ),
    ).toEqual([]);
    expect(size(page.heard.join())).toBeLessThan(2_000);
  }, 60_000);
});

describe("late, after its claims waited (§2.3)", () => {
  /** Paid from its sender's own merchant, whose balance may run short. */
  async function fromMerchant() {
    const merchant = await createMerchant(bindings, author.id, {
      requestId: crypto.randomUUID(),
      clientId: `reveal_${author.id.replaceAll("-", "")}`,
      label: "本地模拟商户",
      secret: "LOCAL-ONLY",
    });
    const made = await open(
      {
        wake: `return { state: { n, late: now - state.due }, reveal: { rounds: n } };`,
      },
      { funding: "merchant", merchantId: merchant.id },
    );
    const short = (since: number | null) =>
      env.DB.prepare("UPDATE merchants SET funds_wait_since = ? WHERE id = ?")
        .bind(since, merchant.id)
        .run();
    return { ...made, short };
  }
  const lateness = async (id: string) => {
    const ran = (await judgeRecords(bindings, id, author.id)).wakes?.[0];
    expect(ran).toBeDefined();
    const { late } = (ran?.answer.state ?? {}) as { late: number };
    expect(ran?.at).toBe((ran?.dueAt ?? 0) + late);
    return late;
  };

  it("runs within a minute of claims going on, told how late it is", async () => {
    const { id, params, short } = await fromMerchant();
    await short(Date.now());
    expect(await getPublicActivity(bindings, id)).toHaveProperty("fundsPaused");
    ahead = 2 * MINUTE + 5;
    // Looked at each minute, and never failed for it.
    for (let minute = 0; minute < 10; minute += 1) {
      expect(await alarm(id)).toBe(true);
      const next = ((await alarmAt(id)) ?? 0) - Date.now();
      expect(next).toBeGreaterThan(50_000);
      expect(next).toBeLessThanOrEqual(MINUTE);
      ahead += MINUTE;
    }
    expect(await publicOf(id)).not.toHaveProperty("paused");
    expect((await shownOf(id))[1]).toEqual([
      "rounds",
      params.rounds.slice(0, 1),
      true,
    ]);
    await short(null);
    expect(((await alarmAt(id)) ?? 0) - Date.now()).toBeLessThanOrEqual(MINUTE);
    expect(await alarm(id)).toBe(true);
    const late = await lateness(id);
    expect(late).toBeGreaterThanOrEqual(10 * MINUTE);
    expect(late).toBeLessThan(11 * MINUTE);
    expect((await shownOf(id))[1]).toEqual([
      "rounds",
      params.rounds.slice(0, 2),
      true,
    ]);
  }, 60_000);

  it("runs at once for the first to submit then, before they are judged", async () => {
    const { id, short } = await fromMerchant();
    await short(Date.now());
    ahead = 2 * MINUTE + 5;
    expect(await alarm(id)).toBe(true);
    ahead += 5 * MINUTE;
    expect((await send(id, player, "1")).status).toBe(409);
    await short(null);
    expect((await send(id, player, "1")).status).toBe(200);
    const late = await lateness(id);
    expect(late).toBeGreaterThanOrEqual(5 * MINUTE);
    const records = await judgeRecords(bindings, id, author.id);
    expect(records.wakes?.[0]?.after).toBe(0);
    expect(records.judgments).toHaveLength(1);
  }, 60_000);

  it("never runs in one its judgments paused, which does not start again, and is let go as that ends", async () => {
    const { id } = await open({ setup: "wakeAt: undefined" });
    // Its time long past, by the database's own clock too.
    await env.DB.prepare(
      "INSERT INTO judge_wakes (activity_id, n, due_at, created_at) VALUES (?, 1, ?, ?)",
    )
      .bind(id, Date.now() - MINUTE, Date.now() - 3 * MINUTE)
      .run();
    await env.DB.prepare(
      "UPDATE activity_code SET paused_at = ?, failures_in_row = 5 WHERE activity_id = ?",
    )
      .bind(Date.now(), id)
      .run();
    const waiting = async () =>
      (
        await env.DB.prepare(
          "SELECT ran_at AS ranAt, tries, failure FROM judge_wakes WHERE activity_id = ?",
        )
          .bind(id)
          .all()
      ).results;
    await sweepActivityLifecycle(bindings);
    expect(await alarmAt(id)).toBeNull();
    expect((await send(id, player, "1")).status).toBe(409);
    expect(await waiting()).toEqual([{ ranAt: null, tries: 0, failure: null }]);
    // For good (0054's guard): there is no 恢复 of this pause.
    await expect(
      env.DB.prepare(
        "UPDATE activity_code SET paused_at = NULL WHERE activity_id = ?",
      )
        .bind(id)
        .run(),
    ).rejects.toThrow("immutable_activity_code");
    const managed = await getManagedActivity(bindings, id, author.id);
    await endActivity(bindings, id, author.id, managed.version);
    await sweepActivityLifecycle(bindings);
    expect(await waiting()).toEqual([]);
  }, 60_000);
});
