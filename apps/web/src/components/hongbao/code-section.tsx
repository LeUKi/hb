import type { JudgeParam, PublicJudge } from "@hb/contracts";
import { type AmountUnit, LDC_UNIT } from "@hb/contracts";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useAtomValue } from "jotai";
import {
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  Lock,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  revealsAtEnd,
  shownParams,
  sortedJson,
} from "../../../../../kit/runtime/params.mjs";
import { cn } from "../../lib/cn";
import { onlineSites, siteDoes, siteLabel } from "../../lib/cover-tags";
import { textDigest } from "../../lib/judge";
import { switchOverlay } from "../../lib/overlay";
import { openingLabel } from "../../lib/roster-time";
import { useIdentity } from "../../lib/session";
import { activeUnitAtom, amountText, fullAmountText } from "../../lib/units";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { PanelDialog } from "../shell/panel-dialog";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { CodeEditor } from "../ui/code-editor";
import { CopyButton, CopyLabelButton } from "../ui/copy-button";
import { Reveal } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { PanelWait } from "./panel-wait";
import { useHongbaoPageData } from "./use-hongbao-data";

/** One public value with its line: the fingerprint, the seed's 封存值. */
function Fact({
  label,
  value,
  note,
  matched,
}: {
  label: string;
  value: string;
  note: string;
  /** Checked here, in this browser: green when it matches. */
  matched?: string;
}) {
  return (
    <div className="grid gap-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-ink-3">{label}</span>
        <CopyButton value={value} label={label} />
      </div>
      <p className="font-mono text-[13px] leading-5 break-all text-ink">
        {value}
        {matched && (
          <span className="ml-2 inline-flex items-center gap-0.5 font-sans text-xs text-success">
            <Check className="size-3.5" aria-hidden="true" />
            {matched}
          </span>
        )}
      </p>
      <p className="text-xs text-ink-3">{note}</p>
    </div>
  );
}

/**
 * A param's value as the page says it (§14.4): amounts in LDC, times in the
 * reader's zone, lists by count.
 */
function valueText(
  param: JudgeParam,
  value: unknown,
  unit: AmountUnit = LDC_UNIT,
) {
  if (value === null || value === undefined) return "未填";
  switch (param.type) {
    case "money":
      return typeof value === "number" ? moneyText(value, unit) : String(value);
    case "time":
      return typeof value === "number" ? openingLabel(value) : String(value);
    case "switch":
      return value === true ? "开" : "关";
    case "choice":
      return (
        param.options.find((option) => option.value === value)?.label ??
        String(value)
      );
    case "list":
    case "table":
      return `${Array.isArray(value) ? value.length : 0} 项`;
    default:
      return String(value);
  }
}

/**
 * A money param as written: 分 in LDC, or whole 最小单位 of a 三方积分
 * (docs/third-party-points-design.md §10).
 */
function moneyText(value: number, unit: AmountUnit) {
  // A 三方积分 with 最小单位 0.01 counts like LDC, in its own unit.
  return unit.unit === LDC_UNIT.unit && unit.step === LDC_UNIT.step
    ? fullAmountText(value)
    : amountText(value * unit.step, unit);
}

type Table = Extract<JudgeParam, { type: "table" }>;
type Column = Table["columns"][number];

function cellText(column: Column, cell: unknown, unit: AmountUnit) {
  return column.type === "money" && typeof cell === "number"
    ? moneyText(cell, unit)
    : column.type === "time" && typeof cell === "number"
      ? openingLabel(cell)
      : String(cell ?? "");
}

/** A list's or a table's entry on one line. */
function entryText(
  param: JudgeParam,
  entry: unknown,
  unit: AmountUnit = LDC_UNIT,
) {
  if (param.type !== "table" || entry === null || typeof entry !== "object")
    return String(entry);
  const row = entry as Record<string, unknown>;
  return param.columns
    .map(
      (column) => `${column.label}：${cellText(column, row[column.key], unit)}`,
    )
    .join(" · ");
}

