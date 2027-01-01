import {
  JUDGE_LIMITS,
  JUDGE_NAME_LIMITS,
  type JudgeCheck,
  type JudgeDeclarations,
  type JudgeExplanation,
  type JudgeNetworkEntry,
  type JudgeParam,
  type JudgeTryInput,
  type MyJudge,
} from "@hb/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangle,
  Check,
  ClipboardPaste,
  FileUp,
  Info,
  ListChecks,
  X,
} from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ActivityRequestError, refused } from "../../lib/activities";
import { cn } from "../../lib/cn";
import {
  carryNewJudge,
  fetchJudgeVersion,
  fetchMyJudge,
  myJudgeKey,
  useMyJudges,
} from "../../lib/judge";
import { useSessionUser } from "../../lib/session";
import { backendOf, networkWords, writtenAddress } from "../judges/judge-bits";
import { SquarePicker } from "../judges/square-picker";
import { Callout } from "../page/page";
import { WindowDialog } from "../shell/window-dialog";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { CodeEditor } from "../ui/code-editor";
import { CopyLabelButton } from "../ui/copy-button";
import { Field, TextInput } from "../ui/field";
import { Reveal, Swap } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { counter, type ErrorOf, QuietLine, type Update } from "./fields";
import { type FormState, withJudgeDefaults } from "./form-state";
import { CardButton, FilePicker, fromClipboard, JudgeCard } from "./judge-card";
import { JudgeEntries, LoadingJudge, PickedJudge } from "./judge-picker";
import { siteFills } from "./page-params";
import { ParamsFields, ParamsUnitContext, paramsFor } from "./params-fields";
import { ParamsPage } from "./params-page";
import type { FormForPage, SettlePage } from "./params-page-bridge";
import { useFormUnit } from "./points-funding";
import { testCount } from "./steps";
import { TryJudge } from "./try-judge";
import type { useBorrowJudge } from "./use-borrow-judge";
import type { JudgeDeploy } from "./use-judge-deploy";

type BorrowJudge = ReturnType<typeof useBorrowJudge>;

/**
 * tests.json in the same lacquer card as judge.js (07 §5; the user,
 * 2026-11-22: its 粘贴 floated outside the box, and its note read oddly):
 * its head says what the tests are for, the box takes typing or ⌘V, and
 * 粘贴 and 从文件选 sit in the card's foot as judge.js's do.
 */
function TestsBox({
  value,
  error,
  disabled,
  frozen,
  note,
  onChange,
}: {
  value: string;
  error?: string;
  disabled: boolean;
  /** One more sentence after its own (复制一份来改: 原作者的测试不会复制过来). */
  note?: string;
  /**
   * Saving, or waiting on 重试原提交: the step's fieldset stops native
   * controls only, so the editor is told too.
   */
  frozen: boolean;
  onChange: (value: string) => void;
}) {
  const id = "hb-code-tests";
  const file = useRef<HTMLInputElement>(null);
  const noteId = useId();
  const labelId = useId();
  const paste = async () => {
    // No clipboard permission: the box takes ⌘V as ever.
    if (!(await fromClipboard(onChange))) document.getElementById(id)?.focus();
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {/* The editor is no form control: its name, with its count, goes by
          aria-labelledby. */}
      <span
        id={labelId}
        className="flex flex-wrap items-baseline gap-x-2 gap-y-1"
      >
        <span className="font-mono text-sm font-medium text-ink">
          tests.json
        </span>
        <span className="text-xs text-ink-3">{testCount(value)}</span>
      </span>
      <Squircle radius={radius.card}>
        <div
          className={cn(
            "hb-judge-card grid min-w-0 grid-cols-[minmax(0,1fr)]",
            error && "hb-lacquer-invalid",
          )}
        >
          <div className="hb-judge-rule flex min-w-0 items-center gap-2.5 border-b px-3.5 py-2.5">
            <Squircle radius={9}>
              <span className="hb-judge-mark grid size-8 shrink-0 place-items-center">
                <ListChecks className="size-4" aria-hidden="true" />
              </span>
            </Squircle>
            <span className="grid min-w-0 flex-1">
              <span className="hb-judge-name truncate text-sm font-semibold">
                测试
              </span>
              <span id={noteId} className="hb-judge-quiet text-xs text-pretty">
                部署时会用这些测试检查代码，只有你自己看得到。{note}
              </span>
            </span>
          </div>
          <CodeEditor
            id={id}
            labelledBy={labelId}
            describedBy={[noteId, error ? `${id}-error` : ""].join(" ").trim()}
            value={value}
            onChange={onChange}
            language="json"
            placeholder={
              '{\n  "tests": [\n    { "name": "答对", "input": "flag{…}", "expect": { "ok": true } }\n  ]\n}'
            }
            disabled={disabled || frozen}
            invalid={Boolean(error)}
            rows={6}
            maxRows={16}
          />
          {!disabled && (
            <div className="hb-judge-rule flex flex-wrap items-center gap-1 border-t px-2 py-1.5">
              <CardButton disabled={frozen} onClick={() => void paste()}>
                <ClipboardPaste aria-hidden="true" />
                粘贴
              </CardButton>
              <CardButton
                disabled={frozen}
                onClick={() => file.current?.click()}
              >
                <FileUp aria-hidden="true" />
                从文件选
              </CardButton>
            </div>
          )}
        </div>
      </Squircle>
      <FilePicker
        pickerRef={file}
        accept=".json,application/json"
        onText={onChange}
      />
      <Reveal show={Boolean(error)}>
        <p id={`${id}-error`} className="text-xs text-danger">
          {error}
        </p>
      </Reveal>
    </div>
  );
}

