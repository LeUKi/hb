import { describe, expect, it } from "vitest";
import {
  activityPath,
  createActivityImageEmbed,
  encodeActivityEmoji,
  FORUM_EMOJI,
  FORUM_POST_URL,
  forumHref,
  forumShareLink,
  forumShareWithPassword,
  plainShareWithPassword,
  readShareText,
  type ShareActivity,
  withLinkParam,
} from "../src";

const id = "550e8400-e29b-41d4-a716-446655440000";
const code = encodeActivityEmoji(id);
const origin = "https://hb.example.com";
const url = `${origin}/🧧/${code}`;
/** The same address as a post's link carries it: no emoji (05 §5). */
const href = `${origin}/%F0%9F%A7%A7/${encodeURIComponent(code)}`;
const activity: ShareActivity = {
  id,
  title: "周末红包",
  draw: false,
  pageOnly: false,
};
const password = "周末口令2026";
/** The line links to this 红包's page by default, or to the site's post (05 §5). */
const page = { page: url };
const post = { post: FORUM_POST_URL };
/** 链接参数 (liebian-design §1), at its longest. */
const param = `kT9x-${"a_".repeat(27)}l7Aq0`;

const nameOf = new Map([...FORUM_EMOJI].map(([name, emoji]) => [emoji, name]));
/** As the forum hands copied text back: its emoji as :name:. */
const asCopiedFromForum = (text: string) =>
  text.replace(/🧧\/[^\s]+/gu, (path) =>
    [...path].map((c) => (nameOf.has(c) ? `:${nameOf.get(c)}:` : c)).join(""),
  );

