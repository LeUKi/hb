import { formatCount } from "@hb/contracts";
import { X } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useId, useState } from "react";
import { failureText } from "../../../lib/activities";
import {
  type AdminBalanceRecord,
  type AdminRecordFilter,
  type AdminUserBalance,
  useAdminUserBalance,
  useAdminUserRecords,
  useBalanceAdmin,
} from "../../../lib/admin-balance";
import { cn } from "../../../lib/cn";
import { clockLabel } from "../../../lib/roster-time";
import { useIdentity } from "../../../lib/session";
import { LazyListEnd, useQueryLazyList } from "../../page/lazy-list";
import { EmptyNote } from "../../page/page";
import { ResultLoad, resultOf } from "../../page/page-state";
import { ConfirmDialog } from "../../shell/confirm-dialog";
import { WindowDialog } from "../../shell/window-dialog";
import { Button } from "../../ui/button";
import { Field, Segmented, TextInput } from "../../ui/field";
import { Fish, fishText } from "../../ui/fish";
import { ListItem, Reveal } from "../../ui/reveal";
import { StatusChip } from "../../ui/status-chip";
import { hongbaoWords, topupStatusText } from "../balance-view";
import { withdrawalStatusText } from "../balance-withdrawal-view";
import { AdjustDialog } from "./admin-balance-adjust";
import { DetailPart, DetailRows } from "./admin-frame";
import { UserLink } from "./admin-links";

type ShownRecord = Exclude<AdminBalanceRecord, { type: "checkout" }>;
type Line = {
  id: string;
  text: string;
  minor: number;
  at: number;
  /** Not in 可用, or not yet: 没到账, 转出失败, 锁定. */
  faint: boolean;
};

/** 🐟额's own: a 转账 to 对方的收银台 never passes it. */
const shown = (records: AdminBalanceRecord[]) =>
  records.filter((record): record is ShownRecord => record.type !== "checkout");

/** One line of 明细: what it was, how much, and when. */
function lineOf(record: ShownRecord): Line {
  switch (record.type) {
    case "topup": {
      const { topup } = record;
      return {
        id: topup.id,
        text: `转入 · ${topupStatusText[topup.status]}`,
        minor: topup.creditMinor,
        at: topup.createdAt,
        faint: topup.status !== "credited",
      };
    }
    case "withdrawal": {
      const { withdrawal } = record;
      return {
        id: withdrawal.id,
        text: `${withdrawal.verification ? `验证 @${withdrawal.recipientUsername} 的账户` : "转出"} · ${withdrawalStatusText[withdrawal.status]}`,
        minor: -withdrawal.debitMinor,
        at: withdrawal.createdAt,
        faint: withdrawal.status !== "sent",
      };
    }
    case "hongbao": {
      const { hongbao } = record;
      return {
        id: hongbao.id,
        text: `${hongbaoWords[hongbao.kind]} · ${hongbao.title}`,
        minor: hongbao.amountMinor,
        at: hongbao.createdAt,
        // What others added to theirs: never in their 可用.
        faint: hongbao.kind === "raiseLocked",
      };
    }
    case "transfer": {
      const { transfer } = record;
      const out = transfer.direction === "out";
      const back = Boolean(transfer.returnOf);
      return {
        id: transfer.id,
        text: out
          ? `${back ? "退回给" : "转给"} @${transfer.counterpart.username}${transfer.destination === "credit" ? "（Credit）" : ""}${transfer.status === "sent" ? "" : ` · ${transfer.status === "sending" ? "发放中" : "没有转成"}`}`
          : `@${transfer.counterpart.username} ${back ? "退回" : "转来"}`,
        minor: out ? -transfer.amountMinor : transfer.amountMinor,
        at: transfer.createdAt,
        faint: transfer.status !== "sent",
      };
    }
    case "adjustment": {
      const { adjustment } = record;
      return {
        id: adjustment.id,
        text: `${adjustment.direction === "add" ? "补加" : "扣回"} · ${adjustment.reason}`,
        minor:
          adjustment.direction === "add"
            ? adjustment.amountMinor
            : -adjustment.amountMinor,
        at: adjustment.createdAt,
        faint: false,
      };
    }
  }
}

function RecordLine({ line, wrap = false }: { line: Line; wrap?: boolean }) {
  return (
    <>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span
          className={cn(
            "text-sm text-ink-2",
            wrap ? "[overflow-wrap:anywhere]" : "truncate",
          )}
        >
          {line.text}
        </span>
        <span className="text-xs text-ink-3 tabular-nums">
          {clockLabel(line.at)}
        </span>
      </span>
      <Fish
        signed
        className={cn(
          "shrink-0 text-sm",
          line.faint ? "text-ink-3" : "text-ink",
        )}
        minor={line.minor}
      />
    </>
  );
}

