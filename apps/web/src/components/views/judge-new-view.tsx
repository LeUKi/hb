import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { FolderCode } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { ActivityRequestError } from "../../lib/activities";
import {
  type CarriedJudge,
  clearNewJudge,
  peekNewJudge,
  prefetchOwnJudgePage,
  useJudgePage,
  useMyJudges,
} from "../../lib/judge";
import { type SessionUser, useIdentity } from "../../lib/session";
import { JudgeNameFields, JudgeWriter } from "../hongbao-form/code-step";
import type { Update } from "../hongbao-form/fields";
import {
  emptyForm,
  type FormState,
  issuesOf,
} from "../hongbao-form/form-state";
import { noVersions } from "../hongbao-form/judge-versions";
import { useJudgeDeploy } from "../hongbao-form/use-judge-deploy";
import { JudgeHelpLinks } from "../judges/judge-bits";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { Page, PageHeader, PageSection, Panel } from "../page/page";
import { PageLoad, queryLoad } from "../page/page-state";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { LeaveGuard } from "../shell/leave-guard";
import { Button } from "../ui/button";
import { ChoiceCards, Switch } from "../ui/field";
import { Reveal } from "../ui/reveal";
import { codePublicOptions } from "./judge-view";
import { MessageView } from "./message-view";

// 写一个判定器 /judges/new (docs/judge-square-design.md §15.4, §15.5,
// §16.1): a 判定器 and nothing else — no 红包 — with where writing one is
// told and how public it is to be; its first deploy makes it so, and the
// page becomes its 判定器页. ?from=<编号> is 复制一份来改 (§8): another's
// code, name and line, its tests one's own to write, its source kept.

/** The fields a mistake shows on here. */
const shownFields = new Set([
  "hb-judge-name",
  "hb-judge-description",
  "hb-code-code",
  "hb-code-tests",
]);

/** 设置 (§16.1): what its first deploy makes it with. */
type Made = {
  codePublic: "ended" | "always";
  listed: boolean;
  featurable: boolean;
};

const FEATURABLE_HINT = "站长可以原样或改进后选入精选，都会保留你的署名。";

/**
 * 代码公开 and 加入判定器广场 before there is a 判定器, asked as on its
 * 判定器页 (§15.4): nothing is saved until the first deploy, so leaving
 * the 广场 asks nothing.
 */
function NewSettings({
  value,
  onChange,
}: {
  value: Made;
  onChange: (next: Made) => void;
}) {
  const titleId = useId();
  const [asking, setAsking] = useState<"public" | "join" | null>(null);
  const [featurable, setFeaturable] = useState(true);
  const close = () => setAsking(null);
  const shown = value.listed ? "always" : value.codePublic;
  return (
    <PageSection id={titleId} title="设置">
      <Panel className="grid gap-4 p-4">
        <div className="grid gap-1.5">
          <span className="text-sm font-medium text-ink">代码公开</span>
          {/* A meaningful choice, not to be undone once deployed: cards
              (10 C, 07 §1). In the 广场 it is 一直公开 for good. */}
          <ChoiceCards
            label="代码公开"
            value={shown}
            disabled={value.listed}
            options={codePublicOptions(
              "所有人随时都能看代码，部署以后就改不回来。",
            )}
            onChange={(next) => {
              if (next === shown) return;
              if (next === "always") setAsking("public");
              else onChange({ ...value, codePublic: "ended" });
            }}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-4 border-line border-t pt-4">
          <Switch
            checked={value.listed}
            label="加入判定器广场"
            description="加入后别人能看代码、用它发红包。"
            onChange={(on) => {
              if (!on) return onChange({ ...value, listed: false });
              setFeaturable(value.featurable);
              setAsking("join");
            }}
          />
          <Reveal show={value.listed}>
            <Switch
              checked={value.featurable}
              label="允许站长选入精选"
              description={FEATURABLE_HINT}
              onChange={(allow) => onChange({ ...value, featurable: allow })}
            />
          </Reveal>
        </div>
        <p className="text-xs text-ink-3">
          第一次部署时一起保存，以后在判定器页点“编辑”改。
        </p>
      </Panel>
      <ConfirmDialog
        open={asking === "public"}
        onClose={close}
        title="改成一直公开？"
        text="所有人都能看到这个判定器的代码。部署以后就改不回来。"
        actions={
          <>
            <Button onClick={close}>返回</Button>
            <Button
              variant="primary"
              onClick={() => {
                onChange({ ...value, codePublic: "always" });
                close();
              }}
            >
              一直公开
            </Button>
          </>
        }
      />
      <ConfirmDialog
        open={asking === "join"}
        onClose={close}
        title="加入判定器广场？"
        text={
          value.codePublic === "always"
            ? "别人能看代码、用它发红包。"
            : "代码会一直公开，改不回来；别人能看代码、用它发红包。"
        }
        actions={
          <>
            <Button onClick={close}>返回</Button>
            <Button
              variant="primary"
              onClick={() => {
                onChange({ ...value, listed: true, featurable });
                close();
              }}
            >
              加入
            </Button>
          </>
        }
      >
        <Switch
          checked={featurable}
          label="允许站长选入精选"
          description={FEATURABLE_HINT}
          onChange={setFeaturable}
        />
      </ConfirmDialog>
    </PageSection>
  );
}

