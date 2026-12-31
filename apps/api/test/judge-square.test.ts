import { env } from "cloudflare:test";
import type {
  JudgePage,
  JudgeStats,
  MyJudgeDetail,
  SquareJudgeList,
} from "@hb/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import {
  createActivity,
  getManagedActivity,
  getPublicActivity,
  openActivity,
  updateActivity,
} from "../src/activities/service";
import { app } from "../src/app";
import {
  getMyJudge,
  listMyJudges,
  tryMyJudge,
  updateMyJudge,
} from "../src/judge/judges";
import {
  judgePage,
  refreshJudgeStats,
  setMyJudgeListing,
} from "../src/judge/square";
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
  TESTS,
  unique,
} from "./code-fixtures";

// 判定器广场 (docs/judge-square-design.md §8, §15): joining it, its numbers,
// 大家做的 and 站长精选, and who sees a 判定器's page.

let admin: Actor;
let author: Actor;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({
    enabled: 1,
    daily_deploy_limit: 20,
    daily_open_limit: 20,
  });
  await plus(author);
  await give(admin, author, "20.00");
});

/** A 判定器 of the author's, deployed once (第 1 版). */
async function made(name = "猜数字") {
  const code = unique();
  const deployed = await check(author, code, TESTS, { name });
  expect(deployed.body.check.passed).toBe(true);
  return { id: deployed.body.check.judge?.id ?? "", code };
}

/** A 红包 opened with it, by its author. */
async function opened(judge: { id: string; code: string }) {
  const draft = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: coded({}, { code: judge.code, tests: TESTS, judgeId: judge.id }),
  });
  return openActivity(bindings, draft.id, author.id, draft.version);
}

async function get<T>(path: string, user?: Actor) {
  const response = await app.request(
    `${origin}/api${path}`,
    user ? { headers: { Cookie: user.cookie } } : {},
    bindings,
  );
  return { status: response.status, body: (await response.json()) as T };
}

/** As if version `n` last ran on protocol 4, before shares went away. */
const ranOnOldRules = (id: string, n = 1) =>
  env.DB.batch([
    env.DB.prepare(`INSERT INTO judge_checks (id, user_id, protocol, fingerprint, tests_digest, passed, kind, created_at, finished_at)
      SELECT ?, j.author_id, 4, v.fingerprint, v.tests_digest, 1, 'rerun', v.checked_at, v.checked_at
      FROM judge_versions v JOIN judges j ON j.id = v.judge_id WHERE v.judge_id = ? AND v.n = ?`).bind(
      crypto.randomUUID(),
      id,
      n,
    ),
    env.DB.prepare(
      "UPDATE judge_versions SET protocol = 4 WHERE judge_id = ? AND n = ?",
    ).bind(id, n),
  ]);

const listed = (id: string) =>
  setMyJudgeListing(bindings, author.id, id, {
    listed: true,
    featurable: true,
  });