function Row({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {ok ? (
        <Check
          className="draw-tick mt-0.5 size-4 shrink-0 text-success"
          aria-label="通过"
        />
      ) : (
        <X className="mt-0.5 size-4 shrink-0 text-danger" aria-label="没过" />
      )}
      <span className={cn("min-w-0", ok ? "text-ink-2" : "text-danger")}>
        {children}
      </span>
    </li>
  );
}

/** A deploy's (or rerun's) result, row by row (07 §5). */
function CheckResult({ check }: { check: JudgeCheck }) {
  const loaded = check.problems.length === 0 && !check.loadProblem;
  const passedTests = check.tests.filter((test) => test.passed).length;
  return (
    <ul className="ticks-in-turn grid gap-1.5" aria-label="测试结果">
      <Row ok={check.problems.length === 0}>
        import 都在清单里
        {check.problems.map((problem) => (
          <span
            key={`${problem.line}:${problem.message}`}
            className="block text-xs"
          >
            第 {problem.line} 行：{problem.message}
          </span>
        ))}
      </Row>
      {check.problems.length === 0 && (
        <Row ok={loaded}>
          {check.declarations.hooks
            ? `代码能加载、导出了 ${check.declarations.hooks.names.length} 个事件处理函数`
            : "代码能加载、导出了 judge"}
          {check.loadProblem && (
            <span className="block text-xs break-all">{check.loadProblem}</span>
          )}
        </Row>
      )}
      {check.testsProblem ? (
        <Row ok={false}>{check.testsProblem}</Row>
      ) : (
        loaded && (
          <Row ok={passedTests === check.tests.length}>
            测试 {passedTests} / {check.tests.length} 通过
            {check.slowestMs !== null && ` · 最慢 ${check.slowestMs} 毫秒`}
            {check.tests
              .filter((test) => !test.passed)
              .slice(0, 5)
              .map((test) => (
                <span key={test.name} className="block text-xs break-all">
                  {test.name}：{test.problem}
                </span>
              ))}
          </Row>
        )
      )}
      {check.networkProblems && (
        <Row ok={false}>
          联网
          {check.networkProblems.map((problem) => (
            <span key={problem} className="block text-xs break-all">
              {problem}
            </span>
          ))}
        </Row>
      )}
      {check.declarationProblems && (
        <Row ok={false}>
          参数声明写得不对
          {check.declarationProblems.map((problem) => (
            <span key={problem} className="block text-xs break-all">
              {problem}
            </span>
          ))}
        </Row>
      )}
      {check.reminders?.map((reminder) => (
        <li key={reminder} className="pl-6 text-xs break-all text-warning">
          {reminder}
        </li>
      ))}
      {check.unstable.length > 0 && (
        <li className="pl-6 text-xs text-warning">
          两次跑出的结果不一样：{check.unstable.join("、")}
          。用了真随机，重放会对不上。
        </li>
      )}
    </ul>
  );
}

/**
 * 联网 (docs/programmable-hongbao-design.md §9.5): the addresses the code
 * may ask, read from it by its deploy, and what that means for whom; an
 * 地址参数 in words (docs/judge-address-design.md §4); and the site whose
 * 事件 it takes (docs/judge-hooks-design.md §3).
 */
function NetworkNote({
  network,
  backend,
  params,
}: {
  network: JudgeNetworkEntry[];
  backend: ReturnType<typeof backendOf>;
  params: readonly JudgeParam[];
}) {
  return (
    // A fill box: the callout's squircle (04 §8; sweep 2026-11-21).
    <Squircle radius={radius.callout}>
      <div className="grid gap-1.5 bg-fill px-3.5 py-3">
        {network.length > 0 && (
          <p className="text-sm text-ink">
            联网：
            {network.map((entry, index) => (
              <span key={networkWords(entry, params)}>
                {index > 0 && "、"}
                {writtenAddress(entry) !== null ? (
                  <span className="font-mono break-all">
                    {writtenAddress(entry)}
                  </span>
                ) : (
                  networkWords(entry, params)
                )}
              </span>
            ))}
          </p>
        )}
        {backend && (
          <p className="text-sm text-ink">
            后端：
            <span className={backend.site ? "font-mono break-all" : undefined}>
              {backend.words}
            </span>
          </p>
        )}
        <ul className="grid gap-1 text-xs text-ink-2">
          {network.length > 0 && (
            <>
              <li>领的人提交的内容可能被发到这些地址。</li>
              <li>
                代码公开后，写在代码里的令牌谁都能看到，到时记得把它作废。
              </li>
              <li>
                红包结束后，领的人能看到自己那几次判定的返回内容，别在返回里放不想公开的东西。
              </li>
            </>
          )}
          {backend && (
            <li>
              后端推送的结果会改金额。签名用的私钥泄露了，要马上换掉，也能在编辑判定器里停用这个后端。
            </li>
          )}
        </ul>
      </div>
    </Squircle>
  );
}

/** “今天还能部署 7 次”, or that today's are used up (07 §5). */
function quotaText(judge: JudgeDeploy) {
  if (judge.deploysLeft === undefined) return null;
  return judge.deploysLeft > 0 ? (
    <>
      今天还能部署{" "}
      <b className="font-semibold text-ink tabular-nums">{judge.deploysLeft}</b>{" "}
      次
    </>
  ) : (
    `今天的 ${judge.deployLimit ?? ""} 次部署用完了，明天再来`
  );
}

