import {
  type AmountUnit,
  formatCount,
  type JudgeParamProblem,
  type ManagedActivity,
  normalizePageUrl,
} from "@hb/contracts";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useAtomValue } from "jotai";
import {
  AlertTriangle,
  CalendarX2,
  Check,
  ChevronRight,
  Trash2,
} from "lucide-react";
import {
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useActivityWrites, useFormPageCheck } from "../../lib/activities";
import { useBalanceFunding } from "../../lib/balance";
import { cn } from "../../lib/cn";
import { haptic } from "../../lib/haptics";
import { useMyJudge, useParamsCheck } from "../../lib/judge";
import { useCurrentMerchant } from "../../lib/merchants";
import { scrollBehavior } from "../../lib/motion";
import { closeOverlay, openOverlay } from "../../lib/overlay";
import { clockLabel } from "../../lib/roster-time";
import type { SessionUser } from "../../lib/session";
import { useFreshShareQuota, useShareQuota } from "../../lib/share-quota";
import {
  longDeadlineHint,
  type SharesAsked,
  shortLine,
  shortOfShares,
} from "../../lib/share-quota-plan";
import { windowDialogsAtom } from "../../lib/store";
import { inputAmount, shownAmount } from "../../lib/units";
import { ShareQuotaLine, ShortOfSharesDialog } from "../quota/share-packs";
import { LeaveGuard } from "../shell/leave-guard";
import { useWindowInfo } from "../shell/window-info";
import { Button } from "../ui/button";
import { RollingNumber } from "../ui/morph-label";
import { Reveal, Swap } from "../ui/reveal";
import { ActionBar, SaveButtons } from "./action-bar";
import { CancelScheduleDialog } from "./cancel-schedule-dialog";
import { CodeStep, CodeTry, ParamsStep } from "./code-step";
import { DeleteDraftDialog } from "./delete-draft-dialog";
import {
  type ErrorOf,
  IssueList,
  jumpTo,
  justJumped,
  LockedBy,
  markJumped,
  QuietLine,
  type Update,
} from "./fields";
import {
  blockedFormOf,
  carriedPage,
  cents,
  convertApplies,
  durationMs,
  emptyForm,
  type FormState,
  formOf,
  issuesOf,
  modeLabels,
  plan,
  type RewardMode,
  raiseAllowed,
  raiseApplies,
  timingLine,
  withBlockedNoted,
  withDefaultTitle,
  withKeysKept,
  withMode,
} from "./form-state";
import {
  declaredParams,
  hasTimes,
  judgeIssuesOf,
  judgeRefusesPoints,
  judgeTakesRaises,
  judgeTypes,
  paramsLineOf,
  triedHongbao,
} from "./judge-issues";
import { takeKeptForm } from "./kept-form";
import { siteFills } from "./page-params";
import { paramsInUnit } from "./params-fields";
import { PARAMS_PAGE } from "./params-page";
import type { FormForPage, SettlePage } from "./params-page-bridge";
import { useFormPoints, useFormUnit } from "./points-funding";
import { sameJson } from "./same-json";
import { ScheduleDialog, ScheduleLine } from "./schedule-fields";
import { scopeLine } from "./scope-fields";
import { groupsOf, SettingsSheet } from "./settings-sheet";
import {
  AmountStep,
  ClaimStep,
  type CodeOffer,
  ModeStep,
  type SourceSetting,
  TitleStep,
} from "./step-bodies";
import { StepProgress } from "./step-progress";
import { OVERLAP, STRIP_HEIGHT, StepCard, StepStack } from "./step-stack";
import {
  groupOfField,
  type SettingsGroup,
  type StepId,
  stepIssues,
  stepOfField,
  stepsOf,
  stepTitle,
  summaryOf,
} from "./steps";
import { useBorrowJudge } from "./use-borrow-judge";
import { useJudgeDeploy } from "./use-judge-deploy";
import { useParamsFill } from "./use-params-fill";
import { useLinearSteps } from "./use-step-flow";
import { useSubmit } from "./use-submit";

const notice = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
} as const;

/** A param's field id: this and its key. */
const PARAM_FIELD = "hb-param-";

/** The quiet line on a step that leads to a group of 更多设置. */
const quietLineOf: Partial<Record<SettingsGroup, string>> = {
  split: "hb-quiet-split",
  timing: "hb-quiet-timing",
  // 领取范围's problems count on 起个标题 (steps.ts), whose 更多设置 line
  // turns red for them: a save lands there, not on a field in the closed
  // panel (sweep 2026-11-21).
  scope: "hb-quiet-more",
  blocked: "hb-quiet-more",
  notes: "hb-quiet-more",
  public: "hb-quiet-more",
};

/** Why 代码判定, picked, cannot go on now. */
const codeHolds: Partial<Record<CodeOffer, string>> = {
  checking: "正在确认代码判定红包能不能发，请稍等。",
  closed: "代码判定红包暂时关闭，请换一个玩法。",
  unknown: "没查到现在能不能发代码判定红包。刷新页面再试，或者换一个玩法。",
};

/**
 * How long check()'s word stands before opening (docs/judge-wake-design.md
 * §7): what it says of times goes with the clock.
 */
const CHECK_STANDS_MS = 60_000;
const stillStands = (said: { at: number }) =>
  Date.now() - said.at < CHECK_STANDS_MS;

/** What waits on the page that fills the params, for its own words. */
type Press = "next" | "draft" | "open";
const PAGE_WAIT = "正在读取参数…";

/** Where each 玩法's 份 are typed (fields.tsx). */
const countFields: Partial<Record<FormState["mode"], string>> = {
  random: "hb-random-count",
  fixed: "hb-fixed-count",
  custom: "hb-custom-lines",
  timed_draw: "hb-draw-winners",
};

/**
 * 发红包 (/new) and 📝 编辑: four steps — 玩法, 发多少, 怎么领, 起个标题;
 * 代码判定's 玩法, 判定器, 发多少, 参数, 起个标题 (no 参数 for a 判定器 that
 * declares none) — as a stack of cards, the rarely changed settings in a
 * 更多设置 panel.
 * On /new the steps are answered in order, one card open, the answered
 * ones collapsed into strips above it that open again when pressed; on
 * 📝 every step is a strip, opened one at a time. Before a 红包 opens
 * everything can change; after, only its title, the post link, 加入广场
 * (off → on), the texts and how quantities show (production's rule), and
 * its 黑名单 until it is over.
 */
