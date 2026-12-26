import type {
  AdminTipCard,
  AdminUserDetail,
  AdminUserToken,
} from "@hb/contracts";
import { type ReactNode, useState } from "react";
import { failureText } from "../../../lib/activities";
import { useStopTipCard } from "../../../lib/admin";
import {
  useAdminUserTokens,
  useRefreshAdminUser,
  useStopUserToken,
} from "../../../lib/admin-users";
import { clockLabel } from "../../../lib/roster-time";
import { useIdentity } from "../../../lib/session";
import { ConfirmDialog } from "../../shell/confirm-dialog";
import { ldc } from "../../tips/tip-card";
import { Button } from "../../ui/button";
import { Field, TextInput } from "../../ui/field";
import { StatusChip } from "../../ui/status-chip";
import { DetailPart, DetailRows } from "./admin-frame";

// 用户's detail, 打赏 and 令牌 (redesign/07 §10): what the 站长 can stop of
// someone's, each with a reason its owner reads.

/** Nothing of the kind: one quiet line where the rows would be. */
export function NoneYet({ children }: { children: ReactNode }) {
  return <p className="py-2 text-sm text-ink-3">{children}</p>;
}

/**
 * 停用 with why, or `stopped` in its place. The dialog stays through the
 * row's change: a refusal (stopped meanwhile) is read there, and then there
 * is nothing left to try.
 */
