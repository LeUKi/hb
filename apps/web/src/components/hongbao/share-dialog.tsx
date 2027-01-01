import {
  ACTIVITY_IMAGE_EMBED_SIZES,
  type ActivityImageEmbedSize,
  activityImageUrl,
  createActivityImageEmbed,
  FORUM_POST_URL,
  forumMiniAppEmbed,
  forumShareLink,
  forumShareWithPassword,
  miniAppEmbedHeight,
  plainShareWithPassword,
  type ShareActivity,
  type ShareLink,
  withLinkParam,
} from "@hb/contracts";
import { useLocation } from "@tanstack/react-router";
import { Check, ChevronRight, Copy, Share, Tag, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { embedShape } from "../../lib/cover-tags";
import { activityShareUrl } from "../../lib/emoji-links";
import { haptic } from "../../lib/haptics";
import type {
  HongbaoActivity,
  PasswordView,
  PublicView,
} from "../../lib/hongbao";
import { judgeEntry } from "../../lib/judge-entry";
import type { PageShare } from "../../lib/overlay";
import { openingLabel } from "../../lib/roster-time";
import { sealGlyphs } from "../../lib/seal";
import { Panel } from "../page/page";
import { PanelDialog } from "../shell/panel-dialog";
import { WindowDialog } from "../shell/window-dialog";
import { useWindowInfo } from "../shell/window-info";
import { Button } from "../ui/button";
import { ChoiceCards, Segmented, Switch } from "../ui/field";
import { HoverNote } from "../ui/hover-note";
import { MorphLabel } from "../ui/morph-label";
import { Reveal, Swap } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";
import { PanelWait } from "./panel-wait";
import { useHongbaoPageData } from "./use-hongbao-data";

// 分享 (05 §5): a 红包's panel. Where it goes and what is copied are
// chosen on the left, how it will look in the post is on the right, and
// one wide button copies it; the text itself waits in 原文, a dialog over
// it. The copy is written by @hb/contracts (share-text), which also reads
// it back when it is pasted whole into the omnibox.

type Where = "forum" | "elsewhere";
type Kind = "link" | "password" | "mini" | "image" | "url" | "urlPassword";

const whereNames: Record<Where, string> = {
  forum: "发到社区",
  elsewhere: "发到别处",
};

const kindsOf: Record<Where, Kind[]> = {
  forum: ["mini", "link", "password", "image"],
  elsewhere: ["url", "urlPassword"],
};

/**
 * Asked by the 附带网页 (`hb.share()`, docs/liebian-design.md §1.2): only
 * what leads to this 红包 page by a link, which carries its 链接参数 — not
 * the 社区小程序 (no link), not a 口令.
 */
const pageKindsOf: Record<Where, Kind[]> = {
  forum: ["link", "image"],
  elsewhere: ["url"],
};

const cards: Record<Kind, { title: string; description: string }> = {
  link: { title: "红包链接", description: "点链接或整段粘贴都能打开" },
  password: { title: "红包链接与口令", description: "整段粘贴到输入框就能领" },
  mini: { title: "社区小程序", description: "嵌入帖子，在帖子里直接领" },
  image: { title: "红包实况图", description: "嵌入帖子，实时更新" },
  url: { title: "网页链接", description: "完整网址，可直接打开" },
  urlPassword: { title: "网页链接与口令", description: "链接下面写着口令" },
};

/** What a card brings once the 红包 is over: nothing more to claim. */
const overDescriptions: Partial<Record<Kind, string>> = {
  password: "带上已经公开的口令",
  mini: "嵌入帖子，显示结果和名单",
};

/** Over for whoever opens the link; being drawn is not yet. */
const isOver = (view: PublicView) =>
  view.ended && view.endReason !== "settling";

/** Where a draft says when it opens: what the link shows once it is over. */
function overNote({ draw }: PublicView) {
  if (draw?.state === "completed")
    return "已开奖，拿到链接的人能看到中奖名单。";
  return draw
    ? "红包已结束，拿到链接的人能看到结果，不能再报名了。"
    : "红包已结束，拿到链接的人能看到结果和名单，不能再领了。";
}

/** The copy button says what it copies. */
const copyNames: Record<Kind, string> = {
  link: "红包链接",
  password: "红包链接与口令",
  mini: "小程序代码",
  image: "实况图代码",
  url: "网页链接",
  urlPassword: "网页链接与口令",
};

const withPassword = (kind: Kind) =>
  kind === "password" || kind === "urlPassword";

type Choice = {
  where: Where;
  kind: Kind;
  /** 红包实况图's width (its height is 4:3 of it). */
  width: number;
  /** 改链到社区里的红包站主贴: 红包站 and the image lead there. */
  post: boolean;
};

const STORE = "hb.share";
const firstChoice: Choice = {
  where: "forum",
  kind: "mini",
  width: ACTIVITY_IMAGE_EMBED_SIZES[0].width,
  post: false,
};

/** Last time's choice on this device (05 §5 记住选择), or the first. */
function readChoice(): Choice {
  try {
    const saved: Partial<Choice> = JSON.parse(
      localStorage.getItem(STORE) ?? "{}",
    );
    const where =
      saved.where === "elsewhere" || saved.where === "forum"
        ? saved.where
        : firstChoice.where;
    return {
      where,
      kind:
        saved.kind && kindsOf[where].includes(saved.kind)
          ? saved.kind
          : (kindsOf[where][0] ?? "link"),
      width: ACTIVITY_IMAGE_EMBED_SIZES.some(
        (size) => size.width === saved.width,
      )
        ? (saved.width ?? firstChoice.width)
        : firstChoice.width,
      post: saved.post === true,
    };
  } catch {
    return firstChoice;
  }
}

function saveChoice(choice: Choice) {
  try {
    localStorage.setItem(STORE, JSON.stringify(choice));
  } catch {
    // Not kept (a private window): next time starts from the first.
  }
}

const sizeOf = (width: number): ActivityImageEmbedSize =>
  ACTIVITY_IMAGE_EMBED_SIZES.find((size) => size.width === width) ??
  ACTIVITY_IMAGE_EMBED_SIZES[0];

/**
 * The 红包 page's link, with the 链接参数 its code wrote for this person
 * (player.param, docs/liebian-design.md §1) when it wrote one.
 */
function linkOf(activity: HongbaoActivity, param: string | null) {
  return withLinkParam(
    activityShareUrl(activity.id, window.location.origin),
    param,
  );
}

/**
 * The link carries a 链接参数 its code wrote for them: a tag that explains
 * itself, in the words the 实况图 has (05 §5).
 */
function ParamTag() {
  return (
    <HoverNote
      align="start"
      note="这个红包的玩法在链接里加了一段标记，别人从这里打开时会带上它。"
    >
      <StatusChip>
        <Tag className="size-3.5" aria-hidden="true" />
        带参数
      </StatusChip>
    </HoverNote>
  );
}

/** What is copied for this choice, and where its links lead. */
function shareOf(
  activity: HongbaoActivity,
  password: string | undefined,
  choice: Choice,
  asked: PageShare | null,
  link: string | null,
) {
  const text = shareTextOf(activity, password, choice, link);
  // The 附带网页's own line first (`hb.share()`); the 小程序 has none.
  return asked?.text ? `${asked.text}\n${text}` : text;
}

/** How one goes on with a 代码判定红包 once it is open (lib/judge-entry.ts). */
function codeOf({ judge, page }: HongbaoActivity) {
  const entry = judgeEntry(judge, Boolean(page), false);
  const goesOn =
    entry === "join" && !judge?.joinOnly
      ? "joinThenType"
      : entry === "done"
        ? "join"
        : entry;
  return { goesOn, prompt: judge?.prompt ?? "" } as const;
}

function shareTextOf(
  activity: HongbaoActivity,
  password: string | undefined,
  { kind, width, post }: Choice,
  own: string | null,
) {
  const origin = window.location.origin;
  const url = linkOf(activity, own);
  const shared: ShareActivity = {
    id: activity.id,
    title: activity.title,
    draw: activity.mode === "timed_draw",
    pageOnly: activity.pageOnly,
  };
  // 红包页 leads to this 红包 (never with its 口令), or 红包站 to the site's
  // post when asked (05 §5 链接到哪).
  const link: ShareLink = post ? { post: FORUM_POST_URL } : { page: url };
  switch (kind) {
    case "link":
      return forumShareLink(
        {
          ...shared,
          ...(activity.judge ? { code: codeOf(activity) } : {}),
          param: own,
        },
        link,
      );
    case "password":
      return forumShareWithPassword(shared, password ?? "", link);
    // 社区小程序 (docs/mini-app-design.md §7): the 社区's own embed of it.
    case "mini":
      return forumMiniAppEmbed(
        activity.id,
        activity.title,
        miniAppEmbedHeight(embedShape(activity)),
      );
    case "image":
      return createActivityImageEmbed({
        activityId: activity.id,
        origin,
        sender: activity.author.displayName,
        size: sizeOf(width),
        link: post ? FORUM_POST_URL : url,
        param: own,
      });
    case "url":
      return url;
    case "urlPassword":
      return plainShareWithPassword(shared, url, password ?? "");
  }
}

type CopyState = "idle" | "done" | "failed";

/** Copy, with 已复制 (or 复制失败) for a moment on the button pressed. */
function useCopy() {
  const [state, setState] = useState<CopyState>("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 900);
    return () => window.clearTimeout(timer);
  }, [state]);
  const copy = (text: string) => {
    const write = navigator.clipboard?.writeText(text);
    if (!write) {
      setState("failed");
      return Promise.resolve(false);
    }
    return write.then(
      () => {
        haptic("light");
        setState("done");
        return true;
      },
      () => {
        setState("failed");
        return false;
      },
    );
  };
  return { state, copy };
}

