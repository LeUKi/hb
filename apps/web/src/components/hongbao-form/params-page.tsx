import { useAtomValue } from "jotai";
import { AlertTriangle, LoaderCircle, RotateCw } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { revealsAtEnd } from "../../../../../kit/runtime/params.mjs";
import { cn } from "../../lib/cn";
import { acceptSite, siteAccepted } from "../../lib/page-risk";
import { windowDialogsAtom } from "../../lib/store";
import { Callout } from "../page/page";
import { PAGE_FEATURES, PAGE_SANDBOX } from "../shell/attached-page";
import { PageMark, RiskWords } from "../shell/page-frame";
import { WindowDialog } from "../shell/window-dialog";
import { Button } from "../ui/button";
import { Reveal } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { siteFills } from "./page-params";
import {
  type FormForPage,
  type SettlePage,
  useParamsPageBridge,
} from "./params-page-bridge";
import { StepLeaving } from "./step-stack";

// 用网页填参数 (docs/judge-wake-design.md §7.2): a 判定器's own page to fill
// its params on, in place of the site's fields.
// In the step there is only a card for it; the page itself is in a window
// over the form, with all the room there is: in the step it scrolled inside
// what scrolls already, 600 px of it to be seen. The values are the form's;
// the page only shows and sets them.

/** Where a param's problem sends one while the page fills it. */
export const PARAMS_PAGE = "hb-params-page";

/** Long enough for a slow phone; a page that has not asked by then does not. */
const ANSWER_MS = 12_000;

const hostOf = (url: string) => new URL(url).hostname;

/**
 * Whose page it is: its whole host, however long, as its end is what says so.
 * Broken before a dot, so no line ends in a name it is not.
 */
