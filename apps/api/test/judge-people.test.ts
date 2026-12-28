import { env } from "cloudflare:test";
import type { JudgePeoplePage } from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import { createActivity, openActivity } from "../src/activities/service";
import { app } from "../src/app";
import { judgedPeople } from "../src/judge/people";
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
  unique,
} from "./code-fixtures";

// 参与名单 for the 附带网页, hb.people() (docs/judge-wake-design.md §6).

let author: Actor;

beforeEach(async () => {
  const admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({ enabled: 1 });
  await plus(author);
  await give(admin, author, "5.00");
});

async function draft() {
  const code = unique();
  expect((await check(author, code)).body.check.passed).toBe(true);
  return createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: coded({}, { code }),
  });
}

async function submit(activityId: string, user: Actor) {
  await claimActivity(bindings, activityId, user.id, {
    submissionId: crypto.randomUUID(),
    participationMode: "code",
    input: "答案不告诉你",
  });
  await advanceAttemptCooldown(env.DB, user.id);
}

/** As the page asks: nobody signed in. */
async function people(activityId: string, after?: number | string) {
  const response = await app.request(
    `${origin}/api/activities/${activityId}/people${after === undefined ? "" : `?after=${after}`}`,
    {},
    bindings,
  );
  return {
    status: response.status,
    cache: response.headers.get("Cache-Control"),
    body: (await response.json()) as JudgePeoplePage,
  };
}

describe("参与名单 (hb.people)", () => {
  it("has everyone once, by when they were first judged, a page after another, and only newcomers after the last", async () => {
    const saved = await draft();
    const opened = await openActivity(
      bindings,
      saved.id,
      author.id,
      saved.version,
    );
    expect((await people(opened.id)).body).toEqual({
      items: [],
      cursor: -1,
      more: false,
    });
    const five = [];
    for (let index = 0; index < 5; index += 1) five.push(await actor());
    const [a, b, c, d, e] = five as [Actor, Actor, Actor, Actor, Actor];
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE users SET display_name = '', avatar_url = 'https://linux.do/a.png' WHERE id = ?",
      ).bind(b.id),
    ]);
    // Their second and third do not move them.
    for (const user of [b, a, b, c, a, d]) await submit(opened.id, user);
    const id = (user: Actor) => Number(user.externalId);
    // A page is 500 people: three here, to turn some.
    const page = (after: number) => judgedPeople(bindings, opened.id, after, 3);
    const first = await page(-1);
    expect(first).toEqual({
      items: [
        {
          id: id(b),
          name: `code_${b.id.slice(0, 8)}`,
          avatar: "https://linux.do/a.png",
        },
        { id: id(a), name: `Code ${a.id.slice(0, 4)}`, avatar: null },
        { id: id(c), name: `Code ${c.id.slice(0, 4)}`, avatar: null },
      ],
      cursor: 3,
      more: true,
    });
    expect(await page(first.cursor)).toMatchObject({
      items: [{ id: id(d) }],
      cursor: 5,
      more: false,
    });
    // Asked again with what it said: nothing twice, and the same place.
    expect((await people(opened.id, 5)).body).toEqual({
      items: [],
      cursor: 5,
      more: false,
    });
    for (const user of [d, e]) await submit(opened.id, user);
    expect((await people(opened.id, 5)).body).toMatchObject({
      items: [{ id: id(e) }],
      cursor: 7,
      more: false,
    });
    expect(await page(-1)).toEqual(first);
    const all = await people(opened.id, -1);
    expect(all.body.items.map((person) => person.id)).toEqual(
      [b, a, c, d, e].map(id),
    );
    expect(all.body).toMatchObject({ cursor: 7, more: false });
  });

  it("is public as 挑战 is: from opening on, of a 代码判定红包, and never says what was typed", async () => {
    const saved = await draft();
    expect((await people(saved.id)).status).toBe(404);
    expect((await people(crypto.randomUUID())).status).toBe(404);
    const opened = await openActivity(
      bindings,
      saved.id,
      author.id,
      saved.version,
    );
    await submit(opened.id, await actor());
    const read = await people(opened.id);
    expect(read).toMatchObject({ status: 200, cache: "no-store" });
    expect(Object.keys(read.body.items[0] ?? {}).sort()).toEqual([
      "avatar",
      "id",
      "name",
    ]);
    for (const after of ["-2", "1.5", "x", "", "1234567890"])
      expect((await people(opened.id, after)).status, after).toBe(400);
  });

  it("says which of them sent the 红包, once they take part", async () => {
    const saved = await draft();
    const opened = await openActivity(
      bindings,
      saved.id,
      author.id,
      saved.version,
    );
    const player = await actor();
    await submit(opened.id, player);
    expect((await people(opened.id)).body.items).toEqual([
      expect.not.objectContaining({ sender: expect.anything() }),
    ]);
    await submit(opened.id, author);
    expect((await people(opened.id)).body.items).toMatchObject([
      { id: Number(player.externalId) },
      { id: Number(author.externalId), sender: true },
    ]);
  });

  it("reads first judgments only, off their own index", async () => {
    const plan = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT j.sequence FROM code_judgments j INDEXED BY code_judgments_first_idx
        JOIN users u ON u.id = j.user_id
        WHERE j.activity_id = 'x' AND j.attempt = 0 AND j.sequence > 3 ORDER BY j.sequence LIMIT 501`,
    ).all<{ detail: string }>();
    const steps = plan.results.map((row) => row.detail).join(" | ");
    expect(steps).toMatch(
      /SEARCH j USING .*code_judgments_first_idx \(activity_id=\? AND sequence>\?\)/,
    );
    expect(steps).not.toMatch(/TEMP B-TREE|SCAN/);
  });
});
