import {
  formatCount,
  formatFullAmount,
  forumMiniAppEmbed,
  type MiniSendOptions,
  type MiniSendResult,
  type MiniSendSource,
  miniAppEmbedHeight,
  miniSendTitle,
} from "@hb/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAtom, useAtomValue, useStore } from "jotai";
import { ChevronDown, CircleAlert, CircleCheck, Plus, X } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "../../web/src/components/ui/button";
import {
  ChoiceCards,
  Field,
  Segmented,
  TextArea,
  TextInput,
  WrapInput,
} from "../../web/src/components/ui/field";
import { MorphLabel } from "../../web/src/components/ui/morph-label";
import { Reveal } from "../../web/src/components/ui/reveal";
import { cn } from "../../web/src/lib/cn";
import { embedShape } from "../../web/src/lib/cover-tags";
import { hongbaoOf } from "../../web/src/lib/hongbao";
import {
  inspectPassword,
  optimizePassword,
} from "../../web/src/lib/password-rules";
import { fullAmount } from "../../web/src/lib/units";
import { readSendOptions } from "./api";
import { MoreWays } from "./more-ways";
import { OpenLink, siteLink, sitePath } from "./open-link";
import type { MiniSdk } from "./sdk";
import { MoreFields } from "./send-fields";
import {
  arrive,
  askAgain,
  clearForm,
  figuresOf,
  formValues,
  heldAtom,
  inputOf,
  leave,
  openAgain,
  passwordRow,
  problemsOf,
  refusedAtom,
  type SendForm,
  type Sending,
  SOURCE_GONE,
  send,
  senderAtom,
  sendFormAtom,
  sendingAtom,
  sourceOf,
  type Unsure,
  withFilled,
} from "./send-state";
import { toTopOf } from "./stage";
import { CopyButton } from "./tips";

// 发红包 (docs/mini-app-design.md §13): 固定均分 or 拼手气 with what is set
// most, sent in one press; then its embed and link to copy. What is not
// here, and everything after it is out, is on 红包站.

const units = { minutes: "分钟", hours: "小时", days: "天" } as const;

export function SendPage({
  sdk,
  guest,
  onBack,
  onOpen,
}: {
  sdk: MiniSdk;
  /** In place of it all for someone not signed in to the 社区. */
  guest: ReactNode;
  onBack: () => void;
  onOpen: (id: string) => void;
}) {
  const [sending, setSending] = useAtom(sendingAtom);
  const sender = useAtomValue(senderAtom);
  const store = useStore();
  useEffect(() => void arrive(sdk, store), [sdk, store]);
  // Another view starts at its top, and its heading takes the focus: what
  // was pressed went with the view before.
  const view = !sending || sending.phase === "sending" ? "form" : sending.phase;
  /** `after` another, it comes up by itself; the first comes with the page. */
  const [shown, setShown] = useState({ view, after: false });
  if (shown.view !== view) setShown({ view, after: true });
  const page = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as it changes.
  useLayoutEffect(() => {
    document.getElementById("send-title")?.focus({ preventScroll: true });
    if (page.current && shown.after) toTopOf(page.current);
  }, [view]);
  return (
    <div
      ref={page}
      className="hb-mini-page relative mx-auto grid max-w-[36rem] content-start gap-5 px-4 pt-3 pb-8"
    >
      <button
        type="button"
        onClick={onBack}
        className="justify-self-start py-1 text-sm text-ink-2"
      >
        ‹ 首页
      </button>
      <div
        key={view}
        className={cn("grid min-w-0 gap-5", shown.after && "arrive")}
      >
        {sender === "guest" ? (
          guest
        ) : !sending || sending.phase === "sending" ? (
          <Form sdk={sdk} busy={Boolean(sending)} />
        ) : sending.phase === "unsure" ? (
          <NotSure sdk={sdk} unsure={sending} />
        ) : sending.phase === "opened" ? (
          <Opened
            sdk={sdk}
            result={sending.result}
            onOpen={onOpen}
            onNext={() => setSending(null)}
          />
        ) : (
          <Unfinished sdk={sdk} sending={sending} />
        )}
      </div>
    </div>
  );
}

// ── The form ─────────────────────────────────────────────────────────

const Line = ({ children }: { children: ReactNode }) => (
  <p className="rounded-[16px] bg-fill px-3.5 py-3 text-sm text-ink-2">
    {children}
  </p>
);