/**
 * The copy button's icon and words, as the button's own children: its
 * label morphs between them (复制… → 已复制).
 */
function copyFace(state: CopyState, name: string) {
  return [
    state === "done" ? (
      <Check key="done" aria-hidden="true" className="draw-tick" />
    ) : state === "failed" ? null : (
      <Copy key="copy" aria-hidden="true" />
    ),
    state === "done" ? "已复制" : state === "failed" ? "复制失败" : name,
  ];
}

/** 分享's panel, mounted by the window; its 红包 is the page's. */
export function ShareDialog() {
  // What the 附带网页 asked it to carry, kept while it animates out.
  const open = useLocation({
    select: (location) => location.state.panel === "share",
  });
  const share = useLocation({
    select: (location) =>
      location.state.panel === "share" ? location.state.share : undefined,
  });
  const asked = useRef<PageShare | null>(null);
  if (open) asked.current = share ?? null;
  return (
    <PanelDialog
      panel="share"
      triggerId="share-button"
      labelledBy="share-title"
      width="44rem"
    >
      {(activityId, close) => (
        <ShareBody
          activityId={activityId}
          asked={asked.current}
          onClose={close}
        />
      )}
    </PanelDialog>
  );
}

function ShareBody({
  activityId,
  asked,
  onClose,
}: {
  activityId: string;
  asked: PageShare | null;
  onClose: () => void;
}) {
  const read = useHongbaoPageData(activityId);
  const page = read.data;
  if (!page)
    return (
      <PanelWait
        titleId="share-title"
        title="分享红包"
        page={read}
        onClose={onClose}
      />
    );
  return (
    <ShareForm
      activity={page.activity}
      view={page.view}
      passwords={page.passwords}
      asked={asked}
      link={page.standing?.link ?? null}
      onClose={onClose}
    />
  );
}

