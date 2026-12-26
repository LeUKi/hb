import type {
  AdminBalanceDay,
  AdminBalanceOverview,
  AdminLedgerCheck,
  LedgerPart,
} from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { AlertTriangle, Clock } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import {
  useBalanceFlow,
  type useBalanceOverview,
  useLedgerCheck,
} from "../../../lib/admin-balance";
import { clockLabel } from "../../../lib/roster-time";
import { Callout, Panel } from "../../page/page";
import { Bone } from "../../page/page-state";
import { useWindowInfo } from "../../shell/window-info";
import { Button } from "../../ui/button";
import {
  type DayColumn,
  DayColumns,
  type DaySeries,
} from "../../ui/day-columns";
import { Fish, fishText } from "../../ui/fish";
import { Reveal } from "../../ui/reveal";
import { Squircle } from "../../ui/squircle";
import { AdminLink, UserLink } from "./admin-links";

const dayFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "long",
  day: "numeric",
});

type AppStatus = NonNullable<AdminBalanceOverview["platformApp"]>["status"];

/** The platform app when 转入 and 转出 cannot go through it, and why. */
const appText: Record<
  Exclude<AppStatus, "passed"> | "none",
  { title: string; text: string }
> = {
  none: {
    title: "还没有平台应用",
    text: "转入和转出都要先配好平台应用。",
  },
  unverified: {
    title: "平台应用的密钥还没检查过",
    text: "检查通过以前，转入和转出先停着。",
  },
  checking: {
    title: "正在检查平台应用的密钥",
    text: "检查通过以前，转入和转出先停着。",
  },
  unavailable: {
    title: "没连上 Credit 站，平台应用的密钥没检查完",
    text: "转入和转出先停着，过一会儿去重新检查。",
  },
  rejected: {
    title: "Credit 站拒绝了平台应用的密钥",
    text: "转入和转出先停着，要换一个能用的密钥。",
  },
};

function PlatformAppNote({ status }: { status: AppStatus | "none" }) {
  if (status === "passed") return null;
  const { title, text } = appText[status];
  return (
    <Callout
      tone={status === "checking" ? "neutral" : "warning"}
      icon={status === "checking" ? Clock : AlertTriangle}
      title={title}
    >
      {text}
      <AdminLink to="/admin/settings" search={{ part: "app" }}>
        去设置
      </AdminLink>
    </Callout>
  );
}

const ledgerText: Record<LedgerPart, string> = {
  account: "可用、锁定和明细",
  withdrawal: "转出",
  hongbao: "🐟额红包",
  raise: "加注",
  claim: "领到的🐟",
  transfer: "转账",
  conversion: "奖励转入",
};

/** One place that does not add up, opened where it can be looked at. */
function LedgerItem({
  kind,
  item,
}: {
  kind: LedgerPart;
  item: AdminLedgerCheck["parts"][number]["items"][number];
}) {
  if (kind === "account") return <UserLink id={item.id} name={item.label} />;
  if (kind === "withdrawal" || kind === "transfer")
    return (
      <AdminLink
        to="/admin/balance"
        search={{
          status: kind === "withdrawal" ? "withdrawals" : "transfers",
          id: item.id,
        }}
      >
        给 {item.label} 的这笔
      </AdminLink>
    );
  return (
    <AdminLink to="/admin/activities" search={{ id: item.id }}>
      {item.label}
    </AdminLink>
  );
}

function LedgerNote({ check }: { check: AdminLedgerCheck }) {
  return (
    <Callout
      tone="danger"
      icon={AlertTriangle}
      title={`账目有 ${formatCount(check.count)} 处对不上`}
    >
      <div className="grid gap-1.5">
        <p>
          这不该发生。先
          <AdminLink to="/admin/settings" search={{ part: "balance" }}>
            去设置
          </AdminLink>
          关掉转入和转出，再一处一处查。
        </p>
        <ul className="grid gap-1">
          {check.parts.map((part) => (
            <li key={part.kind} className="[overflow-wrap:anywhere]">
              {ledgerText[part.kind]} {formatCount(part.count)} 处：
              {part.items.map((item, index) => (
                <span key={item.id}>
                  {index > 0 && "、"}
                  <LedgerItem kind={part.kind} item={item} />
                </span>
              ))}
              {part.count > part.items.length && " 等"}
            </li>
          ))}
        </ul>
      </div>
    </Callout>
  );
}

/** 对账, said on one line; what does not add up is over the card. */
function LedgerLine({ query }: { query: ReturnType<typeof useLedgerCheck> }) {
  return (
    <span className="inline-flex min-h-6 items-center gap-1">
      {query.isFetching ? (
        "正在对账…"
      ) : query.isError ? (
        <>
          对账没有完成。
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void query.refetch()}
          >
            再对一次
          </Button>
        </>
      ) : query.data ? (
        query.data.count === 0 ? (
          `账目都对得上，${clockLabel(query.data.checkedAt)} 对过`
        ) : (
          `账目有 ${formatCount(query.data.count)} 处对不上，${clockLabel(query.data.checkedAt)} 对过`
        )
      ) : null}
    </span>
  );
}