function Form({ sdk, busy }: { sdk: MiniSdk; busy: boolean }) {
  const store = useStore();
  const sender = useAtomValue(senderAtom);
  // Then it is known too that none of theirs is still unconfirmed.
  const known = typeof sender === "number";
  // Read again on coming back from 红包站, where a 商户 was set up perhaps.
  const options = useQuery({
    queryKey: ["mini-send-options"],
    queryFn: () => readSendOptions(sdk),
    enabled: known,
    refetchOnWindowFocus: "always",
    refetchOnMount: "always",
  });
  const data = known ? options.data : undefined;
  const failed =
    sender === "unknown"
      ? {
          text: "没有读到你的社区账号，现在还不能发红包。请再试一次。",
          again: () => {
            void arrive(sdk, store);
            // The button goes while it is asked.
            document
              .getElementById("send-title")
              ?.focus({ preventScroll: true });
          },
        }
      : options.isError
        ? { text: options.error.message, again: () => void options.refetch() }
        : null;
  return (
    <>
      <h1
        id="send-title"
        tabIndex={-1}
        className="text-lg font-bold text-ink outline-none"
      >
        发红包
      </h1>
      {!data ? (
        failed ? (
          <div className="grid justify-items-start gap-2">
            <p role="alert" className="text-sm text-danger">
              {failed.text}
            </p>
            <Button variant="secondary" size="sm" onClick={failed.again}>
              再试一次
            </Button>
          </div>
        ) : (
          <div className="loading-sheen h-96 rounded-[22px] bg-fill" />
        )
      ) : data.instead ? (
        <div className="grid justify-items-start gap-3">
          <Line>{data.instead.text}</Line>
          <OpenLink
            sdk={sdk}
            to={data.instead.link.to}
            label={data.instead.link.label}
          />
        </div>
      ) : (
        <Fields sdk={sdk} options={data} busy={busy} />
      )}
    </>
  );
}