describe("share text (05 §5), written to one rule", () => {
  const how = (result: string) =>
    `复制上面这段，粘贴到[红包页](${href})的输入框即可${result}。`;

  it("puts the link in a code block under the title, 红包页 linking to this 红包 (or 红包站 to the site's post)", () => {
    expect(forumShareLink(activity, page)).toBe(
      ["【周末红包】", "```", `/🧧/${code}`, "```", how("打开红包")].join("\n"),
    );
    expect(forumShareLink(activity, post).split("\n").at(-1)).toBe(
      "复制上面这段，粘贴到[红包站](https://linux.do/t/3033290)的输入框即可打开红包。",
    );
  });

  it.each([
    ["type", "猜一个整数", "打开后在红包页输入。提示：猜一个整数"],
    ["type", "", "打开后在红包页输入。"],
    ["joinThenType", "报数", "打开后先参加，再在红包页输入。提示：报数"],
    // Nothing is typed there: a 提示 left from before says nothing.
    ["join", "报数", "打开后点一下就能参加。"],
    ["page", "报数", "打开后在附带网页里玩。"],
  ] as const)(
    "says how one goes on with a 代码判定红包 (%s, %s)",
    (goesOn, prompt, line) => {
      const text = forumShareLink(
        { ...activity, code: { goesOn, prompt } },
        page,
      );
      expect(text.split("\n").at(-1)).toBe(`本红包由代码判定，${line}`);
    },
  );

  it("writes no emoji into a link's address, the path in the code block as it is", () => {
    // A community iOS client was reported to crash on a link with emoji
    // in it (2026-10-25); the site reads either form.
    expect(forumHref(url)).toBe(href);
    expect(forumHref(href)).toBe(href);
    expect(forumHref(FORUM_POST_URL)).toBe(FORUM_POST_URL);
    const addresses = [
      forumShareLink(activity, page),
      forumShareWithPassword(activity, password, page),
      createActivityImageEmbed({
        activityId: id,
        origin,
        sender: "小满",
        link: url,
      }),
    ].flatMap((text) =>
      [...text.matchAll(/(?:\]\(|href="|srcset=")([^)"\s]+)/g)].map(
        ([, address]) => address,
      ),
    );
    // Two lines' links, and the image's link and picture.
    expect(addresses).toHaveLength(4);
    for (const address of addresses) expect(address).toMatch(/^[\x21-\x7e]+$/);
  });

  it("puts the 链接参数 after the path in the code block, also when the line links to the site's post", () => {
    expect(param).toHaveLength(64);
    expect(
      forumShareLink({ ...activity, param }, { page: `${url}?p=${param}` }),
    ).toBe(
      [
        "【周末红包】",
        "```",
        `/🧧/${code}?p=${param}`,
        "```",
        `复制上面这段，粘贴到[红包页](${href}?p=${param})的输入框即可打开红包。`,
      ].join("\n"),
    );
    expect(forumShareLink({ ...activity, param }, post).split("\n")[2]).toBe(
      `/🧧/${code}?p=${param}`,
    );
    expect(forumShareLink({ ...activity, param: null }, page)).toBe(
      forumShareLink(activity, page),
    );
  });

  it("puts the path and its 口令 in one code block under the title", () => {
    expect(forumShareWithPassword(activity, password, page)).toBe(
      [
        "【周末红包】",
        "```",
        `/🧧/${code}`,
        "口令：周末口令2026",
        "```",
        how("领取"),
      ].join("\n"),
    );
  });

  it("adds one line of its own when 首页领取 is off, the rest as it is", () => {
    expect(
      forumShareWithPassword({ ...activity, pageOnly: true }, password, page),
    ).toBe(
      `${forumShareWithPassword(activity, password, page)}\n本红包已关闭首页领取，只输入口令无法领取。`,
    );
    // A 限时开奖 signs up.
    expect(
      forumShareWithPassword(
        { ...activity, draw: true, pageOnly: true },
        password,
        page,
      )
        .split("\n")
        .slice(-2),
    ).toEqual([how("报名"), "本红包已关闭首页领取，只输入口令无法报名。"]);
  });

  it("keeps the plain one plain, with the same extra line when 首页领取 is off", () => {
    expect(plainShareWithPassword(activity, url, password)).toBe(
      `【周末红包】\n${url}\n口令：周末口令2026`,
    );
    expect(
      plainShareWithPassword({ ...activity, pageOnly: true }, url, password),
    ).toBe(
      `【周末红包】\n${url}\n口令：周末口令2026\n本红包已关闭首页领取，请先打开上面的链接再输入口令。`,
    );
  });
});

describe("share text, read back from a paste (02 §6)", () => {
  // Every form the menu gives out: what it names comes back.
  const forms: [string, string, string | null][] = [
    ["发到社区 · 链接", forumShareLink(activity, page), null],
    ["发到社区 · 链接（主贴）", forumShareLink(activity, post), null],
    [
      "专用链接与口令",
      forumShareWithPassword(activity, password, page),
      password,
    ],
    [
      "专用链接与口令（关闭首页领取、报名）",
      forumShareWithPassword(
        { ...activity, draw: true, pageOnly: true },
        password,
        post,
      ),
      password,
    ],
    [
      "社区内嵌代码",
      createActivityImageEmbed({
        activityId: id,
        origin,
        sender: "小满",
        link: url,
      }),
      null,
    ],
    ["原始链接", url, null],
    ["帖子里的一个链接（编码过）", `[红包页](${href})`, null],
    [
      "原始链接与口令",
      plainShareWithPassword(activity, url, password),
      password,
    ],
    [
      "原始链接与口令（关闭首页领取）",
      plainShareWithPassword({ ...activity, pageOnly: true }, url, password),
      password,
    ],
  ];

  for (const [name, text, expected] of forms)
    it(`reads ${name} back`, () => {
      expect(readShareText(text)).toEqual({
        activityId: id,
        param: null,
        password: expected,
      });
      // Copied out of the forum, its emoji come as :name:.
      expect(readShareText(asCopiedFromForum(text))).toEqual({
        activityId: id,
        param: null,
        password: expected,
      });
    });

  it("reads the code block's inside alone, and older copy", () => {
    expect(readShareText(`${activityPath(id)}\n口令：${password}`)).toEqual({
      activityId: id,
      param: null,
      password,
    });
    expect(
      readShareText(
        `【周末红包】\n[\`/🧧/${code}\`](https://linux.do/t/3033290)\n口令：\`${password}\``,
      ),
    ).toEqual({ activityId: id, param: null, password });
  });

  it("reads a 口令 line alone, and a link percent-encoded", () => {
    expect(readShareText("口令：`周末口令2026`")).toEqual({
      activityId: null,
      param: null,
      password,
    });
    expect(readShareText(encodeURI(url))).toEqual({
      activityId: id,
      param: null,
      password: null,
    });
  });

  it("leaves ordinary input alone, and a title that says 口令", () => {
    for (const text of ["周末口令2026", "/history", "口令：太短", "🧧"])
      expect(readShareText(text)).toBeNull();
    expect(readShareText(`【口令：猜猜看】\n/🧧/${code}`)).toEqual({
      activityId: id,
      param: null,
      password: null,
    });
  });

  // The same forms with a 链接参数, and what people write around a link.
  const withParam: [string, string][] = [
    ["发到社区 · 链接", forumShareLink({ ...activity, param }, page)],
    ["发到社区 · 链接（主贴）", forumShareLink({ ...activity, param }, post)],
    [
      "社区内嵌代码（图里也有）",
      createActivityImageEmbed({
        activityId: id,
        origin,
        sender: "小满",
        link: FORUM_POST_URL,
        param,
      }),
    ],
    ["原始链接", withLinkParam(url, param)],
    ["编码过的链接", `[红包页](${href}?p=${param})`],
    ["后面还有别的参数", `${url}?utm_source=x&p=${param}#top`],
    ["一句话里的链接", `快来，/🧧/${code}?p=${param}，就差你了`],
  ];
  for (const [name, text] of withParam)
    it(`reads the 链接参数 of ${name} back`, () => {
      const read = { activityId: id, param, password: null };
      expect(readShareText(text)).toEqual(read);
      expect(readShareText(asCopiedFromForum(text))).toEqual(read);
    });

  it("drops what follows a link in a sentence from its ?p=", () => {
    for (const after of [
      "！",
      "!",
      "？",
      "?",
      "、",
      "；",
      ";",
      "...",
      "……",
      "~",
      "）",
      "】",
      "」",
      "》",
      "”",
      "|",
      "**",
      "帮帮我",
      "。",
      ", ",
      "\n",
      "！还差3刀",
      "（LINUX DO）",
      "~来2个人",
      "、b",
      "!come",
      "@lafish",
      "👈3个人",
      "**abc**",
    ])
      for (const link of [`${url}?p=me-2`, `${href}?p=me-2`])
        expect(readShareText(`【${link}${after}`), after).toEqual({
          activityId: id,
          param: "me-2",
          password: null,
        });
  });

  it("reads ?p= behind other parameters, whole or not at all", () => {
    for (const [query, param] of [
      ["utm_source=微信&p=me-2", "me-2"],
      ["a=b~c&p=me-2", "me-2"],
      [`x=${"1".repeat(390)}&p=abcdefghijkl`, "abcdefghijkl"],
      ["p=me-2~2个人", "me-2"],
      ["p=a.b", null],
      ["p=a+b", null],
      ["p=a%20b", null],
      ["p=100%", null],
      [`p=${"x".repeat(65)}`, null],
      ["xp=me-2", null],
    ] as const)
      expect(readShareText(`${href}?${query}`), query).toEqual({
        activityId: id,
        param,
        password: null,
      });
  });

  it("reads a long paste fast, whatever is in it", () => {
    const from = performance.now();
    for (const long of [
      "🧧".repeat(20_000),
      "🧧抢红包啦！".repeat(4_000),
      "🧧a?".repeat(10_000),
      `${url}?p=me-2${"啊".repeat(50_000)}a`,
      `${url}?p=me-2${".".repeat(50_000)}a`,
    ])
      readShareText(long);
    expect(performance.now() - from).toBeLessThan(1_500);
  });

  it("finds a link behind a question mark, or another 🧧", () => {
    for (const [at, param] of [
      ["", null],
      ["?p=me-2", "me-2"],
    ] as const)
      for (const text of [
        `[来玩吗?](${href}${at})`,
        `来玩吗?${href}${at}`,
        `来玩吗?${url}${at}`,
        `抢🧧吗?/🧧/${code}${at}`,
        `🧧🧧🧧 ${href}${at}`,
        encodeURIComponent(`${url}${at}`),
      ])
        expect(readShareText(text), text).toEqual({
          activityId: id,
          param,
          password: null,
        });
  });

  it("reads the 红包 all the same when its ?p= breaks the rule", () => {
    for (const bad of ["", "不行", "a".repeat(65), "a%20b", "a.b", "100%"])
      expect(readShareText(`/🧧/${code}?p=${bad}`)).toEqual({
        activityId: id,
        param: null,
        password: null,
      });
  });
});
