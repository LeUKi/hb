import type {
  JudgeDeclarations,
  JudgeNetworkEntry,
  JudgeParam,
  JudgeStats,
  OwnJudgeUse,
  SquareJudge,
} from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import {
  BookOpen,
  Bot,
  Braces,
  Compass,
  FolderGit2,
  Globe,
} from "lucide-react";
import { revealsAtEnd } from "../../../../../kit/runtime/params.mjs";
import { cn } from "../../lib/cn";
import { KIT_URL } from "../../lib/judge";
import { Avatar } from "../ui/avatar";
import { radius, Squircle } from "../ui/squircle";
import { TagHint } from "../ui/tag-hint";

// What every list of 判定器 shares (docs/judge-square-design.md §8,
// §15.4): its mark, the day it was deployed, whose it is, its numbers and
// its tags; and where writing one is told (§16.1).

/** "10月28日" (another year's: "2025年10月28日"). */
export function dayLabel(at: number, now = Date.now()) {
  const date = new Date(at);
  const day = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === new Date(now).getFullYear()
    ? day
    : `${date.getFullYear()}年${day}`;
}

/** No icon of its own (§6): 代码判定's braces, in its lacquer. */
export function JudgeMark() {
  return (
    <Squircle radius={11}>
      <span className="hb-lacquer-chip grid size-10 shrink-0 place-items-center">
        <Braces className="size-[18px]" aria-hidden="true" />
      </span>
    </Squircle>
  );
}

/**
 * 发过 3 个红包 · 判定 120 次 · 领到 15 人次, or 还没发过红包. With
 * `break-keep` it breaks after a dot, not between a number and its unit.
 */
export function statsLine(stats: JudgeStats) {
  return stats.hongbao > 0
    ? `发过\u00a0${formatCount(stats.hongbao)}\u00a0个红包\u00a0· 判定\u00a0${formatCount(stats.judged)}\u00a0次\u00a0· 领到\u00a0${formatCount(stats.claimed)}\u00a0人次`
    : "还没发过红包";
}

/**
 * Whose it is: @作者 with their picture, or for a 精选 the 站长 improved
 * on another's, 站长精选 · 基于 @作者 (§9).
 */
export function JudgeSource({ judge }: { judge: SquareJudge }) {
  if (judge.featured && judge.bySiteOwner && judge.basedOn)
    return <span>站长精选 · 基于 @{judge.basedOn.username}</span>;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Avatar
        name={judge.author.displayName}
        src={judge.author.avatarUrl}
        size={16}
      />
      <span className="truncate">@{judge.author.username}</span>
    </span>
  );
}

const tagClass =
  "inline-flex h-6 shrink-0 items-center px-2 text-xs font-medium whitespace-nowrap";

/** What a 旧判定器 is (docs/multi-prize-design.md §3.6). */
export const OLD_JUDGE_HINT =
  "按旧规则（有份数）写的判定器，要按新规则重新跑一遍测试才能发新红包。";

/**
 * 过时, 精选, 联网, 有附带网页 and 旧判定器, each explaining itself (§20,
 * §15.4; judge-page §11.3; multi-prize §3.6).
 */
