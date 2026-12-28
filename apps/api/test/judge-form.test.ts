import { env } from "cloudflare:test";
import type { JudgeInput, JudgePage } from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openScheduled, scheduleActivity } from "../src/activities/schedule";
import {
  createActivity,
  getManagedActivity,
  openActivity,
  updateActivity,
} from "../src/activities/service";
import { app } from "../src/app";
import { readAccount } from "../src/balance/ledger";
import { getMyJudge } from "../src/judge/judges";
import { setMyJudgeListing } from "../src/judge/square";
import {
  type Actor,
  actor,
  bindings,
  check,
  coded,
  give,
  JUDGE,
  judgeSettings,
  origin,
  plus,
  settings,
} from "./code-fixtures";

// 用网页填参数 (docs/judge-wake-design.md §7.2): judge.js's form, kept with
// its version, and the page it names, up before a 红包 opens or is timed.

const PAGE = "https://game.example.com/form";
const DOWN =
  "这个判定器填参数的网页 game.example.com 现在打不开，先不能开放，草稿已保存。";
const TESTS = JSON.stringify({
  params: { word: "芝麻" },
  tests: [{ name: "答错", input: "x", expect: { ok: false } }],
});

let admin: Actor;
let author: Actor;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1, page_enabled: 1 });
  await judgeSettings({
    enabled: 1,
    daily_deploy_limit: 20,
    daily_open_limit: 20,
  });
  await plus(author);
  await give(admin, author, "5.00");
});
afterEach(() => vi.restoreAllMocks());

const withForm = (form: string | null) =>
  `export const params = [{ key: "word", label: "口令", type: "text" }];
${form === null ? "" : `export const form = ${form};\n`}${JUDGE}// ${crypto.randomUUID()}`;

/** The sites asked, each answered in turn; the last answer stays. */
function answering(...answers: (Response | Error)[]) {
  const asked: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    asked.push(String(url));
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (!answer || answer instanceof Error) throw answer ?? new Error("none");
    return answer.clone();
  });
  return asked;
}
const status = (code: number, headers: Record<string, string> = {}) =>
  new Response(null, { status: code, headers });

async function draft(form: string | null = `{ page: "${PAGE}" }`) {
  const code = withForm(form);
  const made = await check(author, code, TESTS, { name: "填参数" });
  expect(made.body.check.passed).toBe(true);
  const judge: Partial<JudgeInput> = {
    code,
    tests: TESTS,
    judgeId: made.body.check.judge?.id,
    params: { word: "芝麻" },
  };
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: coded({}, judge),
  });
  return { saved, judge, judgeId: judge.judgeId ?? "" };
}

const time = (id: string, version: number, minutes = 60) =>
  scheduleActivity(bindings, id, author.id, {
    version,
    at: new Date(Date.now() + minutes * 60_000).toISOString(),
  });

async function askCheck(url: string, more = "&for=form") {
  const response = await app.request(
    `${origin}/api/me/attached-page/check?url=${encodeURIComponent(url)}${more}`,
    { headers: { Cookie: author.cookie } },
    bindings,
  );
  return { status: response.status, body: await response.json() };
}

describe("判定器's form: as declared", () => {
  it("is answered by the 部署 and kept with its version, for its author, others and the 红包 on it", async () => {
    const code = withForm(`{ page: "https://Game.Example.com/form" }`);
    const form = { page: PAGE, plain: false };
    const made = await check(author, code, TESTS, { name: "填参数" });
    expect(made.body.check).toMatchObject({
      passed: true,
      declarations: { form },
    });
    const id = made.body.check.judge?.id ?? "";
    const mine = await getMyJudge(bindings, author.id, id);
    expect(mine.versions[0]?.declarations?.form).toEqual(form);
    expect(mine.usable?.declarations?.form).toEqual(form);
    answering(status(200));
    const saved = await createActivity(bindings, author.id, {
      requestId: crypto.randomUUID(),
      activity: coded(
        {},
        { code, tests: TESTS, judgeId: id, params: { word: "芝麻" } },
      ),
    });
    await openActivity(bindings, saved.id, author.id, saved.version);
    await setMyJudgeListing(bindings, author.id, id, {
      listed: true,
      featurable: true,
    });
    const page = (await (
      await app.request(`${origin}/api/judges/${id}`, {}, bindings)
    ).json()) as { judge: JudgePage };
    expect(page.judge.version).toMatchObject({
      n: 1,
      declarations: { form },
    });
    // Another's 判定器 in their own draft.
    const other = await actor();
    await give(admin, other, "5.00");
    const theirs = await createActivity(bindings, other.id, {
      requestId: crypto.randomUUID(),
      activity: coded(
        {},
        { judgeId: id, version: 1, code: "// 不用这份", tests: "" },
      ),
    });
    // A newer version with another one, or none, leaves this one's alone, and the
    // drafts on it.
    await check(author, withForm(null), TESTS, { id });
    const both = await getMyJudge(bindings, author.id, id);
    expect(
      [1, 2].map(
        (n) =>
          both.versions.find((version) => version.n === n)?.declarations?.form,
      ),
    ).toEqual([form, null]);
    expect(
      (await getManagedActivity(bindings, theirs.id, other.id)).judgeSource
        ?.declarations?.form,
    ).toEqual(form);
  });

  it("fails the 部署 when it is wrong, in plain words", async () => {
    const wrong = await check(
      author,
      withForm(`{ page: "http://game.example.com/form", plain: 1 }`),
      TESTS,
      { name: "填参数" },
    );
    expect(wrong.body.check.passed).toBe(false);
    expect(wrong.body.check.declarationProblems).toEqual([
      "form.page：只能用 https:// 开头的地址",
      "form.plain 要是 true 或 false",
    ]);
    const none = await check(
      author,
      `export const form = { page: "${PAGE}" };\n${JUDGE}// ${crypto.randomUUID()}`,
      undefined,
      { name: "填参数" },
    );
    expect(none.body.check.declarationProblems).toEqual([
      "写了 form（用网页填参数）就要有 params",
    ]);
  });
});