/** Focus on the test results once its page has them (§15.4). */
function focusResults() {
  let tries = 0;
  const step = () => {
    // This page's own results go with it as it leaves: wait for the one
    // left, its 判定器页's (the newest, should it be slow to go).
    const results = document.querySelectorAll<HTMLElement>(
      "[id='hb-code-check']",
    );
    const last = results[results.length - 1];
    if (results.length === 1 || (last && tries >= 40))
      last?.focus({ preventScroll: false });
    else if (tries++ < 40) window.setTimeout(step, 50);
  };
  window.setTimeout(step, 50);
}

function NewJudge({
  user,
  seed,
  carried,
}: {
  user: SessionUser;
  /** 复制一份来改: another's, its source kept. */
  seed?: {
    id: string;
    name: string;
    description: string;
    code: string;
    author: string;
  };
  /** A 发红包 draft's code from before (§16.3), its tests too. */
  carried?: CarriedJudge;
}) {
  const navigate = useNavigate();
  const [start] = useState<FormState>(() => {
    const base = emptyForm();
    return {
      ...base,
      mode: "code",
      judge: {
        ...base.judge,
        judgeId: null,
        name: seed?.name ?? carried?.name ?? "",
        description: seed?.description ?? carried?.description ?? "",
        code: seed?.code ?? carried?.code ?? "",
        tests: carried?.tests ?? "",
        versions: noVersions(),
      },
    };
  });
  const [form, setForm] = useState(start);
  const update: Update = (change) => setForm(change);
  const [said, setSaid] = useState("");
  const [settings, setSettings] = useState<Made>({
    codePublic: "ended",
    listed: false,
    featurable: true,
  });
  const deploy = useJudgeDeploy({
    form,
    userId: user.id,
    update,
    say: setSaid,
    basedOn: seed?.id,
    made: {
      codePublic: settings.listed ? "always" : settings.codePublic,
      ...(settings.listed
        ? { listing: { listed: true, featurable: settings.featurable } }
        : {}),
    },
  });
  const issues = issuesOf(form);
  // No code yet is how the page starts, not a mistake: the empty card says
  // what to do, and 部署 waits for it.
  const errorOf = (field: string) =>
    shownFields.has(field) &&
    !(field === "hb-code-code" && !form.judge.code.trim())
      ? issues.find((issue) => issue.field === field)?.message
      : undefined;
  // Its first deploy made it: on to 编辑判定器, the results there (its
  // 部署新版本; apart from its 判定器页 since 2026-11-22) — read whole
  // first, so it opens at once rather than in steps.
  const queryClient = useQueryClient();
  const made = form.judge.judgeId;
  const madeN = form.judge.versions.versions.at(-1)?.n ?? 1;
  useEffect(() => {
    if (!made) return;
    let gone = false;
    void prefetchOwnJudgePage(queryClient, user.id, made, madeN).then(
      async () => {
        if (gone) return;
        await navigate({
          to: "/judges/$judgeId/edit",
          params: { judgeId: made },
          replace: true,
        });
        focusResults();
      },
    );
    return () => {
      gone = true;
    };
  }, [made, madeN, navigate, queryClient, user.id]);
  // Another of mine opened 红包 that talk to my server or page: a new one
  // may share them, and those keep running their old code.
  const mine = useMyJudges(user.id);
  const reachesOut = (mine.data ?? []).some(
    (judge) =>
      judge.opened > 0 &&
      Boolean(
        judge.usable?.network?.length || judge.usable?.declarations?.meta?.page,
      ),
  );
  const changed =
    !made &&
    (form.judge.code !== start.judge.code ||
      form.judge.tests !== start.judge.tests ||
      form.judge.name !== start.judge.name ||
      form.judge.description !== start.judge.description);
  return (
    <Page>
      <PageHeader
        back={{ label: "判定器广场", href: "/judges" }}
        title="写一个判定器"
        description="写好 judge.js 和 tests.json，部署以后测试全过，就能用它发红包。"
      />
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
        <JudgeHelpLinks className="-mt-2 px-1" />
        <div className="grid gap-2">
          <JudgeNameFields
            form={form}
            update={update}
            errorOf={errorOf}
            locked={false}
          />
          {seed && (
            <p className="text-sm text-ink-2">
              基于 @{seed.author} 的判定器，署名会一直留着。
            </p>
          )}
        </div>
        <JudgeWriter
          form={form}
          update={update}
          errorOf={errorOf}
          locked={false}
          frozen={false}
          judge={deploy}
          gated={false}
          testsNote={seed ? "原作者的测试不会复制过来，要自己写。" : undefined}
          beforeDeploy={
            <>
              <NewSettings value={settings} onChange={setSettings} />
              {reachesOut && (
                <p className="text-sm text-ink-2">
                  开放过的红包会一直用开放时的那一版判定器。这个判定器要是和你别的判定器共用服务器或附带网页，改服务器或网页时，要让旧版也照样能用，不然那些红包会领不到。
                </p>
              )}
            </>
          }
        />
        <p role="status" className="sr-only">
          {said}
        </p>
      </div>
      <LeaveGuard when={changed} message="改过的内容还没保存，离开后会丢失。" />
    </Page>
  );
}