function Fields({
  sdk,
  options,
  busy,
}: {
  sdk: MiniSdk;
  options: MiniSendOptions;
  busy: boolean;
}) {
  const store = useStore();
  const client = useQueryClient();
  const [form, setForm] = useAtom(sendFormAtom);
  const refused = useAtomValue(refusedAtom);
  // Errors show once it was pressed with one, then follow the typing.
  const [tried, setTried] = useState(false);
  const [moreOpen, setMoreOpen] = useState(
    () => Object.keys(form.more).length > 0,
  );
  const update = (change: Partial<SendForm>) => {
    store.set(refusedAtom, null);
    setForm((current) => ({ ...current, ...change }));
  };
  const source = sourceOf(form, options);
  // Theirs from now on: the options are read again, and must not move the
  // 红包 from one purse to the other when the first can pay again, or not.
  useEffect(() => {
    if (form.funding === null && source?.ok)
      setForm((current) => ({ ...current, funding: source.key }));
  }, [form.funding, source, setForm]);
  const problems = problemsOf(form, options, source);
  const errors = tried ? problems : {};
  const { count, total } = figuresOf(form);
  const unit = source?.unit ?? "LDC";
  const values = formValues(form, options, source);
  const filled = (to: string) => withFilled(to, form);

  const press = () => {
    if (busy || options.lookOnly) return;
    setTried(true);
    const first = Object.keys(problems)[0];
    if (first || !source) {
      if (first?.startsWith("more-")) setMoreOpen(true);
      // Once its error (and 更多设置) has its room.
      requestAnimationFrame(() => {
        const field = document.getElementById(first ?? "funding");
        field?.scrollIntoView({ block: "center" });
        field?.focus({ preventScroll: true });
      });
      return;
    }
    void send(sdk, store, inputOf(form, options, source), () => {
      // What changed on 红包站 since (a balance, a setting) shows at once.
      void client.invalidateQueries({ queryKey: ["mini-send-options"] });
    });
  };

  return (
    <>
      <fieldset disabled={busy} className="grid min-w-0 gap-5">
        <Source
          sdk={sdk}
          options={options}
          source={source}
          onChange={(funding) => update({ funding })}
        />

        <div className="grid gap-3">
          <Field label="玩法">
            <Segmented
              label="玩法"
              stretch
              value={form.mode}
              onChange={(mode) => update({ mode })}
              options={[
                { value: "fixed", label: "固定均分" },
                { value: "random", label: "拼手气" },
              ]}
            />
          </Field>
          <MoreWays sdk={sdk} more={options.more} filled={filled} />
        </div>

        {/* Side by side, each keeping its control under its label. */}
        <div className="grid grid-cols-2 items-start gap-3">
          {form.mode === "fixed" ? (
            <Field label="每份金额" htmlFor="each" error={errors.each}>
              <TextInput
                id="each"
                inputMode="decimal"
                autoComplete="off"
                placeholder="1.00"
                suffix={unit}
                value={form.each}
                invalid={Boolean(errors.each)}
                onChange={(event) => update({ each: event.target.value })}
              />
            </Field>
          ) : (
            <Field label="总额" htmlFor="total" error={errors.total}>
              <TextInput
                id="total"
                inputMode="decimal"
                autoComplete="off"
                placeholder="10.00"
                suffix={unit}
                value={form.total}
                invalid={Boolean(errors.total)}
                onChange={(event) => update({ total: event.target.value })}
              />
            </Field>
          )}
          <Field label="份数" htmlFor="count" error={errors.count}>
            <TextInput
              id="count"
              inputMode="numeric"
              autoComplete="off"
              placeholder="10"
              suffix="份"
              value={form.count}
              invalid={Boolean(errors.count)}
              onChange={(event) => update({ count: event.target.value })}
            />
          </Field>
        </div>

        <div className="flex flex-col gap-3">
          <Field label="怎么领">
            <Segmented
              label="怎么领"
              stretch
              value={form.participation}
              onChange={(participation) => update({ participation })}
              options={[
                { value: "password", label: "口令红包" },
                { value: "direct", label: "无需口令" },
              ]}
            />
          </Field>
          <Reveal show={form.participation === "password"}>
            <Passwords
              rows={form.passwords}
              most={options.limits.passwords}
              errors={errors}
              onChange={(passwords) => update({ passwords })}
            />
          </Reveal>
        </div>

        <Field label="多久后截止" htmlFor="deadline" error={errors.deadline}>
          <div className="flex items-center gap-2">
            <div className="w-24 shrink-0">
              <TextInput
                id="deadline"
                inputMode="numeric"
                autoComplete="off"
                value={form.deadline}
                invalid={Boolean(errors.deadline)}
                onChange={(event) => update({ deadline: event.target.value })}
              />
            </div>
            <div className="min-w-0 flex-1">
              <Segmented
                label="时长单位"
                stretch
                value={form.unit}
                onChange={(unit) => update({ unit })}
                options={(["minutes", "hours", "days"] as const).map(
                  (value) => ({
                    value,
                    label: units[value],
                  }),
                )}
              />
            </div>
          </div>
        </Field>

        <Field label="标题" optional htmlFor="title" error={errors.title}>
          <TextInput
            id="title"
            autoComplete="off"
            placeholder={miniSendTitle(form.mode, count)}
            value={form.title}
            invalid={Boolean(errors.title)}
            onChange={(event) => update({ title: event.target.value })}
          />
        </Field>
        <Field
          label="说明"
          optional
          htmlFor="beforeInfo"
          hint="打开红包就能看到。支持 Markdown。"
          error={errors.beforeInfo}
        >
          <TextArea
            id="beforeInfo"
            rows={3}
            value={form.beforeInfo}
            invalid={Boolean(errors.beforeInfo)}
            onChange={(event) => update({ beforeInfo: event.target.value })}
          />
        </Field>

        <div className="flex flex-col gap-3 border-t border-line pt-3">
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
            className="flex min-h-9 items-center justify-between text-sm font-medium text-ink"
          >
            更多设置
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "size-4 text-ink-3 transition-transform duration-200",
                moreOpen && "rotate-180",
              )}
            />
          </button>
          <Reveal show={moreOpen}>
            <MoreFields
              sdk={sdk}
              options={options}
              filled={filled}
              typed={form.more}
              values={values}
              errors={errors}
              onChange={(key, value) =>
                update({ more: { ...form.more, [key]: value } })
              }
            />
          </Reveal>
        </div>
      </fieldset>

      {/* Not in it: a disabled button would drop the focus it was pressed
          with. */}
      <div className="grid gap-2 border-t border-line pt-4">
        {source?.ok && total !== null && !problems.count ? (
          <p className="text-sm text-ink-2">
            一共 {formatFullAmount(total)} {unit}，{formatCount(count ?? 0)} 份
            {form.mode === "fixed" ? "，每份一样多" : "，每份随机"}。
            {source.key === "merchant"
              ? "有人领取时才从你的商户付。"
              : "发出后先从你的🐟额里留出来，没领完的会退回。"}
          </p>
        ) : null}
        {refused && (
          <p role="alert" className="text-sm text-danger">
            没有发出：{refused}
          </p>
        )}
        {options.lookOnly && <Line>沙箱里只能看，正式版上线后才能发。</Line>}
        <Button
          variant="primary"
          size="lg"
          className="w-full"
          disabled={options.lookOnly}
          aria-disabled={busy || undefined}
          onClick={press}
        >
          <MorphLabel>
            {busy
              ? "正在发出…"
              : source?.ok && total !== null && !problems.count
                ? `发出 ${formatFullAmount(total)} ${unit}`
                : "发红包"}
          </MorphLabel>
        </Button>
      </div>
    </>
  );
}