const recordFilters: { value: AdminRecordFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "topup", label: "转入" },
  { value: "withdrawal", label: "转出" },
  { value: "hongbao", label: "红包" },
  { value: "transfer", label: "转账" },
  { value: "adjustment", label: "调整" },
];

/** 全部明细: everything that moved one person's 🐟, 20 at a time. */
function RecordsDialog({
  userId,
  open,
  onClose,
}: {
  userId: string;
  open: boolean;
  onClose: () => void;
}) {
  const titleId = useId();
  const [filter, setFilter] = useState<AdminRecordFilter>("all");
  const query = useAdminUserRecords(userId, filter, open);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
    isPlaceholderData: query.isPlaceholderData,
  });
  const lines = shown(
    (query.data?.pages ?? []).flatMap((page) => page.items),
  ).map(lineOf);
  return (
    <WindowDialog
      open={open}
      onClose={onClose}
      onClosed={() => setFilter("all")}
      labelledBy={titleId}
      width="32rem"
    >
      <div className="flex h-[min(36rem,80cqh)] min-h-0 flex-col">
        <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-2">
          <h2 id={titleId} className="text-lg font-semibold text-ink">
            🐟额明细
          </h2>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="关闭"
            onClick={onClose}
          >
            <X />
          </Button>
        </header>
        <div className="scrollbar-none overflow-x-auto px-5 pb-3">
          <Segmented
            size="sm"
            label="明细"
            value={filter}
            onChange={setFilter}
            options={recordFilters}
          />
        </div>
        <div className="view-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4">
          <ResultLoad
            id={`${filter}:${lines.length ? "rows" : "empty"}`}
            place={recordFilters.findIndex((item) => item.value === filter)}
            load={resultOf(query)}
          >
            {lines.length === 0 && !query.hasNextPage ? (
              <EmptyNote title="没有明细" />
            ) : (
              <div className="grid gap-2">
                <ul className="flex flex-col">
                  <AnimatePresence initial={false}>
                    {lines.map((line) => (
                      <ListItem
                        key={line.id}
                        className="flex items-center gap-3 border-line border-b py-2.5 last:border-b-0"
                      >
                        <RecordLine line={line} wrap />
                      </ListItem>
                    ))}
                  </AnimatePresence>
                </ul>
                <LazyListEnd list={list} done="已全部加载" />
              </div>
            )}
          </ResultLoad>
        </div>
      </div>
    </WindowDialog>
  );
}

type ApiKey = AdminUserBalance["apiKeys"][number];

/** An 开放接口密钥: what it sent today of its limit, and ever, and 停用. */
function ApiKeyRow({ item, onStop }: { item: ApiKey; onStop: () => void }) {
  const active = item.status === "active";
  const limit = item.dailyLimitMinor;
  return (
    <li className="grid gap-1.5 border-line border-b py-2.5 first:pt-0 last:border-b-0 last:pb-0">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate text-sm text-ink">
          {item.name}{" "}
          <span className="font-mono text-xs text-ink-3">…{item.lastFour}</span>
        </span>
        {active ? (
          <Button size="xs" variant="danger" onClick={onStop}>
            停用
          </Button>
        ) : (
          <StatusChip tone="neutral">
            {item.status === "admin_revoked" ? "站长停用" : "已停用"}
          </StatusChip>
        )}
      </div>
      {active && (
        <>
          <div className="flex items-baseline justify-between gap-3 text-xs text-ink-2 tabular-nums">
            <span>今天转了 {fishText(item.usedTodayMinor)} 🐟</span>
            <span className="text-ink-3">
              {limit === null
                ? "没有设每日上限"
                : `每日最多 ${fishText(limit)}`}
            </span>
          </div>
          {limit !== null && (
            <span
              aria-hidden="true"
              className="block h-1.5 w-full overflow-hidden rounded-full bg-fill-2"
            >
              <span
                className="block h-full rounded-full"
                style={{
                  width: `${limit > 0 ? Math.min(100, (item.usedTodayMinor / limit) * 100) : 0}%`,
                  background: "var(--chart-1)",
                }}
              />
            </span>
          )}
        </>
      )}
      <p className="text-xs text-ink-3 tabular-nums [overflow-wrap:anywhere]">
        {item.transferCount === 0
          ? "还没有转过"
          : `一共转了 ${formatCount(item.transferCount)} 笔，${fishText(item.transferTotalMinor)} 🐟${
              item.lastTransferAt === null
                ? ""
                : `，上次是${clockLabel(item.lastTransferAt)}${item.lastTransferIp ? `，从 ${item.lastTransferIp}` : ""}`
            }`}
        {item.revokeReason ? `。停用原因：${item.revokeReason}` : ""}
      </p>
    </li>
  );
}

