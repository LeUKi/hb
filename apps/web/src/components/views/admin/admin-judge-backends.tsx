import {
  type AdminJudgeBackends,
  adminJudgeBackendStopSchema,
  JUDGE_BACKEND_REASON,
} from "@hb/contracts";
import { TriangleAlert } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useRef, useState } from "react";
import { refused } from "../../../lib/activities";
import {
  useAdminJudgeBackends,
  useAdminJudgeBackendWrites,
} from "../../../lib/admin";
import { fullTime } from "../../../lib/roster-time";
import { counter } from "../../hongbao-form/fields";
import { BackendLifted, BackendStops } from "../../judges/judge-backends";
import { Callout, EmptyNote, PageSection, Panel } from "../../page/page";
import { ConfirmDialog } from "../../shell/confirm-dialog";
import { Button } from "../../ui/button";
import { Field, isPlainEnter, Switch, TextInput } from "../../ui/field";
import { ListItem, Reveal, Swap } from "../../ui/reveal";
import { DetailPart } from "./admin-frame";

// 网站管理 · 判定器 · 后端 (docs/judge-hooks-design.md §3): the sites 还在
// 进行的红包 use, with 停用 for each, or for any by its address; those
// stopped, with 恢复, and 停下红包 where the 红包 that use one went on.

const failed = (failure: unknown) =>
  refused(failure)
    ? failure.message
    : "保存没有完成：网络或服务出了问题。可以再试一次。";

/** What becomes of a 红包 stopped with its backend. */
const stoppedWords =
  "停用后不能再领，已经记下的待结算照常发。剩下的：用🐟额发的退回红包作者；用 LDC 商户或三方积分发的，领一笔才扣一笔，没领的不会扣。";

const ForGood = ({ count }: { count: number }) => (
  <Callout tone="danger" icon={TriangleAlert}>
    这 {count} 个红包停用后不能恢复，恢复后端也不行。
  </Callout>
);

/** What a question is about: 停用 of a site, or one of a stopped one's. */
type Asking =
  | { kind: "stop"; origin: string; hongbao: number }
  | { kind: "stopHongbao" | "lift"; id: string; origin: string; count: number };

/** 矿洞夺宝、得寸进尺 等 4 个判定器. */
function judgesLine({
  judges,
  judgeCount,
}: AdminJudgeBackends["inUse"][number]) {
  const names = judges.map(({ name }) => name).join("、");
  return judgeCount > judges.length
    ? `${names} 等 ${judgeCount} 个判定器`
    : names;
}

/** 停用这个后端？ — with why, and the 红包 that use it if ticked. */
function StopDialog({
  asking,
  onClose,
}: {
  asking: Extract<Asking, { kind: "stop" }> | null;
  onClose: () => void;
}) {
  const write = useAdminJudgeBackendWrites();
  // What it was of stays through its closing.
  const [last, setLast] = useState(asking);
  if (asking && asking !== last) setLast(asking);
  const [reason, setReason] = useState("");
  const [hongbao, setHongbao] = useState(false);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sent = useRef(false);
  const origin = last?.origin ?? "";
  const count = last?.hongbao ?? 0;
  const read = adminJudgeBackendStopSchema.safeParse({
    origin,
    reason,
    hongbao: hongbao && count > 0,
  });
  const problem =
    !read.success && (tried || reason.trim() !== "")
      ? read.error.issues[0]?.message
      : undefined;
  const submit = () => {
    if (sent.current || write.isPending) return;
    setTried(true);
    if (!read.success) return;
    sent.current = true;
    setError(null);
    write.mutate(
      { kind: "stop", stop: read.data },
      {
        onSuccess: onClose,
        onError: (failure) => setError(failed(failure)),
        onSettled: () => {
          sent.current = false;
        },
      },
    );
  };
  return (
    <ConfirmDialog
      open={asking !== null}
      onClose={onClose}
      onClosed={() => {
        setReason("");
        setHongbao(false);
        setTried(false);
        setError(null);
        write.reset();
      }}
      busy={write.isPending}
      title="停用这个后端？"
      text={<span className="font-mono break-all text-ink">{origin}</span>}
      error={error}
      actions={
        <>
          <Button
            onClick={onClose}
            aria-disabled={write.isPending || undefined}
          >
            返回
          </Button>
          <Button
            variant="danger"
            aria-disabled={write.isPending || undefined}
            onClick={submit}
          >
            {write.isPending
              ? "正在停用…"
              : hongbao && count > 0
                ? `停用后端和 ${count} 个红包`
                : "停用"}
          </Button>
        </>
      }
    >
      <BackendStops
        who="所有判定器"
        going={hongbao ? 0 : count}
        back="在“已停用”里随时能恢复后端。"
      />
      <Field
        label="原因"
        htmlFor="judge-backend-reason"
        hint={`判定器的作者看得到，最多 ${JUDGE_BACKEND_REASON} 个字`}
        error={problem}
        aside={counter(reason, JUDGE_BACKEND_REASON)}
      >
        <TextInput
          id="judge-backend-reason"
          value={reason}
          invalid={Boolean(problem)}
          autoComplete="off"
          onChange={(event) => setReason(event.target.value)}
          onKeyDown={(event) => {
            if (isPlainEnter(event)) submit();
          }}
        />
      </Field>
      {count > 0 && (
        <div className="grid gap-2">
          <Switch
            checked={hongbao}
            label={`把用到它的 ${count} 个红包也停用`}
            description={stoppedWords}
            onChange={setHongbao}
          />
          <Reveal show={hongbao}>
            <ForGood count={count} />
          </Reveal>
        </div>
      )}
    </ConfirmDialog>
  );
}