function ShareForm({
  activity,
  view,
  passwords,
  asked,
  link,
  onClose,
}: {
  activity: HongbaoActivity;
  view: PublicView;
  passwords: PasswordView;
  asked: PageShare | null;
  /** The 链接参数 its code wrote for them; null for none. */
  link: string | null;
  onClose: () => void;
}) {
  const { compact } = useWindowInfo();
  const rawId = useId();
  const [chosen, setChosen] = useState(readChoice);
  const [passwordIndex, setPasswordIndex] = useState(0);
  const [rawOpen, setRawOpen] = useState(false);
  const main = useCopy();
  const raw = useCopy();
  const [status, setStatus] = useState("");
  // Asked by the 附带网页: links only, to this 红包 page (not the site's
  // post). This time's choice is not kept for the next, nor is one made for
  // a 链接参数.
  const fromPage = asked !== null;
  const over = isOver(view);
  const kindsHere = fromPage ? pageKindsOf : kindsOf;
  // Without a 口令 to show (a guest while it runs), the cards with one go;
  // with a 链接参数, the 社区小程序, which has no link to carry it.
  const kindsIn = (where: Where) =>
    kindsHere[where].filter(
      (kind) =>
        (!withPassword(kind) || passwords.known.length > 0) &&
        (kind !== "mini" || link === null),
    );
  const kinds = kindsIn(chosen.where);
  const kind = kinds.includes(chosen.kind) ? chosen.kind : (kinds[0] ?? "link");
  // Led to the site's post, a click on the 实况图 would lose its 链接参数.
  const toPage = fromPage || (kind === "image" && link !== null);
  const choice = { ...chosen, kind, ...(toPage ? { post: false } : {}) };
  const password = passwords.known[passwordIndex]?.text;
  const text = shareOf(activity, password, choice, asked, link);
  const size = sizeOf(choice.width);

  const choose = (change: Partial<Choice>) => {
    const next = { ...chosen, kind, ...change };
    if (change.where && change.where !== choice.where)
      next.kind = kindsIn(change.where)[0] ?? "link";
    setChosen(next);
    if (!fromPage && link === null) saveChoice(next);
  };

  const copied = `已复制${whereNames[choice.where]}的${
    kind === "image"
      ? `红包实况图 ${size.width} × ${size.height}`
      : cards[kind].title
  }`;
  const copyWith = (copier: ReturnType<typeof useCopy>) =>
    void copier
      .copy(text)
      .then((ok) => setStatus(ok ? copied : "复制失败，请打开原文手动复制"));

  // 系统分享 (05 §5): on a phone that has one, for 发到别处.
  const canShare =
    compact &&
    choice.where === "elsewhere" &&
    typeof navigator.share === "function";
  const systemShare = () => {
    const url = linkOf(activity, link);
    void navigator
      .share(
        kind === "url"
          ? asked?.text
            ? { text: asked.text, url }
            : { url }
          : { text },
      )
      .catch(() => {
        // Dismissed, or not allowed: nothing to say.
      });
  };

  return (
    <div className="flex min-h-0 flex-col">
      <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <h2 id="share-title" className="text-lg font-semibold text-ink">
            分享红包
          </h2>
          {link !== null && <ParamTag />}
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="关闭"
          className="-mr-2 shrink-0"
          onClick={onClose}
        >
          <X />
        </Button>
      </header>
      {asked?.text && (
        <p className="px-5 pb-3 text-sm text-ink-2">
          附带网页请你分享这个红包：第一行是附带网页写的。
        </p>
      )}
      {/* A draft is shared too (05 §5): what the link shows until then. */}
      {activity.draft && (
        <p className="px-5 pb-3 text-sm text-ink-2">
          {activity.scheduledOpenAt !== undefined
            ? `定时开放：${openingLabel(activity.scheduledOpenAt)} 开放，拿到链接的人现在就能看到。`
            : `还没开放：拿到链接的人现在就能看到，开放后才能${activity.mode === "timed_draw" ? "报名" : "领取"}。`}
        </p>
      )}
      {over && <p className="px-5 pb-3 text-sm text-ink-2">{overNote(view)}</p>}
      <div
        className={`view-scroll grid min-h-0 flex-1 content-start gap-5 overflow-y-auto overscroll-contain px-5 pb-4 ${
          compact
            ? "grid-cols-[minmax(0,1fr)]"
            : "grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]"
        }`}
      >
        <div className="flex min-w-0 flex-col gap-4">
          <Segmented
            label="发到哪"
            value={choice.where}
            options={(["forum", "elsewhere"] as const).map((where) => ({
              value: where,
              label: whereNames[where],
            }))}
            onChange={(where) => choose({ where })}
            stretch
          />
          {/* The way 发到哪 went (11-motion §3). */}
          <Swap id={choice.where} place={choice.where === "forum" ? 0 : 1}>
            <ChoiceCards
              label="发什么"
              columns={1}
              value={kind}
              options={kinds.map((each) => ({
                value: each,
                ...cards[each],
                // Linking to the site's post, it does not lead off the forum.
                ...(each === "link" && choice.post
                  ? { description: "不直接链到站外，整段粘贴就能打开" }
                  : {}),
                // 代码判定 and a human check are claimed on 红包站 itself.
                ...(each === "mini" &&
                (activity.participation === "code" || activity.humanCheck)
                  ? { description: "嵌入帖子，这个红包要到红包站领" }
                  : {}),
                ...(over && overDescriptions[each]
                  ? { description: overDescriptions[each] }
                  : {}),
              }))}
              onChange={(next) => choose({ kind: next })}
            />
          </Swap>
          <Reveal show={withPassword(kind) && passwords.known.length > 1}>
            <Option label="口令">
              {passwords.known.length > PICKER_SEGMENTS ? (
                <PasswordPicker
                  texts={passwords.known.map((each) => each.text)}
                  value={passwordIndex}
                  onChange={setPasswordIndex}
                />
              ) : (
                <Segmented
                  label="口令"
                  value={String(passwordIndex)}
                  options={passwords.known.map((_, index) => ({
                    value: String(index),
                    label: `口令 ${index + 1}`,
                  }))}
                  onChange={(index) => setPasswordIndex(Number(index))}
                />
              )}
            </Option>
          </Reveal>
          <Reveal show={kind === "image"}>
            <Option label="大小">
              <Segmented
                label="大小"
                value={String(choice.width)}
                options={ACTIVITY_IMAGE_EMBED_SIZES.map((each) => ({
                  value: String(each.width),
                  label: `${each.width} × ${each.height}`,
                }))}
                onChange={(width) => choose({ width: Number(width) })}
              />
            </Option>
          </Reveal>
          <Reveal show={choice.where === "forum" && kind !== "mini" && !toPage}>
            <Switch
              checked={choice.post}
              onChange={(post) => choose({ post })}
              label="改链到社区里的红包站主贴"
              description="默认链到本站"
            />
          </Reveal>
        </div>
        <section
          aria-labelledby={`${rawId}-preview`}
          className="flex min-w-0 flex-col gap-2"
        >
          <h3
            id={`${rawId}-preview`}
            className="text-sm font-medium text-ink-3"
          >
            <MorphLabel fit={false}>
              {choice.where === "forum" ? "在帖子里的样子" : "复制出去的文字"}
            </MorphLabel>
          </h3>
          {/* The panel every page has: a squircle (04 §8), not a plain
              rounded box (sweep 2026-11-21). */}
          <Panel className="min-w-0 px-4 py-3.5">
            <Swap id={kind}>
              <div className="grid min-w-0 gap-2">
                {kind === "image" ? (
                  <ImagePreview activity={activity} size={size} param={link} />
                ) : kind === "mini" ? (
                  <MiniPreview activity={activity} over={over} />
                ) : choice.where === "forum" ? (
                  <PostPreview text={text} />
                ) : (
                  <p className="text-sm whitespace-pre-wrap break-all text-ink">
                    {text}
                  </p>
                )}
              </div>
            </Swap>
          </Panel>
          <Reveal show={choice.where === "forum"}>
            <div className="flex min-w-0 items-center justify-between gap-3">
              <MorphLabel fit={false} className="min-w-0 text-xs text-ink-3">
                {kind === "mini"
                  ? over
                    ? "帖子里直接显示这个红包的结果"
                    : activity.participation === "code" || activity.humanCheck
                      ? "帖子里显示这个红包，要到红包站领"
                      : "帖子里直接显示这个红包，在帖子里就能领"
                  : kind === "image"
                    ? choice.post
                      ? "点图打开社区里的红包站主贴"
                      : "点图打开这个红包"
                    : choice.post
                      ? "“红包站”链到社区里的红包站主贴"
                      : "“红包页”链到这个红包"}
              </MorphLabel>
              <Button
                variant="ghost"
                size="xs"
                className="-mr-2 shrink-0 text-ink-2"
                onClick={() => setRawOpen(true)}
              >
                原文
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          </Reveal>
        </section>
      </div>
      <footer className="flex gap-2 border-line border-t px-5 pt-3 pb-4">
        {canShare && (
          <Button size="lg" onClick={systemShare}>
            <Share aria-hidden="true" />
            系统分享…
          </Button>
        )}
        <Button
          variant="primary"
          size="lg"
          className="flex-1"
          // Beside 系统分享 a phone has no room for what is copied: the one
          // chosen above says it (it went 70px past the panel's edge).
          aria-label={
            canShare && main.state === "idle"
              ? `复制${copyNames[kind]}`
              : undefined
          }
          onClick={() => copyWith(main)}
        >
          {copyFace(main.state, canShare ? "复制" : `复制${copyNames[kind]}`)}
        </Button>
      </footer>
      <p role="status" className="sr-only">
        {status}
      </p>
      <WindowDialog
        open={rawOpen}
        onClose={() => setRawOpen(false)}
        labelledBy={rawId}
        width="34rem"
      >
        <div className="flex min-h-0 flex-col">
          <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-3">
            <h2 id={rawId} className="text-lg font-semibold text-ink">
              原文
            </h2>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="关闭"
              className="-mr-2 shrink-0"
              onClick={() => setRawOpen(false)}
            >
              <X />
            </Button>
          </header>
          <div className="view-scroll grid min-h-0 flex-1 content-start gap-2 overflow-y-auto overscroll-contain px-5">
            <p className="text-sm text-ink-2">复制的就是下面这一段。</p>
            {/* A fill box: the callout's squircle (04 §8; sweep 2026-11-21). */}
            <Squircle radius={radius.callout}>
              <pre className="bg-fill px-3.5 py-3 font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap break-all text-ink">
                {text}
              </pre>
            </Squircle>
          </div>
          <footer className="flex px-5 pt-3 pb-4">
            <Button
              variant="primary"
              size="lg"
              className="flex-1"
              onClick={() => copyWith(raw)}
            >
              {copyFace(raw.state, "复制")}
            </Button>
          </footer>
        </div>
      </WindowDialog>
    </div>
  );
}