/**
 * A 多行文字 as written, line breaks and all. Past four lines it fades out
 * and opens in place, as the code under it does.
 */
function LongText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const box = useRef<HTMLParagraphElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again for another text, and as it folds.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || open) return;
    const measure = () =>
      setCut(element.scrollHeight > element.clientHeight + 1);
    measure();
    // Its table still folded, it has no size until that opens.
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, open]);
  return (
    <div className="grid justify-items-start gap-0.5">
      <p
        ref={box}
        data-cut={(cut && !open) || undefined}
        className={cn(
          "hb-long-text min-w-0 [overflow-wrap:anywhere] whitespace-pre-line",
          !open && "max-h-[4lh] overflow-hidden",
        )}
      >
        {text}
      </p>
      {(cut || open) && (
        <Button
          variant="ghost"
          size="xs"
          className="-ml-2.5 gap-0.5 pr-1.5"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "收起" : "展开全文"}
          <ChevronDown
            aria-hidden="true"
            className={cn("transition-transform", open && "rotate-180")}
          />
        </Button>
      )}
    </div>
  );
}

/**
 * A row of a table with 多行文字 (docs/judge-wake-design.md §7.1), named as
 * its card in the form is: each such text on lines of its own (none when it
 * was left empty), the columns between them on one.
 */
function LongRow({
  param,
  row,
  index,
  unit,
}: {
  param: Table;
  row: Record<string, unknown>;
  index: number;
  unit: AmountUnit;
}) {
  const parts: (Column | Column[])[] = [];
  for (const column of param.columns) {
    const last = parts.at(-1);
    if (column.type === "textarea") parts.push(column);
    else if (Array.isArray(last)) last.push(column);
    else parts.push([column]);
  }
  return (
    <li className="grid gap-1">
      <span className="font-medium text-ink">
        {param.label} {index + 1}
      </span>
      {parts.map((part) =>
        Array.isArray(part) ? (
          <p key={part[0]?.key} className="[overflow-wrap:anywhere]">
            {part
              .map(
                (column) =>
                  `${column.label}：${cellText(column, row[column.key], unit) || "未填"}`,
              )
              .join(" · ")}
          </p>
        ) : (
          Boolean(row[part.key]) && (
            <div key={part.key}>
              <span className="text-xs text-ink-3">{part.label}</span>
              <LongText text={String(row[part.key])} />
            </div>
          )
        ),
      )}
    </li>
  );
}

/** A list's or a table's entries, in order. */
function Entries({
  param,
  entries,
  unit,
}: {
  param: JudgeParam;
  entries: unknown[];
  unit: AmountUnit;
}) {
  // With 多行文字 among its columns, a row needs lines of its own.
  const long =
    param.type === "table" &&
    param.columns.some((column) => column.type === "textarea");
  return (
    <ul
      className={cn(
        "mt-1 grid pl-4 text-ink-2",
        long ? "gap-3 pb-2" : "gap-0.5",
      )}
    >
      {entries.map((entry, index) =>
        // Entries are whatever was filled: their place is them.
        long ? (
          <LongRow
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={index}
            param={param}
            row={entry as Record<string, unknown>}
            index={index}
            unit={unit}
          />
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          <li key={index}>{entryText(param, entry, unit)}</li>
        ),
      )}
    </ul>
  );
}

/**
 * 参数 (judge-square §3, §10): the params everyone sees from opening, a
 * line each, lists and tables by count with their entries a press away;
 * once over, the secret ones among them. One shown in part so far
 * (docs/judge-wake-design.md §7.1) says so; its rows grow where they are,
 * whatever is open staying open.
 */
