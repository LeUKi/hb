import type { AmountUnit } from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { ChevronRight, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import {
  type PayoutTotals,
  type PointsTrendDay,
  useOwnPointsTrend,
  type useRecordsOverview,
} from "../../lib/points";
import { fullAmountText, shownAmount } from "../../lib/units";
import { Panel } from "../page/page";
import { Bone } from "../page/page-state";
import { Button } from "../ui/button";
import { type DayColumn, DayColumns } from "../ui/day-columns";
import { RollingText } from "../ui/morph-label";
import { Swap } from "../ui/reveal";
import { Squircle } from "../ui/squircle";

// 发放记录's top (docs/third-party-points-design.md §7): 今天 beside 近 7 天,
// each how much went out over a bar of how its payouts ended, and under
// them the issuer's own 近 14 天走势.

type Span = PayoutTotals["today"];

// The trend's two (dataviz slots 1–2), and a grey for what is under way.
const colors = {
  confirmed: "var(--chart-1)",
  waiting: "var(--color-ink-3)",
  failed: "var(--chart-2)",
} as const;
const states = ["confirmed", "waiting", "failed"] as const;

/** Payouts by how they stand: a part never thinner than 3px, 2px between. */
function StateBar({ span }: { span: Span }) {
  const some = states.filter((state) => span[state].count > 0);
  return (
    <Squircle radius={3}>
      <div aria-hidden="true" className="flex h-1.5 gap-0.5">
        {some.length === 0 ? (
          <span className="flex-1 bg-fill-2" />
        ) : (
          some.map((state) => (
            <span
              key={state}
              style={{
                flex: `${span[state].count} 0 0`,
                minWidth: 3,
                background: colors[state],
              }}
            />
          ))
        )}
      </div>
    </Squircle>
  );
}

function Part({
  state,
  children,
}: {
  state: keyof typeof colors;
  children: ReactNode;
}) {
  return (
    <span className="flex gap-1.5">
      <span
        aria-hidden="true"
        className="mt-1 size-2 shrink-0 rounded-[2px]"
        style={{ background: colors[state] }}
      />
      <span className="flex flex-wrap gap-x-1">{children}</span>
    </span>
  );
}

/** The share of ended payouts that failed: "占 5%", "不到 1%". */
function failedPart({ confirmed, failed }: Span) {
  const share = (failed.count / (failed.count + confirmed.count)) * 100;
  return share < 1 ? "不到 1%" : `占 ${Math.round(share)}%`;
}

function SpanCell({
  title,
  span,
  unit,
  onFailed,
}: {
  title: string;
  span: Span;
  unit: AmountUnit;
  /** Opens the list its failed payouts are in; none for 今天. */
  onFailed?: () => void;
}) {
  // The share goes under the count where half a phone has no room for both.
  const failed = span.failed.count > 0 && (
    <Part state="failed">
      <span>发放失败 {formatCount(span.failed.count)} 笔</span>
      <span>{failedPart(span)}</span>
    </Part>
  );
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <h2 className="text-sm text-ink-3">{title}</h2>
      {/* The unit goes under a figure too wide for half a phone. */}
      <p
        className="flex flex-wrap items-baseline gap-x-1 text-ink"
        title={fullAmountText(span.confirmed.amountMinor, unit)}
      >
        <span className="text-xl font-semibold tabular-nums">
          <RollingText
            text={shownAmount(span.confirmed.amountMinor, unit).text}
          />
        </span>
        <span className="text-sm">{unit.unit}</span>
      </p>
      <StateBar span={span} />
      <div className="grid justify-items-start gap-0.5 text-xs text-ink-2 tabular-nums">
        <Part state="confirmed">
          已发放 {formatCount(span.confirmed.count)} 笔
        </Part>
        {span.waiting.count > 0 && (
          <Part state="waiting">
            处理中 {formatCount(span.waiting.count)} 笔
          </Part>
        )}
        {failed &&
          (onFailed ? (
            <button
              type="button"
              onClick={onFailed}
              // Taller to press than it looks.
              className="-my-1.5 flex py-1.5 text-left text-ink underline-offset-2 hover:underline"
            >
              {failed}
              <ChevronRight
                className="mt-px -mr-1 size-3.5 shrink-0 text-ink-3"
                aria-hidden="true"
              />
            </button>
          ) : (
            failed
          ))}
      </div>
    </div>
  );
}

