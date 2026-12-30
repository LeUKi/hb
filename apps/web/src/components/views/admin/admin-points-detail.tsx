// One 三方积分's detail in 网站管理 (docs/third-party-points-design.md §7),
// beside the list or in a dialog. In the order the 站长 needs it: the state
// and what can be done about it, the last 7 days, the way to its own pages
// (what waits there marked), then what it is, its calls, 用量 with 走势, and
// 下架 last. What is read on its own (用量) comes after everything that can
// be pressed, and keeps its height while it is read.
import { type AmountUnit, formatCount, POINTS_LIMITS } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { failureText } from "../../../lib/activities";
import { useOnePress } from "../../../lib/admin-points";
import { cn } from "../../../lib/cn";
import {
  type AdminPointsRow,
  failedShare,
  type PayoutQuality,
  type PointsTrendDay,
  statusWords,
  useAdminPointsActions,
  useAdminPointsUsage,
} from "../../../lib/points";
import { clockLabel } from "../../../lib/roster-time";
import { amountText } from "../../../lib/units";
import { Bone } from "../../page/page-state";
import { ConfirmDialog } from "../../shell/confirm-dialog";
import { Button } from "../../ui/button";
import { ButtonLink } from "../../ui/button-link";
import { type DayColumn, DayColumns } from "../../ui/day-columns";
import { Field, TextInput } from "../../ui/field";
import { PersonName } from "../../ui/person";
import { PointsCapsule } from "../../ui/points-mark";
import { radius, Squircle } from "../../ui/squircle";
import { StatusChip } from "../../ui/status-chip";
import { statusTones } from "../points-view";
import { DetailRetry, DetailRows } from "./admin-frame";
import { AdminLink } from "./admin-links";

/** "12%", or "—" with nothing ended. */
export const percent = (share: number | null) =>
  share === null ? "—" : `${Math.round(share * 100)}%`;

/** Resting after calls in a row with no answer (§6). */
export const resting = (row: AdminPointsRow) =>
  row.breakerUntil !== null && row.breakerUntil > Date.now();

/** Who paused it: the 站长, or the one who added it (they cannot undo the 站长's). */
const pausedByWords = (row: AdminPointsRow) =>
  `${row.pausedBy === "admin" ? "站长" : "添加的人"}${row.pausedAt ? ` ${clockLabel(row.pausedAt)} ` : ""}暂停的`;

/** 发放质量 (§17) in a line: through, and each failure by why. */
function qualityLine(quality: PayoutQuality) {
  const parts = [`到账 ${formatCount(quality.confirmed)} 笔`];
  if (quality.noRecipient)
    parts.push(`找不到收款人 ${formatCount(quality.noRecipient)} 笔`);
  if (quality.notAllowed)
    parts.push(`对方不让发 ${formatCount(quality.notAllowed)} 笔`);
  if (quality.otherFailed)
    parts.push(`其他失败 ${formatCount(quality.otherFailed)} 笔`);
  if (quality.waiting) parts.push(`处理中 ${formatCount(quality.waiting)} 笔`);
  return parts.join("，");
}

