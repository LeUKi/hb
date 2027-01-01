// What a 红包's 分享 menu hands out (docs/redesign/05-hongbao.md §5), and
// reading it back when someone pastes it whole into the omnibox (02 §6).
// Both live here so they cannot drift apart: every form below is read back
// in test/share-text.test.ts.
import { passwordSchema } from ".";
import { decodeActivityEmoji, encodeActivityEmoji } from "./ecoji-v2";
import { forumHref, fromForumEmoji } from "./forum-emoji";
import { pageLinkParamOf, withLinkParam } from "./page-url";

/** What the copy needs to know of a 红包. */
export type ShareActivity = {
  id: string;
  title: string;
  /** 限时开奖: one signs up (报名) rather than takes (领). */
  draw: boolean;
  /** 首页领取 off: the copy says so, and to paste it whole. */
  pageOnly: boolean;
};

const FENCE = "```";

/** A 红包's path as people paste it: /🧧/ and its 14 emoji. */
export function activityPath(activityId: string) {
  return `/🧧/${encodeActivityEmoji(activityId)}`;
}

// The templates' rules (05 §5): the title first (not on the plain link or
// the image); what to copy in a code block; one line on how to use it, the
// same everywhere; a special case adds a line of its own, “本红包…”.

/**
 * Where the line under a code block leads (05 §5 链接到哪): this 红包's own
 * page (by default; never with its 口令), or the site's post in the forum.
 */
export type ShareLink = { page: string } | { post: string };

/**
 * The line under a code block: paste it into the 红包页 (or 红包站). The
 * link's address has no emoji in it (forumHref); the path above keeps them.
 */
function howTo(result: string, link: ShareLink) {
  const [name, href] =
    "page" in link ? ["红包页", link.page] : ["红包站", link.post];
  return `复制上面这段，粘贴到[${name}](${forumHref(href)})的输入框即可${result}。`;
}

/** 领取 or, for a 限时开奖, 报名. */
const verbOf = (activity: Pick<ShareActivity, "draw">) =>
  activity.draw ? "报名" : "领取";

/**
 * 发到社区 · 链接: the path in a code block, which the forum gives a copy
 * button and leaves as it is (no emoji pictures, no link preview); the
 * line under it links to `link`.
 */
export function forumShareLink(
  activity: Pick<ShareActivity, "id" | "title"> & {
    /** 代码判定红包: how one goes on once it is open, said under how to. */
    code?: {
      /** In its 附带网页 alone, by 参加 alone, 参加 then typing, or typing. */
      goesOn: "page" | "join" | "joinThenType" | "type";
      /** Its sender's 提示, over the box where one types. */
      prompt: string;
    };
    /** 链接参数, after the path as `?p=` (liebian-design §1). */
    param?: string | null;
  },
  link: ShareLink,
) {
  return [
    `【${activity.title}】`,
    FENCE,
    withLinkParam(activityPath(activity.id), activity.param),
    FENCE,
    howTo("打开红包", link),
    ...(activity.code ? [codeLine(activity.code)] : []),
  ].join("\n");
}

const GOES_ON = {
  page: "在附带网页里玩",
  join: "点一下就能参加",
  joinThenType: "先参加，再在红包页输入",
  type: "在红包页输入",
};
const codeLine = ({
  goesOn,
  prompt,
}: {
  goesOn: keyof typeof GOES_ON;
  prompt: string;
}) => {
  const typed = goesOn === "type" || goesOn === "joinThenType";
  return `本红包由代码判定，打开后${GOES_ON[goesOn]}。${typed && prompt ? `提示：${prompt}` : ""}`;
};

/** 发到社区 · 链接与口令: the path and the 口令, copied together. */
export function forumShareWithPassword(
  activity: ShareActivity,
  password: string,
  link: ShareLink,
) {
  return [
    `【${activity.title}】`,
    FENCE,
    activityPath(activity.id),
    `口令：${password}`,
    FENCE,
    howTo(verbOf(activity), link),
    ...(activity.pageOnly
      ? [`本红包已关闭首页领取，只输入口令无法${verbOf(activity)}。`]
      : []),
  ].join("\n");
}

