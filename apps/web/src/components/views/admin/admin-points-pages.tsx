// One 三方积分's own pages in 网站管理 (docs/third-party-points-design.md
// §7): 设置 (every setting, each word as it renders; under review, the
// answer beside them), 文案改动 (before and after, unseen marked,
// 都看过了), 接口测试记录 (each run, its steps when opened) and 操作记录
// (§17: who did what, newest first).
// One level down from the list, each with its way back to the row it came
// from (/admin/points?id=). 发放记录 is points-records.tsx, shared with the
// issuer.
import { formatCount } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Check, ChevronRight, X } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { ActivityRequestError, failureText } from "../../../lib/activities";
import { useOnePress } from "../../../lib/admin-points";
import { cn } from "../../../lib/cn";
import {
  type AdminPointsDetail,
  type PointsCopy,
  type PointsEvent,
  type SelfTestRun,
  statusWords,
  useAdminPointsActions,
  useAdminPointsDetail,
  useAdminPointsEvents,
} from "../../../lib/points";
import { pointsEventLine } from "../../../lib/points-words";
import { clockLabel } from "../../../lib/roster-time";
import { amountText } from "../../../lib/units";
import { LazyListEnd, useQueryLazyList } from "../../page/lazy-list";
import {
  EmptyNote,
  InfoList,
  Page,
  PageHeader,
  PageSection,
  Panel,
} from "../../page/page";
import {
  type Loadable,
  PageLoad,
  queryLoad,
  ResultLoad,
  resultOf,
} from "../../page/page-state";
import { useWindowInfo } from "../../shell/window-info";
import { Button } from "../../ui/button";
import { Field, TextArea } from "../../ui/field";
import { NoteMarkdown } from "../../ui/markdown";
import { PointsCapsule } from "../../ui/points-mark";
import { Reveal } from "../../ui/reveal";
import { radius, Squircle } from "../../ui/squircle";
import { type ChipTone, StatusChip } from "../../ui/status-chip";
import { MessageView } from "../message-view";
import { statusTones } from "../points-view";
import { DetailRows } from "./admin-frame";
import { AdminLink } from "./admin-links";

/** The words an issuer writes (§6), in the 设置页's order. */
const copyFields = [
  ["intro", "介绍"],
  ["keyGuide", "怎么拿到密钥"],
  ["noRecipient", "领取者还没开户时"],
  ["arrival", "到账后"],
  ["notAllowed", "不让发给领取者时"],
  ["insufficient", "余额不够时"],
  ["keyInvalid", "密钥失效时"],
] as const satisfies readonly (readonly [keyof PointsCopy, string])[];

const fieldWords: Record<string, string> = {
  name: "名称",
  unit: "单位",
  issuerName: "网站名称",
  baseUrl: "接口地址",
  step: "最小单位",
  rate: "每秒最多调用",
  ...Object.fromEntries(copyFields),
};

/** A page of one system: its header with the way back, then `children`. */
function SystemPage({
  id,
  title,
  description,
  actions,
  also = [],
  wide = false,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode | ((detail: AdminPointsDetail) => ReactNode);
  actions?: (detail: AdminPointsDetail) => ReactNode;
  /**
   * The page's own reads besides the system (操作记录's list): 刷新 reads
   * them again with it, though the page shows without waiting for them
   * (sweep 2026-11-21 ADM-8).
   */
  also?: { refetch: () => Promise<unknown> }[];
  /** Room for a column beside the content (the review). */
  wide?: boolean | ((detail: AdminPointsDetail) => boolean);
  children: (detail: AdminPointsDetail) => ReactNode;
}) {
  const query = useAdminPointsDetail(id);
  const detail = query.data;
  const base = queryLoad(query);
  const load: Loadable = {
    ...base,
    refetch: async () => {
      const [ok] = await Promise.all([
        base.refetch(),
        ...also.map((read) => read.refetch()),
      ]);
      return ok;
    },
  };
  if (query.error instanceof ActivityRequestError && query.error.status === 404)
    return (
      <MessageView
        title="没有找到这个积分"
        text="地址不对，或者它已经不在了。"
      />
    );
  return (
    <PageLoad load={load}>
      {detail && (
        <Page
          width={
            (typeof wide === "function" ? wide(detail) : wide)
              ? "wide"
              : "narrow"
          }
        >
          <PageHeader
            back={{
              label: "三方积分",
              href: `/admin/points?id=${encodeURIComponent(id)}`,
            }}
            title={
              <span className="inline-flex flex-wrap items-center gap-2">
                <PointsCapsule name={detail.system.name} />
                {title}
              </span>
            }
            description={
              (typeof description === "function"
                ? description(detail)
                : description) ?? detail.system.issuerName
            }
            actions={actions?.(detail)}
            refreshable
          />
          {children(detail)}
        </Page>
      )}
    </PageLoad>
  );
}