/** 从哪发: a choice when there is one, and what stands in its way. */
function Source({
  sdk,
  options: { sources },
  source,
  onChange,
}: {
  sdk: MiniSdk;
  options: MiniSendOptions;
  source: MiniSendSource | undefined;
  onChange: (key: MiniSendSource["key"]) => void;
}) {
  return (
    <div id="funding" tabIndex={-1} className="grid gap-2 outline-none">
      <Field label="从哪发">
        {sources.length > 1 || !source ? (
          <ChoiceCards
            label="从哪发"
            value={source?.key ?? ""}
            onChange={(key) => key && onChange(key)}
            options={sources.map(({ key, title, description }) => ({
              value: key,
              title,
              description,
            }))}
          />
        ) : null}
      </Field>
      {!source ? (
        <Line>{SOURCE_GONE}</Line>
      ) : (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-[16px] px-3.5 py-3",
            source.ok ? "bg-fill" : "bg-accent/8",
          )}
        >
          <p className="min-w-0 flex-1 basis-48 text-sm text-ink-2">
            {source.text}
          </p>
          {source.link && (
            <OpenLink
              key={source.key}
              sdk={sdk}
              to={source.link.to}
              label={source.link.label}
            />
          )}
        </div>
      )}
    </div>
  );
}

function Passwords({
  rows,
  most,
  errors,
  onChange,
}: {
  rows: SendForm["passwords"];
  most: number;
  errors: Record<string, string>;
  onChange: (rows: SendForm["passwords"]) => void;
}) {
  // While an input method composes, its letters are not yet the text.
  const [composing, setComposing] = useState<number | null>(null);
  /** Pasted lines past the most there can be, said until the next change. */
  const [leftOut, setLeftOut] = useState(0);
  const change = (next: SendForm["passwords"], left = 0) => {
    setLeftOut(left);
    onChange(next);
  };
  const write = (id: number, text: string) =>
    change(rows.map((row) => (row.id === id ? { id, text } : row)));
  const focusRow = (id: number | undefined) =>
    document.getElementById(`password-${id}`)?.focus();
  /**
   * Several lines pasted, as on 红包站: a 口令 each, from this row down —
   * into it if it is empty — as many as there can be.
   */
  const pasteLines = (index: number, lines: string[]) => {
    const own = rows[index]?.text.trim() === "" ? 1 : 0;
    const taken = lines
      .slice(0, Math.max(0, most - rows.length + own))
      .map((line) => passwordRow(line));
    const next = [...rows];
    next.splice(index + 1 - own, own, ...taken);
    change(next, lines.length - taken.length);
    // Once it has its row.
    requestAnimationFrame(() => focusRow((taken.at(-1) ?? rows[index])?.id));
  };
  return (
    <div className="grid gap-2">
      {rows.map(({ id, text }, index) => {
        const error = errors[`password-${id}`];
        const fixed = optimizePassword(text);
        return (
          <div key={id} className="grid gap-1">
            <div className="flex items-start gap-1.5">
              <div className="min-w-0 flex-1">
                <WrapInput
                  id={`password-${id}`}
                  aria-label={`口令 ${index + 1}`}
                  aria-describedby={error ? `password-${id}-error` : undefined}
                  placeholder={
                    index === 0 ? "例如 周末口令2026" : "再加一个口令"
                  }
                  autoComplete="off"
                  maxLength={64}
                  suffix={`${inspectPassword(text).length} / 32`}
                  invalid={Boolean(error)}
                  value={text}
                  onCompositionStart={() => setComposing(id)}
                  onCompositionEnd={() => setComposing(null)}
                  onChange={(event) => write(id, event.target.value)}
                  onPaste={(event) => {
                    const lines = event.clipboardData
                      .getData("text")
                      .split(/\r\n|\r|\n/)
                      .map((line) => line.trim().slice(0, 64))
                      .filter(Boolean);
                    if (lines.length < 2) return;
                    event.preventDefault();
                    pasteLines(index, lines);
                  }}
                />
              </div>
              {fixed !== text && composing !== id && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    write(id, fixed);
                    // The button goes once the 口令 is clean: stay in it.
                    focusRow(id);
                  }}
                >
                  优化
                </Button>
              )}
              {rows.length > 1 && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`删除口令 ${index + 1}`}
                  onClick={() => {
                    change(rows.filter((row) => row.id !== id));
                    focusRow((rows[index - 1] ?? rows[index + 1])?.id);
                  }}
                >
                  <X aria-hidden="true" />
                </Button>
              )}
            </div>
            {error && (
              <p id={`password-${id}-error`} className="text-xs text-danger">
                {error}
              </p>
            )}
          </div>
        );
      })}
      <div className="text-xs text-ink-3">
        <p>
          6–32
          个字：汉字、英文字母或数字，区分大小写。几个口令共用同一个红包，每人只能领一次。粘贴多行会拆成多个口令。
        </p>
        {/* There before its words are, so they are read out. */}
        <p role="status" className="text-warning">
          {leftOut > 0 && `最多 ${most} 个口令，后面 ${leftOut} 行没有加进来。`}
        </p>
      </div>
      {rows.length < most && (
        <Button
          variant="quiet"
          size="sm"
          className="justify-self-start"
          onClick={() => change([...rows, passwordRow()])}
        >
          <Plus aria-hidden="true" />
          再加一个
        </Button>
      )}
    </div>
  );
}