export function JudgeTags({ judge }: { judge: SquareJudge }) {
  if (
    !judge.featured &&
    !judge.network &&
    !judge.page &&
    !judge.old &&
    !judge.outdated
  )
    return null;
  return (
    <span className="flex flex-wrap gap-1.5">
      {/* 过时 (§20): its author no longer keeps it up. */}
      {judge.outdated && (
        <Squircle radius={radius.tag}>
          <TagHint
            hint="作者已不再维护它，用之前留意风险。"
            className={cn(tagClass, "bg-fill-2 text-ink-2")}
          >
            过时
          </TagHint>
        </Squircle>
      )}
      {judge.old && (
        <Squircle radius={radius.tag}>
          <TagHint
            hint={OLD_JUDGE_HINT}
            className={cn(tagClass, "bg-fill-2 text-ink-2")}
          >
            旧判定器
          </TagHint>
        </Squircle>
      )}
      {judge.featured && (
        <Squircle radius={radius.tag}>
          <TagHint
            hint="站长挑选或改进过的判定器。"
            className={cn(tagClass, "bg-gold-soft text-gold-ink")}
          >
            精选
          </TagHint>
        </Squircle>
      )}
      {judge.network && (
        <Squircle radius={radius.tag}>
          <TagHint
            hint="会把领的人提交的内容发到别的网站，或者按别的网站推送过来的结果判定，由对方决定发不发、发多少。"
            className={cn(tagClass, "bg-warning-soft text-warning")}
          >
            联网
          </TagHint>
        </Squircle>
      )}
      {judge.page && (
        <Squircle radius={radius.tag}>
          <TagHint
            hint="用它发红包时，红包会带上这个判定器的附带网页。"
            className={cn(tagClass, "gap-1 bg-fill-2 text-ink-2")}
          >
            <Globe className="size-3" aria-hidden="true" />
            有附带网页
          </TagHint>
        </Squircle>
      )}
    </span>
  );
}

/**
 * 做一个玩法, 开发文档, 给 AI 的说明 and 本地开发包 (§16.1), where a 判定器 is
 * written: in a new tab, so what is half written stays.
 */
export function JudgeHelpLinks({ className }: { className?: string }) {
  return (
    <div className={cn("flex flex-wrap gap-x-4 gap-y-1", className)}>
      {[
        { href: "/help/start", icon: Compass, label: "做一个玩法" },
        { href: "/help/code", icon: BookOpen, label: "开发文档" },
        { href: "/help/code#ai", icon: Bot, label: "给 AI 的说明" },
        { href: KIT_URL, icon: FolderGit2, label: "本地开发包" },
      ].map((entry) => (
        <a
          key={entry.href}
          href={entry.href}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-sm text-accent-ink hover:underline"
        >
          <entry.icon className="size-4" aria-hidden="true" />
          {entry.label} ↗
        </a>
      ))}
    </div>
  );
}

/** 结束后公开 (docs/judge-key-design.md §0): what the tag says on its hint. */
export const REVEAL_HINT =
  "红包结束后才全部公开，谁都能核对它开放后没被换过。结束前会不会先公开一部分、判定器的回复会不会透露它，要看代码怎么写。";

/** An 地址参数's name, as the code wrote it. */
export const addressLabel = (params: readonly JudgeParam[], key: string) =>
  params.find((other) => other.key === key)?.label ?? "地址";

/**
 * Where a 密钥 goes, in words: its address, or the 地址参数 it names —
 * “发红包的人填的服务地址” (docs/judge-address-design.md §4).
 */
export function keyTargetWords(
  item: Extract<JudgeParam, { type: "key" }>,
  params: readonly JudgeParam[],
) {
  if (typeof item.to === "string") return item.to;
  return `发红包的人填的${addressLabel(params, item.to.param)}`;
}

/**
 * One address of a 判定器's 联网 as written: null for an 地址参数, which
 * its sender fills in (docs/judge-address-design.md §2, §12.2).
 */
export const writtenAddress = (entry: JudgeNetworkEntry) =>
  typeof entry === "string" ? entry : "url" in entry ? entry.url : null;

/**
 * One address of a 判定器's 联网, in words: as written, or the 地址参数 it
 * names (docs/judge-address-design.md §4).
 */
export function networkWords(
  entry: JudgeNetworkEntry,
  params: readonly JudgeParam[],
) {
  if (typeof entry === "string") return entry;
  if ("url" in entry) return entry.url;
  return `发红包的人填的${addressLabel(params, entry.param)}`;
}

/**
 * The site whose 事件 a 判定器 takes (docs/judge-hooks-design.md §3) as
 * written (`site`), or null and the 地址参数 its sender fills in, in words;
 * null for one that takes none.
 */