function StopButton({
  stopped,
  label,
  title,
  text,
  hint,
  maxLength,
  busy,
  run,
}: {
  /** No longer in use: what the row says instead of the button. */
  stopped: ReactNode;
  /** Which one, for a screen reader: every row has the same button. */
  label: string;
  title: string;
  text: string;
  hint: string;
  maxLength: number;
  busy: boolean;
  run: (reason: string) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const over = Boolean(stopped) && error !== null;
  const close = () => {
    if (busy) return;
    setOpen(false);
    setError(null);
  };
  const submit = async () => {
    if (busy || !reason.trim()) return;
    setError(null);
    try {
      await run(reason.trim());
      setOpen(false);
    } catch (failure) {
      setError(failureText(failure, "停用没有完成。可以再试一次。"));
    }
  };
  return (
    <>
      {stopped ?? (
        <Button
          size="xs"
          variant="danger"
          aria-label={label}
          onClick={() => setOpen(true)}
        >
          停用
        </Button>
      )}
      <ConfirmDialog
        open={open}
        onClose={close}
        busy={busy}
        title={title}
        text={text}
        error={error}
        actions={
          <>
            <Button aria-disabled={busy || undefined} onClick={close}>
              {over ? "关闭" : "取消"}
            </Button>
            {!over && (
              <Button
                variant="danger"
                aria-disabled={busy || !reason.trim() || undefined}
                onClick={() => void submit()}
              >
                {busy ? "正在停用…" : error ? "再试一次" : "停用"}
              </Button>
            )}
          </>
        }
      >
        <Field label="原因" hint={hint}>
          <TextInput
            value={reason}
            maxLength={maxLength}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
      </ConfirmDialog>
    </>
  );
}

const styleName = { simple: "简洁", standard: "标准" } as const;

/** 打赏: what they received and gave, and their 打赏卡. */
export function UserTips({
  userId,
  tips,
}: {
  userId: string;
  tips: AdminUserDetail["tips"];
}) {
  const { cards, received, given } = tips;
  return (
    <div className="grid gap-4">
      <DetailRows
        rows={[
          {
            label: "收到",
            value: received.count
              ? `${received.count} 次，共 ${ldc(received.amountMinor)} LDC`
              : "还没有收到过",
          },
          { label: "打赏别人", value: `${given} 次` },
        ]}
      />
      <section className="grid gap-2">
        <h3 className="text-sm font-medium text-ink">打赏卡</h3>
        {cards.length === 0 ? (
          <NoneYet>没有做过打赏卡。</NoneYet>
        ) : (
          <ul className="grid gap-3">
            {cards.map((card) => (
              <TipCardRow key={card.code} userId={userId} card={card} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function TipCardRow({ userId, card }: { userId: string; card: AdminTipCard }) {
  const identity = useIdentity();
  const stop = useStopTipCard(identity.csrfToken ?? "");
  const refresh = useRefreshAdminUser(userId);
  const run = async (reason: string) => {
    try {
      await stop.mutateAsync({ code: card.code, reason });
    } catch (failure) {
      // Most often stopped meanwhile: show how it stands now.
      void refresh?.refetch();
      throw failure;
    }
  };
  return (
    <li className="flex items-start gap-3 text-sm">
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate font-medium text-ink">{card.name}</span>
        <span className="text-xs text-ink-3 tabular-nums">
          {styleName[card.style]} · {card.tips} 次打赏 ·{" "}
          <span className="font-mono">/☕/{card.code}</span>
        </span>
        {card.stoppedByAdmin && (
          <span className="text-xs text-danger">
            站长停用：{card.stopReason}
          </span>
        )}
      </span>
      <StopButton
        stopped={card.active ? null : <StatusChip>已停用</StatusChip>}
        label={`停用打赏卡「${card.name}」`}
        title={`停用打赏卡「${card.name}」？`}
        text="停用后这张卡不能再打赏，卡的主人看得到原因，也不能自己再启用。"
        hint="卡的主人看得到，最多 100 个字"
        maxLength={100}
        busy={stop.isPending}
        run={run}
      />
    </li>
  );
}

/** How a token stands, in a line: until when, and when it was last used. */
function tokenLine(token: AdminUserToken) {
  const used =
    token.lastUsedAt === null
      ? "还没用过"
      : `用过 ${token.useCount.toLocaleString("en-US")} 次，最近 ${clockLabel(token.lastUsedAt)}`;
  if (token.status === "active")
    return `${clockLabel(token.expiresAt)} 到期 · ${used}`;
  if (token.status === "expired")
    return `${clockLabel(token.expiresAt)} 已到期 · ${used}`;
  return `${token.revokedAt === null ? "" : `${clockLabel(token.revokedAt)} 停用 · `}${used}`;
}

/** 令牌: their 个人令牌 (docs/personal-token-design.md §8), 停用 for each. */
export function UserTokens({ userId }: { userId: string }) {
  const query = useAdminUserTokens(userId);
  return (
    <DetailPart query={query} lines={3} what="个人令牌">
      {({ tokens }) =>
        tokens.length === 0 ? (
          <NoneYet>没有建过个人令牌。</NoneYet>
        ) : (
          <ul className="grid gap-3">
            {tokens.map((token) => (
              <TokenRow key={token.id} userId={userId} token={token} />
            ))}
          </ul>
        )
      }
    </DetailPart>
  );
}

function TokenRow({
  userId,
  token,
}: {
  userId: string;
  token: AdminUserToken;
}) {
  const stop = useStopUserToken(userId);
  return (
    <li className="flex items-start gap-3 text-sm">
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-medium text-ink">{token.name}</span>
          <span className="shrink-0 font-mono text-xs text-ink-3">
            …{token.lastFour}
          </span>
        </span>
        <span className="text-xs text-ink-3 tabular-nums">
          {tokenLine(token)}
        </span>
        {token.status === "admin_revoked" && (
          <span className="text-xs text-danger">
            站长停用：{token.revokeReason}
          </span>
        )}
      </span>
      <StopButton
        stopped={
          token.status === "active" ? null : (
            <StatusChip>
              {token.status === "expired" ? "已过期" : "已停用"}
            </StatusChip>
          )
        }
        label={`停用令牌「${token.name}」`}
        title={`停用令牌「${token.name}」？`}
        text="停用后用这个令牌的脚本和客户端马上不能再用，也不能恢复。令牌的主人看得到原因，可以再建新的。"
        hint="令牌的主人看得到，最多 200 个字"
        maxLength={200}
        busy={stop.isPending}
        run={(reason) => stop.mutateAsync({ id: token.id, reason })}
      />
    </li>
  );
}