/**
 * 部署 (07 §5): a new version's 部署并跑测试 with today's count, or for a
 * version whose tests changed 重新跑测试 (no deploy, nothing counted); the
 * last run's rows; and why 保存并开放 waits, once it was pressed.
 */
function DeployArea({
  judge,
  frozen,
  gated,
}: {
  judge: JudgeDeploy;
  frozen: boolean;
  gated: boolean;
}) {
  const check = judge.result?.check;
  const backend = backendOf(check?.declarations);
  const used = judge.deploysLeft === 0;
  // A version whose run failed takes no second deploy: a new one does.
  const failed = Boolean(judge.version) && judge.result?.passed === false;
  // Its rows went with the page that ran it (a draft opened again): a
  // rerun, free, brings them back.
  const unseen = failed && !check;
  const fresh = !judge.version && judge.status !== "empty";
  // Grey but focusable while it runs (07 §1): it was just pressed. A new
  // 判定器 waits for its name (docs/judge-square-design.md §1).
  const held =
    !fresh || used || judge.busy || frozen || !judge.known || judge.unnamed;
  return (
    <fieldset
      id="hb-code-check"
      aria-label="部署"
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-3 outline-none"
    >
      <Reveal show={Boolean(check)}>
        {check && <CheckResult check={check} />}
      </Reveal>
      <Reveal show={Boolean(judge.network || backend)}>
        {(judge.network || backend) && (
          <NetworkNote
            network={judge.network ?? []}
            backend={backend}
            params={check?.declarations.params ?? []}
          />
        )}
      </Reveal>
      {judge.rerun && judge.version ? (
        <Callout icon={Info} className="items-center [&>div:last-child]:flex-1">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="min-w-0 flex-1">
              {judge.upgraded
                ? `第 ${judge.version.n} 版是按旧规则（有份数）写的，要按新规则重新跑一遍测试，才能用来发红包。重新跑不算部署次数。`
                : `tests.json 改过了，要在第 ${judge.version.n} 版上重新跑一遍测试，才能用来发红包。重新跑不算部署次数。`}
            </span>
            <Button
              size="xs"
              aria-disabled={judge.busy || frozen || undefined}
              data-disabled={judge.busy || frozen || undefined}
              onClick={() => {
                if (!judge.busy && !frozen) void judge.deploy();
              }}
            >
              {judge.pending === "rerun"
                ? "正在跑测试…"
                : judge.upgraded
                  ? "按新规则重新跑测试"
                  : "重新跑测试"}
            </Button>
          </span>
        </Callout>
      ) : (
        // A version deployed shows a button only when its run failed.
        (!judge.version || failed) && (
          <div className="grid gap-1.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Button
                variant="lacquer"
                size="sm"
                aria-disabled={held || undefined}
                data-disabled={held || undefined}
                onClick={() => {
                  if (!held) void judge.deploy();
                }}
              >
                {judge.pending === "deploy" ? "正在部署…" : "部署并跑测试"}
              </Button>
              {unseen && (
                <Button
                  size="xs"
                  aria-disabled={judge.busy || frozen || undefined}
                  data-disabled={judge.busy || frozen || undefined}
                  onClick={() => {
                    if (!judge.busy && !frozen) void judge.deploy();
                  }}
                >
                  {judge.pending === "rerun" ? "正在跑测试…" : "重新跑测试"}
                </Button>
              )}
              <span className="min-w-0 flex-1 text-xs text-ink-2">
                {fresh && judge.unnamed ? (
                  "先给判定器起个名字"
                ) : (
                  <>
                    {failed && "改了代码才能再部署"}
                    {failed && quotaText(judge) && " · "}
                    {quotaText(judge)}
                  </>
                )}
              </span>
            </div>
            {unseen && (
              <p className="text-xs text-ink-3">
                上次是哪几条测试没过，这里没有记下来。重新跑一遍测试就能看到，不算部署次数。
              </p>
            )}
            {/* Stopped by 保存并开放, the red line below says why instead. */}
            {/* Used up: only a version to put back (换回) still helps. */}
            {fresh && !(gated && judge.gate) && (!used || judge.restore) && (
              <p className="text-xs text-ink-3">
                {used
                  ? "换回已经部署过的版本不用部署，照样能用来发红包。"
                  : "部署会把这份代码存成判定器的新一版，并在线上跑一遍你的测试。以后只改测试的话，重新跑不算部署次数。"}
              </p>
            )}
          </div>
        )
      )}
      {/* Read out by the form's alert region, as it happens. */}
      <Reveal show={Boolean(judge.error)}>
        <p className="text-sm text-danger">{judge.error}</p>
      </Reveal>
      <Reveal show={gated && Boolean(judge.gate)}>
        <p className="text-sm text-danger">{judge.gate}</p>
      </Reveal>
    </fieldset>
  );
}

/**
 * The 判定器's name and line (docs/judge-square-design.md §1): first on
 * its card, the name needed before the first deploy makes it.
 */