function ParamsFact({
  params,
  keys,
}: {
  params: NonNullable<PublicJudge["params"]>;
  /** 密钥 (docs/judge-key-design.md §4): that there are, never what. */
  keys: NonNullable<PublicJudge["keys"]>;
}) {
  const unit = useAtomValue(activeUnitAtom);
  // 看情况显示 (§3.2): one the sender never saw is left out — unless what
  // it follows is not shown yet (结束后公开), and nothing can tell.
  const listed = params.map(({ param }) => param);
  const shown = shownParams(
    listed,
    Object.fromEntries(params.map(({ param, value }) => [param.key, value])),
  );
  const visible = params.filter(
    ({ param }) =>
      shown.has(param.key) ||
      (param.when !== undefined &&
        !listed.some((other) => other.key === param.when?.param)),
  );
  return (
    <div className="grid gap-1">
      <span className="text-xs text-ink-3">参数</span>
      <ul className="grid gap-0.5 text-sm text-ink">
        {visible.map(({ param, value, partial }) =>
          (param.type === "list" || param.type === "table") &&
          Array.isArray(value) &&
          value.length > 0 ? (
            <li key={param.key}>
              <details>
                <summary className="cursor-pointer">
                  {param.label}：{valueText(param, value, unit)}
                  {partial && (
                    <span className="text-ink-3"> · 整份在红包结束后公开</span>
                  )}
                </summary>
                <Entries param={param} entries={value} unit={unit} />
              </details>
            </li>
          ) : (
            <li key={param.key} className="break-all">
              {param.label}：{valueText(param, value, unit)}
            </li>
          ),
        )}
        {keys.map((key) => (
          <li key={key.label} className="text-ink-2">
            {key.label}：发红包的人自己的，不公开
          </li>
        ))}
      </ul>
    </div>
  );
}

type NamedJudge = NonNullable<PublicJudge["judge"]>;

/**
 * Under the dialog's title 判定器「猜数字」(judge-square §10, §15.4): whose
 * and which version, 站长精选 said as chosen or as the 站长's copy of
 * another's; 判定器页 a link while it is in the 广场, or for its author.
 */
function JudgeSourceLine({ judge }: { judge: NamedJudge }) {
  const { user } = useIdentity();
  const improved = judge.featured && judge.bySiteOwner && judge.basedOn;
  const linked = judge.listed || user?.username === judge.author.username;
  const version = judge.version !== null ? ` · 第 ${judge.version} 版` : "";
  return (
    <p className="text-sm text-ink-2">
      {improved
        ? `站长精选 · 基于 @${judge.basedOn}${version}`
        : `@${judge.author.username}${version}${judge.featured ? " · 站长精选" : ""}`}
      {linked && (
        <>
          {" · "}
          <Link
            to="/judges/$judgeId"
            params={{ judgeId: judge.id }}
            className="text-accent-ink hover:underline"
          >
            判定器页
          </Link>
        </>
      )}
    </p>
  );
}

/**
 * 用它发红包 (judge-square §6) with a 判定器 others may take: one in the
 * 广场, or one's own. A guest signs in first, as on the 广场's cards.
 */
export function UseJudgeButton({
  judgeId,
  variant = "secondary",
  label = "用它发红包",
}: {
  judgeId: string;
  variant?: "primary" | "secondary";
  label?: string;
}) {
  const { user } = useIdentity();
  const navigate = useNavigate();
  const { openAccount } = useOmniboxController();
  return user ? (
    <ButtonLink
      variant={variant}
      href={`/new?judge=${encodeURIComponent(judgeId)}`}
      onGo={() => void navigate({ to: "/new", search: { judge: judgeId } })}
    >
      {label}
    </ButtonLink>
  ) : (
    <Button variant={variant} size="sm" onClick={openAccount}>
      {label}
    </Button>
  );
}

/** Others may send with it (§8): in the 广场, or the viewer's own. */
export function useJudgeUsable(judge: NamedJudge | undefined) {
  const { user } = useIdentity();
  return Boolean(
    judge && (judge.listed || user?.username === judge.author.username),
  );
}

