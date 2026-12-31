import {
  formatCount,
  JUDGE_NAME_LIMITS,
  JUDGE_OLDEST_PROTOCOL,
  type JudgeDeclarations,
  type JudgeVersions,
  judgeDescriptionSchema,
  judgeNameSchema,
  type MyJudgeDetail,
  type MyJudgeVersion,
} from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { keyParams, paramValues } from "../../../../../kit/runtime/params.mjs";
import { ActivityRequestError, refused } from "../../lib/activities";
import {
  useJudgeActivities,
  useJudgePage,
  useMyJudge,
  useMyJudgeVersion,
  useSetJudgeListing,
  useUpdateMyJudge,
  useWithdrawJudgeVersion,
} from "../../lib/judge";
import { type SessionUser, useIdentity } from "../../lib/session";
import { JudgeWriter } from "../hongbao-form/code-step";
import { counter, type Update } from "../hongbao-form/fields";
import {
  carriedPage,
  emptyForm,
  type FormState,
  issuesOf,
} from "../hongbao-form/form-state";
import { ParamsFields, paramsFor } from "../hongbao-form/params-fields";
import { TryJudge } from "../hongbao-form/try-judge";
import { useJudgeDeploy } from "../hongbao-form/use-judge-deploy";
import { JudgeBackendsSection } from "../judges/judge-backends";
import {
  backendOf,
  JudgeHelpLinks,
  networkWords,
  statsLine,
} from "../judges/judge-bits";
import { NoticeSettings } from "../judges/judge-notice";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { Callout, Page, PageHeader, PageSection, Panel } from "../page/page";
import { Bone, PageLoad, queryLoad } from "../page/page-state";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { LeaveGuard } from "../shell/leave-guard";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import {
  ChoiceCards,
  Field,
  isPlainEnter,
  Switch,
  TextInput,
} from "../ui/field";
import { Reveal, Swap } from "../ui/reveal";
import {
  deployedLabel,
  PublicJudgePage,
  RulesList,
  ruleLines,
  VersionDialog,
  VersionRowButton,
  VersionsPanel,
} from "./judge-public-view";
import { MessageView } from "./message-view";

// 判定器页 /judges/<编号> (docs/judge-square-design.md §8, §14.4, §15.4):
// what the 广场 shows of it, to anyone it is open to, its author too; and
// 编辑判定器 /judges/<编号>/edit, its author's — its name and line, 代码公开,
// 判定器广场, every version, and 部署新版本 with the 发红包 form's own card
// (apart since 2026-11-22, the user).

/**
 * 代码公开's two cards (§2), a line each; `always` says what 一直公开 means
 * where it is chosen (on the 判定器页, or before the first deploy).
 */
export function codePublicOptions(always: string) {
  return [
    {
      value: "ended" as const,
      title: "结束后公开",
      description: "开放时只公布代码指纹，红包结束后再公开代码。",
    },
    { value: "always" as const, title: "一直公开", description: always },
  ];
}

/** A failed write, said as the form says its own. */
const failedSave = (failure: unknown) =>
  refused(failure)
    ? failure.message
    : "保存没有完成：网络或服务出了问题。可以再试一次。";