describe("判定器广场", () => {
  it("joins with its code public for good; 大家做的 lists it once a version opened a 红包, with what its 红包 did", async () => {
    const judge = await made();
    await listed(judge.id);
    const mine: MyJudgeDetail = await getMyJudge(bindings, author.id, judge.id);
    expect(mine).toMatchObject({
      listed: true,
      featurable: true,
      codePublic: "always",
      publicN: null,
      stats: { hongbao: 0, judged: 0, claimed: 0 },
    });
    await refreshJudgeStats(bindings);
    let all = await get<SquareJudgeList>("/judges?tab=all");
    expect(all.body.items.map((item) => item.id)).not.toContain(judge.id);
    const hongbao = await opened(judge);
    for (const input of ["x", "flag{ok}"]) {
      const user = await actor();
      await claimActivity(bindings, hongbao.id, user.id, {
        submissionId: crypto.randomUUID(),
        participationMode: "code",
        input,
      });
      await advanceAttemptCooldown(env.DB, user.id);
    }
    await refreshJudgeStats(bindings);
    all = await get<SquareJudgeList>("/judges?tab=all");
    const card = all.body.items.find((item) => item.id === judge.id);
    expect(card).toMatchObject({
      name: "猜数字",
      featured: false,
      network: false,
      basedOn: null,
      stats: { hongbao: 1, judged: 2, claimed: 1 } satisfies JudgeStats,
    });
    expect((await getMyJudge(bindings, author.id, judge.id)).publicN).toBe(1);
    // Out of it, it goes; its code stays public.
    await setMyJudgeListing(bindings, author.id, judge.id, {
      listed: false,
      featurable: false,
    });
    all = await get<SquareJudgeList>("/judges?tab=all");
    expect(all.body.items.map((item) => item.id)).not.toContain(judge.id);
    expect(await getMyJudge(bindings, author.id, judge.id)).toMatchObject({
      listed: false,
      featurable: false,
      codePublic: "always",
    });
  });

  it("opens its page to anyone while it is in the 广场 — its code, the versions that opened — and out of it to its author and the 站长 only", async () => {
    const judge = await made();
    // 第 2 版, deployed and never opened: others never see it.
    await check(author, unique(), TESTS, { id: judge.id });
    await opened(judge);
    const other = await actor();
    expect((await get(`/judges/${judge.id}`, other)).status).toBe(404);
    await listed(judge.id);
    const page = await get<{ judge: JudgePage }>(`/judges/${judge.id}`);
    expect(page.status).toBe(200);
    expect(page.body.judge).toMatchObject({
      own: false,
      listed: true,
      codePublic: "always",
      version: { n: 1, code: judge.code, network: null },
      versions: [{ n: 1, opened: 1 }],
    });
    expect(page.body.judge.takenDown).toBeUndefined();
    expect((await get(`/judges/${judge.id}/versions/2`)).status).toBe(404);
    expect(
      (await get<{ code: string }>(`/judges/${judge.id}/versions/1`)).body.code,
    ).toBe(judge.code);
    expect(
      (await get<{ judge: JudgePage }>(`/judges/${judge.id}`, author)).body
        .judge.own,
    ).toBe(true);
    // 撤下 (§15.3): out for everyone but its author and the 站长.
    await env.DB.prepare(
      "UPDATE judges SET listed_at = NULL, taken_down_at = ?, taken_down_reason = '抄袭', taken_down_by = ? WHERE id = ?",
    )
      .bind(Date.now(), admin.id, judge.id)
      .run();
    expect((await get(`/judges/${judge.id}`, other)).status).toBe(404);
    expect(
      (await judgePage(bindings, judge.id, { id: admin.id, isAdmin: true }))
        .takenDown,
    ).toEqual({ at: expect.any(String), reason: "抄袭" });
    await expect(listed(judge.id)).rejects.toMatchObject({
      code: "JUDGE_TAKEN_DOWN",
      message: "这个判定器已被站长撤下，不能再加入。",
    });
    expect((await getMyJudge(bindings, author.id, judge.id)).takenDown).toEqual(
      { at: expect.any(String), reason: "抄袭" },
    );
    // Its author's page says it too, with the reason.
    expect(
      (await get<{ judge: JudgePage }>(`/judges/${judge.id}`, author)).body
        .judge,
    ).toMatchObject({
      own: true,
      listed: false,
      takenDown: { at: expect.any(String), reason: "抄袭" },
    });
  });

  it("shows its author their own newest that passed, marked onlyMine while others have none (2026-11-22)", async () => {
    const judge = await made();
    const second = unique();
    await check(author, second, TESTS, { id: judge.id });
    const pageOf = async () =>
      (await get<{ judge: JudgePage }>(`/judges/${judge.id}`, author)).body
        .judge;
    expect(await pageOf()).toMatchObject({
      own: true,
      listed: false,
      onlyMine: true,
      version: { n: 2, code: second },
      versions: [],
    });
    // Out of the 广场 there is nothing others have; in it, not seen yet.
    expect((await pageOf()).uses).toBeUndefined();
    await listed(judge.id);
    expect((await pageOf()).uses).toEqual({
      mine: 2,
      others: null,
      unseen: true,
    });
    // 第 1 版 opens a 红包: others have it, and theirs is still 第 2 版.
    await opened(judge);
    const page = await pageOf();
    expect(page).toMatchObject({
      own: true,
      version: { n: 2, code: second },
      uses: { mine: 2, others: 1 },
    });
    expect(page.onlyMine).toBeUndefined();
  });

  it("shows its author the version their button names — code, params, defaults, 附带网页, 联网 — and others the one they use (§17.3)", async () => {
    await settings({ page_enabled: 1 });
    const version = (name: string, param: string, page: string) =>
      `export const meta = { name: "猜数字"${page && `, page: "${page}"`} };
export const params = [{ key: "max", label: "${param}", type: "integer", default: 100 }];
export const hongbao = { title: "${name}" };
${unique()}`;
    const first = version("旧的一版", "最大", "");
    const deployed = await check(author, first, TESTS, { name: "猜数字" });
    expect(deployed.body.check.passed).toBe(true);
    const id = deployed.body.check.judge?.id ?? "";
    await listed(id);
    await opened({ id, code: first });
    await refreshJudgeStats(bindings);
    const second = version("新的一版", "上限", "https://game.example.com/play");
    expect((await check(author, second, TESTS, { id })).body.check.passed).toBe(
      true,
    );
    await env.DB.prepare(
      "UPDATE judge_versions SET network = ? WHERE judge_id = ? AND n = 2",
    )
      .bind(JSON.stringify(["https://api.example.com/"]), id)
      .run();
    const pageOf = async (user?: Actor) =>
      (await get<{ judge: JudgePage }>(`/judges/${id}`, user)).body.judge;
    const shows = (page: JudgePage) => ({
      n: page.version?.n,
      code: page.version?.code,
      param: page.version?.declarations?.params?.[0]?.label,
      title: page.version?.declarations?.hongbao?.title,
      asks: page.version?.network,
      // The tags under its title, and 附带网页's line.
      network: page.network,
      page: page.page,
    });
    const one = {
      n: 1,
      code: first,
      param: "最大",
      title: "旧的一版",
      asks: null,
      network: false,
      page: undefined,
    };
    const two = {
      n: 2,
      code: second,
      param: "上限",
      title: "新的一版",
      asks: ["https://api.example.com/"],
      network: true,
      page: "https://game.example.com/play",
    };
    // What the form takes for its author is what their page shows.
    const usable = async () =>
      (await getMyJudge(bindings, author.id, id)).usable?.n;
    expect(shows(await pageOf(author))).toEqual(two);
    expect((await pageOf(author)).uses).toEqual({ mine: 2, others: 1 });
    expect(await usable()).toBe(2);
    for (const other of [undefined, await actor()])
      expect(shows(await pageOf(other))).toEqual(one);
    // The 站长 sees another's as others do.
    expect(
      shows(await judgePage(bindings, id, { id: admin.id, isAdmin: true })),
    ).toEqual(one);
    // Its author's stays while 附带网页's switch is off, but for the page.
    await settings({ page_enabled: 0 });
    expect(shows(await pageOf(author))).toEqual({ ...two, page: undefined });
    await settings({ page_enabled: 1 });
    // Others' on the old rules: their tag, not its author's.
    await ranOnOldRules(id);
    expect((await pageOf()).old).toBe(true);
    expect((await pageOf(author)).old).toBeUndefined();
    expect(shows(await pageOf(author))).toEqual(two);
    // Out of the 广场 the same.
    await setMyJudgeListing(bindings, author.id, id, {
      listed: false,
      featurable: false,
    });
    expect(shows(await pageOf(author))).toEqual(two);
    // Once it opened a 红包, everyone sees 第 2 版.
    await listed(id);
    await env.DB.prepare(
      "UPDATE judge_versions SET network = NULL WHERE judge_id = ? AND n = 2",
    )
      .bind(id)
      .run();
    await opened({ id, code: second });
    await refreshJudgeStats(bindings);
    const plain = { ...two, asks: null, network: false };
    expect(shows(await pageOf())).toEqual(plain);
    expect(shows(await pageOf(author))).toEqual(plain);
  });

  it("lists 站长精选 in the 站长's order, and leaves out any that goes online while 联网 is off", async () => {
    const first = await made("第一个");
    const second = await made("第二个");
    for (const judge of [first, second]) await listed(judge.id);
    const feature = (id: string, position: number) =>
      env.DB.prepare(
        "INSERT INTO judge_features (judge_id, n, position, created_by, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?)",
      )
        .bind(id, position, admin.id, Date.now(), Date.now())
        .run();
    await feature(second.id, 0);
    await feature(first.id, 1);
    const featured = await get<SquareJudgeList>("/judges");
    expect(
      featured.body.items
        .filter((item) => [first.id, second.id].includes(item.id))
        .map((item) => [item.name, item.featured]),
    ).toEqual([
      ["第二个", true],
      ["第一个", true],
    ]);
    // Its page offers the 精选 version, opened or not.
    expect(
      (await get<{ judge: JudgePage }>(`/judges/${first.id}`)).body.judge
        .version?.n,
    ).toBe(1);
    await env.DB.prepare(
      "UPDATE judge_versions SET network = '[\"https://api.example.com/\"]' WHERE judge_id = ?",
    )
      .bind(first.id)
      .run();
    // One that takes a backend's 事件 goes by the same switch and tag
    // (docs/judge-hooks-design.md §3).
    await env.DB.prepare(
      `UPDATE judge_versions SET declarations =
        json_set(COALESCE(declarations, '{}'), '$.hooks', json('{"backend":"https://game.example.com"}'))
       WHERE judge_id = ?`,
    )
      .bind(second.id)
      .run();
    const online = async () =>
      (await get<SquareJudgeList>("/judges")).body.items
        .filter((item) => [first.id, second.id].includes(item.id))
        .map((item) => item.network);
    await judgeSettings({ network_enabled: 1 });
    expect(await online()).toEqual([true, true]);
    await judgeSettings({ network_enabled: 0 });
    expect(await online()).toEqual([]);
  });

  it("is made with its settings on its first deploy (§16.1): in the 广场 is public for good, 结束后公开 and out of it by default", async () => {
    const joined = await check(author, unique(), TESTS, {
      name: "猜数字",
      listing: { listed: true, featurable: false },
    });
    expect(
      await getMyJudge(bindings, author.id, joined.body.check.judge?.id ?? ""),
    ).toMatchObject({ listed: true, featurable: false, codePublic: "always" });
    const open = await check(author, unique(), TESTS, {
      name: "答题",
      codePublic: "always",
    });
    expect(
      await getMyJudge(bindings, author.id, open.body.check.judge?.id ?? ""),
    ).toMatchObject({ listed: false, featurable: true, codePublic: "always" });
    const plain = await made("每日一题");
    expect(await getMyJudge(bindings, author.id, plain.id)).toMatchObject({
      listed: false,
      featurable: true,
      codePublic: "ended",
    });
  });

  it("orders 大家做的 by the latest opening, or by 红包 sent (用得最多); a 红包 the 站长 stopped counts for nothing", async () => {
    const busy = await made("常用");
    const recent = await made("最近");
    for (const judge of [busy, recent]) await listed(judge.id);
    await opened(busy);
    const stopped = await opened(busy);
    await opened(recent);
    await refreshJudgeStats(bindings);
    const order = async (sort: string) =>
      (await get<SquareJudgeList>(`/judges?tab=all&sort=${sort}`)).body.items
        .filter((item) => [busy.id, recent.id].includes(item.id))
        .map((item) => [item.name, item.stats.hongbao]);
    expect(await order("recent")).toEqual([
      ["最近", 1],
      ["常用", 2],
    ]);
    expect(await order("used")).toEqual([
      ["常用", 2],
      ["最近", 1],
    ]);
    await stopCodeActivity(bindings, stopped.id, admin.id);
    await refreshJudgeStats(bindings);
    // As many now: the latest opening first.
    expect(await order("used")).toEqual([
      ["最近", 1],
      ["常用", 1],
    ]);
  });

  it("reads 大家做的 from the numbers in the page's order, not every 判定器 on the site", async () => {
    // From judges, the page read every 判定器, private ones too, and worked
    // out each listed one's 在更新 before sorting (sweep 2026-11-21).
    const shown = await made("在广场");
    await made("没公开");
    await listed(shown.id);
    await opened(shown);
    await refreshJudgeStats(bindings);
    for (const sort of ["recent", "used"]) {
      const seen: { sql: string; params: unknown[] }[] = [];
      const prepare = env.DB.prepare.bind(env.DB);
      const spy = vi
        .spyOn(env.DB, "prepare")
        .mockImplementation((sql: string) => {
          const entry = { sql, params: [] as unknown[] };
          seen.push(entry);
          const statement = prepare(sql);
          const bind = statement.bind.bind(statement);
          statement.bind = (...values: unknown[]) => {
            entry.params = values;
            return bind(...values);
          };
          return statement;
        });
      const page = await get<SquareJudgeList>(
        `/judges?tab=all&sort=${sort}`,
      ).finally(() => spy.mockRestore());
      expect(page.body.items.map((item) => item.id)).toContain(shown.id);
      const list = seen.find(({ sql }) => /\bFROM judge_stats s\b/.test(sql));
      expect(list).toBeDefined();
      const plan = (
        await env.DB.prepare(`EXPLAIN QUERY PLAN ${list?.sql}`)
          .bind(...(list?.params ?? []))
          .all<{ detail: string }>()
      ).results.map((row) => row.detail);
      expect(plan[0]).toMatch(
        sort === "used" ? /judge_stats_used_idx/ : /judge_stats_recent_idx/,
      );
      expect(plan.filter((detail) => /^SCAN j\b/.test(detail))).toEqual([]);
    }
  });

  it("is in it only with its code public and not taken down (the database's own rule)", async () => {
    const judge = await made();
    await expect(
      env.DB.prepare("UPDATE judges SET listed_at = ? WHERE id = ?")
        .bind(Date.now(), judge.id)
        .run(),
    ).rejects.toThrow(/immutable_judge/);
    await expect(
      env.DB.prepare(
        "UPDATE judges SET taken_down_at = ?, taken_down_by = ? WHERE id = ?",
      )
        .bind(Date.now(), admin.id, judge.id)
        .run(),
    ).rejects.toThrow(/immutable_judge/);
  });

  it("copies one in the 广场 (复制一份来改): its source kept; one out of it is not found, and costs no deploy", async () => {
    const source = await made("原版");
    const copier = await actor();
    await plus(copier);
    const copy = (code: string) =>
      check(copier, code, TESTS, {
        name: "改版",
        basedOn: source.id,
      } as never);
    const refused = await copy(unique());
    expect(refused.status).toBe(404);
    expect(refused.body.error?.code).toBe("JUDGE_NOT_FOUND");
    // Turned away before it ran: no run, no deploy counted.
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS runs FROM judge_checks WHERE user_id = ?",
      )
        .bind(copier.id)
        .first<number>("runs"),
    ).toBe(0);
    await listed(source.id);
    const copied = await copy(unique());
    expect(copied.status).toBe(200);
    const id = copied.body.check.judge?.id ?? "";
    // Its 广场 page names the one it came from once it is in the 广场.
    await setMyJudgeListing(bindings, copier.id, id, {
      listed: true,
      featurable: true,
    });
    expect(
      (await get<{ judge: JudgePage }>(`/judges/${id}`)).body.judge.basedOn,
    ).toMatchObject({ id: source.id, listed: true });
  });
});