function ApiKeys({ userId, items }: { userId: string; items: ApiKey[] }) {
  const { csrfToken } = useIdentity();
  const actions = useBalanceAdmin(csrfToken ?? "");
  const reasonId = useId();
  // Kept while the question closes, so its title does not blank.
  const [stopping, setStopping] = useState<ApiKey | null>(null);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stoppedShown, setStoppedShown] = useState(false);
  const active = items.filter((item) => item.status === "active");
  const stopped = items.filter((item) => item.status !== "active");
  const stop = async () => {
    if (!stopping || !reason.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await actions.revokeApiKey(userId, stopping.id, reason.trim());
      setAsking(false);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "停用没有完成。可以再试一次。",
      );
    } finally {
      setBusy(false);
    }
  };
  if (items.length === 0) return null;
  const row = (item: ApiKey) => (
    <ApiKeyRow
      key={item.id}
      item={item}
      onStop={() => {
        setStopping(item);
        setAsking(true);
      }}
    />
  );
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs text-ink-3">开放接口密钥</h4>
      {active.length > 0 && <ul className="grid">{active.map(row)}</ul>}
      {stopped.length > 0 && (
        <>
          <div>
            <Button
              size="xs"
              variant="ghost"
              className="-ml-2"
              aria-expanded={stoppedShown}
              onClick={() => setStoppedShown(!stoppedShown)}
            >
              {stoppedShown ? "收起停用的" : `停用的 ${stopped.length} 个`}
            </Button>
          </div>
          <Reveal show={stoppedShown}>
            <ul className="grid">{stopped.map(row)}</ul>
          </Reveal>
        </>
      )}
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onClosed={() => {
          setReason("");
          setError(null);
        }}
        busy={busy}
        title={`停用密钥「${stopping?.name ?? ""}」？`}
        text="停用后用它的网站和程序就转不了了，不能恢复。原因会显示给密钥的主人。"
        error={error}
        actions={
          <>
            <Button
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) setAsking(false);
              }}
            >
              返回
            </Button>
            <Button
              variant="danger"
              aria-disabled={!reason.trim() || busy || undefined}
              data-disabled={!reason.trim() || undefined}
              onClick={() => void stop()}
            >
              {busy ? "正在停用…" : "停用"}
            </Button>
          </>
        }
      >
        <Field label="原因" htmlFor={reasonId}>
          <TextInput
            id={reasonId}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
      </ConfirmDialog>
    </div>
  );
}

/**
 * 取消 PLUS: what stops, what stays, and why (they read the reason). Asked
 * for again after no answer came, it is still the one cancelling.
 */
function CancelPlusDialog({
  userId,
  username,
  open,
  onClose,
}: {
  userId: string;
  username: string;
  open: boolean;
  onClose: () => void;
}) {
  const { csrfToken } = useIdentity();
  const actions = useBalanceAdmin(csrfToken ?? "");
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = async () => {
    if (!reason.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await actions.cancelPlus(userId, reason.trim());
      onClose();
    } catch (failure) {
      setError(
        failureText(
          failure,
          "取消没有完成：网络或服务出了问题，结果还没确认。可以再试一次。",
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setReason("");
        setError(null);
      }}
      busy={busy}
      title={`取消 @${username} 的🐟额 PLUS？`}
      text="马上不能再转账、用🐟额打赏、邀请别人、新建密钥和添加三方积分。每天开放和部署代码判定红包、每周发红包的份数、能开着的打赏卡都按没开通的算。没有对所有人开放转入的时候，也不能再转入。🐟都还在，照样能发红包和转出。"
      error={error}
      actions={
        <>
          <Button
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onClose();
            }}
          >
            返回
          </Button>
          <Button
            variant="danger"
            aria-disabled={!reason.trim() || busy || undefined}
            data-disabled={!reason.trim() || undefined}
            onClick={() => void cancel()}
          >
            {busy ? "正在取消…" : "取消 PLUS"}
          </Button>
        </>
      }
    >
      <p className="text-sm text-ink-2">
        已经开放的红包、上线的三方积分和建好的打赏卡照常，对方邀请来的人不受影响。以对方名义生成的通用链接还能用，要停就去“邀请”里停。要再开通，得由你按用户名重新邀请，通用链接不行。原因会显示给对方。
      </p>
      <Field label="原因" htmlFor={reasonId}>
        <TextInput
          id={reasonId}
          maxLength={200}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
    </ConfirmDialog>
  );
}

