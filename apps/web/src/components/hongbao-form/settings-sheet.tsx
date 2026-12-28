import {
  type ClaimScope,
  formatWholeAmount,
  normalizePageUrl,
} from "@hb/contracts";
import { BookOpen, ChevronRight, X } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { useAttachedPageCheck } from "../../lib/activities";
import { useSquareWatch, watchWords } from "../../lib/notices";
import { openingLabel } from "../../lib/roster-time";
import { WindowDialog } from "../shell/window-dialog";
import { Button } from "../ui/button";
import { ChoiceCards, Field, Switch, TextInput } from "../ui/field";
import { Reveal } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { BlockedFields } from "./blocked-fields";
import {
  AlgorithmCards,
  DrawLimitField,
  type ErrorOf,
  MerchantRow,
  PaidByRow,
  TimingFields,
  type Update,
} from "./fields";
import {
  type FormState,
  formShareCap,
  normalizeTopic,
  plan,
  randomRange,
} from "./form-state";
import { NoteEditor } from "./note-editor";
import { BatchButton } from "./people-field";
import { useFormUnit } from "./points-funding";
import { ScopeFields } from "./scope-fields";
import type { SettingsGroup } from "./steps";

type NoteKey = "afterClaimInfo" | "afterEndInfo";

const notes: {
  key: NoteKey;
  id: string;
  label: string;
  hint: string;
  placeholder: string;
}[] = [
  {
    key: "afterClaimInfo",
    id: "hb-after-claim-info",
    label: "领取后附言",
    hint: "只有领到的人能看到，限时开奖只给中奖的人看。支持 Markdown。",
    placeholder: "例如：谢谢捧场！",
  },
  {
    key: "afterEndInfo",
    id: "hb-after-end-info",
    label: "结束说明",
    hint: "红包结束后显示在页面最后。支持 Markdown。",
    placeholder: "例如：已全部领完，下次再见。",
  },
];

/** The groups that apply to this 红包, in order. `over`: ended or archived. */
export function groupsOf(
  form: FormState,
  opened: boolean,
  over = false,
): SettingsGroup[] {
  const groups: SettingsGroup[] = [];
  if (!opened) {
    // 代码判定 has no 分法 or 发放顺序, and no 首页领取 (07 §5).
    if (form.mode !== "fixed" && form.mode !== "code") groups.push("split");
    groups.push("timing", "scope", "blocked");
    if (form.mode !== "code" && form.participation === "password")
      groups.push("password");
  } else if (!over || form.blocked.length > 0) groups.push("blocked");
  groups.push("notes", "public", "quantity");
  // 🐟额红包 and 三方积分红包 have no merchant to show (balance-design §14).
  if (form.funding === "merchant") groups.push("payment");
  return groups;
}

/**
 * One setting: its name said once (a switch or a row names itself), then
 * its control. The first setting of a group carries the group's anchor,
 * which the lines on the steps open the panel at. A flex column, not a
 * grid: what opens and closes in it (Reveal) takes its gap with it, where
 * a grid kept the gap until the end and the settings below jumped by it
 * (sweep 2026-11-21).
 */