/** Past this many 口令 the picker is a list rather than a bar (05 §5). */
const PICKER_SEGMENTS = 5;

/**
 * Many 口令 (up to 32): a list about five rows tall that scrolls (half of
 * the sixth shows, so it reads as more below), each row its number and the
 * 口令 itself, the chosen one raised as in Segmented.
 */
function PasswordPicker({
  texts,
  value,
  onChange,
}: {
  texts: string[];
  value: number;
  onChange: (index: number) => void;
}) {
  return (
    <Squircle radius={radius.segmented}>
      <fieldset
        aria-label="口令"
        className="view-scroll grid max-h-60 gap-0.5 overflow-y-auto overscroll-contain bg-fill-2 p-0.5"
      >
        {texts.map((text, index) => (
          <Squircle key={text} radius={radius.segmentedOption}>
            <button
              type="button"
              aria-pressed={index === value}
              onClick={() => {
                if (index !== value) haptic("selection");
                onChange(index);
              }}
              className={`flex min-h-10 w-full items-center gap-3 px-3 py-2 press text-left text-sm ${
                index === value
                  ? // Segmented's raised face, dark included (sweep 2026-11-21).
                    "bg-raised font-medium text-ink raised"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              <span className="w-5 shrink-0 text-xs text-ink-3 tabular-nums">
                {index + 1}
              </span>
              <span className="min-w-0 flex-1 font-mono break-all">{text}</span>
            </button>
          </Squircle>
        ))}
      </fieldset>
    </Squircle>
  );
}

/** A choice under 发什么 (its 口令, its size): its name over it. */
function Option({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <span aria-hidden="true" className="text-sm font-medium text-ink-3">
        {label}
      </span>
      {children}
    </div>
  );
}

/**
 * The forum post, roughly as it will look: the title, the code block with
 * the copy button the forum gives it, the lines under it with 红包站 as a
 * link. Read from the copy itself, so it never shows anything else.
 */
function PostPreview({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let block: string[] | null = null;
  // Keyed by where each part starts in the copy.
  let at = 0;
  for (const line of text.split("\n")) {
    const start = at;
    at += line.length + 1;
    if (line === "```") {
      if (block)
        parts.push(
          // A fill box: the callout's squircle (04 §8; sweep 2026-11-21).
          <Squircle key={start} radius={radius.callout}>
            <div className="relative bg-fill px-3.5 py-2.5 pr-10 font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap break-all text-ink">
              {block.join("\n")}
              <Copy
                aria-hidden="true"
                className="absolute top-2.5 right-3 size-4 text-ink-3"
              />
            </div>
          </Squircle>,
        );
      block = block ? null : [];
      continue;
    }
    if (block) {
      block.push(line);
      continue;
    }
    const link = /^(.*)\[(.+?)\]\((.+?)\)(.*)$/.exec(line);
    parts.push(
      <p key={start} className="text-sm break-all text-ink">
        {link ? (
          <>
            {link[1]}
            <span className="text-accent-ink underline underline-offset-2">
              {link[2]}
            </span>
            {link[4]}
          </>
        ) : (
          line
        )}
      </p>,
    );
  }
  return <>{parts}</>;
}

/**
 * The 实况图 itself (what this viewer would see), at the chosen size; a
 * pane narrower than the largest scales all three alike, so they still
 * differ.
 */
/**
 * 社区小程序 in a post, roughly: the 红包's cover across the post's width,
 * its seal, at the embed's height. The app itself is drawn there.
 */
function MiniPreview({
  activity,
  over,
}: {
  activity: HongbaoActivity;
  over: boolean;
}) {
  return (
    <div className="grid min-w-0 gap-2">
      {/* The callout's squircle (04 §8; sweep 2026-11-21). */}
      <Squircle radius={radius.callout}>
        <div
          className={cn(
            "grid justify-items-center overflow-hidden",
            activity.mode === "code" && "hb-code",
            over && "brightness-[0.92] saturate-[0.18]",
          )}
        >
          <div className="grid w-full justify-items-center gap-1 bg-[linear-gradient(180deg,var(--color-cover-top),var(--color-cover-bottom))] px-4 pt-4 pb-7 text-center">
            <span className="text-xs text-cream-2">
              {activity.author.displayName}的红包
            </span>
            <span className="line-clamp-2 text-base font-semibold text-cream">
              {activity.title}
            </span>
          </div>
          <span
            aria-hidden="true"
            className="chip-gold -mt-5 grid size-10 place-items-center rounded-full text-lg font-semibold"
          >
            {over
              ? sealGlyphs.ended
              : activity.mode === "timed_draw"
                ? sealGlyphs.draw
                : sealGlyphs.open}
          </span>
        </div>
      </Squircle>
      <span className="text-xs text-ink-3 tabular-nums">
        宽度和帖子一样，高 {miniAppEmbedHeight(embedShape(activity))}
      </span>
    </div>
  );
}

function ImagePreview({
  activity,
  size,
  param,
}: {
  activity: HongbaoActivity;
  size: ActivityImageEmbedSize;
  param: string | null;
}) {
  const largest = ACTIVITY_IMAGE_EMBED_SIZES.at(-1)?.width ?? size.width;
  return (
    <div className="grid min-w-0 justify-items-start gap-2">
      <img
        src={activityImageUrl(activity.id, window.location.origin, { param })}
        alt=""
        width={size.width}
        height={size.height}
        className="h-auto"
        style={{
          width: `min(${size.width}px, ${(size.width / largest) * 100}%)`,
        }}
      />
      <span className="text-xs text-ink-3 tabular-nums">
        {size.width} × {size.height}，帖子里按这个大小显示
      </span>
    </div>
  );
}