export function JudgeNameFields({
  form,
  update,
  errorOf,
  locked,
}: {
  form: FormState;
  update: Update;
  errorOf: ErrorOf;
  locked: boolean;
}) {
  const set = (key: "name" | "description") => (value: string) =>
    update((current) => ({
      ...current,
      judge: { ...current.judge, [key]: value },
    }));
  return (
    // Side by side when there is room for both.
    <div className="@container/naming">
      <div className="grid gap-4 @min-[30rem]/naming:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Field
          label="名字"
          htmlFor="hb-judge-name"
          hint="最多 20 个字，在“我的判定器”里靠它认出来。"
          error={errorOf("hb-judge-name")}
          aside={counter(form.judge.name, JUDGE_NAME_LIMITS.name)}
        >
          <TextInput
            id="hb-judge-name"
            value={form.judge.name}
            placeholder="比如：猜数字"
            disabled={locked}
            invalid={Boolean(errorOf("hb-judge-name"))}
            autoComplete="off"
            onChange={(event) => set("name")(event.target.value)}
          />
        </Field>
        <Field
          label="一句说明（选填）"
          htmlFor="hb-judge-description"
          hint="参加的人也看得到。"
          error={errorOf("hb-judge-description")}
          aside={counter(form.judge.description, JUDGE_NAME_LIMITS.description)}
        >
          <TextInput
            id="hb-judge-description"
            value={form.judge.description}
            placeholder="比如：猜 1–100 之间的数，猜中的领"
            disabled={locked}
            invalid={Boolean(errorOf("hb-judge-description"))}
            autoComplete="off"
            onChange={(event) => set("description")(event.target.value)}
          />
        </Field>
      </div>
    </div>
  );
}

/**
 * judge.js as a 判定器 card with 换回 above it, tests.json, and 部署 (07
 * §5): the form's ② 判定器 when writing one, and 判定器页's 部署新版本
 * (docs/judge-square-design.md §8).
 */
export function JudgeWriter({
  form,
  update,
  errorOf,
  locked,
  frozen,
  judge,
  gated,
  testsNote,
  beforeDeploy,
}: {
  form: FormState;
  update: Update;
  errorOf: ErrorOf;
  locked: boolean;
  frozen: boolean;
  judge: JudgeDeploy;
  gated: boolean;
  testsNote?: string;
  /** Between tests.json and 部署: /judges/new's 设置 (§16.1). */
  beforeDeploy?: ReactNode;
}) {
  const check = judge.result?.check;
  const problemLines =
    check?.fingerprint === judge.fingerprint
      ? (check?.problems.map((problem) => problem.line) ?? [])
      : [];
  const setTests = (value: string) =>
    update((current) => ({
      ...current,
      judge: { ...current.judge, tests: value },
    }));
  return (
    <>
      <div className="flex flex-col gap-2.5">
        {/* 换回 (§5): the latest passing version, put back with no deploy. */}
        <Reveal show={!locked && Boolean(judge.restore)}>
          {judge.restore && (
            <Callout
              tone="warning"
              icon={AlertTriangle}
              className="items-center [&>div:last-child]:flex-1"
            >
              <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {/* A version deployed already takes no second deploy:
                    the deploy area says what it waits for. */}
                <span className="min-w-0 flex-1">
                  {judge.version ? (
                    <>
                      代码换了：判定器 第 {judge.version.n}{" "}
                      版还没有测试全过，可以换回测试全过的第 {judge.restore.n}{" "}
                      版。
                    </>
                  ) : (
                    <>
                      代码换了：和测试全过的判定器 第 {judge.restore.n}{" "}
                      版不一样，要部署这一版才能开放；或者换回去。
                    </>
                  )}
                </span>
                <Button
                  size="xs"
                  aria-disabled={judge.busy || frozen || undefined}
                  data-disabled={judge.busy || frozen || undefined}
                  onClick={() => {
                    if (!judge.busy && !frozen) judge.restoreCode();
                  }}
                >
                  换回第 {judge.restore.n} 版
                </Button>
              </span>
            </Callout>
          )}
        </Reveal>
        <JudgeCard
          code={form.judge.code}
          judge={judge}
          locked={locked}
          busy={frozen || judge.busy}
          problemLines={problemLines}
          error={errorOf("hb-code-code")}
        />
      </div>
      <TestsBox
        value={form.judge.tests}
        error={errorOf("hb-code-tests")}
        disabled={locked}
        frozen={frozen}
        note={testsNote}
        onChange={setTests}
      />
      {beforeDeploy}
      {!locked && <DeployArea judge={judge} frozen={frozen} gated={gated} />}
    </>
  );
}

/**
 * 查看代码 (§15.4, §16.3): the picked version's code, read only, over the
 * form; for one's own, its 判定器页 in a new tab, where it is changed.
 */
function CodeDialog({
  open,
  onClose,
  name,
  author,
  ownId,
  n,
  code,
}: {
  open: boolean;
  onClose: () => void;
  name: string;
  /** Another's: whose. */
  author?: string;
  /** One's own: its 判定器页. */
  ownId?: string;
  /** None for an opened 红包's code from before 判定器. */
  n?: number;
  code: string;
}) {
  const titleId = useId();
  return (
    <WindowDialog
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      width="40rem"
    >
      <div className="flex max-h-[min(44rem,85dvh)] flex-col">
        <header className="grid gap-1 px-5 pt-4 pb-3">
          <div className="flex items-center justify-between gap-3">
            <h2 id={titleId} className="text-lg font-semibold text-ink">
              代码
            </h2>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="关闭"
              className="-mr-2"
              onClick={onClose}
            >
              <X />
            </Button>
          </div>
          <p className="flex items-center justify-between gap-3 text-sm text-ink-2">
            <span className="min-w-0 truncate">
              判定器「{name}」
              {[author && `@${author}`, n !== undefined && `第 ${n} 版`]
                .filter(Boolean)
                .map((part) => `· ${part}`)
                .join(" ")}
            </span>
            <span className="-mr-2 flex shrink-0 gap-1.5">
              {ownId && (
                <ButtonLink
                  size="sm"
                  href={`/judges/${encodeURIComponent(ownId)}/edit`}
                >
                  去编辑判定器 ↗
                </ButtonLink>
              )}
              <CopyLabelButton value={code} variant="quiet" size="sm">
                复制代码
              </CopyLabelButton>
            </span>
          </p>
        </header>
        <div className="view-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-5">
          <CodeEditor
            value={code}
            language="js"
            readOnly
            labelledBy={titleId}
            rows={6}
            maxRows={30}
          />
        </div>
      </div>
    </WindowDialog>
  );
}

