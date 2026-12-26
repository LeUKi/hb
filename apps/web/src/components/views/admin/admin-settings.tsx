import type { AdminSettingsSummary } from "@hb/contracts";
import { Link, useRouterState } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useAdminSettingsSummary,
  useSettingsSaved,
} from "../../../lib/admin-settings";
import { cn } from "../../../lib/cn";
import { useMiniSettings } from "../../../lib/notices";
import { usePersonalTokenAdmin } from "../../../lib/personal-tokens";
import type { AdminSearch } from "../../../router";
import { NamedBesideContext, Panel } from "../../page/page";
import { Bone, ResultLoad, resultOf } from "../../page/page-state";
import { LeaveGuard } from "../../shell/leave-guard";
import { useSearchStep } from "../../shell/use-search-choice";
import { useWindowInfo } from "../../shell/window-info";
import { Button } from "../../ui/button";
import { MorphLabel } from "../../ui/morph-label";
import { RevealInline } from "../../ui/reveal";
import { radius, Squircle } from "../../ui/squircle";
import { AttemptLimitsSection } from "./admin-attempt-limits";
import {
  BalanceSettingsSection,
  HongbaoSettingsSection,
  PayoutSettingsSection,
  PlatformAppSection,
  verificationText,
} from "./admin-balance-settings";
import { AdminFrame } from "./admin-frame";
import type { AdminListPath } from "./admin-links";
import { MiniSettingsSection } from "./admin-mini";
import { NoticePaceSection } from "./admin-notice-pace";
import { PersonalTokensAdminSection } from "./admin-personal-tokens";
import { SettingsPartContext } from "./admin-settings-form";
import { ShareQuotaSection } from "./admin-share-quota";

/** How a group stands now, in a few words; `bad`: something to see to. */
type State = string | { text: string; bad: true };

type SettingsPart = {
  /** In the address, `?part=`. */
  id: string;
  /** Also the title of its section, which is shown once (page.tsx). */
  label: string;
  state?: (now: AdminSettingsSummary) => State;
  content: ReactNode;
};

/** "都开着", or which of these are off. */
function switches(on: Record<string, boolean>): string {
  const off = Object.keys(on).filter((name) => !on[name]);
  if (off.length === 0) return "都开着";
  return off.length === Object.keys(on).length
    ? "都关着"
    : `关着：${off.join("、")}`;
}

const onOff = (on: boolean) => (on ? "开着" : "关着");

/**
 * The groups, in their order on the page. Another one is a line here: its
 * section reads and saves on its own, and need not know about the others.
 */
const parts: SettingsPart[] = [
  {
    id: "balance",
    label: "🐟额",
    // 转入对所有人开放 is a choice of who, not something left off.
    state: ({ balance }) =>
      switches({
        转入: balance.topupEnabled,
        转出: balance.withdrawEnabled,
        转账: balance.transferEnabled,
      }),
    content: <BalanceSettingsSection />,
  },
  {
    id: "hongbao",
    label: "红包和打赏",
    state: ({ balance }) =>
      switches({
        "🐟额红包": balance.hongbaoEnabled,
        加注: balance.raiseEnabled,
        附带网页: balance.pageEnabled,
        打赏: balance.tipEnabled,
        免密打赏: balance.tipPasswordFreeEnabled,
      }),
    content: <HongbaoSettingsSection />,
  },
  {
    id: "payout",
    label: "收款账户",
    state: ({ balance }) =>
      switches({
        验证账户: balance.creditVerifyEnabled,
        "转入🐟额": balance.claimConvertEnabled,
      }),
    content: <PayoutSettingsSection />,
  },
  {
    id: "app",
    label: "平台应用",
    state: ({ platformApp }) =>
      platformApp === null
        ? "还没有建"
        : platformApp === "rejected"
          ? { text: verificationText.rejected, bad: true }
          : verificationText[platformApp],
    content: <PlatformAppSection />,
  },
  {
    id: "claim",
    label: "口令尝试间隔",
    state: ({ attempts }) =>
      `首页 ${attempts.homeIntervalSeconds} 秒，红包页 ${attempts.activityIntervalSeconds} 秒`,
    content: <AttemptLimitsSection />,
  },
  {
    id: "share",
    label: "发放份数",
    state: ({ shareQuota }) =>
      shareQuota.enabled ? `每周 ${shareQuota.weeklyShares} 份` : "不限制",
    content: <ShareQuotaSection />,
  },
  {
    id: "notice",
    label: "私信通知",
    state: ({ noticePace }) => `两封之间隔 ${noticePace.anyGapSeconds} 秒`,
    content: <NoticePaceSection />,
  },
  {
    id: "mini",
    label: "社区小程序",
    state: ({ mini }) => {
      const notices = `通知${onOff(mini.noticesOn)}`;
      return mini.board ? `${notices}，${mini.board} 条公告` : notices;
    },
    content: <MiniPart />,
  },
  {
    id: "tokens",
    label: "个人令牌",
    state: ({ personalTokens }) => onOff(personalTokens.enabled),
    content: <TokensPart />,
  },
];