const cells = "grid grid-cols-2 gap-x-4 @wide/window:gap-x-8";

/**
 * The sums, read with 要处理的. Their first read failed: nothing here while
 * that list is under them, saying so with 重试 for both; over another tab
 * this says it for itself.
 */
export function PayoutTotalsPanel({
  overview,
  unit,
  listShown,
  onFailed,
  trend,
}: {
  overview: ReturnType<typeof useRecordsOverview>;
  unit: AmountUnit;
  /** 要处理的, read with the sums, is the list under them. */
  listShown: boolean;
  onFailed: () => void;
  trend?: ReactNode;
}) {
  const totals = overview.data?.totals;
  const failed = !totals && overview.isError;
  if (failed && listShown) return null;
  return (
    <Panel className="flex flex-col gap-4 p-4">
      <Swap id={totals ? "totals" : failed ? "failed" : "loading"}>
        {totals ? (
          <div className={cells}>
            <SpanCell title="今天" span={totals.today} unit={unit} />
            <SpanCell
              title="近 7 天"
              span={totals.week}
              unit={unit}
              onFailed={onFailed}
            />
          </div>
        ) : failed ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-ink-2">
            <span role="alert">合计读取失败</span>
            <Button
              size="sm"
              variant="quiet"
              onClick={() => void overview.refetch()}
            >
              <RotateCw aria-hidden="true" />
              重试
            </Button>
          </div>
        ) : (
          <div aria-hidden="true" className={cells}>
            {["today", "week"].map((key) => (
              <div key={key} className="grid content-start gap-1.5">
                <Bone className="my-[3px] h-3.5 w-12" />
                <Bone className="my-1 h-5 w-24 max-w-full" radius={5} />
                <Bone className="h-1.5 w-full" radius={3} />
                <Bone className="my-0.5 h-3 w-20" />
              </div>
            ))}
          </div>
        )}
      </Swap>
      {trend}
    </Panel>
  );
}

const dayLabel = (at: number) => {
  const date = new Date(at);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
};

const trendColumn = (day: PointsTrendDay): DayColumn => ({
  key: String(day.day),
  label: dayLabel(day.day),
  values: [day.confirmed, day.failed],
  text:
    day.confirmed + day.failed === 0
      ? "没有发放"
      : `已发放 ${formatCount(day.confirmed)} 笔，发放失败 ${formatCount(day.failed)} 笔${
          day.averageMs === null ? "" : `，接口平均 ${day.averageMs} 毫秒`
        }`,
});

/** 近 14 天走势, on the issuer's own page (the 站长 has it on its detail). */
export function OwnTrend({
  userId,
  systemId,
}: {
  userId: string;
  systemId: string;
}) {
  const query = useOwnPointsTrend(userId, systemId);
  const days = query.data?.trend;
  return (
    <div className="border-line border-t pt-4">
      <Swap id={days ? "trend" : query.isError ? "failed" : "loading"}>
        {days ? (
          <div className="grid gap-1.5">
            <span className="text-sm text-ink-2">近 14 天发放</span>
            <DayColumns
              days={days.map(trendColumn)}
              series={[
                { key: "confirmed", label: "已发放", color: colors.confirmed },
                { key: "failed", label: "发放失败", color: colors.failed },
              ]}
              label="近 14 天，每天已发放和发放失败几笔"
              className="h-20"
              empty="近 14 天没有发放。"
            />
          </div>
        ) : query.isError ? (
          <p className="text-sm text-ink-3">近 14 天走势读取失败。</p>
        ) : (
          // As tall as the chart: 20 + 16 + 80 + 16 and the gaps.
          <div aria-hidden="true" className="grid h-37.5 content-start gap-2">
            <Bone className="my-0.5 h-4 w-24" />
            <Bone className="mt-5 h-20 w-full" radius={5} />
          </div>
        )}
      </Swap>
    </div>
  );
}