/** Its name and line, and 代码公开 (§2): only ever to 一直公开. */
function Settings({
  judge,
  userId,
  onChanged,
}: {
  judge: MyJudgeDetail;
  userId: string;
  onChanged: (changed: boolean) => void;
}) {
  const [name, setName] = useState(judge.name);
  const [description, setDescription] = useState(judge.description);
  const [tried, setTried] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [publicError, setPublicError] = useState<string | null>(null);
  const write = useUpdateMyJudge(userId, judge.id);
  const nameRead = judgeNameSchema.safeParse(name);
  const descriptionRead = judgeDescriptionSchema.safeParse(description);
  // An empty name says so once 保存 was pressed; one too long at once.
  const nameError =
    !nameRead.success && (tried || name.trim() !== "")
      ? nameRead.error.issues[0]?.message
      : undefined;
  const descriptionError = descriptionRead.success
    ? undefined
    : descriptionRead.error.issues[0]?.message;
  const changed =
    name.trim() !== judge.name || description.trim() !== judge.description;
  useEffect(() => onChanged(changed), [changed, onChanged]);
  const save = () => {
    if (write.isPending || !changed) return;
    setTried(true);
    if (!nameRead.success || !descriptionRead.success) return;
    setError(null);
    write.mutate(
      {
        name: nameRead.data,
        description: descriptionRead.data,
        codePublic: judge.codePublic,
      },
      {
        onSuccess: () => setSaved(true),
        onError: (failure) => setError(failedSave(failure)),
      },
    );
  };
  const always = judge.codePublic === "always";
  return (
    <Panel className="grid gap-4 p-4">
      <div className="@container/naming">
        <div className="grid gap-4 @min-[30rem]/naming:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <Field
            label="名字"
            htmlFor="judge-name"
            error={nameError}
            aside={counter(name, JUDGE_NAME_LIMITS.name)}
          >
            <TextInput
              id="judge-name"
              value={name}
              invalid={Boolean(nameError)}
              autoComplete="off"
              onChange={(event) => {
                setName(event.target.value);
                setSaved(false);
              }}
              onKeyDown={(event) => {
                if (isPlainEnter(event)) save();
              }}
            />
          </Field>
          <Field
            label="一句说明（选填）"
            htmlFor="judge-description"
            hint="参加的人也看得到。"
            error={descriptionError}
            aside={counter(description, JUDGE_NAME_LIMITS.description)}
          >
            <TextInput
              id="judge-description"
              value={description}
              invalid={Boolean(descriptionError)}
              autoComplete="off"
              onChange={(event) => {
                setDescription(event.target.value);
                setSaved(false);
              }}
              onKeyDown={(event) => {
                if (isPlainEnter(event)) save();
              }}
            />
          </Field>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          size="sm"
          aria-disabled={write.isPending || !changed || undefined}
          onClick={save}
        >
          {write.isPending && !confirm ? "正在保存…" : "保存"}
        </Button>
        <p role="status" className="text-sm text-success">
          {saved && !changed ? "已保存" : ""}
        </p>
      </div>
      <Reveal show={Boolean(error)}>
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      </Reveal>
      <div className="grid gap-1.5 border-line border-t pt-4">
        <span className="text-sm font-medium text-ink">代码公开</span>
        {/* A meaningful choice, not to be undone: cards (10 C, 07 §1). */}
        <ChoiceCards
          label="代码公开"
          value={judge.codePublic}
          disabled={always}
          options={codePublicOptions("所有人随时都能看代码，改了就改不回来。")}
          onChange={(value) => {
            if (value === "always" && !always) {
              setPublicError(null);
              setConfirm(true);
            }
          }}
        />
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        busy={write.isPending}
        title="改成一直公开？"
        text="所有人都能看到这个判定器的代码。改了就改不回来。"
        error={publicError}
        actions={
          <>
            <Button
              onClick={() => setConfirm(false)}
              aria-disabled={write.isPending || undefined}
            >
              返回
            </Button>
            <Button
              variant="primary"
              aria-disabled={write.isPending || undefined}
              onClick={() => {
                if (write.isPending) return;
                write.mutate(
                  {
                    name: judge.name,
                    description: judge.description,
                    codePublic: "always",
                  },
                  {
                    onSuccess: () => setConfirm(false),
                    onError: (failure) => setPublicError(failedSave(failure)),
                  },
                );
              }}
            >
              {write.isPending ? "正在保存…" : "一直公开"}
            </Button>
          </>
        }
      />
    </Panel>
  );
}

/**
 * 判定器广场 (§8, §15.4): joining it (its code public for good) and
 * leaving, each asked first; 允许站长选入精选; where it stands. Taken down,
 * the 站长's reason instead.
 */
