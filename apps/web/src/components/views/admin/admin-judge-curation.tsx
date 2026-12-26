import {
  type AdminJudgeCuration,
  type AdminJudgeFeature,
  JUDGE_OLDEST_PROTOCOL,
  type JudgePage,
} from "@hb/contracts";
import { Link } from "@tanstack/react-router";
import { AnimatePresence } from "motion/react";
import { useId, useRef, useState } from "react";
import { ActivityRequestError, refused } from "../../../lib/activities";
import {
  type JudgeCurationAction,
  useJudgeCuration,
  useJudgeCurationWrites,
} from "../../../lib/admin";
import { fetchJudgePage, fetchMyJudge } from "../../../lib/judge";
import { fullTime } from "../../../lib/roster-time";
import { RestoreDialog } from "../../judges/curation-dialogs";
import { EmptyNote, PageSection, Panel } from "../../page/page";
import { Button } from "../../ui/button";
import { isPlainEnter, Segmented, TextInput } from "../../ui/field";
import { ListItem, Reveal, Swap } from "../../ui/reveal";
import { DetailPart } from "./admin-frame";

// 网站管理 · 判定器 · 精选 and 已撤下 (docs/judge-square-design.md §9,
// §15.4): the 站长精选 in order — 上移, 下移, 移出, 换成第 N 版 — and
// one more by its 编号 or address; those taken down, with 恢复. While a
// change is on its way the pressed button says 正在保存… and the others
// wait; rows slide, open and close as the list changes.

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const failed = (failure: unknown) =>
  refused(failure)
    ? failure.message
    : "保存没有完成：网络或服务出了问题。可以再试一次。";