export function HongbaoForm({
  activity,
  user,
  csrfToken,
  onSaved,
  startJudge,
  link,
  preset,
  copied = false,
  brought,
}: {
  activity?: ManagedActivity;
  user: SessionUser;
  csrfToken: string;
  /** After a save that stays on the page (📝): the header shows the change. */
  onSaved?: () => void;
  /** /new?judge=<编号>: one's own 判定器 to start with (judge-square §6). */
  startJudge?: string;
  /** The link that opened /new (newLinkOf). */
  link?: string;
  /**
   * A new 红包's starting point, not an unsaved change: a 玩法 chosen, or
   * one's own sent 红包 (docs/play-again-design.md §2).
   */
  preset?: FormState;
  /** `preset` is a sent 红包's copy: its 从哪发 stays as it was. */
  copied?: boolean;
  /** What a link brought into 更多设置 (attached-page §2.1): named on 起个标题. */
  brought?: Partial<Record<"page" | "afterClaimInfo" | "afterEndInfo", string>>;
}) {
  const router = useRouter();
  const { roomy } = useWindowInfo();
  const editing = Boolean(activity);
  const draft = activity?.status === "draft";
  const opened = Boolean(activity && !draft);
  // 定时开放 (docs/scheduled-opening-design.md): timed, a draft changes as
  // an opened one does (§2); untimed, its time is chosen here and set by
  // the primary press (§1).
  const timedAt = draft ? activity?.scheduledOpenAt : undefined;
  const scheduledAt = timedAt ? Date.parse(timedAt) : null;
  const scheduled = scheduledAt !== null;
  const fixed = opened || scheduled;
  const over = activity?.status === "ended" || activity?.status === "archived";
  const [scheduleAt, setScheduleAt] = useState<number | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  // Opened from 还差 N 份: the week with room for it, filled in.
  const [suggestAt, setSuggestAt] = useState<number | null>(null);
  const openSchedule = (suggest: number | null = null) => {
    setSuggestAt(suggest);
    setScheduleOpen(true);
  };
  const [cancelSchedule, setCancelSchedule] = useState(false);
  const scheduleWrites = useActivityWrites(user.id, csrfToken, activity?.id);
  // What was typed here when the sign-in ended (kept-form.ts), taken once:
  // it comes back as unsaved changes over what is saved (sweep 2026-11-21).
  const [kept] = useState(() => takeKeptForm(user.id, activity, link));
  // What is saved: the form is dirty when it differs; a save moves it.
  const [baseline, setBaseline] = useState<FormState>(() =>
    activity ? formOf(activity) : (preset ?? emptyForm()),
  );
  const [typed, setForm] = useState(() => kept?.form ?? baseline);
  // Over, its 黑名单 is the one saved: a change not saved in time no longer
  // counts, on screen or as an unsaved one (claim-blocklist §4).
  const savedBlocked = activity?.config.blocked;
  const form = useMemo(
    () => (over ? { ...typed, blocked: blockedFormOf(savedBlocked) } : typed),
    [typed, over, savedBlocked],
  );
  // As JSON.stringify would tell, without writing the 判定器's code and the
  // texts out on every render: only the parts a change replaced are looked
  // into (sweep 2026-11-21).
  const dirty = !sameJson(
    form,
    over ? { ...baseline, blocked: form.blocked } : baseline,
  );
  // A new 红包 from someone with no merchant but 🐟额 to send starts on
  // 🐟额 (balance-design §14): set as the starting point, before anything
  // is typed, so it is not an unsaved change.
  const { merchant, loaded: merchantLoaded } = useCurrentMerchant(user.id);
  // Also says whether 代码判定红包 may be sent, and deploys left today.
  const fundingRead = useBalanceFunding(user.id);
  const funding = fundingRead.data;
  const codeOffer: CodeOffer = funding
    ? funding.code
      ? "open"
      : "closed"
    : fundingRead.isError
      ? "unknown"
      : "checking";
  // A link may have it picked before that is known (/new?mode=code): 玩法
  // goes no further with it until it can be sent.
  const codeHeld =
    !editing && form.mode === "code" ? codeHolds[codeOffer] : undefined;
  // 允许加注 (raise-design §3.8): shown while the site's switch is on.
  const raiseOffered = funding?.raise === true;
  // 代码判定: whether its 判定器 takes 加注, known further down.
  const judgeRaises = useRef(false);
  // 改发到对方的🐟额 (claim-convert §8.1), in the same way.
  const convertOffered = funding?.convert !== undefined;
  const fishReady = funding?.available === true;
  // Opened from a 三方积分's page (用它发红包): that one pays.
  const fromPoints = preset?.funding === "points";
  const fishDefault = useRef(false);
  useEffect(() => {
    // A form brought back says its own 从哪发.
    if (editing || copied || kept || fishDefault.current) return;
    if (!merchantLoaded || funding === undefined) return;
    fishDefault.current = true;
    if (merchant || !fishReady || dirty || fromPoints) return;
    const start = (current: FormState) => ({
      ...current,
      funding: "balance" as const,
    });
    setBaseline(start);
    setForm(start);
  }, [
    editing,
    copied,
    kept,
    merchantLoaded,
    merchant,
    funding,
    fishReady,
    dirty,
    fromPoints,
  ]);
  const submit = useSubmit({
    activity,
    user,
    csrfToken,
    form,
    baseline,
    dirty,
    raiseOffered,
    judgeRaises,
    convertOffered,
    scheduleAt: scheduled ? null : scheduleAt,
    onSaved,
    onSettled: (saved, answer) => {
      const settled = (form: FormState) =>
        withBlockedNoted(withKeysKept(form, saved), answer.config.blocked);
      setBaseline(settled(saved));
      setForm(settled);
    },
    kept,
    link,
  });
  const update: Update = (change) => {
    setForm((current) => change(current));
    submit.setNotice(null);
  };

  // 代码判定's 部署 (07 §5): which 判定器 the code as typed is, and whether
  // a run of these very tests on it passed (a saved draft says for its own).
  const judge = useJudgeDeploy({
    form,
    activity,
    userId: user.id,
    update,
    say: (text) => say(text),
  });
  const [codeGate, setCodeGate] = useState(false);
  // Another's 判定器 (judge-square §15.3) needs no deploy: it opens unless
  // the 站长 took it down (the server says the rest as it opens).
  const borrowed = form.judge.borrowed;
  const borrow = useBorrowJudge();
  const codeBlocked =
    form.mode === "code" &&
    (borrowed
      ? borrowed.source.takenDown
      : !judge.ready || Boolean(judge.version?.withdrawn));
  const codeGateText = borrowed ? "这个判定器已被站长撤下" : judge.gate;
  const usedN = borrowed?.n ?? judge.version?.n;

  // 判定器 (docs/judge-square-design.md §3, §4): what the version the code
  // is declares — its params, checked here and by its check(), and its
  // ranges for 发多少.
  const coded = form.mode === "code";
  const judgeDetail = useMyJudge(
    coded && !borrowed ? user.id : null,
    coded && !borrowed ? form.judge.judgeId : null,
  );
  const declarations = coded
    ? borrowed
      ? borrowed.declarations
      : (judgeDetail.data?.versions.find(
          (version) => version.n === judge.version?.n,
        )?.declarations ?? null)
    : null;
  const takesRaises = judgeTakesRaises(form, declarations);
  useEffect(() => {
    judgeRaises.current = takesRaises;
  });
  // 判定器带的附带网页 (judge-page §4, §11.9), with the switch on: filled
  // in when a 判定器 (or another version) is picked — or, under an 地址参数,
  // its address typed (docs/judge-address-design.md §4) — and followed
  // while left as it came; a draft read back keeps what it was saved with.
  // Undefined: the version's declarations are not known yet.
  const pagesOn = funding?.page === true || funding?.pageEnabled === true;
  const carried = !coded
    ? null
    : declarations
      ? carriedPage(declarations.meta, form.judge.params)
      : undefined;
  const pageCarried = pagesOn && carried ? carried : null;
  const followed = useRef({ known: !activity, page: null as string | null });
  useEffect(() => {
    if (carried === undefined || !pagesOn) return;
    const before = followed.current;
    followed.current = { known: true, page: carried };
    if (!before.known || before.page === carried || fixed) return;
    update((current) =>
      current.page === (before.page ?? "")
        ? { ...current, page: carried ?? "" }
        : current,
    );
  });
  // 封票 (docs/judge-wake-design.md §5): what is typed goes through its
  // page, so that is its 判定器's own and never the sender's to change; a
  // draft saved with another gets it too. With pages off: that one or none.
  const sealed =
    !over &&
    (activity?.judgeSealed !== undefined ||
      declarations?.meta?.sealed === true);
  useEffect(() => {
    if (!sealed || fixed || carried === undefined || !funding) return;
    const own = carried ?? "";
    const page = pagesOn || form.page === own ? own : "";
    if (form.page !== page) update((current) => ({ ...current, page }));
  });
  // Its title and 说明 to start with (judge-square §4.1), the same way.
  const startWith = !coded
    ? { title: "", note: "" }
    : declarations
      ? {
          title: declarations.hongbao?.title ?? "",
          note: declarations.hongbao?.note ?? "",
        }
      : undefined;
  const startedWith = useRef({ known: !activity, title: "", note: "" });
  useEffect(() => {
    if (startWith === undefined) return;
    const before = startedWith.current;
    if (
      before.known &&
      before.title === startWith.title &&
      before.note === startWith.note
    )
      return;
    startedWith.current = { known: true, ...startWith };
    if (!before.known || fixed) return;
    update((current) => ({
      ...current,
      ...(current.title === before.title ? { title: startWith.title } : {}),
      ...(current.beforeInfo === before.note
        ? { beforeInfo: startWith.note }
        : {}),
    }));
  });
  // check()'s word on these very params and numbers, once asked.
  const paramsCheck = useParamsCheck();
  const [checkedParams, setCheckedParams] = useState<{
    key: string;
    at: number;
    problems: JudgeParamProblem[];
  } | null>(null);
  const formPoints = useFormPoints(form);
  const tried = triedHongbao(
    form,
    declarations?.hongbao,
    formPoints,
    scheduleAt,
  );
  // What the code sees: hidden params (§3.2) are not in it, so a value
  // typed into one while it showed does not make these params new.
  const sentParams = declarations
    ? declaredParams(declarations, form.judge.params)
    : form.judge.params;
  const checkKey = JSON.stringify([sentParams, tried]);
  // 填表试算 (§3.3): check() and explain() asked as the params are filled,
  // from their step on (after 发多少: the pool they hang on is known); not
  // once it is timed or opened (docs/judge-wake-design.md §7): they no longer
  // change, and what was right then may be past.
  const [paramsReached, setParamsReached] = useState(editing);
  const fill = useParamsFill({
    judgeId: form.judge.judgeId,
    n: usedN,
    declarations: coded && paramsReached && !fixed ? declarations : null,
    params: declarations ? sentParams : {},
    hongbao: tried,
    checkKey,
  });
  // The last of the two that asked: as they were filled, or on a press.
  const said = [fill.answered, fixed ? null : checkedParams]
    .filter((answer) => answer?.key === checkKey)
    .reduce<{ at: number; problems: JudgeParamProblem[] } | null>(
      (last, answer) =>
        answer && (!last || answer.at > last.at) ? answer : last,
      null,
    );
  // The pool's range counts the 三方积分's 最小单位, as its default does
  // (judge-issues.ts; sweep 2026-11-21).
  const formUnit = useFormUnit(form);
  const judgeIssues = judgeIssuesOf(
    form,
    declarations,
    said?.problems ?? [],
    formUnit,
  );
  // 用网页填参数 (docs/judge-wake-design.md §7.2): its 判定器's own page in
  // the params step, and the only way to fill them. The site's fields
  // instead once timed or opened, there being nothing to fill, and while the
  // 站长 has pages off or took the 判定器 down, which is how one bad form page
  // is stopped.
  const takenDown = borrowed
    ? borrowed.source.takenDown
    : Boolean(judgeDetail.data?.takenDown);
  const formPage =
    !fixed && !takenDown && (pagesOn || !funding)
      ? (declarations?.form?.page ?? null)
      : null;
  const pageCheck = useFormPageCheck(pagesOn ? formPage : null);
  const pageProblem = (formPage && pageCheck.data?.problem) || null;
  /** Whether pages are on was asked, and not answered yet. */
  const pageUnread = !funding && fundingRead.errorUpdateCount > 0;
  /** The page that loaded here, and never called hb.form(). */
  const [silentPage, setSilentPage] = useState<string | null>(null);
  const pageSilent = formPage !== null && silentPage === formPage;
  // Nothing can be filled in while it is so, and nothing else fills it in:
  // the params hold an opening then, but neither 下一步 nor a draft. Once
  // so, a draft is not held again: it may be past that step.
  const pageStuck =
    formPage !== null && (pageProblem !== null || pageUnread || pageSilent);
  const [stuckPage, setStuckPage] = useState<string | null>(null);
  if (pageStuck && stuckPage !== formPage) setStuckPage(formPage);
  // What is typed in the page comes as a message, after the press that left
  // it: whatever reads the form, or takes the page away, waits for it first.
  const settlePage = useRef<SettlePage>(null);
  const settling = useRef(false);
  const [settlingFor, setSettlingFor] = useState<Press | null>(null);
  const afterPage = (then: () => void, press: Press | null = null) => {
    if (settling.current) return;
    const settled = settlePage.current?.();
    if (!settled) return then();
    settling.current = true;
    // A few ms as a rule; said on what was pressed once it is felt.
    const slow = window.setTimeout(() => setSettlingFor(press), 300);
    void settled.then(() => {
      window.clearTimeout(slow);
      settling.current = false;
      setSettlingFor(null);
      then();
    });
  };
  const saidToPage: FormForPage = {
    params: declarations?.params ?? [],
    values: form.judge.params,
    problems: judgeIssues
      .filter((issue) => issue.field.startsWith(PARAM_FIELD))
      .map(({ field, message }) => ({
        key: field.slice(PARAM_FIELD.length),
        message,
      })),
    version: usedN ?? null,
    title: tried.title,
    total: cents(form.judge.total),
    unit: formUnit,
    fish: form.funding === "balance",
    opensAt: scheduleAt,
    deadline: tried.deadline ?? null,
  };
  /** Its problem is shown at the page, which has the field. */
  const onPage = (field: string) =>
    formPage !== null &&
    declarations?.params.some(
      (item) => `${PARAM_FIELD}${item.key}` === field && !siteFills(item),
    ) === true;
  // What check() said as they were filled shows at once (边填边查), its
  // own rules' problems once the step was checked, as ever.
  const liveParamErrors = (key: string) =>
    (said?.problems ?? [])
      .filter(
        (problem) => (problem.key || declarations?.params[0]?.key) === key,
      )
      .map((problem) => problem.message);

  // 发多少 as the 判定器 suggests (§4), in its 三方积分's 最小单位 (meta.
  // points): its default counts 最小单位, so 10000 is 100.00 LDC and, at
  // 10 D币 each, 100000 D币. Left as it came, it follows the unit picked;
  // typed over, it stays (the user, 2026-11-14).
  const suggested =
    coded &&
    declarations?.hongbao?.total?.default !== undefined &&
    formUnit.unit !== "…"
      ? inputAmount(
          declarations.hongbao.total.default * formUnit.step,
          formUnit.step,
        )
      : undefined;
  const followedTotal = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (suggested === undefined) return;
    const before = followedTotal.current;
    followedTotal.current = suggested;
    if (before === undefined || before === suggested || fixed) return;
    update((current) =>
      current.judge.total.trim() === before
        ? { ...current, judge: { ...current.judge, total: suggested } }
        : current,
    );
  });
  // Its amounts too: they count the unit's 最小单位, so what is typed is
  // read again in the unit picked, and the number shown stays.
  // Not while its 三方积分 is not in the list: still being read, or paused
  // since it was picked, when LDC only stands in for it.
  const paramsUnit = useRef<AmountUnit | null>(null);
  const unitKnown = form.funding !== "points" || formPoints !== undefined;
  useEffect(() => {
    if (!unitKnown) return;
    const before = paramsUnit.current;
    paramsUnit.current = formUnit;
    if (!before || before.step === formUnit.step || fixed || !declarations)
      return;
    const { params } = declarations;
    update((current) => ({
      ...current,
      judge: {
        ...current.judge,
        params: paramsInUnit(params, current.judge.params, before, formUnit),
      },
    }));
  });
  const issues = [
    ...issuesOf(
      withDefaultTitle(form),
      undefined,
      formUnit,
      fixed,
      scheduleAt ?? undefined,
    ),
    ...judgeIssues,
  ];
  const planned = plan(form);
  // 发放份数额度 (docs/send-quota-design.md §5): its 份 against what is left
  // of the week it opens in. 代码判定 counts none (§1).
  const shareQuota = useShareQuota(user.id, !fixed && !coded);
  const asked: SharesAsked | null =
    fixed || planned.shares === null
      ? null
      : {
          shares: planned.shares,
          unit: form.mode === "timed_draw" ? "个名额" : "份",
          openMs: (at) => durationMs(form, at),
        };
  const opensAt = scheduleAt ?? Date.now();
  const shortShares = shortOfShares(shareQuota, asked, opensAt);
  const freshShareQuota = useFreshShareQuota(user.id);
  const [shortOpen, setShortOpen] = useState(false);
  // A step's problems show once it was checked (下一步, or a save).
  const [checked, setChecked] = useState<ReadonlySet<StepId>>(() => new Set());
  const check = (ids: StepId[]) =>
    setChecked((current) => new Set([...current, ...ids]));
  const errorOf: ErrorOf = (field) =>
    checked.has(stepOfField(field))
      ? issues.find((issue) => issue.field === field)?.message
      : undefined;
  /** Every problem of a param: a table's cards list them all. */
  const paramErrorsOf = (key: string) => {
    const found = checked.has("params")
      ? issues.filter((issue) => issue.field === `hb-param-${key}`)
      : [];
    return found.length > 0
      ? found.map((issue) => issue.message)
      : liveParamErrors(key);
  };
  // In 更多设置 a problem shows as soon as it is made.
  const liveErrorOf: ErrorOf = (field) =>
    issues.find((issue) => issue.field === field)?.message;
  const groupError = (groups: SettingsGroup[]) =>
    issues.find((issue) => {
      const group = groupOfField(issue.field);
      return group !== null && groups.includes(group);
    })?.message;
  const [announced, setAnnounced] = useState<{ at: number; text: string }>();
  const say = (text: string) => setAnnounced({ at: Date.now(), text });

  // The steps in this 玩法's order (代码判定 picks its 判定器 second, its
  // params after 发多少; none for a 判定器 that declares none).
  const hasParams = (declarations?.params.length ?? 0) > 0;
  const order = stepsOf(form.mode, hasParams);
  const placeOf = (step: StepId) => order.findIndex((item) => item.id === step);
  // The furthest step /new may show: every step before it is answered.
  // What check() says shuts none (judge-wake §7): a draft saves with it.
  const own = issues.filter((issue) => !issue.checked);
  // Nor what its page has not filled in, that page being stuck.
  const pageless = own.filter((issue) => !onPage(issue.field));
  const drafted = formPage !== null && stuckPage === formPage ? pageless : own;
  const firstInvalid = order.findIndex(
    (step) => stepIssues(drafted, step.id).length > 0,
  );
  const openable = firstInvalid === -1 ? order.length : firstInvalid + 1;
  const linear = useLinearSteps(openable, !editing, order.length);
  const [openStep, setOpenStep] = useState<StepId | null>(null);
  const currentIndex = editing
    ? openStep
      ? placeOf(openStep)
      : -1
    : linear.current - 1;
  const stepId = order[currentIndex]?.id;
  const onParams = stepId === "params";
  useEffect(() => {
    if (onParams) setParamsReached(true);
  }, [onParams]);
  // Said to be down a while ago: asked again as a step that says so opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: as the step opens
  useEffect(() => {
    if (pageProblem && (stepId === "claim" || stepId === "params"))
      void pageCheck.refetch();
  }, [stepId]);
  // Opening asks for itself, and may have been turned away for it: here, or
  // on /new, which left what it said to this page.
  const { notice: submitNotice } = submit;
  const asksPage = formPage !== null && pagesOn;
  // biome-ignore lint/correctness/useExhaustiveDependencies: as it is said
  useEffect(() => {
    if (asksPage && submitNotice && submitNotice.tone !== "success")
      void pageCheck.refetch();
  }, [submitNotice, asksPage]);

  // 更多设置: a history entry of its own; remounted per opening, so it
  // starts at the group (and field) it was opened for.
  const sheetOpen = useLocation({
    select: (location) => location.state.panel === "settings",
  });
  const [sheet, setSheet] = useState<{
    key: number;
    group: SettingsGroup;
    field?: string;
  }>({ key: 0, group: "notes" });
  const openSheet = (group: SettingsGroup, field?: string) => {
    setSheet((current) => ({ key: current.key + 1, group, field }));
    openOverlay(router, { panel: "settings" });
  };

  const [confirmDelete, setConfirmDelete] = useState(false);
  // 加入广场 locks once it is on and the 红包 is open (07 §5).
  const listedLocked = Boolean(fixed && activity?.config.joinSquare);
  const deadlineAt = activity?.draw?.deadlineAt ?? activity?.deadlineAt;
  const deadline =
    opened && deadlineAt
      ? `${clockLabel(Date.parse(deadlineAt))} ${
          form.mode === "timed_draw" ? "最晚开奖" : "截止"
        }`
      : undefined;
  const lockedStep = (step: StepId) => fixed && step !== "title";
  // A 口令红包 timed or still running takes more 口令 after the ones it has
  // (business-spec 开放后修改).
  const keptPasswords =
    fixed &&
    form.mode !== "code" &&
    baseline.participation === "password" &&
    (scheduled || activity?.status === "active")
      ? baseline.passwords.length
      : undefined;

  /**
   * Show a problem where it can be fixed: its field, or for one kept in
   * 更多设置 the step's line that leads there (the list of problems opens
   * the panel at the field itself).
   */
  const showIssue = (field: string, fromList = false) => {
    const step = stepOfField(field);
    if (editing && openStep !== step) flushSync(() => setOpenStep(step));
    // check()'s, from a later step: /new goes back to the params first.
    if (!editing && step === "params" && !onParams) {
      linear.back(placeOf(step) + 1);
      window.setTimeout(() => jumpTo(onPage(field) ? PARAMS_PAGE : field), 400);
      return;
    }
    const group = groupOfField(field);
    if (!group) jumpTo(onPage(field) ? PARAMS_PAGE : field);
    else if (fromList) openSheet(group, field);
    else jumpTo(quietLineOf[group] ?? field);
  };

  // ── Moving between steps ─────────────────────────────────────────────

  const pickMode = (mode: RewardMode) => {
    const changed = mode !== form.mode;
    if (!changed && codeHeld) return say(codeHeld);
    setAnnounced(undefined);
    update((current) => withMode(current, mode));
    // Another 玩法 has fields of its own: its steps are checked again by
    // 下一步 or a save (07 §5), so its empty fields do not open in red. The
    // title and 更多设置 do not change with it (sweep 2026-11-21).
    if (changed)
      setChecked(
        (current) =>
          new Set([...current].filter((id) => id === "mode" || id === "title")),
      );
    // A beat for the pressed card to show, then on to 发多少.
    if (editing) {
      if (changed)
        window.setTimeout(
          () => setOpenStep(mode === "code" ? "claim" : "amount"),
          120,
        );
      return;
    }
    if (changed) linear.restart();
    window.setTimeout(linear.next, 120);
  };

  // 用它发红包 (judge-square §6): /new?judge=<编号> opens on 代码判定 at
  // ② 判定器 at once; the step picks that 判定器 there (its newest version
  // that passed, or the version others use), focus then on its first
  // param. As a starting point, not an unsaved change. A form brought back
  // (kept-form.ts) holds what was picked then: not started over it.
  const started = useRef(kept !== null);
  const [starting, setStarting] = useState(
    !editing && Boolean(startJudge) && !kept,
  );
  // Picked so: a line over its card says what comes next, till 下一步.
  const [startHint, setStartHint] = useState(false);
  useEffect(() => {
    if (editing || !startJudge || started.current) return;
    started.current = true;
    const coded = (current: FormState) => withMode(current, "code");
    setBaseline(coded);
    setForm(coded);
    linear.next();
  }, [editing, startJudge, linear.next]);
  const start =
    starting && startJudge
      ? {
          judgeId: startJudge,
          // Into what is saved too; left alone once 玩法 was changed.
          commit: (change: (current: FormState) => FormState) => {
            const kept = (current: FormState) =>
              current.mode === "code" ? change(current) : current;
            setBaseline(kept);
            setForm(kept);
          },
          done: (picked: boolean) => {
            setStarting(false);
            setStartHint(picked);
          },
        }
      : undefined;
  /**
   * The params asked of the version's check() (§3 校验), when it has one:
   * what it says shows under each; false when it found something. Not once
   * it is timed or opened (docs/judge-wake-design.md §7).
   */
  const paramsPassCheck = async (opening = false) => {
    const judgeId = form.judge.judgeId;
    const n = usedN;
    if (!coded || fixed || !declarations?.check || !judgeId || n === undefined)
      return true;
    const key = checkKey;
    // Asked already as they were filled: its word stands — a minute only
    // before opening, or when it found something: the times in it pass.
    if (
      said &&
      (stillStands(said) || (!opening && said.problems.length === 0))
    ) {
      const [first] = said.problems;
      if (!first) return true;
      haptic("error");
      say(`参数没有通过判定器的检查：${first.message}`);
      showIssue(`hb-param-${first.key}`);
      return false;
    }
    const at = Date.now();
    try {
      const answer = await paramsCheck.mutateAsync({
        judgeId,
        n,
        params: sentParams,
        hongbao: tried,
      });
      const problems =
        "problems" in answer
          ? answer.problems
          : [
              {
                key: declarations.params[0]?.key ?? "",
                message: `判定器检查参数时出错：${answer.failure}`,
              },
            ];
      setCheckedParams({ key, at, problems });
      const [first] = problems;
      if (!first) return true;
      haptic("error");
      say(`参数没有通过判定器的检查：${first.message}`);
      showIssue(`hb-param-${first.key}`);
      return false;
    } catch {
      // Not asked after all: opening asks again.
      return true;
    }
  };

  /**
   * The problems a press stops at: check()'s, once a minute old, are asked
   * about again first (paramsPassCheck).
   */
  const blocking = () => (said && !stillStands(said) ? own : issues);

  // check() asked (§3 校验), or what is left of one's 份: 下一步 or
  // 保存并开放 says so till it answers.
  const [checkingShares, setCheckingShares] = useState(false);
  const checkingParams = paramsCheck.isPending;
  const checking = checkingParams
    ? "正在检查参数…"
    : checkingShares
      ? "正在核对份数…"
      : null;
  // The fields stay live meanwhile: changed since the press, that press is
  // no longer about what they say.
  const latestForm = useRef({ form, scheduleAt });
  latestForm.current = { form, scheduleAt };
  const advance = async () => {
    const step = order[linear.current - 1]?.id;
    if (!step || step === "title" || checking) return;
    if (step === "mode" && codeHeld) {
      haptic("error");
      say(codeHeld);
      jumpTo("hb-code-held");
      return;
    }
    check([step]);
    // Its times are held against when it opens, set after this step
    // (judge-wake §7): what check() says of them stops the opening only.
    const later = step === "params" && hasTimes(declarations?.params ?? []);
    const waits = step === "params" && pageStuck;
    const problems = stepIssues(
      waits ? pageless : later ? own : blocking(),
      step,
    );
    const first = problems[0];
    if (first) {
      haptic("error");
      say(`这一步还有 ${problems.length} 处要改。第一处：${first.message}`);
      showIssue(first.field);
      return;
    }
    // Its params past check() too (§3 校验), before going on: on their
    // step, or on 发多少 for a 判定器 that declares none.
    const checksParams =
      (step === "params" && !later && !waits) ||
      (step === "amount" && form.mode === "code" && !hasParams);
    if (checksParams && !(await paramsPassCheck())) return;
    setAnnounced(undefined);
    if (step === "claim") setStartHint(false);
    linear.next();
  };

  const save = async (open: boolean) => {
    if (submit.idle(open) || checking) return;
    // By what it says: a 判定器's own page may set again what it set before.
    const changed = () => {
      if (
        latestForm.current.scheduleAt === scheduleAt &&
        sameJson(latestForm.current.form, form)
      )
        return false;
      haptic("error");
      say("刚刚有改动，这次没有开放，请再点一次。");
      return true;
    };
    // 重试原提交 sends what was sent, checked back then.
    if (!submit.retries(open)) {
      check(order.map((step) => step.id));
      // check()'s word holds an opening, not a draft (judge-wake §7).
      const left = open ? blocking() : drafted;
      const first = left[0];
      if (first) {
        // What an earlier press came to gives way to what holds this one.
        submit.setNotice(null);
        haptic("error");
        say(`还有 ${left.length} 处要改。第一处：${first.message}`);
        showIssue(first.field);
        return;
      }
      // Opening needs a 判定器 of this very code that passed these very
      // tests (07 §5); a draft saves without.
      if (open && codeBlocked) {
        setCodeGate(true);
        haptic("error");
        say(`${codeGateText ?? ""}。`);
        // Back on its 判定器 step (/new keeps it folded): the picked card,
        // or what a draft's code from before still needs (§16.3), in view.
        if (!editing) {
          linear.back(placeOf("claim") + 1);
          window.setTimeout(() => jumpTo("hb-judge-picked"), 400);
        } else {
          if (openStep !== "claim") flushSync(() => setOpenStep("claim"));
          jumpTo("hb-judge-picked");
        }
        return;
      }
      // And params its check() lets through (§3 校验); opening asks again.
      if (open && (!(await paramsPassCheck(true)) || changed())) return;
      // More 份 than the week it opens in has: a draft saves without. Asked
      // again first: another tab may have freed some since this was read.
      if (open && shortShares) {
        setCheckingShares(true);
        const fresh = await freshShareQuota();
        setCheckingShares(false);
        if (changed()) return;
        const short = shortOfShares(fresh, asked, opensAt);
        if (short) {
          haptic("error");
          say(`${shortLine(short)}。`);
          jumpTo("hb-shares");
          return;
        }
      }
    }
    setAnnounced(undefined);
    submit.run(open);
  };

  // As of the last render: a press may have waited for the page (afterPage).
  const presses = useRef({ advance, save });
  presses.current = { advance, save };
  const saveNow = (open: boolean) =>
    afterPage(() => void presses.current.save(open), open ? "open" : "draft");

  // A new step (or, on 📝, a step opened): its title takes focus on /new,
  // and the page scrolls so it shows, the strip above it too.
  const root = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLElement>(null);
  // 还差 N 份 closed with the line that opened it gone: back to the 份 it
  // was about, or the open step's title; on 📝 with every step shut, 发多少's.
  const refocus = () => {
    if (document.activeElement !== document.body) return;
    const field = document.getElementById(countFields[form.mode] ?? "");
    const shut = root.current?.querySelector<HTMLElement>(
      `[data-step-head="${placeOf("amount")}"]`,
    );
    (field ?? heading.current ?? shut)?.focus({ preventScroll: true });
  };
  const shown = useRef(currentIndex);
  // Back with a dialog of the step's own open (the 判定器's page): the title
  // is out of reach until that has closed, and takes focus then.
  const dialogs = useAtomValue(windowDialogsAtom);
  const owed = useRef(false);
  useLayoutEffect(() => {
    if (dialogs > 0 || !owed.current) return;
    owed.current = false;
    heading.current?.focus({ preventScroll: true });
  }, [dialogs]);
  useLayoutEffect(() => {
    if (shown.current === currentIndex) return;
    shown.current = currentIndex;
    if (currentIndex < 0) return;
    if (!editing) {
      markJumped();
      heading.current?.focus({ preventScroll: true });
      owed.current = Boolean(heading.current?.closest("[inert]"));
    }
    const scroller = root.current?.closest<HTMLElement>(".view-scroll");
    const list = stack.current;
    if (!scroller || !list) return;
    const listTop =
      list.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop;
    // Where its title will be once the cards above are strips.
    const top = listTop + currentIndex * (STRIP_HEIGHT - OVERLAP);
    const clear = Number.parseFloat(
      getComputedStyle(scroller).scrollPaddingTop,
    );
    const target = Math.max(
      0,
      top - (currentIndex > 0 ? STRIP_HEIGHT - OVERLAP : 0) - clear - 8,
    );
    const below = top - scroller.scrollTop > scroller.clientHeight * 0.6;
    if (target < scroller.scrollTop || below)
      scroller.scrollTo({ top: target, behavior: scrollBehavior() });
  }, [currentIndex, editing]);

  // With the bar at the bottom: the browser reveals only a field's caret,
  // so a tall field could stay half under the bar. Show all of it.
  useLayoutEffect(() => {
    const element = root.current;
    if (roomy || !element) return;
    const reveal = (event: FocusEvent) => {
      const target = event.target;
      if (
        !(target instanceof HTMLElement) ||
        target.closest("[data-submit-bar]") ||
        justJumped()
      )
        return;
      requestAnimationFrame(() => target.scrollIntoView({ block: "nearest" }));
    };
    element.addEventListener("focusin", reveal);
    return () => element.removeEventListener("focusin", reveal);
  }, [roomy]);

  // ── What each step holds ─────────────────────────────────────────────

  const locks = submit.busy || submit.uncertain !== null;
  // What was changed in 更多设置; nothing yet, what there is to set
  // (user 2026-12-20: “附言未填 · 不关联帖子” told neither).
  const pageUrl = normalizePageUrl(form.page);
  const pageHost = pageUrl && new URL(pageUrl).hostname;
  const changed = [
    ...(form.blocked.length > 0 ? [`黑名单 ${form.blocked.length} 人`] : []),
    ...(form.afterClaimInfo.trim() ? ["有附言"] : []),
    ...(form.afterEndInfo.trim() ? ["有结束说明"] : []),
    ...(form.topic.trim() ? ["关联了帖子"] : []),
    // By its host: /new?page= may have brought it (attached-page §2.1).
    ...(form.page.trim()
      ? [pageHost ? `附带网页 ${pageHost}` : "有附带网页"]
      : []),
    // Once open it cannot be taken back. 首页领取 off joins it too, as
    // saving sends (form-state inputOf); 代码判定 always does.
    ...(form.mode !== "code" &&
    (form.listed || (form.participation === "password" && form.pageOnly))
      ? ["加入红包广场"]
      : []),
    // Said only when turned off: on is how every 红包 starts.
    ...(form.allowTokens ? [] : ["不让令牌领"]),
    ...(form.quantity === "fuzzy" ? ["模糊数量"] : []),
    // 代码判定 is only ever on its page: not a setting to mention.
    ...(form.mode !== "code" &&
    form.participation === "password" &&
    form.pageOnly
      ? ["关闭首页领取"]
      : []),
    ...(form.humanCheck
      ? [
          form.humanCheckMethod === "cap"
            ? "领取前人机验证（Cap）"
            : "领取前人机验证（Turnstile）",
        ]
      : []),
  ];
  const moreLine =
    changed.length > 0
      ? changed.join(" · ")
      : `${over ? "" : "黑名单、"}人机验证、附言、关联帖子${
          funding?.page === true ? "、附带网页" : ""
        }${form.mode === "code" ? "" : "、红包广场"}、数量展示`;
  // 发多少's own setting, by 从哪发 (07 §5): shown while its site switch is
  // on, opened or not.
  const setting: SourceSetting =
    convertOffered && convertApplies(form)
      ? {
          kind: "convert",
          locked:
            fixed && activity?.config.convertToBalance
              ? scheduled
                ? "scheduled"
                : "opened"
              : undefined,
        }
      : raiseOffered && raiseApplies(form, takesRaises)
        ? { kind: "raise" }
        : null;
  const raiseOn = setting?.kind === "raise" && raiseAllowed(form, takesRaises);
  const settingTurns =
    setting?.kind === "raise" ||
    (setting?.kind === "convert" && setting.locked === undefined);
  const settingLine =
    setting?.kind === "convert" && form.convertToBalance
      ? "没有 Credit 账户时改发到🐟额"
      : raiseOn
        ? "允许加注"
        : undefined;
  // One line, where its 份 are typed; that step shut, over the buttons.
  const onAmount = order[currentIndex]?.id === "amount";
  const shareLine = (inStep: boolean) => (
    <ShareQuotaLine
      id="hb-shares"
      short={inStep === onAmount ? shortShares : null}
      onOpen={() => setShortOpen(true)}
    />
  );
  const body = (step: StepId) => {
    const locked = lockedStep(step);
    switch (step) {
      case "mode":
        return (
          <ModeStep
            form={form}
            onPick={pickMode}
            locked={locked}
            codeOffer={codeOffer}
            held={codeOffer === "checking" ? undefined : codeHeld}
          />
        );
      case "amount":
        return (
          <AmountStep
            form={form}
            update={update}
            errorOf={errorOf}
            locked={locked}
            openSheet={(group) => openSheet(group)}
            // Said at 从哪发 once both are picked, not at opening (third-
            // party-points §10; sweep 2026-11-21).
            judgeRefusesPoints={judgeRefusesPoints(form, declarations)}
            raised={
              activity?.raise && {
                amount: activity.raise.amount,
                shares: activity.totalCount,
              }
            }
            setting={setting}
            shares={shareLine(true)}
            after={
              // 试一试 after the pool, for a 判定器 with no params step.
              form.mode === "code" && !hasParams ? (
                <CodeTry
                  form={form}
                  locked={locked}
                  frozen={locks}
                  tried={tried}
                  usedN={usedN}
                />
              ) : undefined
            }
          />
        );
      case "params":
        return (
          <ParamsStep
            form={form}
            update={update}
            locked={locked}
            frozen={locks}
            declarations={declarations}
            paramErrorsOf={paramErrorsOf}
            explanation={fill.explanation}
            explaining={fill.pending}
            network={borrowed ? borrowed.network : judge.network}
            tried={tried}
            usedN={usedN}
            page={
              formPage === null
                ? null
                : {
                    url: formPage,
                    known: pagesOn,
                    unread: pageUnread,
                    problem: pageProblem,
                    silent: pageSilent,
                    onSilent: (silent) =>
                      setSilentPage(silent ? formPage : null),
                    said: saidToPage,
                    checked: checked.has("params"),
                    settle: settlePage,
                    onRecheck: () =>
                      (pagesOn ? pageCheck : fundingRead).refetch(),
                    rechecking: (pagesOn ? pageCheck : fundingRead).isFetching,
                    uncheckable: pageCheck.isError,
                  }
            }
          />
        );
      case "claim":
        if (form.mode === "code")
          return (
            <CodeStep
              form={form}
              update={update}
              errorOf={errorOf}
              locked={locked}
              frozen={locks}
              judge={judge}
              openSheet={(group) => openSheet(group)}
              deadline={deadline}
              timingError={groupError(["timing"])}
              scopeError={groupError(["scope"])}
              timeLine={timingLine(form)}
              scopeLine={scopeLine(form, !locked)}
              userId={user.id}
              sealed={sealed}
              pageProblem={pageProblem}
              borrow={borrow}
              start={start}
              untyped={!judgeTypes(declarations, pagesOn ? pageUrl : null)}
              hint={
                startHint && !editing
                  ? hasParams
                    ? "判定器已经替你选好了。接下来先填发多少，再填参数。"
                    : "判定器已经替你选好了。接下来填发多少。"
                  : undefined
              }
            />
          );
        return (
          <ClaimStep
            form={form}
            update={update}
            errorOf={errorOf}
            locked={locked}
            openSheet={(group) => openSheet(group)}
            deadline={deadline}
            timingError={groupError(["timing"])}
            scopeError={groupError(["scope"])}
            kept={keptPasswords}
          />
        );
      case "title":
        return (
          <TitleStep
            form={form}
            update={update}
            errorOf={errorOf}
            openSheet={(group) => openSheet(group)}
            moreLine={moreLine}
            // Somebody else's, folded away there: named while it is as the
            // link had it, the page by its whole host.
            brought={[
              ...(pageHost && form.page === brought?.page
                ? [{ name: `附带网页 ${pageHost}`, group: "public" as const }]
                : []),
              ...(form.afterClaimInfo &&
              form.afterClaimInfo === brought?.afterClaimInfo
                ? [{ name: "领取后附言", group: "notes" as const }]
                : []),
              ...(form.afterEndInfo &&
              form.afterEndInfo === brought?.afterEndInfo
                ? [{ name: "结束说明", group: "notes" as const }]
                : []),
            ]}
            moreError={groupError(["scope", "blocked", "notes", "public"])}
            // Red for a problem: 更多设置 opens at it (sweep 2026-11-21).
            moreAt={
              (["scope", "blocked", "notes", "public"] as const).find((group) =>
                groupError([group]),
              ) ?? "notes"
            }
            schedule={
              opened || (scheduledAt ?? scheduleAt) === null ? undefined : (
                <ScheduleLine
                  at={scheduledAt ?? scheduleAt}
                  onOpen={() => openSchedule()}
                />
              )
            }
          />
        );
    }
  };

  // By the steps this order has: a 参数 step checked and then gone (a
  // 判定器 without params, another 玩法) does not keep it false (sweep
  // 2026-11-21).
  const allChecked = order.every((step) => checked.has(step.id));
  // Saved: its ✓ is drawn before the words (11-motion §4).
  const savedTick = submit.notice?.tone === "success" && (
    <Check
      className="draw-tick mr-1 inline size-4 align-[-0.2em]"
      aria-hidden="true"
    />
  );
  // The notice shows once: in the page on wide windows, in the 吸底条
  // otherwise. Read out by the lasting region at the form's top.
  const status = (
    <>
      {/* Both open and close in place as the form changes. */}
      <Reveal show={roomy && Boolean(submit.notice)}>
        <p
          className={cn("text-sm", submit.notice && notice[submit.notice.tone])}
        >
          {savedTick}
          {submit.notice?.text}
        </p>
      </Reveal>
      <Reveal show={allChecked && issues.length > 0}>
        <IssueList issues={issues} onJump={(field) => showIssue(field, true)} />
      </Reveal>
      {shareLine(false)}
    </>
  );
  const last = linear.current === order.length;
  // What opening (or 定时) locks, said over its buttons wherever they are:
  // in the card, in the 吸底条's page, or on 📝 (07 §5 第 4 步; sweep
  // 2026-11-21).
  const openNote =
    scheduleAt !== null
      ? form.mode === "code"
        ? "定时以后奖励、判定器和时间就不能再改，要改先取消定时。"
        : "定时以后奖励、参与方式和时间就不能再改，口令只能添加，要改先取消定时。"
      : form.mode === "code"
        ? "开放后奖励、判定器和时间都不能再改。"
        : "开放后奖励、参与方式和时间都不能再改，口令只能添加。";
  const buttons = (small: boolean) =>
    !editing && !last ? (
      // The bar's buttons are all one height, on every step.
      <Button
        type="submit"
        variant="primary"
        size={small ? "sm" : "md"}
        aria-disabled={checking !== null || settlingFor !== null || undefined}
      >
        {checking ?? (settlingFor === "next" ? PAGE_WAIT : "下一步")}
      </Button>
    ) : (
      <SaveButtons
        submit={submit}
        opened={fixed}
        scheduled={scheduleAt !== null}
        checking={checking ?? (settlingFor === "open" ? PAGE_WAIT : null)}
        settling={settlingFor === "draft"}
        onSave={saveNow}
        onSchedule={() => openSchedule()}
        onUnschedule={() => setScheduleAt(null)}
        small={small}
      />
    );
  // Problems, but not over a draft just saved with check()'s (judge-wake §7),
  // nor over why one was not that they do not hold.
  const barIssues =
    allChecked &&
    issues.length > 0 &&
    !(
      submit.notice &&
      (submit.notice.tone === "success" || drafted.length === 0)
    );
  // What the bar's left side says; a different kind fades in over the last
  // (the total changes in place as it is typed).
  const barKind = barIssues
    ? "issues"
    : submit.notice
      ? `notice:${submit.notice.tone}`
      : planned.total === null ||
          (planned.shares === null && form.mode !== "code")
        ? "mode"
        : "total";
  const barLeft = barIssues ? (
    <button
      type="button"
      onClick={() => showIssue(issues[0]?.field ?? "", true)}
      aria-label={`还有 ${issues.length} 处要改，跳到第一处`}
      className="flex items-center gap-1 text-left text-sm font-medium whitespace-nowrap text-danger"
    >
      <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
      {issues.length} 处要改
      <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
    </button>
  ) : submit.notice ? (
    <p className={cn("line-clamp-2 text-xs", notice[submit.notice.tone])}>
      {savedTick}
      {submit.notice.text}
    </p>
  ) : planned.total === null ||
    (planned.shares === null && form.mode !== "code") ? (
    <span className="text-sm text-ink-2">{modeLabels[form.mode]}</span>
  ) : (
    <span className="grid min-w-0">
      <span className="text-base font-semibold whitespace-nowrap text-ink tabular-nums">
        <RollingNumber value={shownAmount(planned.total, formUnit).text} />
        <span className="ml-1 text-xs font-medium text-ink-3">
          {formUnit.unit}
        </span>
      </span>
      {/* As wide as there is room, never what makes the bar two rows. */}
      <span className="w-0 min-w-full truncate text-xs text-ink-3">
        {modeLabels[form.mode]}
        {/* Protocol 5: no shares, only the pool (multi-prize §4.2). */}
        {planned.shares !== null &&
          ` · ${formatCount(planned.shares)} ${form.mode === "timed_draw" ? "个名额" : "份"}`}
      </span>
    </span>
  );

  const visible = editing ? order : order.slice(0, linear.current);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
  }, []);

  return (
    <LockedBy.Provider value={scheduled ? "scheduled" : "opened"}>
      <div ref={root} className="grid gap-5 [overflow-anchor:none]">
        {announced && (
          <p key={announced.at} role="alert" className="sr-only">
            {announced.text}
          </p>
        )}
        {borrow.dialog}
        <LeaveGuard
          when={dirty && !submit.busy}
          message={
            activity
              ? "这个红包改过的内容还没保存，离开后会丢失。"
              : "这个红包还没保存，离开后填的内容会丢失。可以先存草稿。"
          }
        />
        {!editing && (
          <StepProgress
            step={linear.current}
            count={order.length}
            title={stepTitle(order[linear.current - 1]?.id ?? "mode", form)}
          />
        )}
        {/* Lasting, so each save result is said wherever it is shown. */}
        <p role="status" className="sr-only">
          {submit.notice?.text ?? ""}
        </p>
        <form
          noValidate
          className="flex min-w-0 flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!editing)
              afterPage(() => void presses.current.advance(), "next");
          }}
          onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => {
            // Enter that ends a word in an input method is not 下一步.
            if (
              event.key === "Enter" &&
              (event.nativeEvent.isComposing || event.keyCode === 229)
            )
              event.preventDefault();
          }}
        >
          <div ref={stack}>
            <StepStack>
              {visible.map((step, index) => {
                const open = index === currentIndex;
                const problems = checked.has(step.id)
                  ? stepIssues(issues, step.id).length +
                    (step.id === "claim" && codeGate && codeBlocked ? 1 : 0)
                  : 0;
                return (
                  <StepCard
                    key={step.id}
                    index={index}
                    count={order.length}
                    title={stepTitle(step.id, form)}
                    summary={summaryOf(
                      step.id,
                      form,
                      deadline,
                      // Opened, a code not among its versions is the
                      // 判定器 it opened with, as its card says.
                      borrowed
                        ? `${form.judge.name} · 第 ${borrowed.n} 版`
                        : judge.known
                          ? opened && !judge.version
                            ? "判定器"
                            : judge.name
                          : undefined,
                      formUnit,
                      declarations
                        ? // Passed, or saved, with its page stuck.
                          stepIssues(own, "params").length > 0
                          ? "还没填好"
                          : paramsLineOf(
                              declarations,
                              form.judge.params,
                              formUnit,
                            )
                        : undefined,
                      settingLine,
                    )}
                    open={open}
                    current={!editing && open}
                    afterOpen={editing && index - 1 === currentIndex}
                    grow={mounted.current}
                    collapsible={editing}
                    // Taking more 口令, or with a switch that still turns,
                    // the step is not shut.
                    locked={
                      lockedStep(step.id) &&
                      !(step.id === "claim" && keptPasswords !== undefined) &&
                      !(step.id === "amount" && settingTurns)
                    }
                    problems={problems}
                    headingRef={open ? heading : undefined}
                    onToggle={() =>
                      afterPage(() => {
                        if (editing) setOpenStep(open ? null : step.id);
                        else linear.back(index + 1);
                      })
                    }
                  >
                    <fieldset disabled={locks} className="grid min-w-0 gap-5">
                      {body(step.id)}
                    </fieldset>
                    {/* Wide /new: the step's own way on, under it. */}
                    {!editing && roomy && (
                      <div className="flex flex-col gap-3 border-line border-t pt-4">
                        {last && status}
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          {last && !fixed && (
                            // A long note wraps; the buttons stay together.
                            <span className="mr-auto min-w-0 flex-1 basis-48 text-xs text-ink-3">
                              {openNote}
                            </span>
                          )}
                          <div className="flex shrink-0 gap-2">
                            {buttons(false)}
                          </div>
                        </div>
                      </div>
                    )}
                    {/* Narrow /new: the buttons are in the 吸底条; the note
                        stays in the card, growing with it. */}
                    {!editing && !roomy && last && !fixed && (
                      <p className="border-line border-t pt-4 text-xs text-ink-3">
                        {openNote}
                      </p>
                    )}
                  </StepCard>
                );
              })}
            </StepStack>
          </div>

          {/* 📝: the rarely changed settings, without opening a step. */}
          {editing && (
            <QuietLine
              id="hb-quiet-settings"
              text={
                <span className="grid">
                  <span className="text-ink">更多设置</span>
                  <span className="truncate text-xs text-ink-3">
                    {moreLine}
                  </span>
                </span>
              }
              error={groupError([
                "timing",
                "scope",
                "blocked",
                "notes",
                "public",
              ])}
              onOpen={() =>
                openSheet(groupsOf(form, fixed, over)[0] ?? "notes")
              }
            />
          )}

          {/* 📝 on a wide window: the actions under the steps. */}
          {editing && roomy && (
            <div className="flex flex-col gap-3">
              {status}
              {/* A draft not yet timed: what its primary press locks. */}
              {draft && !fixed && (
                <p className="text-xs text-ink-3">{openNote}</p>
              )}
              <div className="flex flex-wrap items-center justify-end gap-2">
                {draft && (
                  <Button
                    variant="danger"
                    size="sm"
                    className="mr-auto"
                    aria-disabled={submit.busy || undefined}
                    data-disabled={submit.busy || undefined}
                    onClick={() => {
                      if (submit.busy) return;
                      // Timed, it is taken back first (scheduled-opening §1).
                      if (scheduled) setCancelSchedule(true);
                      else setConfirmDelete(true);
                    }}
                  >
                    {scheduled ? <CalendarX2 /> : <Trash2 />}
                    {scheduled ? "取消定时" : "删除草稿"}
                  </Button>
                )}
                {buttons(false)}
              </div>
            </div>
          )}

          {!roomy && (
            <>
              {(editing || last) && status}
              {editing && draft && (
                <div>
                  <Button
                    variant="danger"
                    size="sm"
                    aria-disabled={submit.busy || undefined}
                    data-disabled={submit.busy || undefined}
                    onClick={() => {
                      if (submit.busy) return;
                      if (scheduled) setCancelSchedule(true);
                      else setConfirmDelete(true);
                    }}
                  >
                    {scheduled ? <CalendarX2 /> : <Trash2 />}
                    {scheduled ? "取消定时" : "删除草稿"}
                  </Button>
                </div>
              )}
              {editing && draft && !fixed && (
                <p className="text-xs text-ink-3">{openNote}</p>
              )}
              <ActionBar left={<Swap id={barKind}>{barLeft}</Swap>}>
                {buttons(true)}
              </ActionBar>
            </>
          )}
        </form>

        <SettingsSheet
          key={sheet.key}
          open={sheetOpen}
          target={sheet.group}
          field={sheet.field}
          onClose={() => closeOverlay(router)}
          form={form}
          update={update}
          errorOf={liveErrorOf}
          opened={fixed}
          scopeUsers={activity?.config.scope?.users}
          merchantId={activity?.config.merchantId}
          listedLocked={listedLocked}
          raiseOn={raiseOn}
          pageOffered={funding?.page === true}
          pageCarried={pageCarried}
          sealed={sealed}
          savedCheck={
            opened && activity
              ? activity.config.humanCheck
                ? formOf(activity).humanCheckMethod
                : null
              : undefined
          }
          pageStopped={activity?.pageStopped === true}
          pageOver={over}
          humanCheckSuggested={declarations?.hongbao?.humanCheck === true}
          pageAutoOpenSuggested={declarations?.hongbao?.pageAutoOpen === true}
          timingHint={
            shareQuota && !coded
              ? longDeadlineHint(
                  // Not typed yet: by the hundred.
                  asked ?? {
                    shares: 100,
                    unit: "份",
                    openMs: (at) => durationMs(form, at),
                  },
                  opensAt,
                )
              : undefined
          }
          covered={scheduleOpen}
          openAt={
            opened
              ? undefined
              : {
                  at: scheduledAt ?? scheduleAt,
                  onOpen: () => openSchedule(),
                }
          }
        />
        {activity && draft && (
          <DeleteDraftDialog
            activity={activity}
            user={user}
            csrfToken={csrfToken}
            open={confirmDelete}
            onClose={() => setConfirmDelete(false)}
            here={submit.here}
          />
        )}
        <ScheduleDialog
          open={scheduleOpen}
          nested={sheetOpen}
          at={scheduledAt ?? scheduleAt}
          suggest={suggestAt}
          fish={form.funding === "balance"}
          deadline={
            form.timing.kind === "at"
              ? new Date(form.timing.at).getTime()
              : undefined
          }
          onClose={() => setScheduleOpen(false)}
          onClosed={refocus}
          busy={scheduleWrites.schedule.isPending}
          onDone={(at) => {
            if (!scheduled || !activity) {
              setScheduleOpen(false);
              setScheduleAt(at);
              return;
            }
            // Timed already: 不定时了 asks first; another time is set at
            // once, the dialog open till it is (好 says 正在保存…).
            if (at === null) {
              setScheduleOpen(false);
              setCancelSchedule(true);
              return;
            }
            scheduleWrites.schedule.mutate(
              {
                activityId: activity.id,
                version: activity.version,
                at: new Date(at).toISOString(),
              },
              {
                onSettled: () => setScheduleOpen(false),
                onError: (failure) =>
                  submit.setNotice({
                    tone: "danger",
                    text: `定时没有完成：${failure.message}`,
                  }),
              },
            );
          }}
        />
        <ShortOfSharesDialog
          open={shortOpen}
          short={shortShares}
          onClose={() => setShortOpen(false)}
          onClosed={refocus}
          onLater={(at) => {
            setShortOpen(false);
            openSchedule(at);
          }}
        />
        {activity && scheduled && (
          <CancelScheduleDialog
            userId={user.id}
            csrfToken={csrfToken}
            activityId={activity.id}
            version={activity.version}
            fish={activity.funding === "balance"}
            open={cancelSchedule}
            onClose={() => setCancelSchedule(false)}
          />
        )}
      </div>
    </LockedBy.Provider>
  );
}