function SquareSettings({
  judge,
  userId,
}: {
  judge: MyJudgeDetail;
  userId: string;
}) {
  const write = useSetJudgeListing(userId, judge.id);
  const [asking, setAsking] = useState<"join" | "leave" | null>(null);
  const [featurable, setFeaturable] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const hint = "站长可以原样或改进后选入精选，都会保留你的署名。";
  const answer = (listed: boolean, allow: boolean) => {
    if (write.isPending) return;
    setAskError(null);
    write.mutate(
      { listed, featurable: allow },
      {
        onSuccess: () => setAsking(null),
        onError: (failure) => setAskError(failedSave(failure)),
      },
    );
  };
  return (
    <Panel className="grid gap-4 p-4">
      {judge.takenDown && (
        <Callout tone="danger" icon={AlertTriangle} title="已被站长撤下">
          <span className="block">原因：{judge.takenDown.reason}</span>
          <span className="block">
            新的红包选不到它，已经选进草稿的也不能开放；已经开放的照常。
          </span>
        </Callout>
      )}
      <Switch
        checked={judge.listed}
        disabled={Boolean(judge.takenDown)}
        label="加入判定器广场"
        description="加入后别人能看代码、用它发红包。"
        onChange={(on) => {
          setAskError(null);
          setFeaturable(true);
          setAsking(on ? "join" : "leave");
        }}
      />
      <Reveal show={judge.listed}>
        <div className="flex min-w-0 flex-col gap-4">
          <Switch
            // Turned at once; back if the save fails.
            checked={
              write.isPending
                ? (write.variables?.featurable ?? judge.featurable)
                : judge.featurable
            }
            label="允许站长选入精选"
            description={
              judge.featured === null
                ? hint
                : `${hint}关掉后站长不能再选入，已经选入精选的不受影响。`
            }
            onChange={(allow) => {
              if (write.isPending) return;
              setError(null);
              write.mutate(
                { listed: true, featurable: allow },
                { onError: (failure) => setError(failedSave(failure)) },
              );
            }}
          />
        </div>
      </Reveal>
      <Reveal show={Boolean(error)}>
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      </Reveal>
      <ConfirmDialog
        open={asking === "join"}
        onClose={() => setAsking(null)}
        busy={write.isPending}
        title="加入判定器广场？"
        text={
          judge.codePublic === "always"
            ? "别人能看代码、用它发红包。"
            : "代码会一直公开，改不回来；别人能看代码、用它发红包。"
        }
        error={askError}
        actions={
          <>
            <Button
              onClick={() => setAsking(null)}
              aria-disabled={write.isPending || undefined}
            >
              返回
            </Button>
            <Button
              variant="primary"
              aria-disabled={write.isPending || undefined}
              onClick={() => answer(true, featurable)}
            >
              {write.isPending ? "正在保存…" : "加入"}
            </Button>
          </>
        }
      >
        <Switch
          checked={featurable}
          label="允许站长选入精选"
          description={hint}
          onChange={setFeaturable}
        />
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === "leave"}
        onClose={() => setAsking(null)}
        busy={write.isPending}
        title="退出判定器广场？"
        text="新的红包不能再选它；已经开放的红包不受影响，已经选进草稿的照样能开放。代码还是一直公开。"
        error={askError}
        actions={
          <>
            <Button
              onClick={() => setAsking(null)}
              aria-disabled={write.isPending || undefined}
            >
              返回
            </Button>
            <Button
              variant="primary"
              aria-disabled={write.isPending || undefined}
              onClick={() => answer(false, judge.featurable)}
            >
              {write.isPending ? "正在保存…" : "退出"}
            </Button>
          </>
        }
      />
    </Panel>
  );
}

/**
 * 参数和试一试 (§16.2): the newest version that passed — the one 用它发红包
 * takes — as a sender gets it: its params with their defaults, to change
 * and try; the defaults it fills in (发红包时的默认值); 试一试 on a 红包 of its defaults. A new
 * one that passes takes its place, from its own defaults.
 */
function TryVersion({ judge }: { judge: MyJudgeDetail }) {
  const usable = judge.usable;
  return (
    <PageSection
      title="参数和试一试"
      description={
        usable
          ? `用它发红包时用的是第 ${usable.n} 版。下面是这一版的参数和默认值，可以先试一试。`
          : undefined
      }
    >
      <Swap id={usable ? `n${usable.n}` : "none"}>
        {usable ? (
          <Trying
            judgeId={judge.id}
            n={usable.n}
            declarations={usable.declarations}
          />
        ) : (
          <Panel className="px-4 py-3 text-sm text-ink-2">
            还没有测试全过的版本。部署一版测试全过的，就能在这里看参数、试一试。
          </Panel>
        )}
      </Swap>
    </PageSection>
  );
}

