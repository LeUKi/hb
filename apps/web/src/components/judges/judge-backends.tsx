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
    pushes ? "会推送事件" : "",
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
                      全部换过。不是你换的，就先停用它。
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
          <>
            <span className="font-mono break-all text-ink">{last?.origin}</span>
            <span className="mt-1 block">
              {lifting
                ? "恢复后，这个判定器又能连它，它推送的事件也会处理。停用时推送过来的没有收下，要它再推送一次。"
                : "停用后，用这个判定器的红包都连不上它，它推送的事件也不再处理，新的红包不能开放。正在进行的红包照常能提交，定时更新也照常。你随时能恢复。"}
            </span>
          </>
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
      />
    </>
  );
}
