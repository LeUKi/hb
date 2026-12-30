import { useNavigate } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
import { useState } from "react";
import { refused } from "../../lib/activities";
import {
  type PointsDetail,
  statusWords,
  usePointsBalance,
  usePointsKeyActions,
} from "../../lib/points";
import { useSessionUser } from "../../lib/session";
import { amountText, shownAmount } from "../../lib/units";
import { KeyDialog, useOnlineSystems } from "../hongbao-form/points-funding";
import { PageSection, Panel } from "../page/page";
import { Bone } from "../page/page-state";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { RollingText } from "../ui/morph-label";
import { Swap } from "../ui/reveal";
import { ShareBar } from "../ui/share-bar";

// 我的密钥 on a 三方积分's 详情页 (docs/third-party-points-design.md §9): what
// the key has left at its issuer, a 红包 to send with it, and changing or
// removing it.

type System = PointsDetail["system"];

export function MyKeySection({
  system,
  saved: held,
}: {
  system: System;
  saved: PointsDetail["key"];
}) {
  const navigate = useNavigate();
  const [keying, setKeying] = useState(false);
  const [removing, setRemoving] = useState(false);
  const online = system.status === "online";
  const balance = useKeyBalance(system.id, online && held !== null);
  const points = useOnlineSystems(online);
  // Removed in another tab since the page was read.
  const saved = balance.data?.kind === "no_key" ? null : held;
  const closed = online && points.loaded && !points.enabled;
  // Off line none can be sent, nor while 三方积分红包 are off; until that is
  // known the button is there, as it almost always stays.
  const sendable =
    online &&
    saved !== null &&
    (balance.data
      ? balance.data.kind !== "key_invalid"
      : saved.status === "ok") &&
    (!points.loaded ||
      (points.enabled && points.items.some((item) => item.id === system.id)));
  const send = `/new?points=${encodeURIComponent(system.id)}`;
  return (
    <PageSection
      id="my-key"
      title="我的密钥"
      description={
        online
          ? closed
            ? "三方积分红包暂时关闭，现在不能用它发红包。"
            : undefined
          : `这个积分${statusWords[system.status]}，现在换不了密钥；发放都有结果以后，不用了可以删掉。`
      }
    >
      <Panel className="flex flex-col gap-4 p-4 text-sm text-ink-2">
        {saved === null ? (
          <p>
            {closed
              ? `还没填你在 ${system.host} 的密钥。`
              : `填好你在 ${system.host} 的密钥，就能用它发红包。`}
          </p>
        ) : online ? (
          <KeyBalance system={system} balance={balance} />
        ) : (
          <p>
            {saved.status === "ok"
              ? `从 @${saved.accountUsername ?? "?"} 的账户扣`
              : `${system.host} 说你的密钥失效了`}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {sendable && (
            <ButtonLink
              variant="primary"
              href={send}
              onGo={() => void navigate({ href: send })}
            >
              用它发红包
            </ButtonLink>
          )}
          {online && (
            <Button
              size="sm"
              className="gap-1.5"
              onClick={() => setKeying(true)}
            >
              <KeyRound aria-hidden="true" />
              {saved ? "换密钥" : "填密钥"}
            </Button>
          )}
          {saved && (
            <Button size="sm" variant="quiet" onClick={() => setRemoving(true)}>
              删掉
            </Button>
          )}
        </div>
      </Panel>
      <KeyDialog
        system={system}
        open={keying}
        onClose={() => setKeying(false)}
      />
      <RemoveKeyDialog
        systemId={system.id}
        host={system.host}
        open={removing}
        onClose={() => setRemoving(false)}
      />
    </PageSection>
  );
}

function useKeyBalance(id: string, enabled: boolean) {
  const user = useSessionUser();
  const query = usePointsBalance(user?.id ?? "", id, enabled);
  // Another system's, shown while this one is read, is not this one's.
  return {
    data: query.isPlaceholderData ? undefined : query.data,
    isError: query.isError,
  };
}

/** 可用, what one's 红包 may still pay from it, and whose account it is. */
function KeyBalance({
  system,
  balance: { data, isError },
}: {
  system: System;
  balance: ReturnType<typeof useKeyBalance>;
}) {
  const unit = { unit: system.unit, step: system.step };
  const problem =
    data?.kind === "unreachable"
      ? `暂时连不上 ${system.host}，查不到余额`
      : data?.kind === "key_invalid"
        ? `${system.host} 说你的密钥失效了，换一把才能发红包`
        : (data && data.kind !== "ok") || (!data && isError)
          ? "余额读取失败，请稍后再试"
          : null;
  return (
    <Swap id={problem ?? data?.kind ?? "loading"}>
      {problem ? (
        <p className={data?.kind === "key_invalid" ? "text-danger" : undefined}>
          {problem}
        </p>
      ) : data?.kind === "ok" ? (
        <div className="grid gap-2">
          <p className="flex flex-wrap items-baseline gap-x-1.5 text-ink">
            <span>可用</span>
            <span className="text-2xl font-semibold tabular-nums">
              <RollingText
                arrive
                text={shownAmount(data.available, unit).text}
              />
            </span>
            <span>{unit.unit}</span>
          </p>
          {data.committed > 0 && (
            <div className="grid gap-1.5">
              <ShareBar
                part={data.available > 0 ? data.committed / data.available : 1}
              />
              <p className="text-xs text-ink-3 tabular-nums">
                你的红包还要发 {amountText(data.committed, unit)}
                {data.committed - data.unsure > data.available && (
                  <span className="text-warning">
                    ，现在的余额不够。余额用完后，还没发出的不会补发，开放中的红包也会提前结束。
                  </span>
                )}
              </p>
            </div>
          )}
          <p>从 @{data.accountUsername} 的账户扣</p>
        </div>
      ) : (
        // As tall as what a key with nothing open says.
        <div
          className="grid h-[66px] content-between py-1.5"
          role="status"
          aria-label="正在读取余额"
        >
          <Bone className="h-6 w-40 max-w-full" radius={6} />
          <Bone className="h-4 w-32 max-w-full" />
        </div>
      )}
    </Swap>
  );
}

/** 删掉密钥 (§8): asked once, since one's open 红包 of it end at once. */
function RemoveKeyDialog({
  systemId,
  host,
  open,
  onClose,
}: {
  systemId: string;
  host: string;
  open: boolean;
  onClose: () => void;
}) {
  const user = useSessionUser();
  const { remove } = usePointsKeyActions(user?.id ?? "", systemId);
  const error = remove.error
    ? refused(remove.error)
      ? `删掉密钥没有完成：${remove.error.message}`
      : "删掉密钥没有完成，请稍后再试。"
    : null;
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => remove.reset()}
      busy={remove.isPending}
      title={`删掉你在 ${host} 的密钥`}
      text="用它发的进行中红包将立即结束，尚未发放的奖励将终止发放。还没收到回复的发放会查不了单，要等站长核对。"
      error={error}
      actions={
        <>
          <Button onClick={onClose}>返回</Button>
          <Button
            variant="danger"
            aria-disabled={remove.isPending || undefined}
            onClick={() => {
              if (remove.isPending) return;
              remove.mutate(undefined, { onSuccess: onClose });
            }}
          >
            {remove.isPending ? "正在删掉…" : error ? "再试一次" : "删掉"}
          </Button>
        </>
      }
    />
  );
}