function Trying({
  judgeId,
  n,
  declarations,
}: {
  judgeId: string;
  n: number;
  declarations: JudgeDeclarations | null;
}) {
  const params = declarations?.params ?? [];
  const keys = keyParams(params);
  // 地址 (docs/judge-address-design.md §4): filled for trying, as it never
  // goes online here.
  const [values, setValues] = useState(() =>
    paramsFor(
      params,
      Object.fromEntries(
        params
          .filter((item) => item.type === "url")
          .map((item) => [item.key, "https://example.com/"]),
      ),
    ),
  );
  // A param's problem shows once it was changed: one with no default is
  // not wrong before anyone touched it.
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const read = paramValues(params, values);
  const errorsOf = (key: string) =>
    touched.has(key) && "problems" in read
      ? read.problems
          .filter((problem) => (problem.key || params[0]?.key) === key)
          .map((problem) => problem.message)
      : [];
  const hongbao = declarations?.hongbao;
  const rules = ruleLines(hongbao);
  const page = carriedPage(declarations?.meta, values);
  // A 红包 of its defaults; without one, the least it allows.
  const count = hongbao?.count?.default ?? hongbao?.count?.min ?? 1;
  const minEach = hongbao?.minEach?.default ?? hongbao?.minEach?.min ?? 1;
  const tried = {
    title: hongbao?.title ?? "试一试",
    count,
    minEach,
    total:
      hongbao?.total?.default ??
      Math.max(hongbao?.total?.min ?? 0, count * minEach, count * 100),
  };
  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid gap-2">
        <p className="px-1 text-xs text-ink-3">参数</p>
        <Panel className="p-4">
          {params.length === 0 ? (
            <p className="text-sm text-ink-2">没有要填的参数。</p>
          ) : (
            <div className="grid gap-4">
              <ParamsFields
                params={params}
                values={values}
                errorsOf={errorsOf}
                locked={false}
                idPrefix="hb-try-param-"
                onChange={(key, value) => {
                  setValues((current) => ({ ...current, [key]: value }));
                  setTouched((current) => new Set(current).add(key));
                }}
              />
              {/* 密钥 (judge-key §3): the sender's, never tried here. */}
              {keys.length > 0 && (
                <p className="text-sm text-ink-3">
                  {keys.map((item) => item.label).join("、")}
                  是密钥，发红包的人自己填。试一试不真的联网，用不到它。
                </p>
              )}
            </div>
          )}
        </Panel>
      </div>
      {(rules.length > 0 || hongbao?.note || page) && (
        <div className="grid gap-2">
          <p className="px-1 text-xs text-ink-3">发红包时的默认值</p>
          {(rules.length > 0 || hongbao?.note) && (
            <RulesList rules={rules} note={hongbao?.note} />
          )}
          {/* 判定器带的附带网页 (judge-page §11.3), in a new tab. */}
          {page && (
            <p className="px-1 text-sm text-ink-2">
              附带网页：
              <a
                href={page}
                target="_blank"
                rel="noreferrer"
                className="text-accent-ink underline-offset-2 hover:underline"
              >
                {new URL(page).hostname} ↗
              </a>
            </p>
          )}
        </div>
      )}
      <TryJudge
        judgeId={judgeId}
        n={n}
        params={values}
        hongbao={tried}
        prompt=""
        disabled={false}
      />
    </div>
  );
}

/**
 * A version's row: when, whether its tests passed, 红包 it opened, where
 * it stands (§17); pressed, its dialog with the code; 撤回 on the one that
 * can be.
 */
function VersionRow({
  version,
  standing,
  onOpen,
  onWithdraw,
}: {
  version: MyJudgeVersion;
  standing: string | null;
  onOpen: () => void;
  onWithdraw?: () => void;
}) {
  const parts = [
    // A 旧判定器 (multi-prize §3.6): passed on the old rules.
    version.passed &&
      version.protocol < JUDGE_OLDEST_PROTOCOL &&
      "旧判定器，要按新规则重新跑测试",
    version.opened > 0 && `开放过 ${formatCount(version.opened)} 个红包`,
    standing,
  ].filter((part) => typeof part === "string");
  return (
    <VersionRowButton
      onOpen={onOpen}
      after={
        onWithdraw && (
          <Button
            variant="quiet"
            size="xs"
            className="mr-2 shrink-0"
            onClick={onWithdraw}
          >
            撤回
          </Button>
        )
      }
    >
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="text-base font-medium text-ink">
          第 {version.n} 版 ·{" "}
          <span className="inline-block">
            {deployedLabel(Date.parse(version.deployedAt))} 部署
          </span>
        </span>
        <span className="text-sm text-ink-3">
          <span className={version.passed ? "text-success" : "text-danger"}>
            {version.passed ? "测试全过" : "测试没过"}
          </span>
          {/* On a phone it breaks between its parts, not inside one. */}
          {parts.map((part) => (
            <Fragment key={part}>
              {"\u00a0· "}
              <span className="inline-block">{part}</span>
            </Fragment>
          ))}
        </span>
      </span>
    </VersionRowButton>
  );
}