/** Where the 🐟 kept for everyone is: one bar, and each part's number. */
function HeldBar({ data }: { data: AdminBalanceOverview }) {
  const parts = [
    {
      key: "available",
      label: "可用",
      minor: data.availableMinor,
      color: "var(--chart-1)",
    },
    {
      key: "hongbao",
      label: "在红包里",
      minor: data.hongbaoMinor,
      color: "var(--chart-2)",
    },
    {
      key: "sending",
      label:
        data.sending.count > 0
          ? `转出中 ${formatCount(data.sending.count)} 笔`
          : "转出中",
      minor: data.sending.minor,
      color: "var(--color-ink-3)",
    },
  ];
  return (
    <div className="grid gap-2.5">
      <Squircle radius={3}>
        <span
          aria-hidden="true"
          className="flex h-1.5 gap-px overflow-hidden bg-fill-2"
        >
          {parts.map(
            (part) =>
              part.minor > 0 && (
                <span
                  key={part.key}
                  className="block h-full min-w-1"
                  style={{ flex: `${part.minor} 0 0`, background: part.color }}
                />
              ),
          )}
        </span>
      </Squircle>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(6rem,1fr))] gap-x-2 gap-y-3">
        {parts.map((part) => (
          <div key={part.key} className="grid gap-0.5">
            <dt className="flex items-center gap-1.5 text-xs text-ink-3">
              <span
                aria-hidden="true"
                className="size-2.5 shrink-0 rounded-[3px]"
                style={{ background: part.color }}
              />
              {part.label}
            </dt>
            <dd className="text-sm font-medium text-ink @wide/window:text-base">
              <Fish minor={part.minor} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const sumOf = (
  days: AdminBalanceDay[],
  kind: Exclude<keyof AdminBalanceDay, "day">,
) =>
  days.reduce(
    (sum, day) => ({
      count: sum.count + day[kind].count,
      minor: sum.minor + day[kind].minor,
    }),
    { count: 0, minor: 0 },
  );

const IN: DaySeries[] = [
  { key: "topups", label: "转入", color: "var(--chart-1)" },
  { key: "conversions", label: "奖励转入", color: "var(--chart-2)" },
];
const OUT: DaySeries[] = [
  { key: "withdrawals", label: "转出", color: "var(--chart-1)" },
];

/** One way of the flow: its total over the days, and a column for each. */
function FlowChart({
  title,
  minor,
  label,
  series,
  days,
  max,
  empty,
}: {
  title: string;
  /** Null until read. */
  minor: number | null;
  label: string;
  series: DaySeries[];
  days: DayColumn[];
  max: number;
  empty: string;
}) {
  return (
    <div className="grid min-w-0 content-start gap-2">
      <p className="flex min-h-6 items-baseline justify-between gap-3 text-sm text-ink-2">
        {title}
        {minor === null ? (
          <Bone className="h-3 w-20" />
        ) : (
          <Fish minor={minor} className="text-base font-medium text-ink" />
        )}
      </p>
      {/* Side by side, the legend's line is kept on both: the columns
          stand level. */}
      <div className="grid content-end @wide/window:min-h-[7.25rem]">
        <DayColumns
          className="h-16"
          label={label}
          series={series}
          days={days}
          max={max}
          empty={empty}
        />
      </div>
    </div>
  );
}

/** 最近 30 天: into 🐟额 from Credit, and out to it, on one scale. */
function Flow({ query }: { query: ReturnType<typeof useBalanceFlow> }) {
  const days = query.data?.days ?? [];
  const label = (day: AdminBalanceDay) => dayFormat.format(day.day);
  const [topups, conversions, withdrawals, transfers, added, deducted] = (
    [
      "topups",
      "conversions",
      "withdrawals",
      "transfers",
      "added",
      "deducted",
    ] as const
  ).map((kind) => sumOf(days, kind)) as [
    ReturnType<typeof sumOf>,
    ReturnType<typeof sumOf>,
    ReturnType<typeof sumOf>,
    ReturnType<typeof sumOf>,
    ReturnType<typeof sumOf>,
    ReturnType<typeof sumOf>,
  ];
  const max = Math.max(
    0,
    ...days.flatMap((day) => [
      day.topups.minor + day.conversions.minor,
      day.withdrawals.minor,
    ]),
  );
  const moves = ({ count, minor }: { count: number; minor: number }) =>
    `${formatCount(count)} 笔，${fishText(minor)} 🐟`;
  const empty = query.data
    ? "这 30 天没有。"
    : query.isError
      ? "没有读到。"
      : "正在读取…";
  // Neither changes what Credit owes: from one to another, or the 站长's.
  const inside = [
    transfers.count > 0 && `站内转账 ${moves(transfers)}`,
    added.count > 0 && `补加 ${moves(added)}`,
    deducted.count > 0 && `扣回 ${moves(deducted)}`,
  ].filter((text): text is string => Boolean(text));
  return (
    <section
      aria-label="最近 30 天的进出"
      className="grid gap-2 border-line border-t pt-3"
    >
      <div className="grid gap-x-8 gap-y-5 @wide/window:grid-cols-2">
        <FlowChart
          title="最近 30 天进来"
          minor={query.data ? topups.minor + conversions.minor : null}
          label="最近 30 天，每天转入多少🐟"
          series={IN}
          max={max}
          empty={empty}
          days={days.map((day) => ({
            key: String(day.day),
            label: label(day),
            values: [day.topups.minor, day.conversions.minor],
            text:
              [
                day.topups.count > 0 && `转入 ${moves(day.topups)}`,
                day.conversions.count > 0 &&
                  `奖励转入 ${moves(day.conversions)}`,
              ]
                .filter(Boolean)
                .join("；") || "没有",
          }))}
        />
        <FlowChart
          title="最近 30 天出去"
          minor={query.data ? withdrawals.minor : null}
          label="最近 30 天，每天转出多少🐟"
          series={OUT}
          max={max}
          empty={empty}
          days={days.map((day) => ({
            key: String(day.day),
            label: label(day),
            values: [day.withdrawals.minor],
            text:
              day.withdrawals.count > 0
                ? `转出 ${moves(day.withdrawals)}`
                : "没有",
          }))}
        />
      </div>
      <p className="flex min-h-6 items-center gap-1 text-xs text-ink-3 tabular-nums">
        {query.isError && !query.data ? (
          <>
            最近 30 天的进出没有读到。
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void query.refetch()}
            >
              重新读取
            </Button>
          </>
        ) : (
          inside.join("，")
        )}
      </p>
    </section>
  );
}

/**
 * 🐟额's 总览: what is kept for everyone and where it is, what came in and
 * went out in 30 days, and whether the ledger adds up. A 对账 that failed
 * or found something never keeps the page from showing. `brief`: it starts
 * as its first line, the lists under it being what one came for; 展开 has
 * the rest. What is wrong is over the card either way.
 */
export function BalanceSummary({
  data,
  paying,
  brief,
}: {
  data: ReturnType<typeof useBalanceOverview>["overview"]["data"];
  /** As of the last poll. */
  paying: AdminBalanceOverview["paying"] | undefined;
  brief: boolean;
}) {
  const ledger = useLedgerCheck();
  // Read with the page: there already when 展开 is pressed.
  const flow = useBalanceFlow();
  const { roomy } = useWindowInfo();
  /** Null until 展开 or 收起 is pressed. */
  const [pressed, setPressed] = useState<boolean | null>(null);
  const open = pressed ?? !brief;
  const restId = useId();
  if (!data) return null;
  const notes: { key: string; node: ReactNode }[] = [];
  if (data.recentTopupMinor > 0)
    notes.push({
      key: "recent",
      node: `近 14 天转入的 ${fishText(data.recentTopupMinor)} 🐟，对应的 LDC 可能还在 Credit 站等结算`,
    });
  if (data.negative.count > 0)
    notes.push({
      key: "negative",
      node: (
        <AdminLink
          to="/admin/users"
          search={{ fish: "negative" }}
          className="text-ink-2"
        >
          {formatCount(data.negative.count)} 人的可用是负数，合计{" "}
          {fishText(data.negative.minor)} 🐟
        </AdminLink>
      ),
    });
  if (paying && paying.count > 0)
    notes.push({
      key: "paying",
      node: `${formatCount(paying.count)} 笔转入正等付款`,
    });
  return (
    <div className="flex flex-col gap-3">
      <PlatformAppNote status={data.platformApp?.status ?? "none"} />
      <Reveal show={(ledger.data?.count ?? 0) > 0}>
        {ledger.data && <LedgerNote check={ledger.data} />}
      </Reveal>
      <Panel className="flex flex-col gap-3 p-5">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-10 @wide/window:grid-cols-[auto_minmax(0,1fr)_auto]">
          <div className="grid gap-0.5">
            <h2 className="text-sm text-ink-3">替大家存着</h2>
            <Fish
              minor={data.heldMinor}
              arrive
              className="text-2xl font-semibold text-ink"
            />
            {data.ownerMinor !== null && data.ownerMinor > 0 && (
              <p className="text-xs text-ink-3 tabular-nums">
                其中你自己的 {fishText(data.ownerMinor)} 🐟
              </p>
            )}
          </div>
          {roomy && <HeldBar data={data} />}
          <Button
            size="xs"
            variant="ghost"
            className="-mr-2 self-start"
            aria-expanded={open}
            aria-controls={restId}
            onClick={() => setPressed(!open)}
          >
            {open ? "收起" : "展开"}
          </Button>
        </div>
        <Reveal show={open}>
          <div id={restId} className="grid gap-3">
            {!roomy && <HeldBar data={data} />}
            <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-3 tabular-nums">
              {notes.map((note) => (
                <span key={note.key}>{note.node}</span>
              ))}
              <LedgerLine query={ledger} />
            </p>
            <Flow query={flow} />
          </div>
        </Reveal>
      </Panel>
    </div>
  );
}
