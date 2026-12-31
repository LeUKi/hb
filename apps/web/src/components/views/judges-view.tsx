import type { MyJudge } from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { cn } from "../../lib/cn";
import { useMyJudges, useSquareJudges } from "../../lib/judge";
import { useIdentity } from "../../lib/session";
import { JudgeMark, ownUseWords } from "../judges/judge-bits";
import { SquareJudgeCard } from "../judges/square-card";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { LazyListEnd, useQueryLazyList } from "../page/lazy-list";
import { EmptyNote, Page, PageHeader, Panel } from "../page/page";
import {
  Bone,
  PageLoad,
  PageSkeleton,
  queryLoad,
  ResultLoad,
  resultOf,
} from "../page/page-state";
import { useSearchChoice } from "../shell/use-search-choice";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { Segmented } from "../ui/field";
import { useArrivingRows } from "../ui/first-show";
import { radius, Squircle } from "../ui/squircle";
import { type ChipTone, StatusChip } from "../ui/status-chip";

// 判定器广场 /judges (docs/judge-square-design.md §8, §15.4): 站长精选,
// 大家做的 (最近, 用得最多) and, signed in, 我的 — one's own, the latest
// changed first. Anyone may look; 用它发红包 and 自己写一个 ask a guest to
// log in first.

type Tab = "featured" | "all" | "mine";
type Sort = "recent" | "used";

/**
 * The one thing to know about one's own, beside its name: what keeps it
 * from being used first, then what is good to know; null when it is in the
 * 广场 and all is well. A person's word for its state, not every state.
 */
function standingOf(judge: MyJudge): { text: string; tone: ChipTone } | null {
  if (judge.takenDown) return { text: "被站长撤下", tone: "danger" };
  if (!judge.latest) return { text: "还没部署", tone: "neutral" };
  if (!judge.usable)
    return judge.latest.passed
      ? { text: "已撤回", tone: "neutral" }
      : { text: "测试没过", tone: "danger" };
  if (judge.usable.old) return { text: "旧判定器", tone: "neutral" };
  // None others may use yet (§17); the row says what lets them.
  if (judge.uses?.others === null)
    return { text: "别人暂时用不了", tone: "warning" };
  if (judge.outdated) return { text: "过时", tone: "neutral" };
  if (judge.featured !== null) return { text: "精选", tone: "gold" };
  if (!judge.listed) return { text: "没加入广场", tone: "neutral" };
  return null;
}

/** Why 发红包 takes an older version than the last one deployed. */
const passedOver = (latest: NonNullable<MyJudge["latest"]>) =>
  latest.old
    ? "是按旧规则写的"
    : latest.held
      ? "用的新写法还没有开放"
      : latest.passed
        ? "已撤回"
        : "测试没过";

/**
 * 第 3 版 · 开放过 2 个红包; when 发红包 takes an older one, why:
 * 第 3 版测试没过，发红包时用第 2 版 · 开放过 2 个红包
 */
function lineOf({ latest, usable, takenDown, opened }: MyJudge) {
  if (!latest) return null;
  const version =
    usable && usable.n < latest.n && !takenDown
      ? `第 ${latest.n} 版${passedOver(latest)}，发红包时用第\u00a0${usable.n}\u00a0版`
      : `第 ${latest.n} 版`;
  return {
    version,
    used:
      opened > 0 ? `开放过 ${formatCount(opened)} 个红包` : "还没开放过红包",
  };
}

function MyJudgeRow({ judge }: { judge: MyJudge }) {
  const standing = standingOf(judge);
  const line = lineOf(judge);
  const beside = judge.uses && ownUseWords(judge.uses);
  return (
    <li>
      <Squircle radius={radius.row}>
        <Link
          to="/judges/$judgeId"
          params={{ judgeId: judge.id }}
          className="press flex w-full items-center gap-3.5 p-3 text-left hover:bg-fill-2"
        >
          <JudgeMark />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-base font-medium text-ink">
                {judge.name}
              </span>
              {standing && (
                <StatusChip tone={standing.tone}>{standing.text}</StatusChip>
              )}
            </span>
            {judge.description && (
              <span className="truncate text-sm text-ink-2">
                {judge.description}
              </span>
            )}
            {line && (
              // Breaks between its two halves, not inside the second.
              <span className="text-xs text-ink-3">
                {line.version}
                {"\u00a0· "}
                <span className="inline-block">{line.used}</span>
              </span>
            )}
            {beside && <span className="text-xs text-ink-2">{beside}</span>}
          </span>
          <ChevronRight
            className="size-5 shrink-0 text-ink-3"
            aria-hidden="true"
          />
        </Link>
      </Squircle>
    </li>
  );
}

/** Grey cards where the 判定器 go, while a tab is read first. */
function CardsSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-3"
    >
      {[0, 1, 2].map((card) => (
        <Bone key={card} className="h-48 w-full" radius={radius.card} />
      ))}
    </div>
  );
}

