import { env } from "cloudflare:test";
import {
  type ActivityInput,
  emptyActivityInput,
  encodeActivityEmoji,
  FORUM_EMOJI,
} from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import {
  RECORD_SEARCH_MAX,
  recordSearch,
} from "../src/activities/record-search";
import { listParticipations } from "../src/activities/registration-queries";
import {
  createActivity,
  listActivities,
  openActivity,
} from "../src/activities/service";
import { createMerchant } from "../src/payments/merchants";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import { type Actor, actor, bindings } from "./code-fixtures";

// 红包记录's search (redesign 07 §3), over 我发的 and 我参与的.

/** As a forum post has it, each emoji a :name:. */
const names = new Map([...FORUM_EMOJI].map(([name, emoji]) => [emoji, name]));
const toForumEmoji = (text: string) =>
  [...text]
    .map((symbol) => (names.has(symbol) ? `:${names.get(symbol)}:` : symbol))
    .join("");

let author: Actor;
let taker: Actor;
let merchantId: string;
const site = { ...bindings, APP_ORIGIN: "https://hb.test" };

beforeEach(async () => {
  author = await actor();
  taker = await actor();
  merchantId = (
    await createMerchant(bindings, author.id, {
      requestId: crypto.randomUUID(),
      clientId: `search_${crypto.randomUUID().replaceAll("-", "")}`,
      label: "本地模拟",
      secret: "virtual-only-secret",
    })
  ).id;
});

async function opened(title: string, topicUrl = "") {
  const { rewardType: _t, ...base } = emptyActivityInput();
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: {
      ...base,
      title,
      rewardType: "ldc",
      merchantId,
      ...(topicUrl ? { topicUrl } : {}),
      passwords: ["FirstPassword"],
      money: { mode: "fixed", totalAmount: "2.00", count: 2 },
    } as ActivityInput,
  });
  await openActivity(bindings, saved.id, author.id, saved.version);
  return saved.id;
}
async function take(id: string) {
  await claimActivity(bindings, id, taker.id, {
    submissionId: crypto.randomUUID(),
    password: "FirstPassword",
  });
  await advanceAttemptCooldown(env.DB, taker.id);
}
const sent = async (q: string, more = {}) => {
  const page = await listActivities(site, author.id, undefined, { q, ...more });
  return page.items.map((item) => item.title).sort();
};
const joined = async (q: string, more = {}) => {
  const page = await listParticipations(site, taker.id, undefined, {
    q,
    ...more,
  });
  return page.items
    .map(
      (item) =>
        (item.kind === "claim"
          ? item.claim
          : item.kind === "played"
            ? item.played
            : item.registration
        ).activity.title,
    )
    .sort();
};

describe("红包记录's search", () => {
  it("finds part of a name in either list, however long, letters of any case and no wildcard", async () => {
    const long =
      "这个红包的标题特别特别长一直写到四十个汉字才停下来所以搜索的时候也要能用整个标题找到它";
    for (const title of [long, "Weekend 100% 红包", "周末_聚会", "周末聚会"])
      await take(await opened(title));
    // The 红包作者's name is searched too: one with none of these in it.
    await env.DB.prepare(
      "UPDATE users SET display_name='小满', username='xiaoman' WHERE id=?",
    )
      .bind(author.id)
      .run();
    for (const find of [sent, joined]) {
      // 20 and 40 汉字 are 60 and 120 bytes: past what LIKE takes in D1.
      expect(await find(long.slice(0, 20))).toEqual([long]);
      expect(await find(long.slice(0, 40))).toEqual([long]);
      expect(await find("  weekend ")).toEqual(["Weekend 100% 红包"]);
      expect(await find("100%")).toEqual(["Weekend 100% 红包"]);
      expect(await find("%")).toEqual(["Weekend 100% 红包"]);
      expect(await find("_")).toEqual(["周末_聚会"]);
      expect(await find("周末")).toEqual(["周末_聚会", "周末聚会"]);
      expect(await find("没有这个")).toEqual([]);
      expect(await find("   ")).toHaveLength(4);
    }
  });

  it("finds one by its link, in each form it is copied in, and a post's by the post's", async () => {
    const id = await opened("帖子里的", "https://linux.do/t/topic/42/7");
    await opened("别的");
    await take(id);
    const code = encodeActivityEmoji(id);
    for (const link of [
      `https://hb.test/🧧/${code}`,
      `https://hb.test/${encodeURIComponent("🧧")}/${encodeURIComponent(code)}`,
      `https://hb.test/🧧/${code}/🧾`,
      `https://hb.test/${toForumEmoji(`🧧/${code}`)}`,
      `https://hb.test/activities/${id}`,
      code,
      id,
      // Whichever post of the topic was in view.
      "https://linux.do/t/topic/42/7",
      "https://linux.do/t/topic/42",
      "https://linux.do/t/42/19",
    ]) {
      expect(await sent(link), link).toEqual(["帖子里的"]);
      expect(await joined(link), link).toEqual(["帖子里的"]);
    }
    for (const link of [
      `https://elsewhere.test/🧧/${code}`,
      "https://linux.do/t/topic/43",
    ])
      expect(await sent(link), link).toEqual([]);
  });

  it("finds what one took part in by whose 红包 it is", async () => {
    await env.DB.prepare(
      "UPDATE users SET display_name='小满同学', username='XiaoMan' WHERE id=?",
    )
      .bind(author.id)
      .run();
    await take(await opened("周末"));
    for (const name of ["小满", "xiaoman", "@XiaoMan"])
      expect(await joined(name), name).toEqual(["周末"]);
    // 我发的 are all one's own: its name finds none of them.
    expect(await sent("小满")).toEqual([]);
  });

  it("counts, filters and pages within what it found", async () => {
    const first = await opened("找这个 0");
    await env.DB.batch(
      Array.from({ length: 21 }, (_, index) =>
        env.DB.prepare(
          `INSERT INTO activities (id, author_id, creation_request_id, creation_digest, title, reward_type, force_dedicated, allocation, config, total_count, merchant_id, payment_mode, created_at, updated_at, opened_at, deadline)
          SELECT ?, author_id, ?, creation_digest, ?, reward_type, force_dedicated, allocation, config, total_count, merchant_id, payment_mode, created_at, updated_at, opened_at, deadline FROM activities WHERE id=?`,
        ).bind(
          crypto.randomUUID(),
          crypto.randomUUID(),
          `找这个 ${index + 1}`,
          first,
        ),
      ),
    );
    await opened("不是它");
    const search = { q: "找这个" };
    const page = await listActivities(site, author.id, undefined, search);
    expect(page).toMatchObject({
      total: 22,
      statusCounts: { all: 22, active: 22, draft: 0 },
    });
    expect(page.items).toHaveLength(20);
    const rest = await listActivities(
      site,
      author.id,
      page.nextCursor ?? "",
      search,
    );
    expect(rest.items).toHaveLength(2);
    expect(rest.nextCursor).toBeNull();
    expect(await sent("找这个", { status: "finished" })).toEqual([]);
    // Another search's page is no page of this one.
    await expect(
      listActivities(site, author.id, page.nextCursor ?? "", { q: "找" }),
    ).rejects.toMatchObject({ message: "分页标识无效" });
  });

  it("refuses words longer than any link", () => {
    expect(recordSearch("字".repeat(RECORD_SEARCH_MAX))).toMatchObject({
      kind: "text",
    });
    expect(() => recordSearch("字".repeat(RECORD_SEARCH_MAX + 1))).toThrow(
      `搜索内容最多 ${RECORD_SEARCH_MAX} 个字`,
    );
  });
});