/** 发到别处 · 链接与口令: plain lines, the link itself. */
export function plainShareWithPassword(
  activity: ShareActivity,
  url: string,
  password: string,
) {
  return [
    `【${activity.title}】`,
    url,
    `口令：${password}`,
    ...(activity.pageOnly
      ? ["本红包已关闭首页领取，请先打开上面的链接再输入口令。"]
      : []),
  ].join("\n");
}

/** What a pasted text points at: a 红包, a 口令, or both. */
export type SharedEntry = {
  activityId: string | null;
  /** The 红包's 链接参数, as its address carries it; null for none. */
  param: string | null;
  password: string | null;
};

// 🧧 then its code, wherever it stands: a path, a link, the 内嵌代码's
// image address (its file name between the code and the ?p=), as emoji or
// percent-encoded. The code ends where emoji do, and is bounded (encoded, it
// is under 300 characters): a long paste full of 🧧 reads fast too.
const address =
  /(🧧|%F0%9F%A7%A7)\/?([^\s/`'"<>()[\]，。：:?#]{1,400})(?:\/(?:🖼|%F0%9F%96%BC)(?:\uFE0F|%EF%B8%8F)?(?:\.svg)?)?\/?/giu;
/** The ?… right behind an address. */
const queryBehind = /^\?([^\s`'"<>()[\]，。：:#]*)/u;
// Its p, as far as it can go: what follows the link in a sentence (！还差3刀,
// 】, **, ……) is not its value. A dot or a plus inside is, and breaks the rule.
const paramIn = /(?:^|&)p=([\w%-]*(?:[.+]+[\w%-]+)*)/u;
// A line of its own, “口令：…” (a title that says 口令 is not one), the
// code-span backticks of older copy dropped.
const passwordLine = /^[ \t]*口令[ \t]*[：:][ \t]*`?([^\s`]+)`?[ \t]*$/gmu;

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    // Not encoded (a lone % in it): read as it is.
    return text;
  }
};

/** The first 红包 address in a text, and its 链接参数 as written. */
function addressIn(text: string) {
  address.lastIndex = 0;
  for (let match = address.exec(text); match; match = address.exec(text)) {
    const activityId = decodeActivityEmoji(decoded(match[2] ?? ""));
    if (activityId) {
      const query = queryBehind.exec(text.slice(address.lastIndex))?.[1] ?? "";
      const p = new URLSearchParams(`p=${paramIn.exec(query)?.[1] ?? ""}`);
      const param = pageLinkParamOf(p.get("p"));
      return { activityId, param };
    }
    // Not a 红包's: the next one may stand in what this one took.
    address.lastIndex = match.index + (match[1] ?? "").length;
  }
  return null;
}

/**
 * Reads a pasted share text back (any form the menu gives out, also as the
 * forum turns emoji into :name: when copied, or a link percent-encoded):
 * the first 红包 address in it, and its 口令 line. Null when it has
 * neither, so ordinary input stays as it is.
 */
export function readShareText(text: string): SharedEntry | null {
  const written = fromForumEmoji(text);
  const plain = decoded(written);
  // As written first: decoded, a ?p= that breaks its rule ("a%20b") would
  // read as the part before the space. Decoded, for a link encoded whole.
  const { activityId = null, param = null } =
    addressIn(written) ?? addressIn(plain) ?? {};
  let password: string | null = null;
  for (const match of plain.matchAll(passwordLine)) {
    const checked = passwordSchema.safeParse(match[1] ?? "");
    if (checked.success) {
      password = checked.data;
      break;
    }
  }
  return activityId || password ? { activityId, param, password } : null;
}