describe("判定器's form page: the check", () => {
  it("wants a 2xx it may show, asked once more before it is down", async () => {
    const good = { embeddable: "yes", problem: null };
    const down = {
      embeddable: "unknown",
      problem: "这个判定器填参数的网页 game.example.com 现在打不开",
    };
    let asked = answering(status(200));
    expect((await askCheck(PAGE)).body).toEqual(good);
    expect(asked).toEqual([PAGE]);
    asked = answering(new Error("reset"), status(200));
    expect((await askCheck(PAGE)).body).toEqual(good);
    asked = answering(status(502), status(204));
    expect((await askCheck(PAGE)).body).toEqual(good);
    for (const answer of [
      status(403),
      status(404),
      status(500),
      new Error("no"),
    ]) {
      asked = answering(answer);
      expect((await askCheck(PAGE)).body).toEqual(down);
      expect(asked).toHaveLength(2);
    }
    // It answers, and says it may not be shown here.
    asked = answering(status(200, { "x-frame-options": "DENY" }));
    expect((await askCheck(PAGE)).body).toEqual({
      embeddable: "no",
      problem: "这个判定器填参数的网页 game.example.com 不允许嵌在红包站里",
    });
    expect(asked).toHaveLength(1);
  });

  it("follows its redirects only to where a page here may be, and wants it to end where it started", async () => {
    let asked = answering(
      status(302, { location: "/form/" }),
      status(301, { location: "https://login.example.com/form" }),
      status(302, { location: "https://game.example.com/form/zh" }),
      status(200),
    );
    expect((await askCheck(PAGE)).body).toMatchObject({ problem: null });
    expect(asked).toEqual([
      PAGE,
      "https://game.example.com/form/",
      "https://login.example.com/form",
      "https://game.example.com/form/zh",
    ]);
    // Up, but the form hears no page from another address than the one named.
    asked = answering(
      status(301, { location: "https://www.example.com/form" }),
      status(200),
    );
    expect((await askCheck(PAGE)).body).toEqual({
      embeddable: "yes",
      problem:
        "这个判定器填参数的网页 game.example.com 跳到了别的网站 www.example.com",
    });
    expect(asked).toHaveLength(2);
    for (const location of [
      "http://game.example.com/form",
      "https://127.0.0.1/",
      "https://[::1]/",
      "https://localhost/",
      "https://hb.lafi.sh/api/me",
    ]) {
      asked = answering(status(302, { location }));
      expect((await askCheck(PAGE)).body).toMatchObject({
        embeddable: "unknown",
      });
      expect(asked).toEqual([PAGE, PAGE]);
    }
    // Round and round: six a try.
    asked = answering(status(302, { location: PAGE }));
    expect((await askCheck(PAGE)).body).toMatchObject({
      embeddable: "unknown",
    });
    expect(asked).toHaveLength(12);
  });

  it("leaves an ordinary 附带网页 as lenient as it was, and is off with the switch", async () => {
    const asked = answering(status(403));
    expect((await askCheck(PAGE, "")).body).toEqual({ embeddable: "yes" });
    expect(asked).toHaveLength(1);
    expect((await askCheck("http://game.example.com/")).status).toBe(400);
    await settings({ page_enabled: 0 });
    expect(await askCheck(PAGE)).toMatchObject({
      status: 409,
      body: { error: { code: "PAGE_PAUSED" } },
    });
    expect(asked).toHaveLength(1);
  });
});