/**
 * A draft's code that is no 判定器's version that passed (§16.3): written
 * here before 发红包 stopped taking code. What it is, and the ways on: to
 * /judges/new with it, back to the version that passed, a rerun that is
 * no deploy, its 判定器页, or another 判定器.
 */
function UnsavedCode({
  form,
  judge,
  frozen,
  onSwap,
}: {
  form: FormState;
  judge: JudgeDeploy;
  frozen: boolean;
  onSwap: () => void;
}) {
  const navigate = useNavigate();
  const version = judge.version;
  const busy = frozen || judge.busy;
  const text = !version
    ? "这份草稿里的代码还没有部署成判定器。发红包这里不再写代码：去写一个判定器部署它，或者换一个判定器。"
    : judge.rerun && judge.upgraded
      ? `这份草稿里的判定器 第 ${version.n} 版是按旧规则（有份数）写的，要按新规则重新跑一遍测试才能开放，不算部署。`
      : judge.rerun
        ? `这份草稿里的判定器 第 ${version.n} 版要在线上重新跑一遍测试才能开放，不算部署。`
        : `这份草稿里的判定器 第 ${version.n} 版测试没过。去编辑判定器部署新版本，或者换一个判定器。`;
  return (
    // Where 保存并开放 sends one it stopped (as to the picked card).
    <div id="hb-judge-picked" tabIndex={-1} className="grid gap-2 outline-none">
      <Callout
        tone="warning"
        icon={AlertTriangle}
        className="items-center [&>div:last-child]:flex-1"
      >
        <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="min-w-0 basis-full">{text}</span>
          {!version && (
            <Button
              size="xs"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (busy) return;
                carryNewJudge({
                  name: form.judge.name.trim(),
                  description: form.judge.description.trim(),
                  code: form.judge.code,
                  tests: form.judge.tests,
                });
                void navigate({ to: "/judges/new" });
              }}
            >
              去写一个判定器
            </Button>
          )}
          {version && judge.rerun && (
            <Button
              size="xs"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) void judge.deploy();
              }}
            >
              {judge.pending
                ? "正在跑测试…"
                : judge.upgraded
                  ? "按新规则重新跑测试"
                  : "重新跑测试"}
            </Button>
          )}
          {judge.restore && (
            <Button
              size="xs"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) judge.restoreCode();
              }}
            >
              换回第 {judge.restore.n} 版
            </Button>
          )}
          {version && !judge.rerun && form.judge.judgeId && (
            <ButtonLink
              size="xs"
              variant="secondary"
              href={`/judges/${encodeURIComponent(form.judge.judgeId)}/edit`}
            >
              去编辑判定器 ↗
            </ButtonLink>
          )}
          <Button
            size="xs"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onSwap();
            }}
          >
            换一个
          </Button>
        </span>
      </Callout>
      <Reveal show={Boolean(judge.error)}>
        <p className="text-sm text-danger">{judge.error}</p>
      </Reveal>
    </div>
  );
}

/**
 * ② 判定器 (代码判定红包, in place of 怎么领; docs/judge-square-design.md
 * §6, §16.3): picked, never written — from the 判定器广场 (its 我的 too),
 * or written at /judges/new and picked after. Then the params its version
 * declares, the prompt shown to claimants and 试一试.
 */