/**
 * Every version, each opened in its own dialog (§8; 10 B, 2026-11-11):
 * its 代码指纹, what it goes online to, and its code.
 */
function Versions({
  judgeId,
  userId,
  versions,
  standing,
  publicN,
  withdrawable,
  onWithdraw,
}: {
  judgeId: string;
  userId: string;
  versions: MyJudgeVersion[];
  standing: (version: MyJudgeVersion) => string | null;
  /** The one others use: always in sight, as the one 撤回 is on. */
  publicN: number | null;
  withdrawable: number | null;
  onWithdraw: (n: number) => void;
}) {
  const [opened, setOpened] = useState<MyJudgeVersion | null>(null);
  // Kept while the dialog closes.
  const [shown, setShown] = useState<MyJudgeVersion | null>(null);
  if (opened && opened !== shown) setShown(opened);
  const detail = useMyJudgeVersion(userId, judgeId, shown?.n ?? null);
  const shownBackend = backendOf(shown?.declarations);
  return (
    <>
      <VersionsPanel
        versions={versions}
        keep={(version) => version.n === withdrawable || version.n === publicN}
        row={(version) => (
          <VersionRow
            key={version.n}
            version={version}
            standing={standing(version)}
            onOpen={() => setOpened(version)}
            onWithdraw={
              version.n === withdrawable
                ? () => onWithdraw(version.n)
                : undefined
            }
          />
        )}
      />
      <VersionDialog
        open={opened !== null}
        onClose={() => setOpened(null)}
        version={shown}
        fingerprint={shown?.fingerprint}
        code={detail}
        extra={
          shown && (
            <>
              {shown.network && (
                <p className="text-sm break-all text-ink">
                  联网：
                  {shown.network
                    .map((entry) =>
                      networkWords(entry, shown.declarations?.params ?? []),
                    )
                    .join("、")}
                </p>
              )}
              {shownBackend && (
                <p className="text-sm break-all text-ink">
                  后端：{shownBackend.words}
                </p>
              )}
            </>
          )
        }
      />
    </>
  );
}

/**
 * 部署新版本 (§8): the 发红包 form's own card, its code and tests those
 * of the newest version as it was last run.
 */