/** 恢复, or 停用红包 of one stopped without them. */
function StoppedDialog({
  asking,
  onClose,
}: {
  asking: Exclude<Asking, { kind: "stop" }> | null;
  onClose: () => void;
}) {
  const write = useAdminJudgeBackendWrites();
  const [last, setLast] = useState(asking);
  if (asking && asking !== last) setLast(asking);
  const [error, setError] = useState<string | null>(null);
  const sent = useRef(false);
  const lifting = last?.kind !== "stopHongbao";
  const submit = () => {
    if (sent.current || write.isPending || !last) return;
    sent.current = true;
    setError(null);
    write.mutate(
      { kind: last.kind, id: last.id },
      {
        onSuccess: onClose,
        onError: (failure) => setError(failed(failure)),
        onSettled: () => {
          sent.current = false;
        },
      },
    );
  };
  return (
    <ConfirmDialog
      open={asking !== null}
      onClose={onClose}
      onClosed={() => {
        setError(null);
        write.reset();
      }}
      busy={write.isPending}
      title={
        lifting
          ? "恢复这个后端？"
          : `把用到它的 ${last?.count ?? 0} 个红包也停用？`
      }
      text={
        <span className="font-mono break-all text-ink">{last?.origin}</span>
      }
      error={error}
      actions={
        <>
          <Button
            onClick={onClose}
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
        <BackendLifted who="判定器" />
      ) : (
        <>
          <p className="text-sm text-ink-2">{stoppedWords}</p>
          <ForGood count={last?.count ?? 0} />
        </>
      )}
    </ConfirmDialog>
  );
}

/** Any other by its address: one no 红包 uses now. */
function OtherBackend({
  inUse,
  onAsk,
}: {
  inUse: AdminJudgeBackends["inUse"];
  onAsk: (asking: Asking) => void;
}) {
  const [address, setAddress] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  const ask = () => {
    const read = adminJudgeBackendStopSchema.shape.origin.safeParse(address);
    if (!read.success) {
      setProblem(read.error.issues[0]?.message);
      return;
    }
    onAsk({
      kind: "stop",
      origin: read.data,
      hongbao: inUse.find(({ origin }) => origin === read.data)?.hongbao ?? 0,
    });
  };
  return (
    <Field
      label="停用别的后端"
      htmlFor="judge-backend-address"
      hint="现在没有红包用到的，也可以先停用"
      error={problem}
    >
      <div className="flex gap-2">
        <TextInput
          id="judge-backend-address"
          value={address}
          invalid={Boolean(problem)}
          autoComplete="off"
          spellCheck={false}
          inputMode="url"
          placeholder="https://game.example.com"
          className="min-w-0 flex-1"
          onChange={(event) => {
            setAddress(event.target.value);
            setProblem(undefined);
          }}
          onKeyDown={(event) => {
            if (isPlainEnter(event)) ask();
          }}
        />
        <Button
          aria-disabled={address.trim() === "" || undefined}
          onClick={ask}
        >
          停用
        </Button>
      </div>
    </Field>
  );
}