describe("another's 判定器 (§15.3)", () => {
  /** The author's 判定器 in the 广场, its 第 1 版 opened once by them. */
  async function shared() {
    const judge = await made();
    await listed(judge.id);
    await opened(judge);
    return judge;
  }

  /** A sender with 🐟额 and a draft of it: no code of theirs, no tests. */
  async function borrow(judgeId: string, sender: Actor, version = 1) {
    return createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: coded({}, { judgeId, version, code: "// 不用这份", tests: "" }),
    });
  }

  async function sender() {
    const person = await actor();
    await give(admin, person, "5.00");
    return person;
  }

  it("keeps the version's code and tests with the draft, reads its tests back to nobody, and opens with its author's run", async () => {
    const judge = await shared();
    const someone = await sender();
    const draft = await borrow(judge.id, someone);
    expect(draft.config.judge).toMatchObject({
      judgeId: judge.id,
      version: 1,
      code: judge.code,
      tests: "",
    });
    expect(draft.config.judge?.versions).toBeUndefined();
    expect(draft.judgePassed).toBe(true);
    expect(draft.judgeSource).toMatchObject({
      author: { username: expect.stringMatching(/^code_/) },
      listed: true,
      takenDown: false,
      newer: null,
    });
    const hongbao = await openActivity(
      bindings,
      draft.id,
      someone.id,
      draft.version,
    );
    const source = async () =>
      (await getPublicActivity(bindings, hongbao.id)).judge?.judge;
    expect(await source()).toMatchObject({
      id: judge.id,
      version: 1,
      listed: true,
      featured: false,
    });
    // Its 一句说明 too, for whoever has yet to take part; none is left out.
    expect(await source()).not.toHaveProperty("description");
    const words = { name: "猜数字", description: "猜中的领，猜错再来。" };
    await updateMyJudge(bindings, author.id, judge.id, {
      ...words,
      codePublic: "always",
    });
    expect(await source()).toMatchObject(words);
    // Its title still changes once open; its 判定器 does not.
    const managed = await getManagedActivity(bindings, hongbao.id, someone.id);
    const renamed = await updateActivity(bindings, hongbao.id, someone.id, {
      version: managed.version,
      activity: { ...managed.config, title: "借来的判定器" },
    });
    expect(renamed.title).toBe("借来的判定器");
    // 试一试 on it is theirs to run too.
    const tried = await tryMyJudge(bindings, someone.id, judge.id, 1, {
      params: {},
      hongbao: { title: "试", total: 100, count: 1, minEach: 1 },
      input: "flag{ok}",
    });
    // Protocol 5: what it added, settled at once ({ ok: true, amount }).
    expect(tried).toMatchObject({ judged: true, settled: true });
    // Taken down, its words are no longer shown on others' 红包.
    await env.DB.prepare(
      "UPDATE judges SET listed_at = NULL, taken_down_at = ?, taken_down_reason = '抄袭', taken_down_by = ? WHERE id = ?",
    )
      .bind(Date.now(), author.id, judge.id)
      .run();
    expect(await source()).toMatchObject({ name: words.name, listed: false });
    expect(await source()).not.toHaveProperty("description");
  });

  it("shows a 旧判定器 in the 广场, marked, and lets no one else use it until its author runs it on the new rules (multi-prize §3.6)", async () => {
    const judge = await shared();
    await ranOnOldRules(judge.id);
    await refreshJudgeStats(bindings);
    const all = await get<SquareJudgeList>("/judges?tab=all");
    expect(all.body.items.find((item) => item.id === judge.id)).toMatchObject({
      old: true,
    });
    expect(
      (await get<{ judge: JudgePage }>(`/judges/${judge.id}`)).body.judge,
    ).toMatchObject({
      old: true,
      version: { n: 1 },
    });
    expect(
      (await getMyJudge(bindings, author.id, judge.id)).usable,
    ).toMatchObject({ n: 1, old: true });
    await expect(borrow(judge.id, await sender())).rejects.toMatchObject({
      code: "JUDGE_NOT_FOUND",
    });
  });

  it("is not found out of the 广场 or for a version others may not use; a draft that has it keeps it, and none opens once it is taken down", async () => {
    const judge = await made();
    await opened(judge);
    const someone = await sender();
    await expect(borrow(judge.id, someone)).rejects.toMatchObject({
      code: "JUDGE_NOT_FOUND",
    });
    await listed(judge.id);
    const draft = await borrow(judge.id, someone);
    // 第 2 版 never opened a 红包: none picks it anew meanwhile (§17).
    await check(author, unique(), TESTS, { id: judge.id });
    await expect(borrow(judge.id, someone, 2)).rejects.toMatchObject({
      code: "JUDGE_NOT_FOUND",
    });
    await setMyJudgeListing(bindings, author.id, judge.id, {
      listed: false,
      featurable: true,
    });
    // Kept: saved again, and its sender still sees why it stands.
    const saved = await updateActivity(bindings, draft.id, someone.id, {
      version: draft.version,
      activity: { ...draft.config, title: "还在用" },
    });
    expect(saved.judgeSource?.listed).toBe(false);
    await env.DB.prepare(
      "UPDATE judges SET taken_down_at = ?, taken_down_reason = '违规', taken_down_by = ? WHERE id = ?",
    )
      .bind(Date.now(), admin.id, judge.id)
      .run();
    const blocked = await getManagedActivity(bindings, draft.id, someone.id);
    expect(blocked.openingBlockedReason).toBe("JUDGE_TAKEN_DOWN");
    expect(blocked.judgeSource?.takenDown).toBe(true);
    await expect(
      openActivity(bindings, draft.id, someone.id, blocked.version),
    ).rejects.toMatchObject({
      message: "这个判定器已被站长撤下，换一个判定器才能开放，草稿已保存。",
    });
  });
});