export function CodeStep({
  form,
  update,
  errorOf,
  locked,
  frozen,
  judge,
  openSheet,
  deadline,
  timingError,
  scopeError,
  timeLine,
  scopeLine,
  userId,
  sealed,
  pageProblem,
  borrow,
  start,
  hint,
  untyped,
}: {
  form: FormState;
  update: Update;
  errorOf: ErrorOf;
  locked: boolean;
  /** Saving, or waiting on 重试原提交 (the form's fieldset lock). */
  frozen: boolean;
  judge: JudgeDeploy;
  openSheet: (group: "timing" | "scope") => void;
  deadline?: string;
  timingError?: string;
  scopeError?: string;
  timeLine: string;
  scopeLine: string;
  userId: string;
  /** 封票 (docs/judge-wake-design.md §5): what its sender gives up, said. */
  sealed: boolean;
  /** Its page to fill the params on is down (judge-wake §7.2): why, or null. */
  pageProblem: string | null;
  /** Another's 判定器 from the 广场 (§15.4): picked, 联网 asked first. */
  borrow: BorrowJudge;
  /**
   * 用它发红包 (/new?judge=, §6): the 判定器 to pick as the step opens,
   * put in by `commit` as the form's starting point; `done` with its
   * first param, to take the focus.
   */
  start?: {
    judgeId: string;
    commit: Update;
    done: (picked: boolean) => void;
  };
  /**
   * 用它发红包 (§6): said over the card once it is picked, till the
   * sender goes on — what comes next, as the params are no longer here.
   */
  hint?: string;
  /** Nobody types into the 红包页's box (judge-issues.ts judgeTypes): no 提示 to write. */
  untyped: boolean;
}) {
  const navigate = useNavigate();
  const set = (key: "prompt") => (value: string) =>
    update((current) => ({
      ...current,
      judge: { ...current.judge, [key]: value },
    }));
  const borrowed = form.judge.borrowed;
  const usedN = borrowed?.n ?? judge.version?.n;
  const named = usedN !== undefined ? `判定器 第 ${usedN} 版 ` : "判定器";
  // 我的判定器, for a newer version of the one picked (有第 4 版).
  const mine = useMyJudges(userId, !locked);
  const usable = (mine.data ?? []).filter((item) => item.usable !== null);
  const queryClient = useQueryClient();
  // 换一个: the two ways to pick again, over what was picked.
  const [swapping, setSwapping] = useState(false);
  // A pick on its way (§6): its card, named when the name is known, until
  // the 判定器 is in.
  const [loading, setLoading] = useState<{ name: string | null } | null>(
    start ? { name: null } : null,
  );
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [viewing, setViewing] = useState(false);
  const hasCode = Boolean(form.judge.code.trim());
  // One's own as a card: a version of it that passed, or whatever an
  // opened 红包 keeps (from before 判定器, with no version); other code is
  // a draft's from before (§16.3).
  const ownCard =
    locked || Boolean(form.judge.judgeId && judge.version && judge.ready);
  const shown = loading
    ? "loading"
    : swapping && !locked
      ? "pick"
      : borrowed
        ? "card"
        : !hasCode
          ? "pick"
          : !judge.known
            ? "loading"
            : ownCard
              ? "card"
              : "unsaved";
  const mineNow = usable.find((item) => item.id === form.judge.judgeId);
  const newer =
    mineNow?.usable && judge.version && mineNow.usable.n > judge.version.n
      ? mineNow.usable.n
      : undefined;
  // Its version withdrawn (judge-square §17): another opens instead.
  const withdrawn = judge.version?.withdrawn ? judge.version.n : undefined;

  /**
   * Its newest usable version, put in: code, tests, params and defaults.
   * Whether it is in.
   */
  const pick = async (picked: MyJudge, commit: Update = update) => {
    if (!picked.usable) return false;
    setPicking(true);
    setLoading({ name: picked.name });
    setPickError(null);
    try {
      // Its declarations come with it (the form reads them from its
      // detail), so its params open with its card, not after.
      const [version] = await Promise.all([
        fetchJudgeVersion(picked.id, picked.usable.n),
        queryClient.fetchQuery({
          queryKey: myJudgeKey(userId, picked.id),
          queryFn: () => fetchMyJudge(picked.id),
        }),
      ]);
      commit((current) =>
        withJudgeDefaults(
          {
            ...current,
            judge: {
              ...current.judge,
              judgeId: picked.id,
              name: picked.name,
              description: picked.description,
              code: version.code,
              tests: version.tests,
              versions: version.versions,
              params: paramsFor(
                version.declarations?.params ?? [],
                current.judge.params,
              ),
              borrowed: null,
            },
          },
          version.declarations?.hongbao,
        ),
      );
      setSwapping(false);
      return true;
    } catch (failure) {
      setPickError(
        refused(failure)
          ? failure.message
          : "没有取到这个判定器：网络或服务出了问题。可以再试一次。",
      );
      return false;
    } finally {
      setPicking(false);
      setLoading(null);
    }
  };
  /**
   * Another's from the 广场 (§15.4): the version others use, 联网 asked
   * first; the same one again keeps its answer. One's own met there: its
   * newest that passed, as from 我的, whichever others use.
   */
  const pickOther = async (
    judgeId: string,
    commit: Update = update,
    name: string | null = null,
  ) => {
    setBrowsing(false);
    setPickError(null);
    setLoading({ name });
    try {
      const outcome = await borrow.pick(judgeId, {
        acked:
          form.judge.judgeId === judgeId
            ? (borrowed?.networkAck ?? null)
            : null,
        commit,
      });
      if ("picked" in outcome) {
        setSwapping(false);
        return true;
      }
      if ("own" in outcome) {
        // As it stands now: 我的 here may be older than its last deploy.
        const own =
          (await fetchMyJudge(judgeId).catch(() => null)) ??
          usable.find((item) => item.id === judgeId);
        if (own) return await pick(own, commit);
      }
      return false;
    } finally {
      setLoading(null);
    }
  };
  // 用它发红包 (§6): one's own (its newest version that passed) or
  // another's (the version others use), picked as the step opens; a
  // card says it is on its way, and what went wrong stays here, the
  // ways to pick another below it.
  const begun = useRef(false);
  useEffect(() => {
    if (!start || begun.current) return;
    begun.current = true;
    void (async () => {
      let picked = false;
      try {
        const own = await fetchMyJudge(start.judgeId);
        queryClient.setQueryData(myJudgeKey(userId, own.id), own);
        if (own.usable) picked = await pick(own, start.commit);
        else setPickError("这个判定器还没有测试全过的版本。");
      } catch (failure) {
        if (failure instanceof ActivityRequestError && failure.status === 404)
          picked = await pickOther(start.judgeId, start.commit);
        else
          setPickError(
            refused(failure)
              ? failure.message
              : "没有取到这个判定器：网络或服务出了问题。可以再试一次。",
          );
      } finally {
        setLoading(null);
        start.done(picked);
      }
    })();
  });
  const picked = shown === "card";
  // Told as it is picked, not at opening, amount and params filled for it.
  const pageDown =
    pageProblem === null
      ? undefined
      : { tone: "danger" as const, text: `${pageProblem}，先不能开放。` };
  return (
    // A grid of one shrinkable column: the long lines of the code stay in
    // their editors and never widen the step. Its children are no Reveals;
    // the columns inside that hold one are flex.
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
      {/* 用它发红包 (§6): what comes next, over the picked card. */}
      <Reveal show={Boolean(hint) && picked} className="min-w-0">
        <Callout icon={Info}>
          <p id="hb-judge-hint">{hint}</p>
        </Callout>
      </Reveal>
      <Swap id={shown}>
        {shown === "loading" ? (
          <LoadingJudge
            name={loading ? loading.name : form.judge.name || null}
          />
        ) : shown === "pick" ? (
          <JudgeEntries
            busy={picking || borrow.busy}
            error={errorOf("hb-code-code")}
            onBrowse={() => setBrowsing(true)}
            onWrite={() => void navigate({ to: "/judges/new" })}
            onBack={swapping && hasCode ? () => setSwapping(false) : undefined}
          />
        ) : shown === "card" && borrowed ? (
          <PickedJudge
            name={form.judge.name}
            description={form.judge.description}
            source={
              borrowed.source.featured
                ? "站长精选"
                : `@${borrowed.source.author.username}`
            }
            n={borrowed.n}
            newer={borrowed.source.newer ?? undefined}
            notice={
              borrowed.source.takenDown
                ? {
                    tone: "danger",
                    text: "这个判定器已被站长撤下，换一个才能开放。",
                  }
                : (pageDown ??
                  (!borrowed.source.listed
                    ? {
                        tone: "quiet",
                        text: "作者已经让它退出判定器广场，不影响你用它开放这个红包。",
                      }
                    : undefined))
            }
            locked={locked}
            busy={borrow.busy || frozen}
            onView={() => setViewing(true)}
            onSwap={() => setSwapping(true)}
            onNewer={() => {
              if (form.judge.judgeId) void pickOther(form.judge.judgeId);
            }}
          />
        ) : shown === "card" ? (
          <PickedJudge
            name={form.judge.name || "判定器"}
            description={form.judge.description}
            n={judge.version?.n}
            newer={withdrawn === undefined ? newer : undefined}
            back={withdrawn === undefined ? undefined : mineNow?.usable?.n}
            notice={
              withdrawn === undefined
                ? pageDown
                : {
                    tone: "danger",
                    text: `你撤回了第 ${withdrawn} 版，换一个版本才能开放。`,
                  }
            }
            locked={locked}
            busy={picking || frozen}
            onView={() => setViewing(true)}
            onSwap={() => setSwapping(true)}
            onNewer={() => {
              if (mineNow) void pick(mineNow);
            }}
          />
        ) : (
          <UnsavedCode
            form={form}
            judge={judge}
            frozen={frozen}
            onSwap={() => setSwapping(true)}
          />
        )}
      </Swap>
      <Reveal show={Boolean(pickError ?? borrow.error)} className="min-w-0">
        <p className="text-sm text-danger">{pickError ?? borrow.error}</p>
      </Reveal>
      <SquarePicker
        open={browsing}
        onClose={() => setBrowsing(false)}
        userId={userId}
        busy={picking || borrow.busy}
        onPick={(judgeId, name) => void pickOther(judgeId, update, name)}
      />
      {shown === "card" && (
        <CodeDialog
          open={viewing}
          onClose={() => setViewing(false)}
          name={form.judge.name || "判定器"}
          author={borrowed?.source.author.username}
          ownId={borrowed ? undefined : (form.judge.judgeId ?? undefined)}
          n={usedN}
          code={form.judge.code}
        />
      )}
      {/* Under the 判定器, once it is in: opening with it, not before. One
          written for another 判定器 stays to be cleared. */}
      <Reveal
        show={picked && !(untyped && form.judge.prompt === "")}
        className="min-w-0"
      >
        <Field
          label="领取时的提示"
          htmlFor="hb-code-prompt"
          hint="显示在领取的人的输入框上方。"
          error={errorOf("hb-code-prompt")}
          aside={counter(form.judge.prompt, JUDGE_LIMITS.promptCharacters)}
        >
          <TextInput
            id="hb-code-prompt"
            value={form.judge.prompt}
            placeholder="例如：输入你解出的 flag"
            disabled={locked}
            invalid={Boolean(errorOf("hb-code-prompt"))}
            autoComplete="off"
            onChange={(event) => set("prompt")(event.target.value)}
          />
        </Field>
      </Reveal>
      {locked ? (
        <>
          <p className="px-1 text-sm text-ink-2">{deadline ?? timeLine}</p>
          <p className="px-1 text-sm text-ink-2">{scopeLine}</p>
        </>
      ) : (
        <>
          <QuietLine
            id="hb-quiet-timing"
            text={deadline ?? timeLine}
            error={timingError}
            onOpen={() => openSheet("timing")}
          />
          <QuietLine
            id="hb-quiet-scope"
            text={scopeLine}
            error={scopeError}
            onOpen={() => openSheet("scope")}
          />
        </>
      )}
      <p className="text-xs text-ink-3">
        {locked ? "由" : "开放后由"}
        {named}判定每次提交，不能再换；结束后所有人都能看到代码。
        {sealed &&
          "这个判定器会让大家的提交在结束前保密，红包站不给你看；有别人提交过以后，不能提前结束。"}
      </p>
    </div>
  );
}