/** Who opened it for them and when, or that the 站长 cancelled it, and why. */
function PlusValue({
  data,
  onCancel,
}: {
  data: AdminUserBalance;
  onCancel: () => void;
}) {
  const { member, plusEnd } = data;
  if (!member)
    return plusEnd
      ? `${clockLabel(plusEnd.at)} 取消，原因：${plusEnd.reason}`
      : "没有开通";
  return (
    <>
      {member.invitedBy && (
        <>
          <UserLink
            id={member.inviterId}
            name={`@${member.invitedBy.username}`}
          />{" "}
          {member.viaLink ? "的通用链接邀请" : "邀请"}，
        </>
      )}
      {clockLabel(member.since)} 开通
      {!data.plusOwner && (
        // As tall as the line it is on: cancelled, it goes and nothing moves.
        <Button
          size="xs"
          variant="ghost"
          className="-my-1.5 ml-1"
          aria-label="取消🐟额 PLUS"
          aria-haspopup="dialog"
          onClick={onCancel}
        >
          取消
        </Button>
      )}
    </>
  );
}

/**
 * A user's 🐟额 in their detail (用户): what they have, their 🐟额 PLUS and
 * 取消 it, their last five records with a way to all of them, their
 * 开放接口密钥, and 调整 (AdjustDialog). Admins cannot adjust themselves.
 */
export function UserBalance({
  userId,
  username,
}: {
  userId: string;
  username: string;
}) {
  const query = useAdminUserBalance(userId);
  const identity = useIdentity();
  const [adjusting, setAdjusting] = useState(false);
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const self = identity.user?.id === userId;
  return (
    // Under 用户's 🐟额 tab, which already says so.
    <section aria-label="🐟额" className="grid gap-2">
      <DetailPart query={query} lines={2}>
        {(data) => {
          const lines = shown(data.items).slice(0, 5).map(lineOf);
          return (
            <div className="grid gap-3">
              <DetailRows
                rows={[
                  {
                    label: "可用",
                    value: <Fish minor={data.account.availableMinor} />,
                  },
                  ...(data.account.withdrawingMinor > 0
                    ? [
                        {
                          label: "转出中",
                          value: <Fish minor={data.account.withdrawingMinor} />,
                        },
                      ]
                    : []),
                  ...(data.account.unclaimedMinor > 0
                    ? [
                        {
                          label: "发出未领",
                          value: <Fish minor={data.account.unclaimedMinor} />,
                        },
                      ]
                    : []),
                  {
                    label: "🐟额 PLUS",
                    value: (
                      <PlusValue
                        data={data}
                        onCancel={() => setCancelling(true)}
                      />
                    ),
                  },
                  // The 站长 invites without opening PLUS.
                  ...(data.member || data.invitedCount > 0
                    ? [
                        {
                          label: "邀请开通",
                          value: `${formatCount(data.invitedCount)} 人`,
                        },
                      ]
                    : []),
                ]}
              />
              {lines.length > 0 && (
                <div className="grid gap-1.5">
                  <ul className="grid gap-2">
                    {lines.map((line) => (
                      <li
                        key={line.id}
                        className="flex items-center justify-between gap-3"
                      >
                        <RecordLine line={line} />
                      </li>
                    ))}
                  </ul>
                  <div>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="-ml-2"
                      aria-haspopup="dialog"
                      onClick={() => setRecordsOpen(true)}
                    >
                      全部明细
                    </Button>
                  </div>
                </div>
              )}
              <ApiKeys userId={userId} items={data.apiKeys} />
              {!self && (
                <div>
                  <Button size="sm" onClick={() => setAdjusting(true)}>
                    调整🐟额
                  </Button>
                </div>
              )}
            </div>
          );
        }}
      </DetailPart>
      <RecordsDialog
        userId={userId}
        open={recordsOpen}
        onClose={() => setRecordsOpen(false)}
      />
      <CancelPlusDialog
        userId={userId}
        username={username}
        open={cancelling}
        onClose={() => setCancelling(false)}
      />
      {!self && (
        <AdjustDialog
          userId={userId}
          open={adjusting}
          onClose={() => setAdjusting(false)}
        />
      )}
    </section>
  );
}