export function backendOf(declarations: JudgeDeclarations | null | undefined) {
  const backend = declarations?.hooks?.backend ?? null;
  if (backend === null) return null;
  return typeof backend === "string"
    ? { site: backend, words: backend }
    : {
        site: null,
        words: `发红包的人填的${addressLabel(declarations?.params ?? [], backend.param)}`,
      };
}

/** 密钥 (docs/judge-key-design.md §3): what its tag says on its hint. */
export const keyHint = (to: string) =>
  `判定器的代码读不到它，也不会公开；只会发给${to.startsWith("https://") ? " " : ""}${to}，红包结束后删除。`;

/**
 * When a param is shown (docs/judge-key-design.md §0): 结束后公开, or 不公开
 * for a 密钥; nothing for one shown all along. `params`: the rest, for a
 * 密钥 to an 地址参数.
 */
export function ParamTags({
  item,
  params = [],
}: {
  item: JudgeParam;
  params?: readonly JudgeParam[];
}) {
  if (item.type === "key")
    return (
      <Squircle radius={radius.tag}>
        <TagHint
          hint={keyHint(keyTargetWords(item, params))}
          className={cn(tagClass, "bg-warning-soft text-warning")}
        >
          不公开
        </TagHint>
      </Squircle>
    );
  if (!revealsAtEnd(item)) return null;
  return (
    <Squircle radius={radius.tag}>
      <TagHint
        hint={REVEAL_HINT}
        className={cn(tagClass, "bg-fill-2 text-ink-2")}
      >
        结束后公开
      </TagHint>
    </Squircle>
  );
}

/**
 * One's own beside what others have (judge-square §17), in the same words on
 * its card, its pages and in 我的: what others use while its author has a
 * newer version, or that they can't, and what moves them on. Null when both
 * use the same one.
 */
export function ownUseWords(uses: OwnJudgeUse) {
  const { mine, others, old, unseen, pinned, held } = uses;
  if (mine === null && old)
    return `${unseen ? "别人暂时看不到它" : "别人暂时用不了"}。你也要先按新规则重新跑一遍测试，全过以后才能用它发红包。`;
  if (mine === null && held)
    return `${unseen ? "别人暂时看不到它" : "别人暂时用不了"}。它用的新写法还没有开放，你也暂时不能用它发红包。`;
  if (mine === null)
    return unseen
      ? "还没有开放过红包的版本，广场上暂时看不到它。"
      : "别人暂时用不了。你也要先部署一个测试全过的版本，才能用它发红包。";
  // Pinned at one they may use, raising 判定器新写法 does not move them.
  if (held && mine !== others && !(pinned && others !== null))
    return `“判定器新写法”调到“大家能用”以前，第 ${mine} 版只有你能用。${
      others !== null
        ? `别人现在用第 ${others} 版。`
        : unseen
          ? "别人暂时看不到它。"
          : "别人暂时用不了。"
    }`;
  if (unseen)
    return "只有你能用，别人暂时看不到它。你用它开放一个红包后，它才会出现在广场里。";
  if (others === null)
    return pinned
      ? "只有你能用，别人暂时用不了。"
      : `只有你能用，别人暂时用不了。你用第 ${mine} 版开放一个红包后，别人也能用。`;
  if (mine <= others) return null;
  return pinned
    ? `别人用的是站长固定的第 ${others} 版。`
    : `别人现在用第 ${others} 版。你用第 ${mine} 版开放一个红包后，别人也换到第 ${mine} 版。`;
}

/**
 * The version its author sends with, for the button to name: only when it
 * is newer than what others have.
 */
export const ownNewer = (uses: OwnJudgeUse | undefined) =>
  uses?.mine != null && !uses.unseen && uses.mine > (uses.others ?? 0)
    ? uses.mine
    : undefined;