/** Whether the published code and seed are what was sealed at opening. */
function useChecks(activityId: string, judge?: PublicJudge) {
  const [checks, setChecks] = useState<{
    code: boolean;
    seed: boolean;
    params: boolean;
  }>();
  const code = judge?.code;
  useEffect(() => {
    if (!judge || !code) return;
    let live = true;
    // The secret params as published, against their 封存值 (§3).
    const salt = judge.sealedParams?.salt;
    const secret = Object.fromEntries(
      (judge.params ?? [])
        .filter(({ param }) => revealsAtEnd(param))
        .map(({ param, value }) => [param.key, value]),
    );
    void Promise.all([
      textDigest(code),
      judge.seed
        ? textDigest(`hb.lafi.sh/judge/v1\n${activityId}\n${judge.seed}`)
        : null,
      salt ? textDigest(`${sortedJson(secret)}\n${salt}`) : null,
    ]).then(([fingerprint, commitment, sealed]) => {
      if (live)
        setChecks({
          code: fingerprint === judge.fingerprint,
          seed: commitment !== null && commitment === judge.seedCommitment,
          params: sealed !== null && sealed === judge.sealedParams?.commitment,
        });
    });
    return () => {
      live = false;
    };
  }, [activityId, code, judge]);
  return checks;
}

/**
 * The 判定器 row (05 §9): its name and whose once it has one
 * (play-again-design §4), whether its code is out, and what its author says
 * of it, for whoever has yet to take part; opens the dialog. Under
 * it, of a 封票 one, that nobody sees what is submitted until it is over
 * (docs/judge-wake-design.md §5).
 */
export function CodeEntry({
  published,
  judge,
  sealed = false,
}: {
  published: boolean;
  judge?: NamedJudge;
  /** 封票 and not over. */
  sealed?: boolean;
}) {
  const router = useRouter();
  return (
    <section data-hb-part="code">
      <Squircle radius={radius.row}>
        <button
          id="code-entry"
          type="button"
          aria-haspopup="dialog"
          onClick={() => switchOverlay(router, { panel: "code" })}
          className="flex w-full items-center gap-3 press bg-fill px-3.5 py-3 text-left hover:bg-fill-2"
        >
          <Braces
            className="size-[18px] shrink-0 text-gold-mark"
            aria-hidden="true"
          />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="max-w-[70%] shrink-0 truncate text-base font-medium text-ink">
                {judge ? `判定器「${judge.name}」` : "判定器"}
              </span>
              <span className="min-w-0 truncate text-xs text-ink-3">
                {judge && `@${judge.author.username} · `}
                {published ? "代码已公开" : "代码结束后公开"}
              </span>
            </span>
            {judge?.description && (
              <span className="line-clamp-2 text-sm break-words text-ink-2">
                {judge.description}
              </span>
            )}
          </span>
          <ChevronRight
            className="size-4 shrink-0 text-ink-3"
            aria-hidden="true"
          />
        </button>
      </Squircle>
      {/* The end, often watched, takes it away in place. */}
      <Reveal show={sealed}>
        <p className="flex items-start gap-1.5 px-3.5 pt-2 text-xs text-ink-3">
          <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          红包结束前，红包站不给红包作者看大家提交了什么。
        </p>
      </Reveal>
    </section>
  );
}

/** Lines of code shown before 展开全部 (play-again-design §5). */
const CODE_PEEK = 8;

/**
 * The dialog's body (play-again-design §5, user 2026-11-20: the code came
 * first and its params were a long scroll away): what the 判定器 is and
 * whose, then the params its sender filled, 联网, the code (its first lines
 * till 展开全部), and last what to check it by.
 */