export function JudgesView() {
  const identity = useIdentity();
  if (!identity.ready) return <PageSkeleton />;
  return <Square userId={identity.user?.id ?? null} />;
}

function Square({ userId }: { userId: string | null }) {
  const navigate = useNavigate();
  const { openAccount } = useOmniboxController();
  const tabs: Tab[] = userId
    ? ["featured", "all", "mine"]
    : ["featured", "all"];
  // 大家做的 first (2026-10-30, the user); 发红包's dialog opens on 精选.
  const [tab, setTab] = useSearchChoice<Tab>("tab", "all", tabs);
  const [sort, setSort] = useSearchChoice<Sort>("sort", "recent", [
    "recent",
    "used",
  ]);
  const featured = useSquareJudges(
    userId,
    "featured",
    "recent",
    tab === "featured",
  );
  const all = useSquareJudges(userId, "all", sort, tab === "all");
  const mine = useMyJudges(userId, tab === "mine");
  const square = tab === "all" ? all : featured;
  const cards = square.data?.pages.flatMap((page) => page.items) ?? [];
  // The shown tab's own batches load as its end comes near (10 A2).
  const list = useQueryLazyList({
    hasNextPage: square.hasNextPage,
    isFetchingNextPage: square.isFetchingNextPage,
    isFetchNextPageError: square.isFetchNextPageError,
    fetchNextPage: square.fetchNextPage,
    pageCount: square.data?.pages.length ?? 0,
  });
  const shown = tab === "mine" ? mine : square;
  const own = mine.data ?? [];
  const place =
    10 * tabs.indexOf(tab) + (tab === "all" && sort === "used" ? 1 : 0);
  // The first rows come up in turn; another tab's slide in (11-motion §2, §3).
  const arriving = useArrivingRows(shown.data !== undefined);
  return (
    // The title and the tabs stay once shown; each tab loads in place.
    <PageLoad load={queryLoad(shown)} frame>
      <Page width="wide">
        <PageHeader
          refreshable
          title="判定器广场"
          description="挑一个判定器，填几项参数就能发红包。"
          actions={
            userId ? (
              <ButtonLink
                href="/judges/new"
                onGo={() => void navigate({ to: "/judges/new" })}
              >
                自己写一个
              </ButtonLink>
            ) : (
              <Button variant="quiet" size="sm" onClick={openAccount}>
                自己写一个
              </Button>
            )
          }
        />
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <Segmented
            label="判定器"
            value={tab}
            onChange={setTab}
            options={[
              { value: "featured", label: "站长精选" },
              { value: "all", label: "大家做的" },
              ...(userId ? [{ value: "mine" as const, label: "我的" }] : []),
            ]}
          />
          {tab === "all" && (
            <Segmented
              label="排序"
              size="sm"
              value={sort}
              onChange={setSort}
              options={[
                { value: "recent", label: "最近" },
                { value: "used", label: "用得最多" },
              ]}
            />
          )}
        </div>
        {tab === "mine" ? (
          <ResultLoad
            id={`mine:${own.length === 0 ? "empty" : "rows"}`}
            place={place}
            load={resultOf(mine)}
          >
            {own.length === 0 ? (
              <EmptyNote
                title="还没有判定器"
                text="点右上的“自己写一个”，部署以后就在这里。"
              />
            ) : (
              <Panel as="ul" className={cn("grid gap-0.5 p-1.5", arriving)}>
                {own.map((judge) => (
                  <MyJudgeRow key={judge.id} judge={judge} />
                ))}
              </Panel>
            )}
          </ResultLoad>
        ) : (
          <ResultLoad
            id={`${tab}:${tab === "all" ? sort : ""}:${cards.length === 0 ? "empty" : "cards"}`}
            place={place}
            load={resultOf(square)}
            skeleton={<CardsSkeleton />}
          >
            {cards.length === 0 ? (
              tab === "featured" ? (
                <EmptyNote
                  title="还没有精选的判定器"
                  action={
                    <Button
                      variant="quiet"
                      size="sm"
                      onClick={() => setTab("all")}
                    >
                      看看大家做的
                    </Button>
                  }
                />
              ) : (
                <EmptyNote
                  title="广场上还没有判定器"
                  text="在自己的判定器页点“编辑”，打开“加入判定器广场”；开放过红包以后就在这里。"
                />
              )
            ) : (
              <>
                <ul
                  className={cn(
                    "grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-3",
                    arriving,
                  )}
                >
                  {cards.map((judge) => (
                    <li key={judge.id}>
                      <SquareJudgeCard
                        judge={judge}
                        signedIn={Boolean(userId)}
                      />
                    </li>
                  ))}
                </ul>
                <LazyListEnd list={list} done={`共 ${cards.length} 个`} />
              </>
            )}
          </ResultLoad>
        )}
      </Page>
    </PageLoad>
  );
}