// 新版本先由作者发红包 (docs/judge-square-design.md §17): others keep the
// version they have until a newer one opens a 红包; 撤回 takes the newest
// back.
describe("在更新 and 撤回 (§17)", () => {
  async function shared() {
    const judge = await made();
    await listed(judge.id);
    await opened(judge);
    return judge;
  }

  async function borrow(judgeId: string, sender: Actor, version = 1) {
    return createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: coded({}, { judgeId, version, code: "// 不用这份", tests: "" }),
    });
  }

  async function sender() {
    const person = await actor();
    await give(admin, person, "5.00");
    return person;
  }

  const FAILING = JSON.stringify({
    tests: [{ name: "答错也算对", input: "x", expect: { ok: true } }],
  });

  const withdraw = (judgeId: string, n: number) =>
    app.request(
      `${origin}/api/me/judges/${judgeId}/versions/${n}/withdraw`,
      {
        method: "POST",
        headers: {
          Cookie: author.cookie,
          Origin: origin,
          "X-CSRF-Token": author.csrf,
        },
      },
      bindings,
    );

  it("keeps others on the version they have while a newer one has not opened a 红包, says so to its author, and moves them on once it opens one", async () => {
    const judge = await shared();
    const keeper = await sender();
    const kept = await borrow(judge.id, keeper);
    const second = unique();
    await check(author, second, TESTS, { id: judge.id });
    const third = unique();
    await check(author, third, TESTS, { id: judge.id });
    await refreshJudgeStats(bindings);
    const cardFor = async (reader?: Actor) => {
      const all = await get<SquareJudgeList>("/judges?tab=all", reader);
      return all.body.items.find((item) => item.id === judge.id);
    };
    for (const card of [await cardFor(), await cardFor(keeper)]) {
      expect(card).toBeDefined();
      expect(card?.updating).toBeUndefined();
      expect(card?.uses).toBeUndefined();
    }
    // Its author's card says what others have beside their own.
    expect((await cardFor(author))?.uses).toEqual({ mine: 3, others: 1 });
    const pageOf = async (reader?: Actor) =>
      (await get<{ judge: JudgePage }>(`/judges/${judge.id}`, reader)).body
        .judge;
    const seen = await pageOf();
    expect(seen).toMatchObject({ version: { n: 1, code: judge.code } });
    expect(seen.updating).toBeUndefined();
    expect(seen.uses).toBeUndefined();
    const own = await pageOf(author);
    expect(own).toMatchObject({ version: { n: 3, code: third } });
    expect(own.uses).toEqual({ mine: 3, others: 1 });
    expect(own.updating).toBeUndefined();
    expect(await getMyJudge(bindings, author.id, judge.id)).toMatchObject({
      publicN: 1,
      updating: null,
      usable: { n: 3 },
      uses: { mine: 3, others: 1 },
      withdrawable: 3,
    });
    const mine = async () =>
      (await listMyJudges(bindings, author.id)).find(
        (item) => item.id === judge.id,
      );
    expect((await mine())?.uses).toEqual({ mine: 3, others: 1 });
    // Picked anew and opened, as before the deploys; the newer ones are not
    // others' yet, asked for by hand either.
    const other = await sender();
    const picked = await borrow(judge.id, other);
    expect(picked.config.judge).toMatchObject({ version: 1 });
    await openActivity(bindings, picked.id, other.id, picked.version);
    for (const n of [2, 3])
      await expect(borrow(judge.id, other, n)).rejects.toMatchObject({
        code: "JUDGE_NOT_FOUND",
      });
    // The version it opens is the one others move on to, at once; 第 3 版
    // waits on.
    await opened({ id: judge.id, code: second });
    expect(await getMyJudge(bindings, author.id, judge.id)).toMatchObject({
      publicN: 2,
      updating: null,
      withdrawable: 3,
    });
    expect(await pageOf()).toMatchObject({ version: { n: 2, code: second } });
    expect((await pageOf(author)).uses).toEqual({ mine: 3, others: 2 });
    await opened({ id: judge.id, code: third });
    expect(await getMyJudge(bindings, author.id, judge.id)).toMatchObject({
      publicN: 3,
      updating: null,
      withdrawable: null,
    });
    expect((await pageOf(author)).uses).toEqual({ mine: 3, others: 3 });
    expect(
      (await borrow(judge.id, await sender(), 3)).config.judge,
    ).toMatchObject({ version: 3 });
    // Picked before: told of the newer one, and it opens as it was.
    expect(
      (await getManagedActivity(bindings, kept.id, keeper.id)).judgeSource,
    ).toMatchObject({ newer: 3 });
    await openActivity(bindings, kept.id, keeper.id, kept.version);
  });

  it("holds others off a 旧判定器 while its author's new version has not opened a 红包, and says why; opening it lets them in", async () => {
    const judge = await shared();
    await ranOnOldRules(judge.id);
    const usesNow = async () =>
      (await listMyJudges(bindings, author.id)).find(
        (item) => item.id === judge.id,
      )?.uses;
    // Neither its author nor others, till it runs on the new rules.
    expect(await usesNow()).toEqual({ mine: null, others: null, old: true });
    const second = unique();
    await check(author, second, TESTS, { id: judge.id });
    await refreshJudgeStats(bindings);
    const cardFor = async (reader?: Actor) => {
      const all = await get<SquareJudgeList>("/judges?tab=all", reader);
      return all.body.items.find((item) => item.id === judge.id);
    };
    expect(await cardFor()).toMatchObject({ old: true, updating: 2 });
    expect((await cardFor())?.uses).toBeUndefined();
    expect((await cardFor(author))?.uses).toEqual({ mine: 2, others: null });
    const pageOf = async (reader?: Actor) =>
      (await get<{ judge: JudgePage }>(`/judges/${judge.id}`, reader)).body
        .judge;
    expect(await pageOf()).toMatchObject({ updating: 2, version: { n: 1 } });
    expect(await pageOf(author)).toMatchObject({
      version: { n: 2, code: second },
      uses: { mine: 2, others: null },
    });
    expect(await getMyJudge(bindings, author.id, judge.id)).toMatchObject({
      publicN: 1,
      updating: 2,
      withdrawable: 2,
    });
    expect(await usesNow()).toEqual({ mine: 2, others: null });
    for (const n of [1, 2])
      await expect(borrow(judge.id, await sender(), n)).rejects.toMatchObject({
        code: "JUDGE_UPDATING",
        message:
          "原来的版本是按旧规则写的，不能再用来发新红包，要等作者用新版本开放一个红包后才能用。",
      });
    await opened({ id: judge.id, code: second });
    // At once, though its numbers are of the last run.
    expect(await usesNow()).toEqual({ mine: 2, others: 2 });
    const page = await pageOf();
    expect(page.updating).toBeUndefined();
    expect(page.old).toBeUndefined();
    expect(page.version?.n).toBe(2);
    expect((await cardFor())?.old).toBeUndefined();
    expect(
      (await borrow(judge.id, await sender(), 2)).config.judge,
    ).toMatchObject({ version: 2 });
  });

  it("gives its author the version they may open a 红包 with, one before a newer 旧判定器 too (§17.3)", async () => {
    const judge = await shared();
    const second = unique();
    await check(author, second, TESTS, { id: judge.id });
    await opened({ id: judge.id, code: second });
    await refreshJudgeStats(bindings);
    // Both of the old rules, then 第 1 版 run again on the new ones.
    await ranOnOldRules(judge.id, 2);
    const mine = async () =>
      (await listMyJudges(bindings, author.id)).find(
        (item) => item.id === judge.id,
      );
    expect(await mine()).toMatchObject({
      latest: { n: 2, passed: true, old: true },
      usable: { n: 1 },
      uses: { mine: 1, others: 1 },
    });
    expect((await mine())?.usable?.old).toBeUndefined();
    await ranOnOldRules(judge.id);
    expect(await mine()).toMatchObject({ usable: { n: 2, old: true } });
    expect((await mine())?.uses).toEqual({
      mine: null,
      others: null,
      old: true,
    });
  });

  it("says others wait where 站长精选 follows a 旧判定器, or has a version whose tests run again failed (§17, §23)", async () => {
    const judge = await shared();
    await env.DB.prepare(
      "INSERT INTO judge_features (judge_id, n, position, created_by, created_at, updated_at) VALUES (?, 1, 0, ?, ?, ?)",
    )
      .bind(judge.id, admin.id, Date.now(), Date.now())
      .run();
    await ranOnOldRules(judge.id);
    const second = unique();
    await check(author, second, TESTS, { id: judge.id });
    const card = async () =>
      (await get<SquareJudgeList>("/judges")).body.items.find(
        (item) => item.id === judge.id,
      );
    expect(await card()).toMatchObject({ old: true, updating: 2 });
    await expect(borrow(judge.id, await sender())).rejects.toMatchObject({
      code: "JUDGE_UPDATING",
    });
    const pin = (n: number, pinned: number) =>
      env.DB.prepare(
        "UPDATE judge_features SET n = ?, pinned = ? WHERE judge_id = ?",
      )
        .bind(n, pinned, judge.id)
        .run();
    // Pinned, no new version moves it.
    await pin(1, 1);
    expect(await card()).toMatchObject({ old: true });
    expect((await card())?.updating).toBeUndefined();
    await pin(1, 0);
    await opened({ id: judge.id, code: second });
    expect((await card())?.old).toBeUndefined();
    expect((await card())?.updating).toBeUndefined();
    // The one it has fails its tests run again: 我的 says so as the 广场 does.
    const third = unique();
    await check(author, third, TESTS, { id: judge.id });
    await pin(3, 1);
    const again = await check(author, third, FAILING, { id: judge.id });
    expect(again.body.check.passed).toBe(false);
    await refreshJudgeStats(bindings);
    const uses = { mine: 2, others: null, pinned: true };
    const mine = (await listMyJudges(bindings, author.id)).find(
      (item) => item.id === judge.id,
    );
    expect(mine).toMatchObject({ featured: 3, usable: { n: 2 } });
    expect(mine?.uses).toEqual(uses);
    const own = (await get<SquareJudgeList>("/judges", author)).body.items;
    expect(own.find((item) => item.id === judge.id)?.uses).toEqual(uses);
  });

  it("keeps others on the version before one written with 事件处理函数 until the 站长 lets them open those (judge-hooks §9)", async () => {
    const judge = await shared();
    await judgeSettings({ hooks_level: 3 });
    const second = `export function onUserSubmit({ player }) { return { players: [{ id: player.id, message: "收到" }] }; } // ${crypto.randomUUID()}`;
    const tests = JSON.stringify({
      tests: [
        {
          name: "提交",
          hook: "onUserSubmit",
          who: "小明",
          input: "你好",
          expect: { player: { message: "收到" } },
        },
      ],
    });
    const deployed = await check(author, second, tests, { id: judge.id });
    expect(deployed.body.check).toMatchObject({ passed: true });
    const mine = async () =>
      (await listMyJudges(bindings, author.id)).find(
        (item) => item.id === judge.id,
      );
    const of = async () => {
      const { publicN, usable, uses } = await getMyJudge(
        bindings,
        author.id,
        judge.id,
      );
      // Its author's page shows the one they open with, others' theirs.
      const pageOf = (id: string) =>
        judgePage(bindings, judge.id, { id, isAdmin: false });
      expect((await pageOf(author.id)).version?.n).toBe(usable?.n);
      expect((await pageOf(admin.id)).version?.n).toBe(publicN);
      return { publicN, usable: usable?.n, uses };
    };
    const waiting = { publicN: 1, usable: 2, uses: { mine: 2, others: 1 } };
    expect(await of()).toEqual(waiting);
    // Its author may not open it either then: theirs is the one before too.
    const closed = { publicN: 1, usable: 1, uses: { mine: 1, others: 1 } };
    for (const level of [0, 1]) {
      await judgeSettings({ hooks_level: level });
      expect(await of()).toEqual(closed);
      expect((await mine())?.latest).toMatchObject({ n: 2, held: true });
    }
    // The 站长 may from level 1, and is told why others stay.
    const owner = async (usage: "current" | "legacy") =>
      env.DB.prepare(
        "UPDATE merchants SET usage_status = ? WHERE author_id = ? AND kind = 'platform'",
      )
        .bind(usage, author.id)
        .run();
    await env.DB.prepare(`INSERT INTO merchants (id, author_id, request_id, request_digest, client_id, label, mode, kind, created_at, updated_at)
      VALUES (?, ?, ?, 'digest', '1', '平台应用', 'real', 'platform', ?, ?)`)
      .bind(
        crypto.randomUUID(),
        author.id,
        crypto.randomUUID(),
        Date.now(),
        Date.now(),
      )
      .run();
    await owner("current");
    expect(await of()).toEqual({
      ...waiting,
      uses: { ...waiting.uses, held: true },
    });
    expect((await mine())?.latest?.held).toBeUndefined();
    await judgeSettings({ hooks_level: 0 });
    expect(await of()).toEqual(closed);
    await judgeSettings({ hooks_level: 1 });
    await owner("legacy");
    await judgeSettings({ hooks_level: 3 });
    const draft = await createActivity(bindings, author.id, {
      requestId: crypto.randomUUID(),
      activity: coded(
        {},
        { code: second, tests, judgeId: judge.id, version: 2 },
      ),
    });
    await openActivity(bindings, draft.id, author.id, draft.version);
    await judgeSettings({ hooks_level: 1 });
    expect(await of()).toEqual(closed);
    await expect(borrow(judge.id, await sender(), 2)).rejects.toMatchObject({
      code: "JUDGE_NOT_FOUND",
    });
    expect((await borrow(judge.id, await sender())).config.judge).toMatchObject(
      { version: 1 },
    );
    // 精选 goes the same way, and back.
    await env.DB.prepare(
      "INSERT INTO judge_features (judge_id, n, position, created_by, created_at, updated_at) VALUES (?, 1, 0, ?, ?, ?)",
    )
      .bind(judge.id, admin.id, Date.now(), Date.now())
      .run();
    expect(await of()).toEqual(closed);
    await judgeSettings({ hooks_level: 2 });
    expect(await of()).toEqual({
      publicN: 2,
      usable: 2,
      uses: { mine: 2, others: 2 },
    });
    expect(
      (await borrow(judge.id, await sender(), 2)).config.judge,
    ).toMatchObject({ version: 2 });
  });

  it("leaves 站长精选 on the version before while its author updates, and moves it on once the newest opened a 红包 (§23)", async () => {
    const judge = await shared();
    await env.DB.prepare(
      "INSERT INTO judge_features (judge_id, n, position, created_by, created_at, updated_at) VALUES (?, 1, 0, ?, ?, ?)",
    )
      .bind(judge.id, admin.id, Date.now(), Date.now())
      .run();
    const second = unique();
    await check(author, second, TESTS, { id: judge.id });
    const featured = await get<SquareJudgeList>("/judges");
    const card = featured.body.items.find((item) => item.id === judge.id);
    expect(card?.featured).toBe(true);
    expect(card?.updating).toBeUndefined();
    expect((await getMyJudge(bindings, author.id, judge.id)).updating).toBe(
      null,
    );
    const keeper = await sender();
    const kept = await borrow(judge.id, keeper);
    expect(kept.config.judge).toMatchObject({ version: 1 });
    // Its author's own page shows the one that waits, and names others'.
    const ownPage = async () =>
      (await get<{ judge: JudgePage }>(`/judges/${judge.id}`, author)).body
        .judge;
    expect(await ownPage()).toMatchObject({ version: { n: 2, code: second } });
    expect((await ownPage()).uses).toEqual({ mine: 2, others: 1 });
    const pin = (pinned: number) =>
      env.DB.prepare("UPDATE judge_features SET pinned = ? WHERE judge_id = ?")
        .bind(pinned, judge.id)
        .run();
    await pin(1);
    const pinned = { mine: 2, others: 1, pinned: true };
    expect(await ownPage()).toMatchObject({ version: { n: 2 }, uses: pinned });
    const mine = await listMyJudges(bindings, author.id);
    expect(mine.find((item) => item.id === judge.id)?.uses).toEqual(pinned);
    const own = await get<SquareJudgeList>("/judges", author);
    expect(own.body.items.find((item) => item.id === judge.id)?.uses).toEqual(
      pinned,
    );
    await pin(0);
    // 第 2 版 is not others' yet, asked for by hand either.
    await expect(borrow(judge.id, await sender(), 2)).rejects.toMatchObject({
      code: "JUDGE_NOT_FOUND",
    });
    await opened({ id: judge.id, code: second });
    expect(
      (await borrow(judge.id, await sender(), 2)).config.judge,
    ).toMatchObject({ version: 2 });
    // Picked before: kept on 第 1 版, told of 第 2 版, and it opens.
    expect(
      (await getManagedActivity(bindings, kept.id, keeper.id)).judgeSource,
    ).toMatchObject({ featured: true, newer: 2 });
    await openActivity(bindings, kept.id, keeper.id, kept.version);
    // The 联网 switch goes by the version it has now.
    await env.DB.prepare(
      "UPDATE judge_versions SET network = ? WHERE judge_id = ? AND n = 2",
    )
      .bind(JSON.stringify(["https://example.com"]), judge.id)
      .run();
    expect(
      (await get<SquareJudgeList>("/judges")).body.items.map((item) => item.id),
    ).not.toContain(judge.id);
  });

  it("takes back only the newest that passed, one step at most; a withdrawn version opens nothing and is not deployed again", async () => {
    const judge = await shared();
    const second = unique();
    await check(author, second, TESTS, { id: judge.id });
    // A draft of the author's on 第 2 版, before it is withdrawn.
    const draft = await createActivity(bindings, author.id, {
      requestId: crypto.randomUUID(),
      activity: coded({}, { code: second, tests: TESTS, judgeId: judge.id }),
    });
    // 第 3 版 failed its tests: 第 2 版 is still the newest that passed.
    const failed = await check(author, unique(), FAILING, { id: judge.id });
    expect(failed.body.check.passed).toBe(false);
    expect((await getMyJudge(bindings, author.id, judge.id)).withdrawable).toBe(
      2,
    );
    const refused = await withdraw(judge.id, 3);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      error: {
        code: "JUDGE_VERSION_NOT_WITHDRAWABLE",
        message: "只能撤回最新的、还没开放过红包的那一版。",
      },
    });
    const done = await withdraw(judge.id, 2);
    expect(done.status).toBe(200);
    const { judge: after } = (await done.json()) as { judge: MyJudgeDetail };
    expect(after).toMatchObject({
      publicN: 1,
      updating: null,
      withdrawable: null,
      usable: { n: 1 },
    });
    expect(
      after.versions.find((version) => version.n === 2)?.withdrawnAt,
    ).toEqual(expect.any(String));
    // Others are on 第 1 版 as they were.
    expect((await borrow(judge.id, await sender())).config.judge).toMatchObject(
      { version: 1 },
    );
    // Not a second step back, and not by hand either.
    expect((await withdraw(judge.id, 1)).status).toBe(409);
    await expect(
      env.DB.prepare(
        "UPDATE judge_versions SET withdrawn_at = ? WHERE judge_id = ? AND n = 1",
      )
        .bind(Date.now(), judge.id)
        .run(),
    ).rejects.toThrow(/immutable_judge_version/);
    // The draft on it does not open.
    const blocked = await getManagedActivity(bindings, draft.id, author.id);
    expect(blocked.openingBlockedReason).toBe("JUDGE_VERSION_WITHDRAWN");
    expect(
      blocked.config.judge?.versions?.versions.find(
        (version) => version.n === 2,
      ),
    ).toMatchObject({ withdrawn: true });
    await expect(
      openActivity(bindings, draft.id, author.id, blocked.version),
    ).rejects.toMatchObject({
      message: "这一版判定器已经撤回了，换一个版本才能开放，草稿已保存。",
    });
    // Its code again is the withdrawn version: not deployed.
    const again = await check(author, second, TESTS, { id: judge.id });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({
      code: "JUDGE_VERSION_WITHDRAWN",
      message:
        "这份代码和撤回的第 2 版一样，撤回的版本不能再部署。改了代码再部署。",
    });
    // A new one can be taken back again.
    await check(author, unique(), TESTS, { id: judge.id });
    expect((await getMyJudge(bindings, author.id, judge.id)).withdrawable).toBe(
      4,
    );
    expect((await withdraw(judge.id, 4)).status).toBe(200);
    expect((await getMyJudge(bindings, author.id, judge.id)).updating).toBe(
      null,
    );
  });
});