export function PointsDetail({ row }: { row: AdminPointsRow }) {
  const unit = { unit: row.unit, step: row.step };
  const base = `/admin/points/${encodeURIComponent(row.id)}`;
  const navigate = useNavigate();
  return (
    <div className="grid gap-4">
      <div className="grid gap-3">
        <div className="grid gap-1.5">
          <span className="flex flex-wrap items-center gap-2">
            <PointsCapsule name={row.name} />
            <b className="text-base text-ink">{row.issuerName}</b>
          </span>
          <span className="flex flex-wrap items-center gap-2">
            <StatusChip tone={statusTones[row.status]}>
              {statusWords[row.status]}
            </StatusChip>
            {row.status === "paused" && (
              <span className="text-xs text-ink-3">{pausedByWords(row)}</span>
            )}
            {row.status === "reviewing" && row.submittedAt && (
              <span className="text-xs text-ink-3">
                {clockLabel(row.submittedAt)} 提交
              </span>
            )}
            {row.failing && <StatusChip tone="warning">失败率高</StatusChip>}
            {resting(row) && (
              <StatusChip tone="danger">
                接口没回复，发放暂停到 {clockLabel(row.breakerUntil ?? 0)}
              </StatusChip>
            )}
          </span>
        </div>
        {row.status === "paused" && row.pauseReason && (
          <p className="text-sm text-ink-2">原因：{row.pauseReason}</p>
        )}
        {row.status === "reviewing" && (
          <ButtonLink
            href={`${base}/config`}
            onGo={() => void navigate({ href: `${base}/config` })}
            variant="primary"
            className="justify-self-start"
          >
            看设置并审核
          </ButtonLink>
        )}
        {(row.status === "online" || row.status === "paused") && (
          <PauseOrResume row={row} />
        )}
      </div>
      <Week quality={row.week} />
      <nav aria-label="这种积分的页面" className="grid">
        <PageLink
          href={`${base}/records`}
          label="发放记录"
          note={
            row.attention > 0
              ? `${formatCount(row.attention)} 笔结果不明`
              : undefined
          }
          hot={row.attention > 0}
        />
        <PageLink
          href={`${base}/changes`}
          label="文案改动"
          note={
            row.unseenChanges > 0
              ? `${formatCount(row.unseenChanges)} 处没看过`
              : undefined
          }
          hot={row.unseenChanges > 0}
        />
        <PageLink href={`${base}/config`} label="设置" />
        <PageLink href={`${base}/tests`} label="接口测试记录" />
        <PageLink href={`${base}/records?tab=calls`} label="调用记录" />
        <PageLink href={`${base}/events`} label="操作记录" />
      </nav>
      <DetailRows
        rows={[
          {
            label: "开放中的红包",
            value: row.openHongbao ? (
              <AdminTextLink
                href={`${base}/records?tab=hongbao&filter=open`}
              >{`${formatCount(row.openHongbao)} 个`}</AdminTextLink>
            ) : (
              "0 个"
            ),
          },
          {
            label: "添加的人",
            // 联系添加的人 (§17 第三批): their card, with their 社区 profile;
            // beside it, what this site knows of them.
            value: (
              <span className="flex flex-wrap items-baseline gap-x-2">
                <PersonName
                  name={`@${row.ownerUsername}`}
                  username={row.ownerUsername}
                />
                <AdminLink to="/admin/users" search={{ id: row.ownerId }}>
                  用户详情
                </AdminLink>
              </span>
            ),
          },
          {
            label: "域名",
            value: (
              <a
                href={`https://${row.host}`}
                target="_blank"
                rel="noreferrer noopener"
                className="underline-offset-2 hover:underline"
              >
                {row.host}
              </a>
            ),
          },
          { label: "最小单位", value: amountText(row.step, unit) },
          // 下架 may leave its address marked untried (points/systems.ts
          // retireSystem); its tests are listed on their own page.
          ...(row.status === "retired"
            ? []
            : [
                {
                  label: "接口测试",
                  value: row.passed
                    ? "当前接口地址已通过"
                    : "当前接口地址没通过",
                },
              ]),
          {
            label: "上线",
            value: row.onlineAt ? clockLabel(row.onlineAt) : "还没上线",
          },
          {
            label: "每秒最多调用",
            value:
              row.status === "retired" ? (
                `${row.rate} 次`
              ) : (
                <RateValue row={row} />
              ),
          },
          {
            label: "今天调用",
            value: `查余额 ${formatCount(row.today.calls.balance ?? 0)} · 发放 ${formatCount(row.today.calls.transfer ?? 0)} · 查单 ${formatCount(row.today.calls.query ?? 0)}`,
          },
          {
            label: "接口回复率",
            value:
              row.today.answeredRate === null
                ? "今天还没调用"
                : `${Math.round(row.today.answeredRate * 100)}%，平均 ${row.today.averageMs ?? "—"} 毫秒`,
          },
          ...(row.missedInRow > 0
            ? [{ label: "连续没回复", value: `${row.missedInRow} 次` }]
            : []),
          // 失败率高 is told by the last day (§17), so it is here too.
          { label: "近 24 小时", value: qualityLine(row.day) },
        ]}
      />
      <Usage id={row.id} unit={unit} />
      {row.status !== "retired" && row.status !== "reviewing" && (
        <Retire row={row} />
      )}
    </div>
  );
}

/** A value that goes to one of the system's own pages. */
function AdminTextLink({ href, children }: { href: string; children: string }) {
  const navigate = useNavigate();
  return (
    <a
      href={href}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        void navigate({ href });
      }}
      className="rounded-[4px] text-ink underline decoration-ink-3/50 underline-offset-3 transition-colors hover:decoration-ink"
    >
      {children}
    </a>
  );
}