/** Switches that are on a page of their own, and how they stand. */
const elsewhere: {
  label: string;
  to: AdminListPath;
  search?: AdminSearch;
  state: (now: AdminSettingsSummary) => State;
}[] = [
  {
    label: "判定器",
    to: "/admin/judge",
    search: { part: "settings" },
    state: ({ judge }) =>
      switches({ 代码判定红包: judge.enabled, 联网: judge.networkEnabled }),
  },
  {
    label: "三方积分",
    to: "/admin/points",
    state: ({ points }) => onOff(points.enabled),
  },
];

/** A group with a form of its own was saved: the list beside it says so too. */
function useListFollows(version: number | undefined) {
  const settled = useSettingsSaved();
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current !== undefined && seen.current !== version) settled();
    seen.current = version;
  });
}

/** 社区小程序 shows nothing until it is read, like 个人令牌 below. */
function MiniPart() {
  const query = useMiniSettings();
  useListFollows(query.data?.settings.version);
  return (
    <ResultLoad id="mini" load={resultOf(query)}>
      <MiniSettingsSection />
    </ResultLoad>
  );
}

/**
 * 个人令牌 keeps its own form (admin-personal-tokens.tsx) and shows nothing
 * until it is read: the bars and 重试 meanwhile are here.
 */
function TokensPart() {
  const query = usePersonalTokenAdmin();
  useListFollows(query.data?.settings.version);
  return (
    <ResultLoad id="tokens" load={resultOf(query)}>
      <PersonalTokensAdminSection />
    </ResultLoad>
  );
}

const rowClass =
  "flex w-full items-center gap-2 px-3 py-2.5 text-left transition-colors";

/** A row of the list: the group's name, and how it stands under it. */
function RowText({
  label,
  state,
  loading,
  unsaved = false,
  chevron,
}: {
  label: string;
  state: State | null;
  loading: boolean;
  unsaved?: boolean;
  chevron: boolean;
}) {
  const text = typeof state === "string" ? state : state?.text;
  return (
    <>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-sm font-medium text-ink">{label}</span>
          <RevealInline show={unsaved}>
            <span className="text-xs text-warning">没保存</span>
          </RevealInline>
        </span>
        {/* Its line keeps its height while it is read, and if it is not. */}
        <span
          className={cn(
            "block min-h-4 text-xs leading-4",
            typeof state === "object" && state?.bad
              ? "text-danger"
              : "text-ink-3",
          )}
        >
          {text ? (
            <MorphLabel fit={false}>
              <span className="truncate">{text}</span>
            </MorphLabel>
          ) : loading ? (
            <span className="flex h-4 items-center" aria-hidden="true">
              <Bone className="h-2.5 w-20" />
            </span>
          ) : null}
        </span>
      </span>
      {chevron && (
        <ChevronRight
          className="size-4 shrink-0 text-ink-3"
          aria-hidden="true"
        />
      )}
    </>
  );
}

/** Where 网站设置's list stays as the group beside it scrolls, in px. */
const STICKY_TOP = 16;

/**
 * /admin/settings 网站设置 (redesign/07 §10): everything the 站长 can
 * change about the site, in groups of a screen each. Wide, their list is on
 * the left with how each stands; on a phone the list comes first and a
 * group opens over it. The group is in the address (`?part=`).
 *
 * Each group reads and saves on its own. One opened stays mounted while
 * another is shown, so what was typed in it is still there; the list marks
 * it, and leaving the page asks once for all of them.
 */
