import type { JudgeForm } from "@hb/contracts";
import { AlertTriangle, LoaderCircle, RotateCw } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { revealsAtEnd } from "../../../../../kit/runtime/params.mjs";
import { cn } from "../../lib/cn";
import { acceptSite, siteAccepted } from "../../lib/page-risk";
import { Callout } from "../page/page";
import { PAGE_FEATURES, PAGE_SANDBOX } from "../shell/attached-page";
import { PageMark, RiskWords } from "../shell/page-frame";
import { Button } from "../ui/button";
import { Reveal, Swap } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { siteFills } from "./page-params";
import {
  type FormForPage,
  type SettlePage,
  useParamsPageBridge,
} from "./params-page-bridge";

// 用网页填参数 (docs/judge-wake-design.md §7.2): a 判定器's own page in the
// params step, in place of the site's fields or beside them (改用普通表单).
// The values are the form's; the page only shows and sets them.

/** Where a param's problem sends one while the page fills it. */
export const PARAMS_PAGE = "hb-params-page";

/** Long enough for a slow phone; a page that has not asked by then does not. */
const ANSWER_MS = 12_000;

/**
 * As tall as a phone's screen between its bars, but for its own bar and the
 * line under it (还没填好：…), so both show with it and the step around
 * still scrolls; no taller than a form needs on a desk.
 */
const HEIGHT = "h-[clamp(22rem,calc(100svh-17rem),46rem)]";

const hostOf = (url: string) => new URL(url).hostname;

/** 改用普通表单 / 改用网页, at the same place in either. */
export function SwitchForm({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <Button size="xs" variant="quiet" className="shrink-0" onClick={onClick}>
      {children}
    </Button>
  );
}

export function ParamsPage({
  judgeForm: { page: url, plain },
  known,
  author,
  problem,
  form,
  frozen,
  checked,
  settle,
  onChange,
  onPlain,
  onRecheck,
}: {
  judgeForm: JudgeForm;
  /** Whether pages are shown at all is read (附带网页's switch): it is. */
  known: boolean;
  /** The 判定器's author, or null: one's own. */
  author: string | null;
  /** What opening would say of the page now (its check), or null. */
  problem: string | null;
  form: FormForPage;
  frozen: boolean;
  /** 下一步 or a save was pressed: what is still wrong shows in red. */
  checked: boolean;
  settle: RefObject<SettlePage | null>;
  onChange: (values: Record<string, unknown>) => void;
  onPlain: () => void;
  /** Its check is asked again: with 刷新, and as a page said to be down works. */
  onRecheck: () => void;
}) {
  const site = hostOf(url);
  const [accepted, setAccepted] = useState(() => siteAccepted(site, "form"));
  const [loads, setLoads] = useState(0);
  const titleId = useId();
  const reload = async () => {
    onRecheck();
    await settle.current?.();
    setLoads((count) => count + 1);
  };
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
      <Reveal show={problem !== null}>
        <Callout tone="danger" icon={AlertTriangle}>
          {problem}，先不能开放。可以先存草稿
          {plain && "，参数能改用普通表单填"}。
        </Callout>
      </Reveal>
      <Squircle radius={radius.card}>
        <section
          id={PARAMS_PAGE}
          aria-label="填参数的网页"
          tabIndex={-1}
          className="bg-fill outline-none"
        >
          <div className="flex min-h-12 items-center gap-1 border-line border-b py-2 pr-2 pl-3">
            <PageMark small />
            {/* Whole, however long: its end is what says whose it is. Broken
                before a dot, so no line ends in a name it is not. */}
            <span className="min-w-0 flex-1 wrap-anywhere pl-1 font-mono text-xs text-ink-2">
              {site.split(".").map((part, index) => (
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
            {accepted && known && (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="刷新"
                title="刷新"
                onClick={reload}
              >
                <RotateCw />
              </Button>
            )}
            {plain && <SwitchForm onClick={onPlain}>改用普通表单</SwitchForm>}
          </div>
          <Swap id={accepted ? "page" : "ask"}>
            {accepted ? (
              // Drawn whole, then cut to the card's corners (the mask): cut
              // apart, the white under a dark page would edge them.
              <div
                className={cn(
                  "relative [mask-image:linear-gradient(#000,#000)]",
                  HEIGHT,
                )}
              >
                {known ? (
                  <Frame
                    key={`${url}-${loads}`}
                    url={url}
                    form={form}
                    frozen={frozen}
                    settle={settle}
                    onAsked={() => {
                      if (problem !== null) onRecheck();
                    }}
                    onChange={onChange}
                    onReload={reload}
                    onPlain={plain ? onPlain : undefined}
                  />
                ) : (
                  <Loading />
                )}
              </div>
            ) : (
              <section
                aria-labelledby={titleId}
                className="grid place-items-center px-5 py-8"
              >
                <RiskWords
                  titleId={titleId}
                  title="打开填参数的网页？"
                  what={`${site} 不是红包站的网页，${author ? `是判定器作者 @${author} 用来填参数的` : "是你的判定器用来填参数的"}。它能看到你的 IP 和浏览器信息，还有这个红包的标题、金额、时间和参数${hidden && `，包括结束后才公开的${hidden}`}。`}
                >
                  <Button
                    variant="primary"
                    onClick={() => {
                      acceptSite(site, "form");
                      setAccepted(true);
                    }}
                  >
                    打开
                  </Button>
                </RiskWords>
              </section>
            )}
          </Swap>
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
  onChange,
  onReload,
  onPlain,
}: {
  url: string;
  form: FormForPage;
  frozen: boolean;
  settle: RefObject<SettlePage | null>;
  /** The first time it called hb.form(). */
  onAsked: () => void;
  onChange: (values: Record<string, unknown>) => void;
  onReload: () => void;
  onPlain?: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [asked, setAsked] = useState(false);
  const [late, setLate] = useState(false);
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
  useEffect(() => {
    if (asked) return;
    const timer = window.setTimeout(() => setLate(true), ANSWER_MS);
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
      {!asked && !late && <Loading />}
      {!asked && late && (
        <div className="absolute inset-x-0 top-0 grid justify-items-center px-6 pt-16">
          <div className="grid max-w-sm justify-items-center gap-3 text-center">
            <p role="status" className="text-sm text-ink-2">
              网页没有接上红包站，可能打不开，也可能还没写好填参数。
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button size="sm" onClick={onReload}>
                刷新
              </Button>
              {onPlain && (
                <Button size="sm" onClick={onPlain}>
                  改用普通表单
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