/**
 * 代码判定's params (judge-square §3, §6), a step after 发多少: what they
 * mean, check() and explain() hang on the pool and its unit, known by now.
 * 试一试 under them judges on both.
 */
export function ParamsStep({
  form,
  update,
  locked,
  frozen,
  declarations,
  paramErrorsOf,
  explanation,
  explaining,
  network,
  tried,
  usedN,
  page,
}: {
  form: FormState;
  update: Update;
  locked: boolean;
  /** Saving, or waiting on 重试原提交 (the form's fieldset lock). */
  frozen: boolean;
  /** What the version the code is declares (§3, §4); null before it is known. */
  declarations: JudgeDeclarations | null;
  /** A param's problems: its declaration's rules, then the code's check(). */
  paramErrorsOf: (key: string) => string[];
  /** What explain() last said as the params were filled (§3.3). */
  explanation: JudgeExplanation | null;
  /** The params are being asked about now. */
  explaining: boolean;
  /** Where the version may go (联网), for its 地址参数 and 密钥. */
  network: readonly JudgeNetworkEntry[] | null;
  /** The 红包 试一试 judges on, as filled in so far, in 分. */
  tried: JudgeTryInput["hongbao"];
  /** The version opened with. */
  usedN: number | undefined;
  /** Its 判定器's own page to fill them on (judge-wake §7.2); null: none. */
  page: {
    url: string;
    known: boolean;
    unread: boolean;
    problem: string | null;
    silent: boolean;
    onSilent: (silent: boolean) => void;
    said: FormForPage;
    checked: boolean;
    settle: RefObject<SettlePage | null>;
    onRecheck: () => Promise<unknown>;
    rechecking: boolean;
    uncheckable: boolean;
  } | null;
}) {
  const formUnit = useFormUnit(form);
  const sessionUser = useSessionUser();
  const params = declarations?.params ?? [];
  // Under its page: what no page gets, and what explain() says.
  const besides =
    params.some(siteFills) ||
    (explanation !== null &&
      (explanation.summary.length > 0 ||
        Object.keys(explanation.warnings).length > 0));
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {page && (
        <ParamsPage
          key={page.url}
          url={page.url}
          known={page.known}
          unread={page.unread}
          author={form.judge.borrowed?.source.author.username ?? null}
          problem={page.problem}
          silent={page.silent}
          onSilent={page.onSilent}
          form={page.said}
          frozen={frozen}
          checked={page.checked}
          settle={page.settle}
          onChange={(values) =>
            update((current) => ({
              ...current,
              judge: {
                ...current.judge,
                params: { ...current.judge.params, ...values },
              },
            }))
          }
          onRecheck={page.onRecheck}
          rechecking={page.rechecking}
          uncheckable={page.uncheckable}
        />
      )}
      <Reveal
        show={params.length > 0 && (page === null || besides)}
        className="min-w-0"
      >
        {/* 三方积分: money params in its 最小单位 (third-party-points §10). */}
        <ParamsUnitContext.Provider value={formUnit}>
          <ParamsFields
            params={params}
            only={page ? siteFills : undefined}
            values={form.judge.params}
            errorsOf={paramErrorsOf}
            explanation={explanation}
            explaining={explaining}
            locked={locked}
            network={network}
            ownId={sessionUser?.linuxDoId}
            keys={{
              filled: form.judge.keysFilled,
              typed: form.judge.keys,
              onType: (key, value) =>
                update((current) => {
                  const { [key]: _left, ...rest } = current.judge.keys;
                  return {
                    ...current,
                    judge: {
                      ...current.judge,
                      keys: value === null ? rest : { ...rest, [key]: value },
                    },
                  };
                }),
            }}
            onChange={(key, value) =>
              update((current) => ({
                ...current,
                judge: {
                  ...current.judge,
                  params: { ...current.judge.params, [key]: value },
                },
              }))
            }
          />
        </ParamsUnitContext.Provider>
      </Reveal>
      <CodeTry
        form={form}
        locked={locked}
        frozen={frozen}
        tried={tried}
        usedN={usedN}
      />
    </div>
  );
}

/**
 * 试一试 (§6): after the pool and the params, which it judges on — under
 * the params, or under 发多少 for a 判定器 that declares none.
 */
export function CodeTry({
  form,
  locked,
  frozen,
  tried,
  usedN,
}: {
  form: FormState;
  locked: boolean;
  frozen: boolean;
  tried: JudgeTryInput["hongbao"];
  usedN: number | undefined;
}) {
  const formUnit = useFormUnit(form);
  const judgeId = form.judge.judgeId;
  return (
    <Reveal
      show={Boolean(!locked && judgeId && usedN !== undefined)}
      className="min-w-0"
    >
      {judgeId && usedN !== undefined && (
        <TryJudge
          judgeId={judgeId}
          n={usedN}
          params={form.judge.params}
          hongbao={tried}
          prompt={form.judge.prompt}
          disabled={frozen}
          unit={formUnit}
        />
      )}
    </Reveal>
  );
}