/** 复制一份来改: its source as the 广场 shows it, then the page. */
function CopyOf({ user, from }: { user: SessionUser; from: string }) {
  const query = useJudgePage(user.id, from);
  const source = query.data;
  const error = query.error;
  if (
    (error instanceof ActivityRequestError && error.status === 404) ||
    (source && !source.version?.code)
  )
    return (
      <MessageView
        title="未找到判定器"
        text="判定器不存在，或者不在判定器广场里。"
      />
    );
  return (
    <PageLoad load={queryLoad(query)}>
      {source?.version?.code && (
        <NewJudge
          user={user}
          seed={{
            id: source.id,
            name: source.name,
            description: source.description,
            code: source.version.code,
            author: source.author.username,
          }}
        />
      )}
    </PageLoad>
  );
}

export function JudgeNewView() {
  const { user } = useIdentity();
  const { openAccount } = useOmniboxController();
  const asked = useSearch({
    strict: false,
    select: (search) => (search as { from?: string }).from,
  });
  const [from] = useState(asked);
  // A draft's code brought from 发红包 (§16.3), read as the page opens.
  const [carried] = useState(() => (asked ? null : peekNewJudge()));
  useEffect(() => {
    if (carried) clearNewJudge();
  }, [carried]);
  if (!user)
    return (
      <MessageView
        icon={FolderCode}
        title="写一个判定器"
        text="登录后可以使用。"
        action={
          <Button variant="primary" onClick={openAccount}>
            登录
          </Button>
        }
      />
    );
  return from ? (
    <CopyOf user={user} from={from} />
  ) : (
    <NewJudge user={user} carried={carried ?? undefined} />
  );
}