/** @作者 · 第 3 版 (· 基于 @作者 for the 站长's copy), under its name. */
function featureLine(feature: AdminJudgeFeature) {
  return [
    `@${feature.author.username}`,
    `第\u00a0${feature.n}\u00a0版`,
    feature.bySiteOwner && feature.basedOn ? `基于 @${feature.basedOn}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Whether `action` is the change on its way (its pressed button). */
const sameAction = (
  pending: JudgeCurationAction | undefined,
  action: JudgeCurationAction,
) =>
  pending !== undefined &&
  pending.kind === action.kind &&
  pending.judgeId === action.judgeId &&
  ("move" in pending ? pending.move : null) ===
    ("move" in action ? action.move : null);

/** 选入: find one by its 编号 or address, pick its version, put it in. */
function AddFeature() {
  const write = useJudgeCurationWrites();
  const inputId = useId();
  const [address, setAddress] = useState("");
  const [found, setFound] = useState<{
    page: JudgePage;
    versions: number[];
  } | null>(null);
  const [n, setN] = useState<number | null>(null);
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const adding = write.isPending && write.variables?.kind === "feature";
  // Set before the press is drawn: a second click in the same moment
  // would send it twice.
  const sent = useRef(false);
  const look = async () => {
    if (looking) return;
    setError(null);
    const id = UUID.exec(address)?.[0];
    if (!id) {
      setFound(null);
      setError("没有这个判定器");
      return;
    }
    setLooking(true);
    try {
      const page = await fetchJudgePage(id);
      if (!page.listed) {
        setFound(null);
        setError("这个判定器不在判定器广场里");
        return;
      }
      // The 站长's own: any version that passed and was not taken back
      // (撤回); another's: those that opened a 红包.
      const versions = page.own
        ? (await fetchMyJudge(id)).versions
            .filter(
              (version) =>
                version.passed &&
                version.protocol >= JUDGE_OLDEST_PROTOCOL &&
                version.withdrawnAt === null,
            )
            .map((version) => version.n)
        : page.versions.map((version) => version.n);
      setFound({ page, versions });
      setN(versions[0] ?? null);
    } catch (failure) {
      setFound(null);
      setError(
        failure instanceof ActivityRequestError && failure.status === 404
          ? "没有这个判定器"
          : failed(failure),
      );
    } finally {
      setLooking(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-60">
          <TextInput
            id={inputId}
            value={address}
            placeholder="判定器的编号或地址"
            aria-label="判定器的编号或地址"
            autoComplete="off"
            onChange={(event) => setAddress(event.target.value)}
            onKeyDown={(event) => {
              if (isPlainEnter(event)) void look();
            }}
          />
        </div>
        <Button
          size="sm"
          aria-disabled={looking || undefined}
          onClick={() => void look()}
        >
          {looking ? "正在查找…" : "查找"}
        </Button>
      </div>
      <Reveal show={Boolean(found)}>
        {found && (
          <Swap id={found.page.id}>
            <div className="flex flex-wrap items-center gap-3">
              <span className="min-w-0 flex-1 text-sm text-ink">
                {found.page.name} · @{found.page.author.username}
              </span>
              {n === null ? (
                <span className="text-sm text-ink-3">没有能选入的版本</span>
              ) : (
                <>
                  <Segmented
                    label="版本"
                    size="sm"
                    value={String(n)}
                    onChange={(value) => setN(Number(value))}
                    options={found.versions.map((version) => ({
                      value: String(version),
                      label: `第 ${version} 版`,
                    }))}
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    aria-disabled={write.isPending || undefined}
                    data-disabled={(write.isPending && !adding) || undefined}
                    onClick={() => {
                      if (sent.current || write.isPending) return;
                      sent.current = true;
                      setError(null);
                      write.mutate(
                        { kind: "feature", judgeId: found.page.id, n },
                        {
                          onSuccess: () => {
                            setFound(null);
                            setAddress("");
                          },
                          onError: (failure) => setError(failed(failure)),
                          onSettled: () => {
                            sent.current = false;
                          },
                        },
                      );
                    }}
                  >
                    {adding ? "正在保存…" : "选入"}
                  </Button>
                </>
              )}
            </div>
          </Swap>
        )}
      </Reveal>
      <Reveal show={Boolean(error)}>
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      </Reveal>
    </div>
  );
}

/** The 精选 rows in order, each with its changes. */
function Features({
  data,
  setError,
}: {
  data: AdminJudgeCuration;
  /** The failed change's line under the list (null as one starts). */
  setError: (message: string | null) => void;
}) {
  const write = useJudgeCurationWrites();
  const pending = write.isPending ? write.variables : undefined;
  // As in AddFeature: 移出 clicked twice is one change.
  const sent = useRef(false);
  const run = (action: JudgeCurationAction) => {
    if (sent.current || write.isPending) return;
    sent.current = true;
    setError(null);
    write.mutate(action, {
      onError: (failure) => setError(failed(failure)),
      onSettled: () => {
        sent.current = false;
      },
    });
  };
  /**
   * A row's button: 正在保存… once pressed, the others waiting. `off`: gray,
   * with nowhere to move it (the first up, the last down).
   */
  const press = (action: JudgeCurationAction, label: string, off = false) => {
    const mine = sameAction(pending, action);
    return (
      <Button
        size="xs"
        aria-disabled={off || write.isPending || undefined}
        data-disabled={off || (write.isPending && !mine) || undefined}
        onClick={() => {
          if (!off) run(action);
        }}
      >
        {mine ? "正在保存…" : label}
      </Button>
    );
  };
  const last = data.features.length - 1;
  return (
    <ol className="flex flex-col">
      <AnimatePresence initial={false}>
        {data.features.map((feature, index) => (
          <ListItem
            key={feature.judgeId}
            layout
            className="border-line border-b last:border-b-0"
          >
            <div className="grid gap-2 py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="grid min-w-0 flex-1 basis-48 gap-0.5">
                  <Link
                    to="/judges/$judgeId"
                    params={{ judgeId: feature.judgeId }}
                    className="group grid gap-0.5 [overflow-wrap:anywhere]"
                  >
                    <span className="text-sm text-ink group-hover:underline">
                      {feature.name}
                    </span>
                    <span className="text-xs text-ink-3">
                      {featureLine(feature)}
                    </span>
                  </Link>
                  {!feature.listed && (
                    <span className="text-xs text-ink-3">
                      不在广场里，暂时不显示
                    </span>
                  )}
                </span>
                <span className="flex shrink-0 gap-1.5">
                  {press(
                    { kind: "move", judgeId: feature.judgeId, move: "up" },
                    "上移",
                    index === 0,
                  )}
                  {press(
                    { kind: "move", judgeId: feature.judgeId, move: "down" },
                    "下移",
                    index === last,
                  )}
                  {press(
                    { kind: "unfeature", judgeId: feature.judgeId },
                    "移出",
                  )}
                </span>
              </div>
              {feature.newer !== null && (
                <div className="flex flex-wrap items-center gap-3 text-sm text-ink-2">
                  <span className="min-w-0 flex-1">
                    作者有第 {feature.newer} 版
                  </span>
                  {press(
                    {
                      kind: "version",
                      judgeId: feature.judgeId,
                      n: feature.newer,
                    },
                    `换成第 ${feature.newer} 版`,
                  )}
                </div>
              )}
            </div>
          </ListItem>
        ))}
      </AnimatePresence>
    </ol>
  );
}

export function JudgeCuration() {
  const query = useJudgeCuration();
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const data = query.data;
  const takenDown = data?.takenDown ?? [];
  return (
    <>
      <PageSection
        id="judge-features"
        title="精选"
        description="发红包第 2 步显示前 6 个。"
      >
        {/* Its frame from the start: bars while it reads, then the list,
            or a note when there is none (07 §1 空状态). */}
        <Swap
          id={
            !data
              ? query.isError
                ? "failed"
                : "loading"
              : data.features.length === 0
                ? "empty"
                : "list"
          }
        >
          {!data ? (
            <Panel className="px-4 py-4">
              <DetailPart query={query} lines={3} what="精选">
                {() => null}
              </DetailPart>
            </Panel>
          ) : data.features.length === 0 ? (
            <EmptyNote
              title="还没有精选的判定器"
              text="在下面填判定器的编号或地址，查找后选入。"
            />
          ) : (
            <Panel className="flex flex-col px-4">
              <Features data={data} setError={setError} />
            </Panel>
          )}
        </Swap>
        <Reveal show={Boolean(error)}>
          <p role="alert" className="px-1 text-sm text-danger">
            {error}
          </p>
        </Reveal>
        {data && (
          <Panel className="p-4">
            <AddFeature />
          </Panel>
        )}
      </PageSection>
      <Reveal show={takenDown.length > 0}>
        <PageSection id="judge-taken-down" title="已撤下">
          <Panel as="ul" className="flex flex-col px-4">
            <AnimatePresence initial={false}>
              {takenDown.map((judge) => (
                <ListItem
                  key={judge.judgeId}
                  className="border-line border-b last:border-b-0"
                >
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <Link
                        to="/judges/$judgeId"
                        params={{ judgeId: judge.judgeId }}
                        className="text-sm text-ink hover:underline"
                      >
                        {judge.name} · @{judge.author.username}
                      </Link>
                      <span className="text-xs text-ink-3">
                        {fullTime(Date.parse(judge.at))} 撤下，原因：
                        {judge.reason}
                      </span>
                    </span>
                    <Button
                      size="xs"
                      onClick={() => setRestoring(judge.judgeId)}
                    >
                      恢复
                    </Button>
                  </div>
                </ListItem>
              ))}
            </AnimatePresence>
          </Panel>
        </PageSection>
      </Reveal>
      <RestoreDialog
        judgeId={restoring ?? ""}
        open={restoring !== null}
        onClose={() => setRestoring(null)}
      />
    </>
  );
}