/**
 * 近 7 天发放 (§17): how much of it went, as a bar, with the share that did
 * not; the line under it says why (failures by reason).
 */
function Week({ quality }: { quality: PayoutQuality }) {
  const failed = quality.noRecipient + quality.notAllowed + quality.otherFailed;
  const total = quality.confirmed + failed + quality.waiting;
  const share = failedShare(quality);
  const parts = [
    { key: "confirmed", count: quality.confirmed, color: "bg-success" },
    { key: "waiting", count: quality.waiting, color: "bg-ink-3/45" },
    { key: "failed", count: failed, color: "bg-danger" },
  ];
  return (
    <div className="grid gap-1.5 text-sm">
      <span className="flex items-baseline justify-between gap-3">
        <span className="text-ink-3">近 7 天发放</span>
        <span className="text-ink tabular-nums">
          {share === null
            ? total
              ? "还没有结果"
              : "没有发放"
            : `失败 ${percent(share)}`}
        </span>
      </span>
      <Squircle radius={3}>
        <span
          aria-hidden="true"
          className="flex h-1.5 gap-px overflow-hidden bg-fill-2"
        >
          {parts.map(
            (part) =>
              part.count > 0 && (
                <span
                  key={part.key}
                  className={cn("block h-full min-w-1", part.color)}
                  style={{ flex: `${part.count} 0 0` }}
                />
              ),
          )}
        </span>
      </Squircle>
      {total > 0 && (
        <span className="text-xs text-ink-2">{qualityLine(quality)}</span>
      )}
    </div>
  );
}

/** One of the system's own pages: a row that goes there. */
function PageLink({
  href,
  label,
  note,
  hot = false,
}: {
  href: string;
  label: string;
  note?: ReactNode;
  hot?: boolean;
}) {
  const navigate = useNavigate();
  // The row's hover fill is a squircle (04 §8); the line under it is its
  // wrapper's, outside the squircle, whose clip would trim the line's ends
  // (sweep 2026-11-21).
  return (
    <div className="-mx-2 border-line border-b last:border-b-0">
      <Squircle radius={radius.row}>
        <a
          href={href}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey) return;
            event.preventDefault();
            void navigate({ href });
          }}
          className="press flex items-center gap-2 px-2 py-2.5 text-sm text-ink hover:bg-fill-2"
        >
          <span className="flex-1">{label}</span>
          {note && (
            <span className={cn("text-xs", hot ? "text-danger" : "text-ink-3")}>
              {note}
            </span>
          )}
          <ChevronRight className="size-4 text-ink-3" aria-hidden="true" />
        </a>
      </Squircle>
    </div>
  );
}

/** Why it was not done: the server's words, or that nothing is known. */
const failed = (what: string, failure: unknown) =>
  failureText(failure, `${what}没有完成：网络或服务出了问题。可以再试一次。`);

/**
 * 暂停 asks for a reason (optional; §17: it goes into the 操作记录, the
 * adder's 私信 and where it shows as paused); 恢复 at once when the 站长
 * paused it, but one its adder paused themself asks first (they may be
 * fixing their side, and are told it is back). Right under the state they
 * change, so neither waits below what is still being read.
 */