describe("过时 and 公告 (§20)", () => {
  async function setNotice(
    user: Actor,
    id: string,
    body: { notice: string; outdated: boolean },
  ) {
    const response = await app.request(
      `${origin}/api/me/judges/${id}/notice`,
      {
        method: "PUT",
        headers: {
          Cookie: user.cookie,
          Origin: origin,
          "Content-Type": "application/json",
          "X-CSRF-Token": user.csrf,
        },
        body: JSON.stringify(body),
      },
      bindings,
    );
    return {
      status: response.status,
      body: (await response.json()) as {
        judge?: MyJudgeDetail;
        error?: { code: string };
      },
    };
  }

  it("is set by its author at once, no deploy; the 广场, its page and the 红包 opened with it carry them", async () => {
    const judge = await made();
    await listed(judge.id);
    const hongbao = await opened(judge);
    await refreshJudgeStats(bindings);
    let mine = await getMyJudge(bindings, author.id, judge.id);
    expect(mine).toMatchObject({ outdated: false, notice: null });

    const set = await setNotice(author, judge.id, {
      notice: "  服务器周六晚上维护一小时。  ",
      outdated: true,
    });
    expect(set.status).toBe(200);
    expect(set.body.judge).toMatchObject({
      outdated: true,
      notice: { text: "服务器周六晚上维护一小时。" },
      latest: { n: 1 },
    });
    const at = set.body.judge?.notice?.at;

    const card = (
      await get<SquareJudgeList>("/judges?tab=all")
    ).body.items.find((item) => item.id === judge.id);
    expect(card).toMatchObject({
      outdated: true,
      notice: { text: "服务器周六晚上维护一小时。", at },
    });
    expect(
      (await get<{ judge: JudgePage }>(`/judges/${judge.id}`)).body.judge,
    ).toMatchObject({
      outdated: true,
      notice: { text: "服务器周六晚上维护一小时。" },
    });
    const shown = await getPublicActivity(bindings, hongbao.id);
    expect(shown.judge?.judge).toMatchObject({
      outdated: true,
      notice: { text: "服务器周六晚上维护一小时。", at },
    });

    // The same words keep their time; 过时 off; an empty one is none.
    mine = (
      await setNotice(author, judge.id, {
        notice: "服务器周六晚上维护一小时。",
        outdated: false,
      })
    ).body.judge as MyJudgeDetail;
    expect(mine).toMatchObject({ outdated: false, notice: { at } });
    mine = (await setNotice(author, judge.id, { notice: "", outdated: false }))
      .body.judge as MyJudgeDetail;
    expect(mine).toMatchObject({ outdated: false, notice: null });
    const plain = (await get<{ judge: JudgePage }>(`/judges/${judge.id}`)).body
      .judge;
    expect(plain).not.toHaveProperty("outdated");
    expect(plain).not.toHaveProperty("notice");
  });

  it("is its author's alone, and up to 200 characters", async () => {
    const judge = await made();
    const other = await actor();
    expect(
      (await setNotice(other, judge.id, { notice: "x", outdated: true }))
        .status,
    ).toBe(404);
    const long = await setNotice(author, judge.id, {
      notice: "长".repeat(201),
      outdated: false,
    });
    expect(long.status).toBe(400);
    expect(
      (
        await setNotice(author, judge.id, {
          notice: "长".repeat(200),
          outdated: false,
        })
      ).status,
    ).toBe(200);
  });
});