function Setting({
  group,
  title,
  badge,
  action,
  children,
}: {
  group?: SettingsGroup;
  title?: string;
  /** Beside the name: PLUS for 附带网页. */
  badge?: ReactNode;
  /** At the end of the name's line: 附带网页's 怎么做, 黑名单's 批量导入. */
  action?: ReactNode;
  children: ReactNode;
}) {
  const anchor = group ? `hb-group-${group}` : undefined;
  if (!title)
    return (
      <section
        id={anchor}
        tabIndex={anchor ? -1 : undefined}
        className="flex flex-col gap-3 py-4 outline-none first:pt-1"
      >
        {children}
      </section>
    );
  return (
    <section
      aria-labelledby={anchor}
      aria-label={anchor ? undefined : title}
      className="flex flex-col gap-3 py-4 first:pt-1"
    >
      <div className="flex items-center justify-between gap-2">
        <h3
          id={anchor}
          tabIndex={anchor ? -1 : undefined}
          className="flex items-center gap-1.5 text-sm font-medium text-ink outline-none"
        >
          {title}
          {badge}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * 更多设置: the second level of the 发红包 flow, for what is rarely
 * changed, each with its default. A history entry of its own (back, Esc or
 * the 压暗层 close it); opened from a line on a step, it shows that line's
 * setting. 领取后附言 and 结束说明 open a dialog of their own over it.
 */
export function SettingsSheet({
  open,
  target,
  field,
  onClose,
  form,
  update,
  errorOf,
  opened,
  scopeUsers,
  merchantId,
  listedLocked,
  raiseOn,
  pageOffered,
  pageCarried = null,
  sealed = false,
  savedCheck,
  pageStopped,
  pageOver = false,
  humanCheckSuggested = false,
  pageAutoOpenSuggested = false,
  openAt,
  timingHint,
  covered = false,
}: {
  open: boolean;
  /** The group to show first. */
  target: SettingsGroup;
  /** A field with a problem to put the focus on (from the list of problems). */
  field?: string;
  onClose: () => void;
  form: FormState;
  update: Update;
  /** Problems here are shown as soon as they are made. */
  errorOf: ErrorOf;
  opened: boolean;
  /** 指定的人 as saved, IDs and all, for 黑名单 to tell who is in both. */
  scopeUsers?: ClaimScope["users"];
  /** An opened 红包's merchant (it keeps paying it). */
  merchantId?: string;
  listedLocked: boolean;
  /** 允许加注 is on, and shown on 发多少: no 模糊 (raise-design §3.8). */
  raiseOn: boolean;
  /** 附带网页 may be set: anyone, while its switch is on. */
  pageOffered: boolean;
  /** The page its 判定器 carries (judge-page §11.9): said so under it. */
  pageCarried?: string | null;
  /**
   * Its 判定器 is 封票 and it is not over (docs/judge-wake-design.md §5):
   * its page is the 判定器's own.
   */
  sealed?: boolean;
  /**
   * 领取前人机验证 as an opened 红包 has it, null for off: a 封票 one may
   * only turn it off. Absent before it opens.
   */
  savedCheck?: FormState["humanCheckMethod"] | null;
  /** The 站长 stopped this 红包's 附带网页. */
  pageStopped: boolean;
  /**
   * It is over: its 附带网页 may change again (attached-page §1), its
   * 黑名单 no more (claim-blocklist §1).
   */
  pageOver?: boolean;
  /** Its 判定器 suggests 领取前人机验证 (judge-square §4). */
  humanCheckSuggested?: boolean;
  /** Its 判定器 suggests 打开红包页时自动打开 (attached-page §2.7). */
  pageAutoOpenSuggested?: boolean;
  /**
   * 开放时间 (scheduled-opening §1): the time chosen or set, and 定时开放's
   * dialog; none once it opened.
   */
  openAt?: { at: number | null; onOpen: () => void };
  /** Under the deadline (send-quota-design §7). */
  timingHint?: string;
  /** A dialog opened from here is over it (定时开放's): this one waits. */
  covered?: boolean;
}) {
  const titleId = useId();
  const noteTitleId = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<NoteKey | null>(null);
  const [blockedBatch, setBlockedBatch] = useState(false);
  const groups = groupsOf(form, opened, pageOver);
  // 附带网页: the address last left, and whether that page may be framed.
  const [checkedPage, setCheckedPage] = useState(() =>
    normalizePageUrl(form.page),
  );
  const pageCheck = useAttachedPageCheck(
    (pageOffered || opened) && !pageStopped ? checkedPage : null,
  );
  // Fixed from opening until it is over; for good once the 站长 stopped it.
  const pageFixed = opened && (!pageOver || pageStopped);
  // Its 判定器's own from the start while it is 封票; whether it opens by
  // itself is still the sender's until it opens.
  const pageLocked = sealed || pageFixed;
  const pageLockNote = pageFixed
    ? "结束后才能改。"
    : opened
      ? ""
      : "开放后到结束前不能改。";
  // 封票, opened: the check it opened with, or none.
  const checkFixed = sealed && savedCheck !== undefined;
  // 首页领取 off keeps 红包广场 on (07 §6); 代码判定 is only on its page.
  const coded = form.mode === "code";
  // 有新红包时通知我: how many will hear of it when this opens (its
  // sender's own 红包 never tells its sender).
  const square = useSquareWatch(!opened).data;
  const squareWaiting =
    (square?.waiting ?? 0) - (square?.squareWatch?.watching ? 1 : 0);
  const squareRequired =
    coded || (form.participation === "password" && form.pageOnly);
  const { total, shares } = plan(form);
  const money = useFormUnit(form);
  const range = (algorithm: FormState["random"]["algorithm"]) =>
    total !== null && shares !== null && total >= shares
      ? randomRange(total, shares, algorithm, money.step, formShareCap(form))
      : null;
  const note = notes.find((item) => item.key === editing) ?? null;
  // Closing, the text dialog keeps showing what it showed as it fades.
  const lastNote = useRef(note);
  if (note) lastNote.current = note;
  const shownNote = note ?? lastNote.current;

  /** On opening: the setting the line pointed at, with a short glow. */
  const showTarget = () => {
    const noteKey = notes.find((item) => item.id === field)?.key;
    const input = noteKey
      ? document.querySelector<HTMLElement>(`[data-note="${noteKey}"]`)
      : field
        ? document.getElementById(field)
        : null;
    if (input) {
      input.scrollIntoView({ block: "center" });
      return input;
    }
    const anchor = document.getElementById(`hb-group-${target}`);
    const body = scroller.current;
    if (!anchor || !body) return null;
    body.scrollTop = Math.max(0, anchor.offsetTop - body.offsetTop - 4);
    anchor.classList.remove("settings-flash");
    void anchor.offsetWidth;
    anchor.classList.add("settings-flash");
    return anchor;
  };

  return (
    <>
      <WindowDialog
        open={open}
        onClose={onClose}
        labelledBy={titleId}
        width="32rem"
        initialFocus={showTarget}
        inert={note !== null || covered}
        // A history entry of its own on every screen (lib/overlay.ts).
        back="none"
      >
        <div className="flex h-[min(40rem,80cqh)] min-h-0 flex-col">
          <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-2">
            <h2 id={titleId} className="text-lg font-semibold text-ink">
              更多设置
            </h2>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="关闭"
              onClick={onClose}
            >
              <X />
            </Button>
          </header>
          <div
            ref={scroller}
            className="view-scroll relative grid min-h-0 flex-1 content-start divide-y divide-line overflow-y-auto overscroll-contain px-5 pb-2"
          >
            {groups.includes("split") && form.mode === "random" && (
              <Setting group="split" title="分法">
                <AlgorithmCards
                  label="分法"
                  value={form.random.algorithm}
                  range={range(form.random.algorithm)}
                  shares={shares}
                  money={money}
                  onChange={(algorithm) =>
                    update((current) => ({
                      ...current,
                      random: { ...current.random, algorithm },
                    }))
                  }
                />
              </Setting>
            )}
            {groups.includes("split") && form.mode === "custom" && (
              <Setting group="split" title="发放顺序">
                <ChoiceCards
                  label="发放顺序"
                  value={form.custom.order}
                  onChange={(order) =>
                    update((current) => ({
                      ...current,
                      custom: { ...current.custom, order },
                    }))
                  }
                  options={[
                    {
                      value: "sequential",
                      title: "按顺序",
                      description: "第 1 个领的拿第 1 行，依次往下",
                    },
                    {
                      value: "random",
                      title: "随机",
                      description: "每次领取随机抽走一行",
                    },
                  ]}
                />
              </Setting>
            )}
            {groups.includes("split") && form.mode === "timed_draw" && (
              <>
                <Setting group="split" title="奖金怎么分">
                  <AlgorithmCards
                    label="奖金怎么分"
                    value={form.draw.algorithm}
                    range={range(form.draw.algorithm)}
                    shares={shares}
                    money={money}
                    pool
                    onChange={(algorithm) =>
                      update((current) => ({
                        ...current,
                        draw: { ...current.draw, algorithm },
                      }))
                    }
                  />
                </Setting>
                <Setting>
                  <Switch
                    label="人数不足时发完奖池"
                    description={
                      form.draw.fillPool
                        ? formShareCap(form) === null
                          ? "报名的人比名额少时，奖池照样全部分给报名的人。"
                          : `报名的人比名额少时，奖池照样全部分给报名的人，每人最多 ${formatWholeAmount(formShareCap(form) ?? 0)} LDC，超出的不发。`
                        : "报名的人比名额少时，按原名额分好金额，只发出中奖人数那几份，其余不发。"
                    }
                    checked={form.draw.fillPool}
                    onChange={(fillPool) =>
                      update((current) => ({
                        ...current,
                        draw: { ...current.draw, fillPool },
                      }))
                    }
                  />
                </Setting>
              </>
            )}
            {openAt && (
              <Setting group={groups.includes("timing") ? undefined : "timing"}>
                <Squircle radius={radius.row}>
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    onClick={openAt.onOpen}
                    className="-mx-3 flex min-h-12 items-center gap-3 px-3 text-left press hover:bg-fill-2"
                  >
                    <span className="grid min-w-0 flex-1">
                      <span className="text-sm font-medium text-ink">
                        开放时间
                      </span>
                      <span className="truncate text-xs text-ink-3">
                        {openAt.at === null
                          ? "保存后马上开放"
                          : openingLabel(openAt.at)}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center text-sm text-accent-ink">
                      改
                      <ChevronRight
                        className="lead-on size-4"
                        aria-hidden="true"
                      />
                    </span>
                  </button>
                </Squircle>
              </Setting>
            )}
            {groups.includes("timing") && (
              <>
                <Setting
                  group="timing"
                  title={
                    form.mode === "timed_draw" ? "最晚开奖时间" : "截止时间"
                  }
                >
                  <TimingFields
                    form={form}
                    update={update}
                    errorOf={errorOf}
                    hint={timingHint}
                  />
                </Setting>
                {form.mode === "timed_draw" && (
                  <Setting title="报名上限">
                    <DrawLimitField
                      form={form}
                      update={update}
                      errorOf={errorOf}
                    />
                  </Setting>
                )}
              </>
            )}
            {groups.includes("scope") && (
              <Setting
                group="scope"
                title={form.mode === "timed_draw" ? "报名范围" : "领取范围"}
              >
                <ScopeFields form={form} update={update} errorOf={errorOf} />
              </Setting>
            )}
            {groups.includes("blocked") && (
              <Setting
                group="blocked"
                title="黑名单"
                action={
                  pageOver ? undefined : (
                    <BatchButton onClick={() => setBlockedBatch(true)} />
                  )
                }
              >
                <BlockedFields
                  form={form}
                  update={update}
                  errorOf={errorOf}
                  opened={opened}
                  over={pageOver}
                  sealed={sealed}
                  scopeUsers={scopeUsers}
                  batch={{
                    open: blockedBatch,
                    onClose: () => setBlockedBatch(false),
                  }}
                />
              </Setting>
            )}
            {groups.includes("password") && (
              <Setting group="password">
                <Switch
                  label="首页领取"
                  description="关掉后，口令只能在红包页输入，红包会加入红包广场。"
                  checked={!form.pageOnly}
                  // Off, it is found in 红包广场 (07 §6): the switch below
                  // shows on and saving sends it, so `listed` stays the
                  // sender's own choice for when this is on again (sweep
                  // 2026-11-21).
                  onChange={(home) =>
                    update((current) => ({ ...current, pageOnly: !home }))
                  }
                />
                {/* Off: a 口令 sent alone matches nothing on the start page,
                    so it says how to share (07 §6). */}
                <Reveal show={squareRequired}>
                  <p className="text-sm text-warning">
                    领取者只能在红包页输入口令。开放后请通过“分享”复制文案，文案中带有红包入口。
                  </p>
                </Reveal>
              </Setting>
            )}
            <Setting>
              <Switch
                label="领取前人机验证"
                description={`领取前要先通过人机验证，挡住抢红包的脚本。${
                  sealed
                    ? "这个判定器封票，开放后只能关掉，不能再打开。"
                    : "开放后也能改。"
                }${humanCheckSuggested ? "这个判定器建议打开。" : ""}`}
                checked={form.humanCheck}
                disabled={sealed && savedCheck === null}
                onChange={(humanCheck) =>
                  update((current) => ({ ...current, humanCheck }))
                }
              />
              <Reveal show={form.humanCheck}>
                <div className="pt-3">
                  <ChoiceCards
                    label="人机验证方式"
                    value={form.humanCheckMethod}
                    onChange={(humanCheckMethod) =>
                      update((current) => ({ ...current, humanCheckMethod }))
                    }
                    options={[
                      {
                        value: "cap",
                        title: "Cap",
                        description:
                          "浏览器自己算一两秒，不用点选，中国大陆也能用。",
                        disabled: checkFixed && savedCheck !== "cap",
                      },
                      {
                        value: "turnstile",
                        title: "Cloudflare Turnstile",
                        description:
                          "挡脚本更强；中国大陆网络常加载不出，这些人领不了。",
                        disabled: checkFixed && savedCheck !== "turnstile",
                      },
                    ]}
                  />
                </div>
              </Reveal>
            </Setting>
            {/* 允许用令牌领 (docs/personal-token-design.md §8): its
                sender's at any time, opened or not. */}
            <Setting>
              <Switch
                label="允许用令牌领"
                description={
                  form.allowTokens
                    ? "用个人令牌的脚本和客户端也能领、能进附带网页，名单上会标出来。开放后也能改。"
                    : "只能在网页上领。用个人令牌的脚本和客户端领不了，也进不了附带网页。开放后也能改。"
                }
                checked={form.allowTokens}
                onChange={(allowTokens) =>
                  update((current) => ({ ...current, allowTokens }))
                }
              />
            </Setting>
            {notes.map((item, index) => {
              const text = form[item.key].trim();
              const error = errorOf(item.id);
              return (
                <Setting
                  key={item.key}
                  group={index === 0 ? "notes" : undefined}
                >
                  <Squircle radius={radius.row}>
                    <button
                      type="button"
                      data-note={item.key}
                      aria-haspopup="dialog"
                      onClick={() => setEditing(item.key)}
                      className="-mx-3 flex min-h-12 items-center gap-3 px-3 text-left press hover:bg-fill-2"
                    >
                      <span className="grid min-w-0 flex-1">
                        <span className="text-sm font-medium text-ink">
                          {item.label}
                        </span>
                        <span
                          className={`truncate text-xs ${
                            error ? "text-danger" : "text-ink-3"
                          }`}
                        >
                          {error ?? (text || "未填写")}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center text-sm text-accent-ink">
                        编辑
                        <ChevronRight
                          className="lead-on size-4"
                          aria-hidden="true"
                        />
                      </span>
                    </button>
                  </Squircle>
                </Setting>
              );
            })}
            <Setting group="public" title="关联帖子">
              <Field
                label="关联帖子"
                labelHidden
                htmlFor="hb-topic"
                hint="选填。填了以后，在输入框粘贴这个帖子的链接就能找到这个红包。开放后也能改。"
                error={errorOf("hb-topic")}
                live
              >
                <TextInput
                  id="hb-topic"
                  inputMode="url"
                  placeholder="https://linux.do/t/topic/…"
                  value={form.topic}
                  invalid={Boolean(errorOf("hb-topic"))}
                  onChange={(event) => {
                    const topic = event.target.value;
                    update((current) => ({ ...current, topic }));
                  }}
                  onBlur={() => {
                    const topic = normalizeTopic(form.topic);
                    if (topic.ok && topic.value !== form.topic)
                      update((current) => ({ ...current, topic: topic.value }));
                  }}
                />
              </Field>
            </Setting>
            {/* 附带网页 (docs/attached-page-design.md §2.1): anyone's while
                its switch is on; with it off, a draft that has one may only
                take it off. */}
            {(pageOffered || form.page !== "") && (
              <Setting
                title="附带网页"
                action={
                  // In a new tab: the form stays as it is.
                  <a
                    href="/help/start"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-sm text-accent-ink hover:underline"
                  >
                    <BookOpen className="size-4" aria-hidden="true" />
                    怎么做 ↗
                  </a>
                }
              >
                <Field
                  label="附带网页"
                  labelHidden
                  htmlFor="hb-page"
                  hint={
                    pageStopped ? (
                      "站长停用了这个网页，红包页上不再显示。"
                    ) : sealed && form.page === "" ? (
                      "这个判定器封票：结束前，红包站不给你看大家提交了什么。它没有自带网页，所以也不能附带别的网页。"
                    ) : (
                      <>
                        {sealed
                          ? "这个判定器封票：结束前，红包站不给你看大家提交了什么。所以附带网页固定用判定器自带的，不能改。"
                          : pageLocked
                            ? pageLockNote
                            : `${
                                pageCarried !== null &&
                                form.page === pageCarried
                                  ? "判定器带的网页，可以改成别的，也可以删掉。"
                                  : "选填。红包页旁边会显示这个网页（手机上在底部），比如题目、规则或排行榜。"
                              }${pageLockNote}`}
                        说明里写{" "}
                        <code className="font-mono text-ink-2">
                          [文字](#附带网页)
                        </code>{" "}
                        会显示成打开它的按钮。
                      </>
                    )
                  }
                  error={errorOf("hb-page")}
                  live
                >
                  {pageOffered || pageLocked ? (
                    <TextInput
                      id="hb-page"
                      inputMode="url"
                      placeholder={sealed ? "没有" : "https://example.com/…"}
                      value={form.page}
                      readOnly={pageLocked}
                      invalid={Boolean(errorOf("hb-page"))}
                      onChange={(event) => {
                        const page = event.target.value;
                        update((current) => ({ ...current, page }));
                      }}
                      onBlur={() => {
                        const page = normalizePageUrl(form.page);
                        if (page && page !== form.page)
                          update((current) => ({ ...current, page }));
                        setCheckedPage(page);
                      }}
                    />
                  ) : (
                    // The switch off: kept or taken off, not changed.
                    <div className="flex items-center gap-2">
                      <TextInput
                        id="hb-page"
                        className="min-w-0 flex-1"
                        value={form.page}
                        readOnly
                      />
                      <Button
                        onClick={() =>
                          update((current) => ({ ...current, page: "" }))
                        }
                      >
                        删掉
                      </Button>
                    </div>
                  )}
                </Field>
                {/* 打开红包页时自动打开 (§2.7): only with a page; fixed when
                    the page is. */}
                <Reveal
                  show={normalizePageUrl(form.page) !== null && !pageStopped}
                >
                  <div className="pt-2">
                    <Switch
                      label="打开红包页时自动打开"
                      description={`第一次打开某个网站前，仍会先问看的人。看的人自己关掉过，下次就不再自动打开。${pageLockNote}${pageAutoOpenSuggested ? "这个判定器建议打开。" : ""}`}
                      checked={form.pageAutoOpen}
                      disabled={pageFixed}
                      onChange={(pageAutoOpen) =>
                        update((current) => ({ ...current, pageAutoOpen }))
                      }
                    />
                  </div>
                </Reveal>
                {/* Read from the page's own headers when the field is left:
                    a page that refuses frames shows nothing here. The
                    answer comes a moment after leaving the field, so it
                    opens in place, the settings below sliding down (sweep
                    2026-11-21). */}
                <Reveal
                  show={
                    pageCheck.data?.embeddable === "no" &&
                    normalizePageUrl(form.page) === checkedPage
                  }
                >
                  <p className="text-sm text-warning">
                    这个网站不允许被嵌入，红包页上会显示不出来，只能在新标签页打开。
                    <a
                      href="/help/page#embed"
                      target="_blank"
                      rel="noreferrer"
                      className="ml-1 text-accent-ink underline underline-offset-2"
                    >
                      怎么让它能嵌入 ↗
                    </a>
                  </p>
                </Reveal>
              </Setting>
            )}
            <Setting>
              <Switch
                label="加入红包广场"
                description={
                  <>
                    {listedLocked
                      ? "已加入红包广场，不能撤回。"
                      : coded
                        ? "代码判定红包只能在红包页领，自动加入红包广场。"
                        : squareRequired
                          ? "关闭首页领取的红包要加入红包广场，方便大家找到。"
                          : opened
                            ? "在红包广场公开展示，谁都能看到。开启后不能撤回。"
                            : "开放后在红包广场公开展示，谁都能看到。开放之后不能撤回。"}
                    {/* Those who asked to hear of the next 红包 here
                        (docs/notification-design.md §3.1). */}
                    {!opened && squareWaiting > 0 && (
                      <span className="mt-0.5 block">
                        {watchWords.squareJoin(squareWaiting)}
                      </span>
                    )}
                  </>
                }
                checked={form.listed || squareRequired}
                disabled={listedLocked || squareRequired}
                onChange={(listed) =>
                  update((current) => ({ ...current, listed }))
                }
              />
            </Setting>
            <Setting group="quantity" title="数量展示">
              <ChoiceCards
                label="数量展示"
                value={form.quantity}
                onChange={(quantity) =>
                  update((current) => ({ ...current, quantity }))
                }
                options={[
                  {
                    value: "exact",
                    title: "精确",
                    description: "显示总数、已领和剩余",
                  },
                  {
                    value: "fuzzy",
                    title: "模糊",
                    description: "只显示“充足 / 有限 / 少量”",
                    disabled: raiseOn,
                  },
                ]}
              />
              <Reveal show={raiseOn}>
                <p className="text-xs text-ink-3">
                  “发多少”里的允许加注开着，不能选模糊。
                </p>
              </Reveal>
              <p className="text-xs text-ink-3">
                领取名单一律公开：昵称、领取时间和金额。
              </p>
            </Setting>
            {/* From 🐟额 and 三方积分 no merchant pays. */}
            {groups.includes("payment") && (
              <Setting group="payment" title="付款商户">
                {opened && merchantId ? (
                  <PaidByRow merchantId={merchantId} />
                ) : (
                  <MerchantRow />
                )}
              </Setting>
            )}
          </div>
          <footer className="flex justify-end px-5 pt-2 pb-4">
            <Button variant="primary" onClick={onClose}>
              完成
            </Button>
          </footer>
        </div>
      </WindowDialog>

      {/* The texts: a dialog of their own over the panel, which keeps its
          place underneath (Esc, the 压暗层 and 完成 come back to it). */}
      <WindowDialog
        open={open && note !== null}
        onClose={() => setEditing(null)}
        // Back to the row it was opened from (Safari never focused it).
        onClosed={() =>
          document
            .querySelector<HTMLElement>(
              `[data-note="${lastNote.current?.key ?? ""}"]`,
            )
            ?.focus({ preventScroll: true })
        }
        labelledBy={noteTitleId}
        width="36rem"
        nested
        initialFocus={() => (note ? document.getElementById(note.id) : null)}
      >
        {shownNote && (
          <div className="grid gap-4 p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 id={noteTitleId} className="text-lg font-semibold text-ink">
                {shownNote.label}
              </h2>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="关闭"
                onClick={() => setEditing(null)}
              >
                <X />
              </Button>
            </div>
            <NoteEditor
              id={shownNote.id}
              label={shownNote.label}
              labelHidden
              hint={shownNote.hint}
              placeholder={shownNote.placeholder}
              rows={10}
              pageLink={normalizePageUrl(form.page) !== null && !pageStopped}
              value={form[shownNote.key]}
              error={errorOf(shownNote.id)}
              onChange={(value) =>
                update((current) => ({ ...current, [shownNote.key]: value }))
              }
            />
            <div className="flex justify-end">
              <Button variant="primary" onClick={() => setEditing(null)}>
                完成
              </Button>
            </div>
          </div>
        )}
      </WindowDialog>
    </>
  );
}