// ── Once sent ────────────────────────────────────────────────────────

/** What is so now: read out with its words as it takes the focus. */
function Head({
  good,
  title,
  children,
}: {
  good: boolean;
  title: string;
  children?: ReactNode;
}) {
  const Icon = good ? CircleCheck : CircleAlert;
  return (
    <div className="grid justify-items-center gap-2 pt-4 text-center">
      <Icon
        aria-hidden="true"
        className={cn("size-10", good ? "text-success" : "text-gold-ink")}
      />
      <h1
        id="send-title"
        tabIndex={-1}
        aria-describedby="send-note"
        className="text-lg font-bold text-ink outline-none"
      >
        {title}
      </h1>
      <div id="send-note" className="grid gap-2">
        {children}
      </div>
    </div>
  );
}

function Opened({
  sdk,
  result: { id, activity },
  onOpen,
  onNext,
}: {
  sdk: MiniSdk;
  result: MiniSendResult;
  onOpen: (id: string) => void;
  onNext: () => void;
}) {
  const embed = forumMiniAppEmbed(
    id,
    activity.title,
    miniAppEmbedHeight(embedShape(hongbaoOf(activity))),
  );
  return (
    <>
      <Head good title="红包发出去了">
        <p className="text-sm text-ink-2 [overflow-wrap:anywhere]">
          {activity.title}
        </p>
      </Head>
      <Take
        title="放进帖子里"
        text="把这段代码粘贴到帖子或回复里，大家在社区里就能直接领。"
        code={embed}
      >
        <CopyButton sdk={sdk} text={embed} label="复制小程序代码" main />
      </Take>
      <Take
        title="发链接"
        text="打开是红包站上的这个红包。"
        code={siteLink(id)}
      >
        <CopyButton sdk={sdk} text={siteLink(id)} label="复制链接" />
      </Take>
      <div className="grid gap-2 border-t border-line pt-4">
        <p className="text-sm text-ink-2">
          改内容、看领取记录、提前结束，都在红包站。
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <OpenLink sdk={sdk} to={sitePath(id)} label="去红包站管理" />
          <Button variant="secondary" size="sm" onClick={() => onOpen(id)}>
            在这里打开
          </Button>
          <Button variant="secondary" size="sm" onClick={onNext}>
            再发一个
          </Button>
        </div>
      </div>
    </>
  );
}