/** How a run of the self-test went. */
function testResult(test: SelfTestRun): { text: string; tone: ChipTone } {
  if (test.status === "passed") return { text: "全部通过", tone: "success" };
  if (test.status === "failed") {
    const last = test.steps.at(-1);
    // None failed: it broke off on this side.
    if (!last || last.ok)
      return {
        text: last ? `没有跑完，做到第 ${last.n} 步` : "没有跑完",
        tone: "warning",
      };
    return { text: `停在第 ${last.n} 步：${last.title}`, tone: "danger" };
  }
  return { text: "进行中", tone: "neutral" };
}

/**
 * 设置, and while it is under review the page to review it on: what the
 * adder filled in, and beside it (under it on a phone, where one arrives
 * having read it) the last self-test and the answer. Answered, the column
 * stays and says how it went.
 */
export function AdminPointsConfig({ id }: { id: string }) {
  const { roomy } = useWindowInfo();
  const [answered, setAnswered] = useState<"approved" | "returned" | null>(
    null,
  );
  const reviews = (detail: AdminPointsDetail) =>
    detail.system.status === "reviewing" || answered !== null;
  return (
    <SystemPage
      id={id}
      title="设置"
      wide={reviews}
      // On a phone the answer is past what there is to read.
      description={(detail) =>
        !roomy && answered === null && detail.system.status === "reviewing"
          ? "等你审核：看完内容，在最下面通过或退回。"
          : undefined
      }
    >
      {(detail) =>
        reviews(detail) ? (
          <div
            className={
              roomy
                ? "grid grid-cols-[minmax(0,1fr)_22rem] items-start gap-6"
                : "flex flex-col gap-6"
            }
          >
            <div className="flex min-w-0 flex-col gap-6">
              <Config detail={detail} reviewed />
            </div>
            <aside aria-label="审核" className="sticky top-4">
              <Review
                detail={detail}
                answered={answered}
                onAnswer={setAnswered}
              />
            </aside>
          </div>
        ) : (
          <Config detail={detail} />
        )
      }
    </SystemPage>
  );
}

function Config({
  detail: { system },
  reviewed = false,
}: {
  detail: AdminPointsDetail;
  /** The review beside it says when it was handed in and how it tests. */
  reviewed?: boolean;
}) {
  const unit = { unit: system.unit, step: system.step };
  return (
    <>
      <InfoList
        items={[
          { label: "名称", value: system.name },
          { label: "单位", value: system.unit },
          { label: "最小单位", value: amountText(system.step, unit) },
          {
            label: "网站名称",
            value: (
              <a
                href={`https://${system.host}`}
                target="_blank"
                rel="noreferrer noopener"
                className="underline decoration-ink-3/50 underline-offset-3 hover:decoration-ink"
              >
                {system.issuerName}
              </a>
            ),
          },
          { label: "接口地址", value: system.baseUrl },
          { label: "每秒最多调用", value: `${system.rate} 次` },
          {
            label: "添加的人",
            value: (
              <AdminLink to="/admin/users" search={{ id: system.ownerId }}>
                @{system.ownerUsername}
              </AdminLink>
            ),
          },
          ...(reviewed
            ? []
            : [
                ...(system.status === "retired"
                  ? []
                  : [
                      {
                        label: "接口测试",
                        value: system.passed
                          ? "当前接口地址已通过"
                          : "当前接口地址没通过",
                      },
                    ]),
                {
                  label: "提交审核",
                  value: system.submittedAt
                    ? clockLabel(system.submittedAt)
                    : "还没提交",
                },
              ]),
          ...(system.onlineAt
            ? [{ label: "上线", value: clockLabel(system.onlineAt) }]
            : []),
          ...(system.reviewNote
            ? [{ label: "上次审核意见", value: system.reviewNote }]
            : []),
        ]}
      />
      <PageSection
        title="说明文字"
        description="添加的人写的，按它们在页面上的样子显示。"
      >
        <InfoList
          items={copyFields.map(([key, label]) => ({
            label,
            value: system[key] ? (
              <NoteMarkdown className="text-sm">{system[key]}</NoteMarkdown>
            ) : (
              <span className="text-sm text-ink-3">没写，用本站的默认说法</span>
            ),
          }))}
        />
      </PageSection>
    </>
  );
}