function CodeBody({
  activityId,
  onClose,
}: {
  activityId: string;
  onClose: () => void;
}) {
  const read = useHongbaoPageData(activityId);
  const page = read.data;
  const judge = page?.activity.judge;
  const code = judge?.code ?? page?.activity.senderCode;
  const published = Boolean(judge?.code);
  const checks = useChecks(activityId, judge);
  const usable = useJudgeUsable(judge?.judge);
  const [whole, setWhole] = useState(false);
  if (!page || !judge)
    return (
      <PanelWait
        titleId="code-title"
        title="判定器"
        page={read}
        onClose={onClose}
      />
    );
  const { activity, view } = page;
  const named = judge.judge;
  const lines = code ? code.split("\n").length : 0;
  const params = judge.params ?? [];
  const keys = judge.keys ?? [];
  // Not those shown in part: they say themselves that more comes.
  const sealedLater =
    judge.sealedParams && !judge.sealedParams.salt
      ? judge.sealedParams.count -
        params.filter(({ partial }) => partial).length
      : 0;
  return (
    <>
      <header className="grid gap-1 px-5 pt-4 pb-3">
        <div className="flex items-start justify-between gap-3">
          <h2
            id="code-title"
            className="min-w-0 pt-1 text-lg font-semibold break-words text-ink"
          >
            {named ? `判定器「${named.name}」` : "判定器"}
          </h2>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭"
            className="-mr-2 shrink-0"
            onClick={onClose}
          >
            <X />
          </Button>
        </div>
        {named?.description && (
          <p className="text-base break-words text-ink">{named.description}</p>
        )}
        {named && <JudgeSourceLine judge={named} />}
        <p className="flex min-w-0 items-center gap-1.5 text-sm text-ink-2">
          <Avatar
            name={activity.author.displayName}
            src={activity.author.avatarUrl}
            size={18}
          />
          <span className="truncate">
            {activity.author.displayName}的红包 · {activity.title}
          </span>
        </p>
        {named && usable && (
          <div className="pt-1.5">
            <UseJudgeButton judgeId={named.id} />
          </div>
        )}
      </header>
      <div className="view-scroll relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-5 overflow-y-auto overscroll-contain px-5 pb-5">
        {(params.length > 0 || keys.length > 0 || sealedLater > 0) && (
          <div className="grid gap-1">
            {(params.length > 0 || keys.length > 0) && (
              <ParamsFact params={params} keys={keys} />
            )}
            {sealedLater > 0 && (
              <p className="text-sm text-ink-2">
                {params.length > 0 || keys.length > 0 ? "另有" : "有"}{" "}
                {sealedLater} 项参数结束后公开
              </p>
            )}
          </div>
        )}
        {judge.network || judge.backend ? (
          <div className="grid gap-1">
            <span className="text-xs text-ink-3">联网</span>
            <ul className="grid gap-0.5">
              {onlineSites(judge).map(({ address, ...site }) => (
                <li key={address} className="text-sm break-all text-ink">
                  <span className="font-mono">{siteLabel(address)}</span>
                  {/* Its 事件 (docs/judge-hooks-design.md §3). */}
                  {judge.backend && (
                    <span className="text-ink-3"> · {siteDoes(site)}</span>
                  )}
                  {/* 地址参数 (docs/judge-address-design.md §5). */}
                  {judge.networkFilled?.includes(address) && (
                    <span className="text-ink-3"> · 发红包的人填的</span>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-sm text-ink">
              {judge.network
                ? "判定时，可能把你的数字 ID、用户名、昵称、头像、等级和输入发给这些网站。"
                : "判定器按这个网站推送过来的结果判定，本站没法核对结果对不对。"}
            </p>
            <p className="text-xs text-ink-3">
              {judge.network
                ? `判定结果取决于这些网站的回复${judge.backend ? "和推送过来的结果" : ""}；红包开放后它们也可能变，本站没法核对。`
                : "判定器自己不访问别的网站，不会把你的输入发出去。"}
            </p>
          </div>
        ) : (
          !view.ended && (
            <div className="grid gap-1">
              <span className="text-xs text-ink-3">联网</span>
              <p className="text-sm text-ink">不联网</p>
              <p className="text-xs text-ink-3">
                判定器碰不到网络，只拿得到你的输入、用户名、昵称、头像和等级。
              </p>
            </div>
          )
        )}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <div className="flex min-h-9 items-center justify-between gap-3">
            <span className="text-sm font-medium text-ink-3">
              {published ? "判定器代码 · 已公开" : "判定器代码 · 结束后公开"}
            </span>
            {code && (
              <CopyLabelButton
                value={code}
                variant="quiet"
                size="sm"
                className="-mr-2"
              >
                复制代码
              </CopyLabelButton>
            )}
          </div>
          {code && (
            <CodeEditor
              value={code}
              language="js"
              readOnly
              labelledBy="code-title"
              rows={Math.min(4, lines)}
              maxRows={whole ? Math.max(lines, CODE_PEEK) : CODE_PEEK}
            />
          )}
          {code && lines > CODE_PEEK && (
            <Button
              variant="ghost"
              size="xs"
              className="justify-self-center gap-0.5 pr-1.5"
              aria-expanded={whole}
              onClick={() => setWhole((value) => !value)}
            >
              {whole ? "收起" : `展开全部 ${lines} 行`}
              <ChevronDown
                aria-hidden="true"
                className={cn("transition-transform", whole && "rotate-180")}
              />
            </Button>
          )}
          {!published && activity.senderCode && (
            <p className="text-xs text-ink-3">
              只有你看得到：别人要等红包结束后才看得到代码。
            </p>
          )}
        </div>
        {(judge.fingerprint || judge.sealedParams || judge.seedCommitment) && (
          <div className="grid gap-4">
            <span className="text-sm font-medium text-ink-3">核对</span>
            {judge.fingerprint && (
              <Fact
                label="代码指纹"
                value={judge.fingerprint}
                note={
                  published && !view.ended
                    ? "开放时记下的 SHA-256。代码一直公开，谁都能核对它没有换过。"
                    : "开放时记下的 SHA-256。结束后公开代码，谁都能核对它没有换过。"
                }
                matched={checks?.code ? "和开放时一致" : undefined}
              />
            )}
            {judge.sealedParams && (
              <Fact
                label="参数封存值"
                value={judge.sealedParams.commitment}
                note={
                  judge.sealedParams.salt
                    ? "参数封存值 = SHA-256（按键排序的结束后公开的参数 JSON、换行、盐）"
                    : "这几项参数结束后和盐一起公开，和这个封存值对得上，就说明开放后没换过。"
                }
                matched={checks?.params ? "和封存值一致" : undefined}
              />
            )}
            {judge.sealedParams?.salt && (
              <Fact
                label="盐"
                value={judge.sealedParams.salt}
                note="开放时随机取的，和结束后公开的参数一起算出上面的封存值。"
              />
            )}
            {judge.seedCommitment && (
              <Fact
                label={judge.seed ? "随机种子" : "随机种子的封存值"}
                value={judge.seed ?? judge.seedCommitment}
                note={
                  judge.seed
                    ? "判定器用的随机数都从它算出。和开放时公布的封存值一致，就说明开放后没换过。"
                    : "判定器用的随机数都从这个种子算出。种子结束后公开，和这个封存值对得上，就说明开放后没换过。"
                }
                matched={checks?.seed ? "和封存值一致" : undefined}
              />
            )}
          </div>
        )}
      </div>
    </>
  );
}

/**
 * The 代码 dialog (05 §9): while it runs, the code's fingerprint, the seed's
 * 封存值 and that it cannot reach the network (or, 联网, the addresses it
 * may ask); once over, the code itself and its seed, each checked here
 * against what was sealed when it opened. Its sender sees the code all
 * along (07 §6).
 */
export function CodeDialog() {
  return (
    <PanelDialog
      panel="code"
      triggerId="code-entry"
      labelledBy="code-title"
      width="40rem"
    >
      {(activityId, close) => (
        <CodeBody activityId={activityId} onClose={close} />
      )}
    </PanelDialog>
  );
}