function Take({
  title,
  text,
  code,
  children,
}: {
  title: string;
  text: string;
  code: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-2">
      <h2 className="text-base font-bold text-ink">{title}</h2>
      <p className="text-sm text-ink-2">{text}</p>
      <p className="line-clamp-3 rounded-[12px] border-y-8 border-transparent bg-fill px-3 font-mono text-xs break-all text-ink-2 select-all">
        {code}
      </p>
      {children}
    </section>
  );
}

/** Saved, not out yet: what is so, and what can be done. */
function Unfinished({
  sdk,
  sending,
}: {
  sdk: MiniSdk;
  sending: Extract<Sending, { result: MiniSendResult }>;
}) {
  const store = useStore();
  const { phase, result } = sending;
  const waiting = phase !== "draft";
  return (
    <>
      <Head
        good={false}
        title={
          phase === "checking"
            ? "正在检查商户密钥"
            : phase === "opening"
              ? "正在开放"
              : "红包存成了草稿，还没有开放"
        }
      >
        <p className="text-sm text-ink-2">
          {phase === "checking"
            ? "草稿已经存好。请先不要关掉小程序，检查通过后就会开放，最多等一分钟。"
            : phase === "opening"
              ? "请稍等。"
              : result.reason}
        </p>
      </Head>
      {waiting ? (
        <div className="loading-sheen h-1.5 rounded-full bg-fill" />
      ) : (
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            variant="primary"
            size="sm"
            onClick={() => void openAgain(sdk, store, sending)}
          >
            再试一次
          </Button>
          <OpenLink
            sdk={sdk}
            to={`${sitePath(result.id)}/${encodeURIComponent("📝")}`}
            label="去红包站继续"
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              // The draft has what was filled in.
              clearForm(store);
              store.set(sendingAtom, null);
            }}
          >
            另发一个
          </Button>
        </div>
      )}
    </>
  );
}

/**
 * Not known to be out, or not: only the very same one goes again. A way
 * back to the form once something was answered, or the app opened anew:
 * their records tell by then, and they may not want it any more.
 */
function NotSure({ sdk, unsure }: { sdk: MiniSdk; unsure: Unsure }) {
  const store = useStore();
  const held = useAtomValue(heldAtom);
  const { input, asking, earlier, reason } = unsure;
  const back = !asking && (earlier || reason !== null);
  return (
    <>
      <Head good={false} title="还没确认有没有发出去">
        <p className="text-sm text-ink [overflow-wrap:anywhere]">
          {input.title || miniSendTitle(input.mode, input.count)}，一共{" "}
          {fullAmount(input.totalAmount)}{" "}
          {input.funding === "balance" ? "🐟" : "LDC"}
        </p>
        {held && (
          <p className="text-sm text-ink-2">
            这是你之前发的另一个红包，要先确认它，才能再发新的。你刚才填的红包还没有发出去，填的内容都留着。
          </p>
        )}
        <p className="text-sm text-ink-2">
          没有等到红包站的回答，红包可能已经发出去了。点“再确认一次”就能知道：已经发出去的不会重复发，没发出去的会接着发。
        </p>
        {back && (
          <p className="text-sm text-ink-2">
            {held
              ? "不想再发这一个了：先到红包站的记录里看一看，确认这个红包没有开放，再点“返回修改”，回到你刚才填的内容。"
              : "不想发了，或者想改了再发：先到红包站的记录里看一看，确认这个红包没有开放，再点“返回修改”。"}
          </p>
        )}
      </Head>
      {reason && (
        <p role="alert" className="text-center text-sm text-danger">
          这次得到的回答：{reason}
        </p>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          variant="primary"
          size="sm"
          aria-disabled={asking || undefined}
          onClick={() => {
            if (!asking) void askAgain(sdk, store, unsure);
          }}
        >
          {asking ? "正在确认…" : "再确认一次"}
        </Button>
        <OpenLink sdk={sdk} to="/history" label="去红包站看记录" />
        {back && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => leave(sdk, store, unsure)}
          >
            返回修改
          </Button>
        )}
      </div>
    </>
  );
}
