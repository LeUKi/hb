import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { submissionsOf } from "../../../kit/runtime/index.mjs";
import { claimActivity } from "../src/activities/claim-service";
import { createActivity, openActivity } from "../src/activities/service";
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
  settings,
} from "./code-fixtures";

// 昵称和头像 (docs/judge-protocol-additions.md §1): submission.user.name and
// .avatar are as the 参与名单 shows them, and kept with the judgment, so a
// replay gives the code what it was given then.

const CODE = `export function judge({ user }) {
  return { message: user.name + "|" + user.avatar };
}`;
const TESTS = JSON.stringify({
  tests: [
    { name: "默认", input: "x", expect: { message: "tester|null" } },
    {
      name: "写了昵称和头像",
      input: "x",
      user: { name: "小明", avatar: "https://a.example/1.png" },
      expect: { message: "小明|https://a.example/1.png" },
    },
    {
      name: "多步按 who",
      steps: [{ who: "小红", input: "x", expect: { message: "小红|null" } }],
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

const rename = (user: Actor, name: string, avatar: string | null) =>
  env.DB.prepare(
    "UPDATE users SET display_name = ?, avatar_url = ? WHERE id = ?",
  )
    .bind(name, avatar, user.id)
    .run();

async function submit(activityId: string, user: Actor) {
  const result = await claimActivity(bindings, activityId, user.id, {
    submissionId: crypto.randomUUID(),
    participationMode: "code",
    input: "x",
  });
  await advanceAttemptCooldown(env.DB, user.id);
  return result;
}

describe("昵称和头像 (docs/judge-protocol-additions.md §1)", () => {
  it("gives the code who submits as the 参与名单 shows them, and a replay the same", async () => {
    const input = coded({}, { code: CODE, tests: TESTS });
    expect(
      (await check(author, input.judge?.code, input.judge?.tests)).body.check,
    ).toMatchObject({ passed: true, protocol: 5 });
    const saved = await createActivity(bindings, author.id, {
      requestId: crypto.randomUUID(),
      activity: input,
    });
    const opened = await openActivity(
      bindings,
      saved.id,
      author.id,
      saved.version,
    );
    const player = await actor();
    const username = await env.DB.prepare(
      "SELECT username FROM users WHERE id = ?",
    )
      .bind(player.id)
      .first<string>("username");

    await rename(player, "阿蛋", "https://cdn.example/a.png");
    expect(await submit(opened.id, player)).toMatchObject({
      message: "阿蛋|https://cdn.example/a.png",
    });
    // Without a 昵称 of their own, their username.
    await rename(player, "", null);
    expect(await submit(opened.id, player)).toMatchObject({
      message: `${username}|null`,
    });
    // A 昵称 of 200 would not fit a message: cut at 30.
    await rename(player, "长".repeat(200), null);
    expect(await submit(opened.id, player)).toMatchObject({
      message: `${"长".repeat(29)}…|null`,
    });
    await rename(player, "改了名", null);

    const records = await judgeRecords(bindings, opened.id, author.id);
    expect(submissionsOf(records).map(({ user }) => user)).toMatchObject([
      { username, name: "阿蛋", avatar: "https://cdn.example/a.png" },
      { username, name: username, avatar: null },
      { username, name: `${"长".repeat(29)}…`, avatar: null },
    ]);

    // Judged before it was kept (0085): their username, no picture.
    const [first] = records.judgments;
    if (!first) throw new Error("NO_RECORD");
    const { name: _name, avatar: _avatar, ...before } = first.user;
    expect(
      submissionsOf({
        ...records,
        judgments: [{ ...first, user: before }],
      }).map(({ user }) => user),
    ).toMatchObject([{ username, name: username, avatar: null }]);
  });
});