function Site({ host }: { host: string }) {
  return (
    <span className="wrap-anywhere font-mono text-xs text-ink-3">
      {host.split(".").map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: never reordered
        <Fragment key={index}>
          {index > 0 && (
            <>
              <wbr />.
            </>
          )}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

export function ParamsPage({
  url,
  known,
  unread,
  author,
  problem,
  silent,
  onSilent,
  form,
  frozen,
  checked,
  settle,
  onChange,
  onRecheck,
  rechecking,
  uncheckable,
}: {
  url: string;
  /** Whether pages are shown at all is read (附带网页's switch): it is. */
  known: boolean;
  /** That was asked, and not answered. */
  unread: boolean;
  /** The 判定器's author, or null: one's own. */
  author: string | null;
  /** What opening would say of the page now (its check), or null. */
  problem: string | null;
  /** Loaded here, and not a word from it in ANSWER_MS. */
  silent: boolean;
  onSilent: (silent: boolean) => void;
  form: FormForPage;
  frozen: boolean;
  /** 下一步 or a save was pressed: what is still wrong shows in red. */
  checked: boolean;
  settle: RefObject<SettlePage | null>;
  onChange: (values: Record<string, unknown>) => void;
  /**
   * What is said of it is asked again: with 再查一次 and 刷新, and as a page
   * said to be down works.
   */
  onRecheck: () => Promise<unknown>;
  rechecking: boolean;
  /** That failed: what `problem` says is from the time before. */
  uncheckable: boolean;
}) {
  const site = hostOf(url);
  const [accepted, setAccepted] = useState(() => siteAccepted(site, "form"));
  const [open, setOpen] = useState(false);
  const [loads, setLoads] = useState(0);
  const askId = useId();
  const titleId = useId();
  const card = useRef<HTMLElement>(null);
  const again = useRef<HTMLButtonElement>(null);
  // Something asks over it (还有没保存的修改): it waits.
  const covered = useAtomValue(windowDialogsAtom) > 1;
  // Back, on a computer, goes to the step before with the window still open.
  const leaving = useContext(StepLeaving);
  const reload = async () => {
    void onRecheck();
    onSilent(false);
    await settle.current?.();
    setLoads((count) => count + 1);
  };
  const close = () => {
    // Out of reach, a page is not told that its box lost focus.
    void settle.current?.();
    setOpen(false);
  };
  const latestClose = useRef(close);
  latestClose.current = close;
  useEffect(() => {
    if (leaving) latestClose.current();
  }, [leaving]);
  // Pressed, and nothing changed: said, or it seems not to have been.
  const [rechecked, setRechecked] = useState(false);
  const recheckNow = async () => {
    if (rechecking) return;
    setRechecked(false);
    await onRecheck();
    setRechecked(true);
  };
  const recheckLine =
    rechecked &&
    !rechecking &&
    (unread || uncheckable
      ? "刚才没有查成，请过一会儿再试。"
      : "刚才又查了一次，还是不行。");
  // 再查一次 goes with what it was in, once there is nothing to say.
  const recheck = useRef<HTMLButtonElement>(null);
  const down = problem !== null || unread;
  const wasDown = useRef(down);
  useEffect(() => {
    if (wasDown.current && !down) {
      const { activeElement } = document;
      if (activeElement && activeElement === recheck.current)
        card.current?.focus({ preventScroll: true });
    }
    wasDown.current = down;
  }, [down]);
  const [first] = form.problems;
  // Written to stand under its own field, some do not say which it is.
  const label = form.params.find((item) => item.key === first?.key)?.label;
  const which = label && !first?.message.includes(label) ? `（${label}）` : "";
  // 结束后公开: whoever wrote the page knows them before the 红包 ends.
  const hidden = form.params
    .filter((item) => revealsAtEnd(item) && !siteFills(item))
    .map((item) => `“${item.label}”`)
    .join("、");
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Reveal show={down}>
        <Callout
          tone="danger"
          icon={AlertTriangle}
          action={
            // Not disabled: a disabled button drops focus.
            <Button
              ref={recheck}
              size="sm"
              aria-disabled={rechecking || undefined}
              onClick={() => void recheckNow()}
            >
              {rechecking ? "正在检查…" : "再查一次"}
            </Button>
          }
        >
          {unread
            ? "没查到现在能不能打开这个网页。"
            : `${problem}，先不能开放。`}
          可以先存草稿，等网页好了再来，或者换一个判定器。
          <span role="status">{recheckLine}</span>
        </Callout>
      </Reveal>
      <Reveal show={silent && !down}>
        <Callout tone="warning" icon={AlertTriangle}>
          这个网页刚才没有反应。再打开试试；还不行，可以先存草稿，或者换一个判定器。
        </Callout>
      </Reveal>
      <Squircle radius={radius.card}>
        <section
          ref={card}
          id={PARAMS_PAGE}
          aria-label="填参数的网页"
          tabIndex={-1}
          className="bg-fill outline-none"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 p-3.5">
            <span className="flex min-w-0 flex-1 basis-48 items-center gap-2.5">
              <PageMark />
              <span className="grid min-w-0">
                <span className="text-base font-semibold text-ink">
                  填参数的网页
                </span>
                <Site host={site} />
              </span>
            </span>
            {accepted && (
              <Button
                size="xs"
                variant="primary"
                className="ml-auto shrink-0"
                aria-haspopup="dialog"
                onClick={() => {
                  if (silent) void reload();
                  setOpen(true);
                }}
              >
                打开网页
              </Button>
            )}
          </div>
          <Reveal show={!accepted}>
            <section
              aria-labelledby={askId}
              className="grid place-items-center border-line border-t px-5 py-8"
            >
              <RiskWords
                titleId={askId}
                title="打开填参数的网页？"
                what={`${site} 不是红包站的网页，${author ? `是判定器作者 @${author} 用来填参数的` : "是你的判定器用来填参数的"}。它能看到你的 IP 和浏览器信息，还有这个红包的标题、金额、时间和参数${hidden && `，包括结束后才公开的${hidden}`}。`}
              >
                <Button
                  variant="primary"
                  onClick={() => {
                    acceptSite(site, "form");
                    setAccepted(true);
                    setOpen(true);
                  }}
                >
                  打开
                </Button>
              </RiskWords>
            </section>
          </Reveal>
        </section>
      </Squircle>
      {/* Its own fields say what is wrong as it likes; this always does. How
          many is left to the page: a table is one here, and many cells there. */}
      <Reveal show={first !== undefined}>
        <p
          className={cn("px-1 text-sm", checked ? "text-danger" : "text-ink-2")}
        >
          还没填好{which}：{first?.message}
        </p>
      </Reveal>
      {hidden && accepted && (
        <p className="px-1 text-sm text-ink-2">
          {hidden}结束后才公开，但这个网页现在就看得到。
        </p>
      )}
      <WindowDialog
        page
        open={open && !leaving}
        inert={covered}
        onClose={close}
        onClosed={() => {
          // 打开, which opened it, went with its question.
          if (document.activeElement === document.body)
            card.current?.focus({ preventScroll: true });
        }}
        labelledBy={titleId}
        width="64rem"
      >
        <header className="flex min-h-14 shrink-0 items-center gap-1.5 border-line border-b py-2 pr-3 pl-4">
          <PageMark />
          <span className="grid min-w-0 flex-1 pl-2 leading-tight">
            <h2 id={titleId} className="text-sm font-semibold text-ink">
              填参数
            </h2>
            <Site host={site} />
          </span>
          <Button
            ref={again}
            variant="ghost"
            size="icon-sm"
            aria-label="刷新"
            title="刷新"
            onClick={reload}
          >
            <RotateCw />
          </Button>
          <Button size="sm" variant="primary" onClick={close}>
            完成
          </Button>
        </header>
        <div className="relative min-h-0 flex-1">
          {known ? (
            <Frame
              key={`${url}-${loads}`}
              url={url}
              form={form}
              frozen={frozen}
              settle={settle}
              onAsked={() => {
                onSilent(false);
                if (problem !== null) void onRecheck();
              }}
              silent={silent}
              onSilent={() => onSilent(true)}
              onChange={onChange}
              onReload={() => {
                // The button pressed goes with what it was in.
                again.current?.focus({ preventScroll: true });
                void reload();
              }}
            />
          ) : unread ? (
            <Stuck
              action={rechecking ? "正在检查…" : "再查一次"}
              onAction={() => {
                // It goes with what it was in, once the page is there.
                again.current?.focus({ preventScroll: true });
                void recheckNow();
              }}
            >
              <p>没查到现在能不能打开这个网页。</p>
              {recheckLine && <p>{recheckLine}</p>}
            </Stuck>
          ) : (
            <Loading />
          )}
        </div>
      </WindowDialog>
    </div>
  );
}

function Loading() {
  return (
    <div className="absolute inset-x-0 top-0 grid justify-items-center pt-20 text-ink-3">
      <LoaderCircle
        className="size-5 motion-safe:animate-spin"
        aria-label="正在加载"
      />
    </div>
  );
}

/** In the page's place: why it is not there, and what may bring it. */
function Stuck({
  children,
  action,
  onAction,
}: {
  children: ReactNode;
  action: string;
  onAction: () => void;
}) {
  return (
    <div className="absolute inset-x-0 top-0 grid justify-items-center px-6 pt-16">
      <div className="grid max-w-sm justify-items-center gap-3 text-center">
        <div role="status" className="grid gap-1 text-sm text-ink-2">
          {children}
        </div>
        <Button size="sm" onClick={onAction}>
          {action}
        </Button>
      </div>
    </div>
  );
}

/**
 * The page, out of sight and reach until it calls hb.form(): one that only
 * loaded may be an old one, or an error, and what is typed in it goes
 * nowhere. Then white under it, as under a 附带网页.
 */
function Frame({
  url,
  form,
  frozen,
  settle,
  onAsked,
  silent,
  onSilent,
  onChange,
  onReload,
}: {
  url: string;
  form: FormForPage;
  frozen: boolean;
  settle: RefObject<SettlePage | null>;
  /** The first time it called hb.form(). */
  onAsked: () => void;
  onChange: (values: Record<string, unknown>) => void;
  /** It has not called it in ANSWER_MS. */
  silent: boolean;
  onSilent: () => void;
  onReload: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [asked, setAsked] = useState(false);
  useParamsPageBridge(frame, url, {
    form,
    frozen,
    settle,
    onAsked: () => {
      setAsked(true);
      if (!asked) onAsked();
    },
    onChange,
  });
  const latestSilent = useRef(onSilent);
  latestSilent.current = onSilent;
  useEffect(() => {
    if (asked) return;
    const timer = window.setTimeout(() => latestSilent.current(), ANSWER_MS);
    return () => window.clearTimeout(timer);
  }, [asked]);
  return (
    <>
      <iframe
        ref={frame}
        title={`${hostOf(url)} 的网页`}
        className={cn(
          "absolute inset-0 size-full border-0",
          asked ? "bg-[#fff]" : "opacity-0",
        )}
        // A fieldset's `disabled` does not reach into it: saving, this does.
        inert={!asked || frozen}
        src={url}
        // Which site it is in, not which draft.
        referrerPolicy="strict-origin"
        allow={PAGE_FEATURES}
        sandbox={PAGE_SANDBOX}
      />
      {!asked && !silent && <Loading />}
      {!asked && silent && (
        <Stuck action="刷新" onAction={onReload}>
          <p>这个网页没有反应，可能打不开，也可能还没做好。</p>
          <p>刷新试试；还不行，可以先存草稿，或者换一个判定器。</p>
        </Stuck>
      )}
    </>
  );
}