function DeployForm({
  judge,
  userId,
  seed,
  onChanged,
}: {
  judge: MyJudgeDetail;
  userId: string;
  seed: { code: string; tests: string; versions: JudgeVersions };
  onChanged: (changed: boolean) => void;
}) {
  const [start] = useState<FormState>(() => {
    const base = emptyForm();
    return {
      ...base,
      mode: "code",
      judge: {
        ...base.judge,
        judgeId: judge.id,
        name: judge.name,
        description: judge.description,
        code: seed.code,
        tests: seed.tests,
        versions: seed.versions,
      },
    };
  });
  const navigate = useNavigate();
  const [form, setForm] = useState(start);
  const update: Update = (change) => setForm(change);
  const [said, setSaid] = useState("");
  const deploy = useJudgeDeploy({ form, userId, update, say: setSaid });
  // Its card says the name as it is now.
  useEffect(() => {
    setForm((current) => ({
      ...current,
      judge: { ...current.judge, name: judge.name },
    }));
  }, [judge.name]);
  const issues = issuesOf(form);
  const errorOf = (field: string) =>
    field === "hb-code-code" || field === "hb-code-tests"
      ? issues.find((issue) => issue.field === field)?.message
      : undefined;
  // Changed here and not deployed, or not run, as it stands.
  const changed =
    (form.judge.code !== start.judge.code ||
      form.judge.tests !== start.judge.tests) &&
    (deploy.status === "new" || deploy.rerun);
  useEffect(() => onChanged(changed), [changed, onChanged]);
  // 在更新 (§17): others wait for a new version to open a 红包 — said
  // before a deploy, and after one, with the way back. In 精选 (§23) they
  // keep the one it has until then.
  const inSquare = judge.listed && !judge.takenDown;
  const kept = featureUsable(judge);
  const othersUse = inSquare && !judge.pinned && judge.publicN !== null;
  // A version some 红包 opened with talks to a server or a page of the
  // author's: those keep running it while the server and page change.
  const reachesOut = judge.versions.some(
    (version) =>
      version.opened > 0 &&
      Boolean(
        version.network?.length ||
          version.declarations?.meta?.page ||
          version.declarations?.hooks?.backend,
      ),
  );
  const deployed =
    deploy.result?.check && deploy.ready && deploy.version
      ? deploy.version.n
      : null;
  const waiting =
    deployed !== null &&
    inSquare &&
    (judge.updating === deployed || featureWaiting(judge) === deployed)
      ? deployed
      : null;
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
      <JudgeWriter
        form={form}
        update={update}
        errorOf={errorOf}
        locked={false}
        frozen={false}
        judge={deploy}
        gated={false}
        beforeDeploy={
          (othersUse || reachesOut) && (
            <div className="grid gap-1.5 text-sm text-ink-2">
              {othersUse && (
                <p>
                  {kept
                    ? `部署以后，别人照样用第 ${judge.featured} 版；你用新版本开放一个红包后，精选自动换成新版本。`
                    : "部署以后，别人要等你用新版本开放一个红包，才能再用这个判定器。"}
                </p>
              )}
              {reachesOut && (
                <p>
                  开放过的红包会一直用它们开放时的那一版。改服务器或附带网页时，要让旧版也照样能用，不然那些红包会领不到。
                </p>
              )}
            </div>
          )
        }
      />
      <Reveal show={waiting !== null}>
        {waiting !== null && (
          <Callout tone="neutral">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="min-w-0 flex-1">
                {kept
                  ? `第 ${waiting} 版只有你能用，别人照样用第 ${judge.featured} 版。你用第 ${waiting} 版开放一个红包后，精选自动换成这一版。`
                  : `第 ${waiting} 版只有你能用。别人暂时用不了这个判定器，你用第 ${waiting} 版开放一个红包后就恢复。`}
              </span>
              <ButtonLink
                size="xs"
                href={`/new?judge=${encodeURIComponent(judge.id)}`}
                onGo={() =>
                  void navigate({ to: "/new", search: { judge: judge.id } })
                }
              >
                用第 {waiting} 版发红包
              </ButtonLink>
            </span>
          </Callout>
        )}
      </Reveal>
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  );
}

function DeployNew({
  judge,
  userId,
  onChanged,
}: {
  judge: MyJudgeDetail;
  userId: string;
  onChanged: (changed: boolean) => void;
}) {
  // The newest version as the page opened: a deploy here adds the next.
  const [from] = useState(judge.latest?.n ?? null);
  const seed = useMyJudgeVersion(userId, judge.id, from);
  return (
    <Swap id={seed.data ? "form" : seed.isError ? "failed" : "loading"}>
      <DeployState
        judge={judge}
        userId={userId}
        seed={seed}
        onChanged={onChanged}
      />
    </Swap>
  );
}

/** 部署新版本 as its seed reads: the form, a failed read, or bones. */
function DeployState({
  judge,
  userId,
  seed,
  onChanged,
}: {
  judge: MyJudgeDetail;
  userId: string;
  seed: ReturnType<typeof useMyJudgeVersion>;
  onChanged: (changed: boolean) => void;
}) {
  if (seed.data)
    return (
      <DeployForm
        judge={judge}
        userId={userId}
        seed={seed.data}
        onChanged={onChanged}
      />
    );
  if (seed.isError)
    return (
      <p className="flex items-center gap-3 text-sm text-danger">
        读取失败
        <Button size="xs" onClick={() => void seed.refetch()}>
          重试
        </Button>
      </p>
    );
  return (
    <Panel className="grid gap-3 p-4">
      <p role="status" className="sr-only">
        正在读取…
      </p>
      <Bone className="h-4 w-28" radius={5} />
      <Bone className="h-3 w-full" />
      <Bone className="h-3 w-5/6" />
    </Panel>
  );
}