export function AdminSettings() {
  const { roomy } = useWindowInfo();
  const step = useSearchStep("part");
  // Read live, so Back moves between groups; a page on its way out keeps
  // the one it shows.
  const here = useRouterState({
    select: (state) => state.location.pathname === "/admin/settings",
  });
  const chosen = parts.find(({ id }) => id === step.value)?.id ?? null;
  const last = useRef(chosen);
  if (here) last.current = chosen;
  const current = last.current ?? (roomy ? (parts[0]?.id ?? null) : null);

  const [opened, setOpened] = useState<readonly string[]>([]);
  if (current && !opened.includes(current)) setOpened([...opened, current]);

  const [unsaved, setUnsaved] = useState<readonly string[]>([]);
  const mark = useMemo(
    () =>
      new Map(
        parts.map(({ id }) => [
          id,
          (on: boolean) =>
            setUnsaved((ids) =>
              on === ids.includes(id)
                ? ids
                : on
                  ? [...ids, id]
                  : ids.filter((item) => item !== id),
            ),
        ]),
      ),
    [],
  );

  // Another group starts from its top: from where the list is held while
  // the page is scrolled down, so the list does not move under the pointer.
  const area = useRef<HTMLDivElement>(null);
  const before = useRef(current);
  useLayoutEffect(() => {
    if (before.current === current) return;
    before.current = current;
    const scroller = area.current?.closest(".view-scroll");
    if (!area.current || !scroller) return;
    const past =
      area.current.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      Number.parseFloat(getComputedStyle(scroller).paddingTop) -
      STICKY_TOP;
    if (past < 0) scroller.scrollTop += past;
  }, [current]);

  const summary = useAdminSettingsSummary();
  const now = summary.data;
  const loading = !now && !summary.isError;
  const choose = (id: string) => {
    if (id === current) return;
    if (roomy) step.choose(id);
    else step.open(id);
  };
  const names = parts
    .filter(({ id }) => unsaved.includes(id))
    .map(({ label }) => label);

  return (
    <AdminFrame>
      <LeaveGuard
        when={names.length > 0}
        message={`${names.join("、")}改过还没有保存，离开后会丢失。`}
      />
      <div
        ref={area}
        className={cn(
          "grid grid-cols-[minmax(0,1fr)] items-start gap-6",
          roomy && "grid-cols-[15rem_minmax(0,1fr)]",
        )}
      >
        {(roomy || current === null) && (
          <nav
            aria-label="设置分组"
            className={cn(
              roomy &&
                "sticky top-4 max-h-[calc(100cqh-var(--bar-h)-2rem)] overflow-y-auto overscroll-contain",
            )}
          >
            <Panel className="grid gap-0.5 p-1.5">
              {parts.map((part) => (
                <Squircle key={part.id} radius={radius.row}>
                  <button
                    type="button"
                    aria-current={part.id === current ? "true" : undefined}
                    onClick={() => choose(part.id)}
                    className={cn(
                      rowClass,
                      part.id === current
                        ? "bg-[color-mix(in_srgb,var(--color-raised),#fff_10%)]/80"
                        : "hover:bg-fill-2",
                    )}
                  >
                    <RowText
                      label={part.label}
                      state={now && part.state ? part.state(now) : null}
                      loading={loading}
                      unsaved={unsaved.includes(part.id)}
                      chevron={!roomy}
                    />
                  </button>
                </Squircle>
              ))}
              <p className="px-3 pt-3 pb-1 text-xs text-ink-3">在别的页里改</p>
              {elsewhere.map((item) => (
                <Squircle key={item.to} radius={radius.row}>
                  <Link
                    to={item.to}
                    search={item.search ?? {}}
                    className={cn(rowClass, "hover:bg-fill-2")}
                  >
                    <RowText
                      label={item.label}
                      state={now ? item.state(now) : null}
                      loading={loading}
                      chevron
                    />
                  </Link>
                </Squircle>
              ))}
            </Panel>
          </nav>
        )}
        <div className={cn("grid gap-3", current === null && "hidden")}>
          {!roomy && (
            <div>
              <Button
                variant="quiet"
                size="sm"
                className="gap-1"
                onClick={step.close}
              >
                <ChevronLeft aria-hidden="true" />
                所有设置
              </Button>
            </div>
          )}
          {parts.map(
            (part) =>
              opened.includes(part.id) && (
                <Part
                  key={part.id}
                  part={part}
                  shown={part.id === current}
                  named={roomy}
                  unsaved={mark.get(part.id)}
                />
              ),
          )}
        </div>
      </div>
    </AdminFrame>
  );
}

function Part({
  part,
  shown,
  named,
  unsaved = () => {},
}: {
  part: SettingsPart;
  shown: boolean;
  /** Its name is in the list beside it. */
  named: boolean;
  unsaved?: (on: boolean) => void;
}) {
  const context = useMemo(() => ({ shown, unsaved }), [shown, unsaved]);
  return (
    <SettingsPartContext.Provider value={context}>
      <NamedBesideContext.Provider value={named ? part.label : null}>
        {/* Coming back into view, it fades in again. */}
        <div
          hidden={!shown}
          className="animate-[page-arrive_0.2s_ease-out] motion-reduce:animate-none"
        >
          {part.content}
        </div>
      </NamedBesideContext.Provider>
    </SettingsPartContext.Provider>
  );
}