function PauseOrResume({ row }: { row: AdminPointsRow }) {
  const actions = useAdminPointsActions();
  const [resuming, setResuming] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [reason, setReason] = useState("");
  const press = useOnePress();
  const theirs = row.status === "paused" && row.pausedBy !== "admin";
  const error = actions.act.error;
  const busy = actions.act.isPending;
  return (
    <div className="grid gap-2">
      {error && !resuming && !pausing && (
        <p role="alert" className="text-sm text-danger">
          {failed(
            actions.act.variables?.action === "pause" ? "暂停" : "恢复",
            error,
          )}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {row.status === "online" && (
          <Button
            size="sm"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              actions.act.reset();
              setReason("");
              setPausing(true);
            }}
          >
            暂停
          </Button>
        )}
        {row.status === "paused" && (
          <Button
            size="sm"
            variant="primary"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              if (theirs) {
                actions.act.reset();
                setResuming(true);
              } else
                press((done) =>
                  actions.act.mutate(
                    { id: row.id, action: "resume" },
                    { onSettled: done },
                  ),
                );
            }}
          >
            {busy && !resuming ? "正在恢复…" : "恢复"}
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={pausing}
        onClose={() => setPausing(false)}
        busy={busy}
        title={`暂停「${row.name}」`}
        text={`暂停后不能用它发新红包，开放中的 ${formatCount(row.openHongbao)} 个红包暂停领取和发放，恢复后接着来。添加的人 @${row.ownerUsername} 会收到私信。`}
        error={pausing && error ? failed("暂停", error) : null}
        actions={
          <>
            <Button
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) setPausing(false);
              }}
            >
              返回
            </Button>
            <Button
              variant="primary"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (busy) return;
                press((done) =>
                  actions.act.mutate(
                    { id: row.id, action: "pause", reason: reason.trim() },
                    { onSuccess: () => setPausing(false), onSettled: done },
                  ),
                );
              }}
            >
              {busy ? "正在暂停…" : "暂停"}
            </Button>
          </>
        }
      >
        <Field
          label="原因"
          htmlFor={`pause-${row.id}`}
          optional
          hint="写进操作记录和给添加的人的私信；对方的积分页和详情页上也看得到。"
        >
          <TextInput
            id={`pause-${row.id}`}
            value={reason}
            maxLength={100}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
      </ConfirmDialog>
      <ConfirmDialog
        open={resuming}
        onClose={() => setResuming(false)}
        busy={busy}
        title={`恢复「${row.name}」`}
        text={`这是添加它的 @${row.ownerUsername}${row.pausedAt ? ` 在 ${clockLabel(row.pausedAt)} ` : " "}自己暂停的，可能正在处理那边的网站。恢复后马上又能用它发红包和领取，对方会收到私信。`}
        error={resuming && error ? failed("恢复", error) : null}
        actions={
          <>
            <Button
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) setResuming(false);
              }}
            >
              返回
            </Button>
            <Button
              variant="primary"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (busy) return;
                press((done) =>
                  actions.act.mutate(
                    { id: row.id, action: "resume" },
                    { onSuccess: () => setResuming(false), onSettled: done },
                  ),
                );
              }}
            >
              {busy ? "正在恢复…" : "恢复"}
            </Button>
          </>
        }
      />
    </div>
  );
}

/** 下架 asks first (its open 红包 end), and is the last thing here. */
function Retire({ row }: { row: AdminPointsRow }) {
  const actions = useAdminPointsActions();
  const [retiring, setRetiring] = useState(false);
  const press = useOnePress();
  const error = actions.act.error;
  const busy = actions.act.isPending;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-line border-t pt-3">
      <span className="text-sm text-ink-3">下架后不能撤回</span>
      <Button
        size="sm"
        variant="danger"
        onClick={() => {
          actions.act.reset();
          setRetiring(true);
        }}
      >
        下架
      </Button>
      <ConfirmDialog
        open={retiring}
        onClose={() => setRetiring(false)}
        busy={busy}
        title={`下架「${row.name}」`}
        text={`下架后不能再用它发红包，开放中的 ${formatCount(row.openHongbao)} 个红包将立即结束，尚未发放的奖励将终止发放。下架不能撤回。`}
        error={error ? failed("下架", error) : null}
        actions={
          <>
            <Button
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) setRetiring(false);
              }}
            >
              返回
            </Button>
            <Button
              variant="danger"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (busy) return;
                press((done) =>
                  actions.act.mutate(
                    { id: row.id, action: "retire" },
                    { onSuccess: () => setRetiring(false), onSettled: done },
                  ),
                );
              }}
            >
              {busy ? "正在下架…" : "下架"}
            </Button>
          </>
        }
      />
    </div>
  );
}

const DAY_MS = 86_400_000;
const dayWords = (at: number) => {
  const date = new Date(at);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
};
const trendDay = (day: PointsTrendDay): DayColumn => ({
  key: String(day.day),
  label: dayWords(day.day),
  values: [day.confirmed, day.failed],
  text: `到账 ${formatCount(day.confirmed)} 笔，失败 ${formatCount(day.failed)} 笔${
    day.averageMs === null ? "" : `，接口平均 ${day.averageMs} 毫秒`
  }`,
});

/**
 * 用量 and 近 14 天走势 (§17 第二批), read when the detail opens: keys (how
 * many failed), 红包 and their senders, who got some, and what went out.
 * Its rows and the chart are there from the start, so its answer moves
 * nothing.
 */