/** The answer to a system under review: 通过 or 退回, with words for its adder. */
function Review({
  detail: { system, tests },
  answered,
  onAnswer,
}: {
  detail: AdminPointsDetail;
  answered: "approved" | "returned" | null;
  onAnswer: (answer: "approved" | "returned") => void;
}) {
  const { review } = useAdminPointsActions();
  const navigate = useNavigate();
  const noteId = useId();
  const [note, setNote] = useState("");
  // 退回 was pressed with nothing written: what to change is needed then.
  const [missing, setMissing] = useState(false);
  const press = useOnePress();
  const busy = review.isPending;
  // Which answer is on its way: only that button says so, not 通过 for a
  // 退回 (sweep 2026-11-21 ADM-5).
  const sending = busy ? review.variables?.approve : undefined;
  const test = tests[0];
  const hint = `写给添加的人 @${system.ownerUsername}。通过时可以不写，退回时要写明改什么。`;
  const answer = (approve: boolean) => {
    if (busy) return;
    if (!approve && note.trim() === "") {
      setMissing(true);
      document.getElementById(noteId)?.focus();
      return;
    }
    setMissing(false);
    press((done) =>
      review.mutate(
        { id: system.id, approve, note: note.trim() },
        {
          onSuccess: () => onAnswer(approve ? "approved" : "returned"),
          onSettled: done,
        },
      ),
    );
  };
  return (
    <Panel className="flex flex-col gap-4 p-4">
      <span className="flex flex-wrap items-center gap-2">
        <b className="text-base font-semibold text-ink">审核</b>
        <StatusChip tone={statusTones[system.status]}>
          {statusWords[system.status]}
        </StatusChip>
      </span>
      <DetailRows
        rows={[
          {
            label: "提交审核",
            value: system.submittedAt ? clockLabel(system.submittedAt) : "—",
          },
          {
            label: "接口测试",
            value: (
              <span className="grid gap-0.5">
                <span className={system.passed ? undefined : "text-danger"}>
                  {system.passed ? "当前接口地址已通过" : "当前接口地址没通过"}
                </span>
                <span className="text-xs text-ink-3">
                  {test
                    ? `最近一次 ${clockLabel(test.startedAt)}，${testResult(test).text}`
                    : "还没有做过"}
                </span>
              </span>
            ),
          },
        ]}
      />
      <Reveal show={answered === null}>
        <div className="grid gap-3">
          <Field
            label="审核意见"
            htmlFor={noteId}
            live
            hint={hint}
            error={
              missing && (
                // The hint can run to two lines: it keeps its place unseen,
                // so the buttons under it stay where they were pressed.
                <span className="grid">
                  <span
                    aria-hidden
                    className="invisible col-start-1 row-start-1"
                  >
                    {hint}
                  </span>
                  <span className="col-start-1 row-start-1">
                    写一下要改什么，再点“退回”。
                  </span>
                </span>
              )
            }
          >
            <TextArea
              id={noteId}
              rows={3}
              value={note}
              maxLength={200}
              invalid={missing}
              onChange={(event) => {
                setNote(event.target.value);
                setMissing(false);
              }}
            />
          </Field>
          {review.error && (
            <p role="alert" className="text-sm text-danger">
              {failureText(
                review.error,
                "审核没有完成：网络或服务出了问题。可以再试一次。",
              )}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              aria-disabled={busy || undefined}
              onClick={() => answer(true)}
            >
              {sending === true ? "正在提交…" : "通过，上线"}
            </Button>
            <Button
              aria-disabled={busy || undefined}
              onClick={() => answer(false)}
            >
              {sending === false ? "正在退回…" : "退回"}
            </Button>
          </div>
        </div>
      </Reveal>
      <Reveal show={answered !== null}>
        <div className="grid justify-items-start gap-3">
          <p role="status" className="text-sm text-ink">
            {answered === "returned"
              ? "已经退回，对方改好以后可以再提交。"
              : "已经通过，现在可以用它发红包了。"}
          </p>
          <Button onClick={() => void navigate({ href: "/admin/points" })}>
            回到三方积分
          </Button>
        </div>
      </Reveal>
    </Panel>
  );
}

export function AdminPointsChanges({ id }: { id: string }) {
  const actions = useAdminPointsActions();
  const failure = actions.seen.error;
  return (
    <SystemPage
      id={id}
      title="文案改动"
      description="提交审核以后，添加的人每改一处就记一条。没看过的标红点。"
      actions={(detail) =>
        detail.changes.some((change) => change.seenAt === null) ? (
          <Button
            aria-disabled={actions.seen.isPending || undefined}
            onClick={() => {
              if (!actions.seen.isPending) actions.seen.mutate(id);
            }}
          >
            {actions.seen.isPending ? "正在标记…" : "都看过了"}
          </Button>
        ) : undefined
      }
    >
      {({ changes }) => (
        <>
          <Reveal show={failure !== null}>
            <p role="alert" className="text-sm text-danger">
              {failureText(
                failure,
                "标记没有完成：网络或服务出了问题。可以再试一次。",
              )}
            </p>
          </Reveal>
          {changes.length === 0 ? (
            <EmptyNote title="还没有改动" text="提交审核以后还没改过。" />
          ) : (
            <Panel className="grid px-4">
              {changes.map((change) => (
                <div
                  key={change.id}
                  className="grid gap-1 border-line border-b py-3 text-sm last:border-b-0"
                >
                  <span className="flex flex-wrap items-center gap-2 text-ink">
                    <b className="font-medium">
                      {fieldWords[change.field] ?? change.field}
                    </b>
                    {change.seenAt === null && (
                      <StatusChip tone="danger" dot>
                        没看过
                      </StatusChip>
                    )}
                    <span className="ml-auto text-xs text-ink-3">
                      @{change.username} · {clockLabel(change.createdAt)}
                    </span>
                  </span>
                  <span className="break-all text-ink-3 line-through">
                    {change.before || "（空）"}
                  </span>
                  <span className="break-all text-ink-2">
                    {change.after || "（空）"}
                  </span>
                </div>
              ))}
            </Panel>
          )}
        </>
      )}
    </SystemPage>
  );
}

export function AdminPointsTests({ id }: { id: string }) {
  return (
    <SystemPage
      id={id}
      title="接口测试记录"
      description="添加的人做的接口测试，最近的在前，点一次测试看每一步。"
    >
      {({ tests }) =>
        tests.length === 0 ? (
          <EmptyNote
            title="还没有做过接口测试"
            text="添加的人做过以后会列在这里。"
          />
        ) : (
          <Panel className="grid gap-0.5 p-1.5">
            <ul className="arrive-rows arrive-few flex flex-col gap-0.5">
              {tests.map((test, index) => (
                <TestRun key={test.id} test={test} first={index === 0} />
              ))}
            </ul>
          </Panel>
        )
      }
    </SystemPage>
  );
}

/** One run: when, how it ended and against which address; its steps opened. */
function TestRun({ test, first }: { test: SelfTestRun; first: boolean }) {
  const [open, setOpen] = useState(first);
  const stepsId = useId();
  const result = testResult(test);
  return (
    <li className="flex flex-col text-sm">
      <Squircle radius={radius.row}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={stepsId}
          onClick={() => setOpen(!open)}
          className="press flex w-full items-center gap-3 p-3 text-left hover:bg-fill-2"
        >
          <span className="grid min-w-0 flex-1 gap-1">
            <span className="flex flex-wrap items-center gap-2">
              <b className="font-medium text-ink">
                {clockLabel(test.startedAt)}
              </b>
              <StatusChip tone={result.tone}>{result.text}</StatusChip>
            </span>
            <span className="truncate text-xs text-ink-3">{test.baseUrl}</span>
          </span>
          <ChevronRight
            className={cn(
              "size-4 shrink-0 text-ink-3 transition-transform duration-200 motion-reduce:transition-none",
              open && "rotate-90",
            )}
            aria-hidden="true"
          />
        </button>
      </Squircle>
      <Reveal show={open}>
        <ol id={stepsId} className="grid gap-1.5 px-3 pt-1 pb-3">
          {test.steps.map((step) => (
            <li key={step.n} className="grid gap-0.5">
              <span className="flex items-center gap-2">
                {step.ok ? (
                  <Check
                    className="size-4 shrink-0 text-success"
                    aria-label="通过"
                  />
                ) : (
                  <X
                    className="size-4 shrink-0 text-danger"
                    aria-label="没通过"
                  />
                )}
                <span className="min-w-0 text-ink">
                  {step.n}. {step.title}
                </span>
                <span className="ml-auto shrink-0 text-xs text-ink-3 tabular-nums">
                  {step.ms} 毫秒
                </span>
              </span>
              {!step.ok && (
                <span className="pl-6 font-mono text-xs break-all text-ink-2">
                  {step.note ?? step.got}
                </span>
              )}
            </li>
          ))}
        </ol>
      </Reveal>
    </li>
  );
}

/** Who did it, in the 站长's words. */
function actorOf(event: PointsEvent) {
  if (event.actor === "system") return "系统";
  if (event.actor === "admin")
    return event.actorUsername ? `站长 @${event.actorUsername}` : "站长";
  return event.actorUsername ? `添加的人 @${event.actorUsername}` : "添加的人";
}

/**
 * 操作记录 (§17): review, 暂停 and 恢复 with their reasons, 下架, settings
 * changed, the breaker, self-tests and the 站长's moves on payouts; newest
 * first, 50 at a time. What happened before 2026-11-16 is only its first
 * 上线, a pause in force then and its 下架.
 */
export function AdminPointsEvents({ id }: { id: string }) {
  const query = useAdminPointsEvents(id);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  const events = query.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <SystemPage
      id={id}
      title="操作记录"
      description="谁在什么时候做了什么，最近的在前。"
      also={[query]}
    >
      {() => (
        // A failed read says so, with 重试, not 还没有记录 (sweep
        // 2026-11-21 ADM-8).
        <ResultLoad
          id={events.length ? "rows" : "empty"}
          load={resultOf(query)}
        >
          {events.length === 0 ? (
            <EmptyNote title="还没有记录" text="以后的每一步都会记在这里。" />
          ) : (
            <div className="grid gap-2">
              <Panel className="arrive-rows arrive-few grid px-4">
                {events.map((event) => (
                  <div
                    key={event.id}
                    className="grid gap-0.5 border-line border-b py-3 text-sm last:border-b-0"
                  >
                    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                      <span className="text-ink">
                        {pointsEventLine(event.action, event.note)}
                      </span>
                      <span className="ml-auto text-xs text-ink-3">
                        {clockLabel(event.at)}
                      </span>
                    </span>
                    <span className="text-xs text-ink-3">{actorOf(event)}</span>
                  </div>
                ))}
              </Panel>
              <LazyListEnd
                list={list}
                // Said only at the end, where someone looks for older ones.
                done={`共 ${formatCount(events.length)} 条，2026年11月16日以前的只记了上线、暂停和下架`}
              />
            </div>
          )}
        </ResultLoad>
      )}
    </SystemPage>
  );
}