function JudgePage({
  judge,
  user,
}: {
  judge: MyJudgeDetail;
  user: SessionUser;
}) {
  const [changed, setChanged] = useState({
    settings: false,
    deploy: false,
    notice: false,
  });
  const withdraw = useWithdrawJudgeVersion(user.id, judge.id);
  const [withdrawing, setWithdrawing] = useState<number | null>(null);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  // Kept while the dialog closes.
  const [asked, setAsked] = useState(0);
  if (withdrawing !== null && withdrawing !== asked) setAsked(withdrawing);
  const standing = standingOf(judge);
  // Others use one version while it is in the 广场 (§17).
  const others = judge.listed && !judge.takenDown ? judge.publicN : null;
  const rowStanding = (version: MyJudgeVersion) =>
    version.withdrawnAt !== null
      ? "已撤回"
      : others === null
        ? null
        : version.n === others
          ? "别人用的是这一版"
          : version.n > others &&
              version.passed &&
              version.protocol >= JUDGE_OLDEST_PROTOCOL &&
              version.opened === 0
            ? "只有你能用"
            : null;
  // Its numbers as the 广场 says them (§15.4).
  const line = [
    judge.latest && `第 ${judge.latest.n} 版`,
    statsLine(judge.stats),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Page>
      <PageHeader
        // Apart from its 判定器页 (the user, 2026-11-22): back to it; the
        // title names what is changed, as 设置「…」 for 三方积分.
        back={{
          label: "判定器页",
          href: `/judges/${encodeURIComponent(judge.id)}`,
        }}
        title={`编辑「${judge.name}」`}
        description={
          <>
            {judge.description && (
              <span className="block">{judge.description}</span>
            )}
            <span className="block break-keep text-ink-3">{line}</span>
            {standing && (
              <span className="mt-1 block text-ink-2">{standing}</span>
            )}
          </>
        }
        refreshable
      />
      <PageSection title="设置">
        <Settings
          judge={judge}
          userId={user.id}
          onChanged={(settings) =>
            setChanged((current) =>
              current.settings === settings
                ? current
                : { ...current, settings },
            )
          }
        />
      </PageSection>
      {/* 过时 and 公告 (§20): for those who send 红包 with it. */}
      <PageSection title="公告">
        <NoticeSettings
          judge={judge}
          userId={user.id}
          onChanged={(notice) =>
            setChanged((current) =>
              current.notice === notice ? current : { ...current, notice },
            )
          }
        />
      </PageSection>
      <PageSection title="判定器广场">
        <SquareSettings judge={judge} userId={user.id} />
      </PageSection>
      <JudgeBackendsSection judgeId={judge.id} userId={user.id} />
      <TryVersion judge={judge} />
      <PageSection title="版本">
        <Versions
          judgeId={judge.id}
          userId={user.id}
          versions={judge.versions}
          standing={rowStanding}
          publicN={others}
          withdrawable={judge.withdrawable}
          onWithdraw={(n) => {
            setWithdrawError(null);
            setWithdrawing(n);
          }}
        />
      </PageSection>
      <ConfirmDialog
        open={withdrawing !== null}
        onClose={() => setWithdrawing(null)}
        busy={withdraw.isPending}
        title={`撤回第 ${asked} 版？`}
        text="撤回后这一版不能再用来发红包，也不能恢复，部署次数不退。前面的版本不能再撤回。"
        error={withdrawError}
        actions={
          <>
            <Button
              onClick={() => setWithdrawing(null)}
              aria-disabled={withdraw.isPending || undefined}
            >
              返回
            </Button>
            <Button
              variant="primary"
              aria-disabled={withdraw.isPending || undefined}
              onClick={() => {
                if (withdraw.isPending || withdrawing === null) return;
                setWithdrawError(null);
                withdraw.mutate(withdrawing, {
                  onSuccess: () => setWithdrawing(null),
                  onError: (failure) => setWithdrawError(failedSave(failure)),
                });
              }}
            >
              {withdraw.isPending ? "正在撤回…" : "撤回"}
            </Button>
          </>
        }
      />
      <PageSection title="部署新版本">
        {/* Under the title as in 写一个新的判定器: beside it, on a phone,
            they broke the title in two. */}
        <JudgeHelpLinks className="-mt-2 px-1" />
        <DeployNew
          judge={judge}
          userId={user.id}
          onChanged={(deploy) =>
            setChanged((current) =>
              current.deploy === deploy ? current : { ...current, deploy },
            )
          }
        />
      </PageSection>
      <LeaveGuard
        when={changed.settings || changed.deploy || changed.notice}
        message="改过的内容还没保存，离开后会丢失。"
      />
    </Page>
  );
}

