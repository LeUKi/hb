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
// §15.4, §23): the 站长精选 in order — 上移, 下移, 移出, each on its
// author's newest version by itself or pinned at one — and one more by its
// 编号 or address; those taken down, with 恢复. While a change is on its
// way the pressed button says 正在保存… and the others wait; rows slide,
// open and close as the list changes.

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const failed = (failure: unknown) =>
  refused(failure)
    ? failure.message
    : "保存没有完成：网络或服务出了问题。可以再试一次。";

/**
 * @作者 · 第 3 版 · 自动用最新版, or @作者 · 固定在第 3 版 (· 基于 @作者 for
 * the 站长's copy), under its name.
 */
function featureLine(feature: AdminJudgeFeature) {
  const version = `第\u00a0${feature.n}\u00a0版`;
  return [
    `@${feature.author.username}`,
    ...(feature.pinned ? [`固定在${version}`] : [version, "自动用最新版"]),
    feature.bySiteOwner && feature.basedOn ? `基于 @${feature.basedOn}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What newer version there is, and what it waits for (§23); null for none. */
function newerLine(feature: AdminJudgeFeature) {
  if (feature.waiting !== null)
    return `作者用第\u00a0${feature.waiting}\u00a0版开放一个红包后，这里自动换成第\u00a0${feature.waiting}\u00a0版。`;
  if (feature.newer !== null)
    return `作者有更新的第\u00a0${feature.newer}\u00a0版`;
  return null;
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

/** 自动用最新版, before the versions it may be pinned at. */
const NEWEST = "newest";

/** 版本: 自动用最新版, or 固定 at one of these. */
function VersionChoice({
  versions,
  value,
  disabled = false,
  onChange,
}: {
  versions: number[];
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Segmented
      label="版本"
      size="sm"
      value={value}
      disabled={disabled}
      onChange={onChange}
      options={[
        { value: NEWEST, label: "自动用最新版" },
        ...versions.map((version) => ({
          value: String(version),
          label: `第 ${version} 版`,
        })),
      ]}
    />
  );
}

/** The version a change on its way asks for this 判定器 (null: not one). */
const versionOf = (
  pending: JudgeCurationAction | undefined,
  judgeId: string,
) =>
  pending?.judgeId !== judgeId
    ? null
    : pending.kind === "pin"
      ? String(pending.n)
      : pending.kind === "follow"
        ? NEWEST
        : null;

/**
 * 选入: find one by its 编号 or address and put it in, on its author's
 * newest version by itself unless one is picked.
 */
function AddFeature() {
  const write = useJudgeCurationWrites();
  const inputId = useId();
  const [address, setAddress] = useState("");
  const [found, setFound] = useState<{
    page: JudgePage;
    versions: number[];
  } | null>(null);
  const [choice, setChoice] = useState(NEWEST);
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
      setChoice(NEWEST);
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
              {found.versions.length === 0 ? (
                <span className="text-sm text-ink-3">没有能选入的版本</span>
              ) : (
                <>
                  <VersionChoice
                    versions={found.versions}
                    value={choice}
                    onChange={setChoice}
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
                        {
                          kind: "feature",
                          judgeId: found.page.id,
                          ...(choice === NEWEST ? {} : { n: Number(choice) }),
                        },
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
  // The row whose versions are open to choose from (换版本).
  const [choosing, setChoosing] = useState<string | null>(null);
  const choicesId = useId();
  const run = (action: JudgeCurationAction, onDone?: () => void) => {
    if (sent.current || write.isPending) return;
    sent.current = true;
    setError(null);
    write.mutate(action, {
      onSuccess: onDone,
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
  const choose = ({ judgeId, n, pinned }: AdminJudgeFeature, value: string) => {
    const close = () => setChoosing(null);
    if (value === (pinned ? String(n) : NEWEST)) close();
    else if (value === NEWEST) run({ kind: "follow", judgeId }, close);
    else run({ kind: "pin", judgeId, n: Number(value) }, close);
  };
  /** 换版本: opens its versions under the row, and says when one is saving. */
  const changing = ({ judgeId }: AdminJudgeFeature) => {
    const mine = versionOf(pending, judgeId) !== null;
    return (
      <Button
        size="xs"
        aria-expanded={choosing === judgeId}
        aria-controls={`${choicesId}-${judgeId}`}
        aria-disabled={write.isPending || undefined}
        data-disabled={(write.isPending && !mine) || undefined}
        onClick={() => {
          if (!write.isPending)
            setChoosing((open) => (open === judgeId ? null : judgeId));
        }}
      >
        {mine ? "正在保存…" : "换版本"}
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
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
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
                {newerLine(feature) && (
                  <span className="text-xs text-ink-2">
                    {newerLine(feature)}
                  </span>
                )}
                {!feature.listed && (
                  <span className="text-xs text-ink-3">
                    不在广场里，暂时不显示
                  </span>
                )}
              </span>
              <span className="flex max-w-full shrink-0 flex-wrap gap-1.5">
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
                {press({ kind: "unfeature", judgeId: feature.judgeId }, "移出")}
                {changing(feature)}
              </span>
            </div>
            <Reveal show={choosing === feature.judgeId}>
              <div id={`${choicesId}-${feature.judgeId}`} className="pb-3">
                <VersionChoice
                  versions={feature.versions}
                  value={
                    versionOf(pending, feature.judgeId) ??
                    (feature.pinned ? String(feature.n) : NEWEST)
                  }
                  disabled={write.isPending}
                  onChange={(value) => choose(feature, value)}
                />
              </div>
            </Reveal>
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
        description="作者用新版开放过一个红包后，这里自动换成新版；不想跟着换的，可以固定在某一版。"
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