function Usage({ id, unit }: { id: string; unit: AmountUnit }) {
  const query = useAdminPointsUsage(id);
  const usage = query.data?.usage;
  // 用量读取失败。 with 重试 (07 §1; sweep 2026-11-21 ADM-8).
  if (query.isError && !usage) return <DetailRetry query={query} what="用量" />;
  const value = (text: string | undefined) =>
    text ?? <Bone className="my-1 h-3 w-24" />;
  const now = Date.now();
  const days =
    query.data?.trend.map(trendDay) ??
    Array.from({ length: 14 }, (_, index) => {
      const at = now - (13 - index) * DAY_MS;
      return { key: String(index), label: dayWords(at), values: [], text: "" };
    });
  return (
    <div
      className="grid gap-4 border-line border-t pt-3"
      aria-busy={usage === undefined || undefined}
    >
      <DetailRows
        rows={[
          {
            label: "填了密钥",
            value: value(
              usage &&
                `${formatCount(usage.keys)} 人${usage.invalidKeys ? `（${formatCount(usage.invalidKeys)} 人的已失效）` : ""}`,
            ),
          },
          {
            label: "用它发的红包",
            value: value(
              usage &&
                `${formatCount(usage.hongbao)} 个，${formatCount(usage.senders)} 人发`,
            ),
          },
          {
            label: "领到的人",
            value: value(usage && `${formatCount(usage.claimants)} 人`),
          },
          {
            label: "近 7 天发出",
            value: value(
              usage &&
                `${amountText(usage.week.amountMinor, unit)}（${formatCount(usage.week.count)} 笔）`,
            ),
          },
          {
            label: "一共发出",
            value: value(
              usage &&
                `${amountText(usage.all.amountMinor, unit)}（${formatCount(usage.all.count)} 笔）`,
            ),
          },
        ]}
      />
      <div className="grid gap-1.5">
        <span className="text-sm text-ink-3">近 14 天发放</span>
        <DayColumns
          days={days}
          series={[
            { key: "confirmed", label: "到账", color: "var(--chart-1)" },
            { key: "failed", label: "发放失败", color: "var(--chart-2)" },
          ]}
          label="近 14 天，每天到账和发放失败几笔"
          className="h-20"
          empty={usage ? "近 14 天没有发放。" : "正在读取…"}
        />
      </div>
    </div>
  );
}

/**
 * 每秒最多调用 with 调整 (§17 第三批): the 站长 can turn it down when the
 * issuer cannot keep up; its adder is told, and it is in the 操作记录.
 */
function RateValue({ row }: { row: AdminPointsRow }) {
  const actions = useAdminPointsActions();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(String(row.rate));
  const press = useOnePress();
  const rate = Number(value);
  const valid =
    Number.isSafeInteger(rate) && rate >= 1 && rate <= POINTS_LIMITS.rateMax;
  const busy = actions.rate.isPending;
  const error = actions.rate.error;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {row.rate} 次
      <Button
        size="xs"
        variant="quiet"
        aria-haspopup="dialog"
        onClick={() => {
          actions.rate.reset();
          setValue(String(row.rate));
          setOpen(true);
        }}
      >
        调整
      </Button>
      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        busy={busy}
        title={`调整「${row.name}」的每秒最多调用`}
        text={`红包站调用 ${row.host} 的接口时，每秒不超过这个次数。对方扛不住时可以先调低；添加的人 @${row.ownerUsername} 会收到私信，操作记录里也会记下。`}
        error={error ? failed("调整", error) : null}
        actions={
          <>
            <Button
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) setOpen(false);
              }}
            >
              返回
            </Button>
            <Button
              variant="primary"
              aria-disabled={busy || !valid || rate === row.rate || undefined}
              data-disabled={
                !valid || (!busy && rate === row.rate) || undefined
              }
              onClick={() => {
                if (busy || !valid || rate === row.rate) return;
                press((done) =>
                  actions.rate.mutate(
                    { id: row.id, rate },
                    { onSuccess: () => setOpen(false), onSettled: done },
                  ),
                );
              }}
            >
              {busy ? "正在保存…" : "保存"}
            </Button>
          </>
        }
      >
        <Field
          label="每秒最多调用"
          htmlFor={`rate-${row.id}`}
          hint={`1 到 ${POINTS_LIMITS.rateMax} 次，现在是 ${row.rate} 次。`}
          error={valid ? null : `要在 1 到 ${POINTS_LIMITS.rateMax} 之间`}
          live
        >
          <TextInput
            id={`rate-${row.id}`}
            inputMode="numeric"
            value={value}
            invalid={!valid}
            onChange={(event) => setValue(event.target.value.trim())}
          />
        </Field>
      </ConfirmDialog>
    </span>
  );
}
