import { env } from "cloudflare:test";
import { type ActivityInput, claimActivitySchema } from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { submissionsOf } from "../../../kit/runtime/index.mjs";
import { claimActivity } from "../src/activities/claim-service";
import { createActivity, openActivity } from "../src/activities/service";
import { ownStanding } from "../src/judge/ledger";
import { judgeRecords } from "../src/judge/records";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import {
  type Actor,
  actor,
  bindings,
  check,
  coded,
  give,
  judgeSettings,
  plus,
  rejects,
  settings,
} from "./code-fixtures";

// 链接参数 (docs/liebian-design.md §1): the ?p= a claim was sent from goes
// to the code as submission.param; the code writes each person's
// player.param (or others[].param), which their 分享 carries. The columns,
// the claim and the standing call it link, as does code written before
// 2026-12-22 (docs/judge-protocol-additions.md §10).

/** The game and its test, the 链接参数 written as `name`. */
const game = (name: "param" | "link") => `export function judge(s) {
  const said = "from:" + (s.${name} ?? "none");
  if (s.input === "open") return { player: { ${name}: "u" + s.user.id }, message: said };
  if (s.input === "cut")
    return { message: said, others: [{ id: Number(s.${name}.slice(1)), add: 5, ${name}: "cut" }] };
  if (s.input === "clear") return { player: { ${name}: null } };
  if (s.input === "bad") return { player: { ${name}: "不 行" } };
  if (s.input === "both") return { player: { param: "a", link: "b" } };
  return { message: said };
}`;
const testsOf = (name: "param" | "link") =>
  JSON.stringify({
    tests: [
      {
        name: "开",
        input: "open",
        [name]: "from-a",
        expect: { player: { [name]: "u10000" }, message: "from:from-a" },
      },
    ],
  });

let author: Actor;

beforeEach(async () => {
  const admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({ enabled: 1 });
  await plus(author);
  await give(admin, author, "5.00");
});

async function open(name: "param" | "link" = "param") {
  const input: ActivityInput = coded(
    {},
    { code: game(name), tests: testsOf(name) },
  );
  expect(
    (await check(author, input.judge?.code, input.judge?.tests)).body.check,
  ).toMatchObject({ passed: true, protocol: 5 });
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: input,
  });
  return openActivity(bindings, saved.id, author.id, saved.version);
}

async function submit(
  activityId: string,
  user: Actor,
  input: string,
  link?: string,
) {
  const result = await claimActivity(bindings, activityId, user.id, {
    submissionId: crypto.randomUUID(),
    participationMode: "code",
    input,
    ...(link ? { link } : {}),
  });
  await advanceAttemptCooldown(env.DB, user.id);
  return result;
}

const linkOf = (activityId: string, user: Actor) =>
  env.DB.prepare(
    "SELECT link FROM code_judge_people WHERE activity_id = ? AND user_id = ?",
  )
    .bind(activityId, user.id)
    .first<string | null>("link");

describe("链接参数 (docs/liebian-design.md §1)", () => {
  const playedThrough = async (name: "param" | "link") => {
    const opened = await open(name);
    const sharer = await actor();
    const helper = await actor();
    const opener = await submit(opened.id, sharer, "open", "from-a");
    expect(opener).toMatchObject({
      result: "judged",
      message: "from:from-a",
      link: `u${sharer.externalId}`,
    });
    expect(await linkOf(opened.id, sharer)).toBe(`u${sharer.externalId}`);
    expect(
      await env.DB.prepare(
        "SELECT link FROM code_judgments WHERE activity_id = ? ORDER BY sequence",
      )
        .bind(opened.id)
        .first<string | null>("link"),
    ).toBe("from-a");

    // Someone from the sharer's link: the code moves the sharer.
    const cut = await submit(opened.id, helper, "cut", `u${sharer.externalId}`);
    expect(cut).toMatchObject({
      result: "judged",
      message: `from:u${sharer.externalId}`,
      // They had none, and it wrote none for them.
      link: null,
    });
    expect(await linkOf(opened.id, sharer)).toBe("cut");
    expect(await ownStanding(bindings, opened.id, sharer.id)).toMatchObject({
      pending: "0.05",
      link: "cut",
    });

    // Kept when not written, cleared by null; none when sent with none.
    expect(await submit(opened.id, sharer, "again")).toMatchObject({
      message: "from:none",
      link: "cut",
    });
    await submit(opened.id, sharer, "clear");
    expect(await linkOf(opened.id, sharer)).toBeNull();
    expect(
      (await ownStanding(bindings, opened.id, sharer.id))?.link,
    ).toBeNull();

    // One outside the rule is the code's error, as two names that differ
    // are: nothing written.
    await rejects(submit(opened.id, helper, "bad"), "JUDGE_FAILED");
    await rejects(submit(opened.id, helper, "both"), "JUDGE_FAILED");
    expect(
      (
        await env.DB.prepare(
          "SELECT detail FROM code_failures WHERE activity_id = ? ORDER BY detail",
        )
          .bind(opened.id)
          .all<{ detail: string }>()
      ).results.map(({ detail }) => detail),
    ).toEqual([
      "player.param 和 link 写的不一样：link 是 param 的旧名字，只写 param",
      "player.param 要是 1–64 个字母、数字、- 或 _，清掉写 null",
    ]);

    // The records give it back as link, by whichever name the code wrote
    // it, and a replay passes it on as param.
    const records = await judgeRecords(bindings, opened.id, author.id);
    expect(records.judgments.map((judgment) => judgment.link)).toEqual([
      "from-a",
      `u${sharer.externalId}`,
      undefined,
      undefined,
    ]);
    expect(records.judgments.map(({ verdict }) => verdict)).toMatchObject([
      { player: { link: `u${sharer.externalId}` } },
      { others: [{ link: "cut" }] },
      {},
      { player: { link: null } },
    ]);
    const replayed = submissionsOf(records);
    expect(replayed.map((submission) => submission.param)).toEqual([
      "from-a",
      `u${sharer.externalId}`,
      null,
      null,
    ]);
    expect(replayed.map((submission) => submission.link)).toEqual(
      replayed.map((submission) => submission.param),
    );
  };

  it("gives the code the ?p= it came from, keeps what it writes, and shares it", () =>
    playedThrough("param"));

  it("does the same for code and tests that say link, its old name", () =>
    playedThrough("link"));

  it("takes only 1–64 letters, digits, - or _ on a claim", () => {
    const claim = {
      submissionId: crypto.randomUUID(),
      participationMode: "code",
      input: "x",
    };
    for (const link of ["a", "A-b_9", "x".repeat(64)])
      expect(claimActivitySchema.safeParse({ ...claim, link }).success).toBe(
        true,
      );
    for (const link of ["", "x".repeat(65), "不行", "a b", "a?p=b", 7])
      expect(claimActivitySchema.safeParse({ ...claim, link }).success).toBe(
        false,
      );
  });

  it("refuses a link outside the rule in the database too", async () => {
    const opened = await open();
    const player = await actor();
    await submit(opened.id, player, "again");
    await expect(
      env.DB.prepare(
        "UPDATE code_judge_people SET link = ? WHERE activity_id = ? AND user_id = ?",
      )
        .bind("不 行", opened.id, player.id)
        .run(),
    ).rejects.toThrow(/CHECK/);
  });
});