function Stopped({
  stopped,
  onAsk,
}: {
  stopped: AdminJudgeBackends["stopped"];
  onAsk: (asking: Asking) => void;
}) {
  return (
    <Panel as="ul" className="flex flex-col px-4">
      <AnimatePresence initial={false}>
        {stopped.map((stop) => {
          const about = {
            id: stop.id,
            origin: stop.origin,
            count: stop.hongbao,
          };
          return (
            <ListItem
              key={stop.id}
              className="border-line border-b last:border-b-0"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
                <span className="grid min-w-0 flex-1 basis-48 gap-0.5">
                  <span className="font-mono text-sm break-all text-ink">
                    {stop.origin}
                  </span>
                  <span className="text-xs text-ink-3">
                    {fullTime(stop.stoppedAt)} 停用，原因：{stop.reason}
                  </span>
                  {stop.hongbao > 0 && (
                    <span className="text-xs text-ink-2">
                      {stop.hongbaoStoppedAt === null
                        ? `还有 ${stop.hongbao} 个进行中的红包用到它`
                        : `用到它的红包正在停用，还剩 ${stop.hongbao} 个`}
                    </span>
                  )}
                </span>
                <span className="flex shrink-0 gap-1.5">
                  {stop.hongbao > 0 && stop.hongbaoStoppedAt === null && (
                    <Button
                      size="xs"
                      variant="danger"
                      aria-label={`把用到 ${stop.origin} 的红包也停用`}
                      onClick={() => onAsk({ kind: "stopHongbao", ...about })}
                    >
                      停用红包
                    </Button>
                  )}
                  <Button
                    size="xs"
                    aria-label={`恢复 ${stop.origin}`}
                    onClick={() => onAsk({ kind: "lift", ...about })}
                  >
                    恢复
                  </Button>
                </span>
              </div>
            </ListItem>
          );
        })}
      </AnimatePresence>
    </Panel>
  );
}

export function JudgeBackends() {
  const query = useAdminJudgeBackends();
  const [asking, setAsking] = useState<Asking | null>(null);
  const data = query.data;
  return (
    <>
      <PageSection
        id="judge-backends"
        title="正在用的后端"
        description="进行中的红包用到的网站，由它们算结果：有的在判定时去问，有的会自己把结果推送过来。"
      >
        <Swap
          id={
            !data
              ? query.isError
                ? "failed"
                : "loading"
              : data.inUse.length === 0
                ? "empty"
                : "list"
          }
        >
          {!data ? (
            <Panel className="px-4 py-4">
              <DetailPart query={query} lines={3} what="后端">
                {() => null}
              </DetailPart>
            </Panel>
          ) : data.inUse.length === 0 ? (
            <EmptyNote title="进行中的红包都没有用到后端" />
          ) : (
            <Panel as="ul" className="flex flex-col px-4">
              <AnimatePresence initial={false}>
                {data.inUse.map((site) => (
                  <ListItem
                    key={site.origin}
                    className="border-line border-b last:border-b-0"
                  >
                    <div className="flex items-center gap-x-3 py-3">
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className="font-mono text-sm break-all text-ink">
                          {site.origin}
                        </span>
                        <span className="text-xs text-ink-3 [overflow-wrap:anywhere]">
                          {[
                            `${site.hongbao} 个红包`,
                            judgesLine(site),
                            site.pushes ? "会把结果推送过来" : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                        {site.keysReplacedAt !== undefined && (
                          <span className="text-xs text-warning">
                            它的公钥 {fullTime(site.keysReplacedAt)}{" "}
                            全部换过，可能换了主人，或者有人在冒充它。
                          </span>
                        )}
                      </span>
                      <Button
                        size="xs"
                        variant="danger"
                        aria-label={`停用 ${site.origin}`}
                        onClick={() =>
                          setAsking({
                            kind: "stop",
                            origin: site.origin,
                            hongbao: site.hongbao,
                          })
                        }
                      >
                        停用
                      </Button>
                    </div>
                  </ListItem>
                ))}
              </AnimatePresence>
            </Panel>
          )}
        </Swap>
        {data && (
          <Panel className="p-4">
            <OtherBackend inUse={data.inUse} onAsk={setAsking} />
          </Panel>
        )}
      </PageSection>
      <Reveal show={(data?.stopped.length ?? 0) > 0}>
        <PageSection id="judge-backends-stopped" title="已停用">
          <Stopped stopped={data?.stopped ?? []} onAsk={setAsking} />
        </PageSection>
      </Reveal>
      <StopDialog
        asking={asking?.kind === "stop" ? asking : null}
        onClose={() => setAsking(null)}
      />
      <StoppedDialog
        asking={asking && asking.kind !== "stop" ? asking : null}
        onClose={() => setAsking(null)}
      />
    </>
  );
}