/**
 * In 精选 on the newest by itself (§23): one's newer version that has not
 * opened a 红包, which it moves on to once one opens; null when none.
 */
function featureWaiting({ featured, pinned, usable }: MyJudgeDetail) {
  return featured !== null &&
    !pinned &&
    usable &&
    !usable.old &&
    usable.n > featured
    ? usable.n
    : null;
}

/**
 * In 精选, on a version others may still use: not one that passed only on
 * rules no 红包 opens on any more, nor one whose tests run again failed.
 */
function featureUsable({ featured, versions }: MyJudgeDetail) {
  const has = versions.find((version) => version.n === featured);
  return Boolean(has?.passed && has.protocol >= JUDGE_OLDEST_PROTOCOL);
}

/**
 * Where it stands in the 广场, under its title (§17): which version others
 * use, or that they wait for the newest one to open a 红包.
 */
function standingOf(judge: MyJudgeDetail) {
  if (!judge.listed || judge.takenDown) return null;
  const waiting = featureWaiting(judge);
  if (judge.pinned) return `站长精选了它，固定用第 ${judge.featured} 版。`;
  if (waiting !== null && featureUsable(judge))
    return `站长精选了它，用的是第 ${judge.featured} 版；你用第 ${waiting} 版开放一个红包后，自动换成第 ${waiting} 版。`;
  const next = waiting ?? judge.updating;
  if (next !== null)
    return `别人暂时用不了：你用第 ${next} 版开放一个红包后，别人就能用这一版。`;
  if (judge.featured !== null)
    return `站长精选了它，用的是第 ${judge.featured} 版。`;
  if (judge.publicN !== null) return `别人用的是第 ${judge.publicN} 版。`;
  return "还没有开放过红包的版本，广场上暂时看不到它。";
}

/** 编辑判定器 /judges/<编号>/edit: one's own, read as its author reads it. */
function OwnJudge({ id, user }: { id: string; user: SessionUser }) {
  const query = useMyJudge(user.id, id);
  if (query.error instanceof ActivityRequestError && query.error.status === 404)
    return (
      <MessageView title="未找到判定器" text="判定器不存在，或者不是你的。" />
    );
  return (
    <PageLoad load={queryLoad(query)}>
      {query.data && <JudgePage judge={query.data} user={user} />}
    </PageLoad>
  );
}

/**
 * 判定器页 /judges/<编号>, as anyone it is open to sees it, its author too
 * (the user, 2026-11-22): theirs adds 编辑, to /judges/<编号>/edit.
 */
export function JudgeView({ id }: { id: string }) {
  const { user, ready } = useIdentity();
  const viewerId = user?.id ?? null;
  const query = useJudgePage(viewerId, id, ready);
  // 用它的红包 is in the middle of the page: read with it, or given up on,
  // before anything shows, so nothing under it moves.
  const used = useJudgeActivities(id, viewerId, ready);
  const load = queryLoad(query);
  const error = query.error;
  if (error instanceof ActivityRequestError && error.status === 404)
    return (
      <MessageView
        title="未找到判定器"
        text="判定器不存在，或者不在判定器广场里。"
      />
    );
  return (
    <PageLoad load={{ ...load, hasData: load.hasData && used.isFetched }}>
      {query.data && (
        <PublicJudgePage judge={query.data} used={used} viewerId={viewerId} />
      )}
    </PageLoad>
  );
}

/** 编辑判定器: its author's, after signing in. */
export function JudgeEditView({ id }: { id: string }) {
  const { user, ready } = useIdentity();
  const { openAccount } = useOmniboxController();
  if (!ready) return null;
  if (!user)
    return (
      <MessageView
        title="编辑判定器"
        text="登录后可以使用。"
        action={
          <Button variant="primary" onClick={openAccount}>
            登录
          </Button>
        }
      />
    );
  return <OwnJudge id={id} user={user} />;
}