describe("判定器's form page: opening", () => {
  it("saves a draft whatever the page does, opens only while it is up, and moves no 🐟 before", async () => {
    const asked = answering(status(503));
    // `plain` or not: a page that is down is down.
    const { saved } = await draft(`{ page: "${PAGE}", plain: true }`);
    const again = await updateActivity(bindings, saved.id, author.id, {
      version: saved.version,
      activity: { ...saved.config, title: "改个标题" },
    });
    await getManagedActivity(bindings, saved.id, author.id);
    expect(asked).toEqual([]);
    await expect(
      openActivity(bindings, saved.id, author.id, again.version),
    ).rejects.toMatchObject({
      status: 409,
      code: "JUDGE_FORM_PAGE",
      message: DOWN,
    });
    expect(asked).toEqual([PAGE, PAGE]);
    expect(await readAccount(bindings, author.id)).toMatchObject({
      availableMinor: 500,
      unclaimedMinor: 0,
    });
    // As the page asks for it, over the API.
    const open = () =>
      app.request(
        `${origin}/api/me/activities/${saved.id}/open`,
        {
          method: "POST",
          headers: {
            Cookie: author.cookie,
            Origin: origin,
            "Content-Type": "application/json",
            "X-CSRF-Token": author.csrf,
          },
          body: JSON.stringify({ version: again.version }),
        },
        bindings,
      );
    const refused = await open();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: { code: "JUDGE_FORM_PAGE", message: DOWN },
    });
    answering(
      status(200, { "content-security-policy": "frame-ancestors 'self'" }),
    );
    await expect(
      openActivity(bindings, saved.id, author.id, again.version),
    ).rejects.toMatchObject({
      message:
        "这个判定器填参数的网页 game.example.com 不允许嵌在红包站里，先不能开放，草稿已保存。",
    });
    answering(status(200));
    expect((await open()).status).toBe(200);
  });

  it("asks so many times a minute a person, then not at all", async () => {
    const asked = answering(status(404));
    const { saved } = await draft();
    const keys: string[] = [];
    const limited = {
      ...bindings,
      OUTBOUND_CHECKS: {
        limit: async ({ key }: { key: string }) => {
          keys.push(key);
          return { success: keys.length <= 1 };
        },
      },
    };
    await expect(
      openActivity(limited, saved.id, author.id, saved.version),
    ).rejects.toMatchObject({ code: "JUDGE_FORM_PAGE" });
    expect(asked).toHaveLength(2);
    await expect(
      openActivity(limited, saved.id, author.id, saved.version),
    ).rejects.toMatchObject({ status: 429, code: "RATE_LIMITED" });
    await expect(
      scheduleActivity(limited, saved.id, author.id, {
        version: saved.version,
        at: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    ).rejects.toMatchObject({ status: 429 });
    expect(asked).toHaveLength(2);
    expect(keys).toEqual(Array(3).fill(`form:${author.id}`));
  });

  it("is timed, and timed again, only while it is up; at its time it opens all the same", async () => {
    const { saved } = await draft();
    answering(status(404));
    await expect(time(saved.id, saved.version)).rejects.toMatchObject({
      code: "JUDGE_FORM_PAGE",
      message: DOWN,
    });
    expect(await readAccount(bindings, author.id)).toMatchObject({
      unclaimedMinor: 0,
    });
    answering(status(200));
    const timed = await time(saved.id, saved.version);
    const asked = answering(new Error("down"));
    await expect(time(saved.id, timed.version, 90)).rejects.toMatchObject({
      code: "JUDGE_FORM_PAGE",
    });
    // By hand before its time, it is asked too.
    await expect(
      openActivity(bindings, saved.id, author.id, timed.version),
    ).rejects.toMatchObject({ code: "JUDGE_FORM_PAGE" });
    expect(asked).toHaveLength(4);
    await env.DB.prepare(
      "UPDATE activities SET scheduled_open_at = ? WHERE id = ?",
    )
      .bind(Date.now() - 1_000, saved.id)
      .run();
    expect(await openScheduled(bindings, saved.id)).toEqual({ kind: "opened" });
    expect(asked).toHaveLength(4);
  });

  it("asks nothing for a version without one, from before it was read, or while the switch is off", async () => {
    const asked = answering(new Error("down"));
    const plain = await draft(null);
    await openActivity(
      bindings,
      plain.saved.id,
      author.id,
      plain.saved.version,
    );
    const old = await draft();
    await env.DB.prepare(
      "UPDATE judge_versions SET declarations = json_remove(declarations, '$.form') WHERE judge_id = ?",
    )
      .bind(old.judgeId)
      .run();
    await openActivity(bindings, old.saved.id, author.id, old.saved.version);
    const off = await draft();
    await settings({ page_enabled: 0 });
    await openActivity(bindings, off.saved.id, author.id, off.saved.version);
    expect(asked).toEqual([]);
  });
});
