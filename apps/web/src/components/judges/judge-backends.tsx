import type { JudgeBackend } from "@hb/contracts";
import { useRef, useState } from "react";
import { refused } from "../../lib/activities";
import { useJudgeBackends, useSetJudgeBackend } from "../../lib/judge";
import { fullTime } from "../../lib/roster-time";
import { PageSection, Panel } from "../page/page";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";
import { Reveal } from "../ui/reveal";

// 后端 on 编辑判定器 (docs/judge-hooks-design.md §3): the sites this 判定器
// uses, which its author stops for it alone — in every 红包 it is in,
// theirs or not — and starts again; what the 站长 stopped, and why.

const failed = (failure: unknown) =>
  refused(failure)
    ? failure.message
    : "保存没有完成：网络或服务出了问题。可以再试一次。";

const usageLine = ({ pushes, hongbao }: JudgeBackend) =>
  [
    hongbao > 0 ? `${hongbao} 个进行中的红包在用` : "现在没有红包在用",
    pushes ? "会把结果推送过来" : "",
  ]
    .filter(Boolean)
    .join(" · ");

export function JudgeBackendsSection({
  judgeId,
  userId,
}: {
  judgeId: string;
  userId: string;
}) {
  const { data = [] } = useJudgeBackends(userId, judgeId);
  const write = useSetJudgeBackend(userId, judgeId);
  const [asking, setAsking] = useState<JudgeBackend | null>(null);
  // What was asked of stays through the dialog's closing.
  const [last, setLast] = useState(asking);
  if (asking && asking !== last) setLast(asking);
  const [error, setError] = useState<string | null>(null);
  const sent = useRef(false);
  const lifting = last?.stopped?.by === "author";
  const submit = () => {
    if (sent.current || write.isPending || !last) return;
    sent.current = true;
    setError(null);
    write.mutate(
      { move: lifting ? "lift" : "stop", origin: last.origin },
      {
        onSuccess: () => setAsking(null),
        onError: (failure) => setError(failed(failure)),
        onSettled: () => {
          sent.current = false;
        },
      },
    );
  };
  return (
    <>
      <Reveal show={data.length > 0}>
        <PageSection
          id="judge-backends"
          title="后端"
          description="这个判定器会连的网站。某个网站出了问题，可以先停用它。"
        >
          <Panel as="ul" className="flex flex-col px-4">
            {data.map((site) => (
              <li
                key={site.origin}
                className="flex items-center gap-x-3 border-line border-b py-3 last:border-b-0"
              >
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="font-mono text-sm break-all text-ink">
                    {site.origin}
                  </span>
                  <span className="text-xs text-ink-3">{usageLine(site)}</span>
                  {site.keysReplacedAt !== undefined && (
                    <span className="text-xs text-warning">
                      它的公钥 {fullTime(site.keysReplacedAt)}{" "}
                      全部换过。红包站靠公钥认出结果是不是它推送的；不是你换的，可能有人在冒充它，先停用它。
                    </span>
                  )}
                  {site.stopped && (
                    <span className="text-xs text-danger [overflow-wrap:anywhere]">
                      {site.stopped.by === "site"
                        ? `站长停用了它，原因：${site.stopped.reason ?? ""}`
                        : "已停用"}
                    </span>
                  )}
                </span>
                {site.stopped?.by !== "site" && (
                  <Button
                    size="xs"
                    variant={site.stopped ? undefined : "danger"}
                    aria-label={`${site.stopped ? "恢复" : "停用"} ${site.origin}`}
                    onClick={() => setAsking(site)}
                  >
                    {site.stopped ? "恢复" : "停用"}
                  </Button>
                )}
              </li>
            ))}
          </Panel>
        </PageSection>
      </Reveal>
      <ConfirmDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        onClosed={() => setError(null)}
        busy={write.isPending}
        title={lifting ? "恢复这个后端？" : "停用这个后端？"}
        text={
          <span className="font-mono break-all text-ink">{last?.origin}</span>
        }
        error={error}
        actions={
          <>
            <Button
              onClick={() => setAsking(null)}
              aria-disabled={write.isPending || undefined}
            >
              返回
            </Button>
            <Button
              variant={lifting ? "primary" : "danger"}
              aria-disabled={write.isPending || undefined}
              onClick={submit}
            >
              {write.isPending
                ? lifting
                  ? "正在恢复…"
                  : "正在停用…"
                : lifting
                  ? "恢复"
                  : "停用"}
            </Button>
          </>
        }
      >
        {lifting ? (
          <BackendLifted who="这个判定器" />
        ) : (
          <BackendStops
            who="用这个判定器的红包"
            going={last?.hongbao ?? 0}
            back="你随时能恢复。"
          />
        )}
      </ConfirmDialog>
    </>
  );
}

/** What 停用后端 comes to, its author's or the 站长's (`who` it is for). */
export function BackendStops({
  who,
  going,
  back,
}: {
  who: string;
  /** 红包 still going that use it. */
  going: number;
  back: string;
}) {
  return (
    <ul className="grid list-disc gap-1.5 pl-5 text-sm text-ink-2">
      <li>
        停用后，{who}都连不上它，它推送的结果也不收；用到它的红包不能再开放。
      </li>
      {going > 0 && (
        <li>
          正在进行的 {going}{" "}
          个红包不会结束。判定时要问它的会连不上；判定器没处理这种情况就算出错，提交连着
          5 次或定时更新 1 次，这个红包就暂停领取，恢复后端也不会接着开。
        </li>
      )}
      <li>{back}</li>
    </ul>
  );
}

export function BackendLifted({ who }: { who: string }) {
  return (
    <p className="text-sm text-ink-2">
      恢复后，{who}
      又能连它，它推送的结果也会收。停用时推送过来的没有收下，要它再推送一次。
    </p>
  );
}
