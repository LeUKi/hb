import {
  type AmountUnit,
  amountToMinor,
  type JudgeExplanation,
  type JudgeNetworkEntry,
  type JudgeParam,
  LDC_UNIT,
  parseUnitAmount,
  ungroupDigits,
} from "@hb/contracts";
import { Plus, TriangleAlert, X } from "lucide-react";
import {
  AnimatePresence,
  type AnimationPlaybackControls,
  animate,
  motion,
} from "motion/react";
import {
  createContext,
  type ReactNode,
  type Ref,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { readAddress } from "../../../../../kit/runtime/network.mjs";
import { shownParams } from "../../../../../kit/runtime/params.mjs";
import { cn } from "../../lib/cn";
import { focusLost } from "../../lib/focus";
import { localInput, localTime } from "../../lib/local-time";
import { durations, ease, useReducedMotionPref } from "../../lib/motion";
import { inputAmount } from "../../lib/units";
import { addressLabel, ParamTags } from "../judges/judge-bits";
import { Button } from "../ui/button";
import {
  Field,
  SecretInput,
  Segmented,
  Switch,
  TextArea,
  TextInput,
} from "../ui/field";
import { Reveal } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { counter } from "./fields";
import { hasTimes } from "./judge-issues";
import { earlyWords, nextTime, timesSet, withTimes } from "./row-times";
import { sameJson } from "./same-json";

// 判定器的参数 (docs/judge-square-design.md §3, §14.4): the form its code
// declares, drawn by the site. Values are kept as the code gets them —
// numbers and 分 once they read as such, the text typed until then — so a
// draft saves what was typed, and the site's rules say what is wrong.

type Values = Record<string, unknown>;
type Table = Extract<JudgeParam, { type: "table" }>;
type Column = Table["columns"][number];

/** What an integer box holds, as the code would get it. */
export function integerOf(text: string): number | string {
  return /^-?\d+$/.test(text.trim()) && Number.isSafeInteger(Number(text))
    ? Number(text)
    : text;
}

/**
 * What an LDC box holds: 分, or the text when it is no amount — the rule
 * (amountToMinor) throws on 0 and the like, and is read as it renders, so
 * it is caught here and the field says what is wrong under its box.
 */
function moneyOf(text: string): number | string {
  const typed = ungroupDigits(text.trim());
  if (!/^\d+(\.\d{1,2})?$/.test(typed)) return text;
  try {
    return amountToMinor(typed);
  } catch {
    return text;
  }
}

/**
 * The unit a 红包's money params are in (docs/third-party-points-design.md
 * §10): LDC's 分, or for a 三方积分红包 whole 最小单位 — what a judge that
 * declares meta.points counts. The form gives it; elsewhere it is LDC.
 */
export const ParamsUnitContext = createContext<AmountUnit>(LDC_UNIT);

/** A 三方积分 box: whole steps of its 最小单位, or the text. */
function unitsOf(text: string, unit: AmountUnit): number | string {
  const minor = parseUnitAmount(text, unit.step);
  return minor === null ? text : minor / unit.step;
}

/** What an amount box in this unit holds, as the code would get it. */
export const amountOf = (text: string, unit: AmountUnit) =>
  unit.step === 1 ? moneyOf(text) : unitsOf(text, unit);

/** A value shown in its box: amounts in LDC, or the 红包's unit. */
function shown(
  value: unknown,
  type: "text" | "integer" | "money",
  unit: AmountUnit = LDC_UNIT,
) {
  if (value === undefined || value === null) return "";
  if (type === "money" && Number.isSafeInteger(value))
    return inputAmount(Number(value) * unit.step, unit.step);
  return String(value);
}

/**
 * The amounts filled in for one unit, for a 红包 now paid in another:
 * the numbers shown stay as they are. One its 判定器 gives by default counts
 * 最小单位 whatever the unit, and stays too.
 */
export function paramsInUnit(
  declared: readonly JudgeParam[],
  values: Record<string, unknown>,
  from: AmountUnit,
  to: AmountUnit,
) {
  const again = (value: unknown) => {
    if (value === undefined || value === null) return value;
    const minor = Number.isSafeInteger(value) ? Number(value) * from.step : NaN;
    // Not a whole number of the new unit's: as typed, which its field says.
    return minor % to.step === 0
      ? minor / to.step
      : amountOf(shown(value, "money", from), to);
  };
  const next = { ...values };
  for (const item of declared) {
    const value = values[item.key];
    if (
      value === undefined ||
      ("default" in item && sameJson(value, item.default))
    )
      continue;
    if (item.type === "money") next[item.key] = again(value);
    else if (item.type === "table" && Array.isArray(value)) {
      const money = item.columns.filter(({ type }) => type === "money");
      if (money.length > 0)
        next[item.key] = value.map((row: Record<string, unknown>) => ({
          ...row,
          ...Object.fromEntries(
            money
              .filter(({ key }) => key in row)
              .map(({ key }) => [key, again(row[key])]),
          ),
        }));
    }
  }
  return next;
}

/**
 * A number or amount box: what is typed stays as typed (1.5 is not put
 * back as 1.50 under the caret); the value follows it.
 */
function NumberInput({
  id,
  type,
  value,
  onChange,
  disabled,
  invalid,
  label,
}: {
  id: string;
  type: "integer" | "money";
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
  invalid: boolean;
  label?: string;
}) {
  const unit = useContext(ParamsUnitContext);
  const money = (typed: string) => amountOf(typed, unit);
  const [text, setText] = useState(() => shown(value, type, unit));
  // Changed from outside (another version's defaults): show that.
  const read =
    text.trim() === ""
      ? null
      : type === "money"
        ? money(text)
        : integerOf(text);
  const outside =
    (value ?? null) !== read && !(value === undefined && read === null);
  return (
    <TextInput
      id={id}
      inputMode={type === "money" ? "decimal" : "numeric"}
      value={outside ? shown(value, type, unit) : text}
      disabled={disabled}
      invalid={invalid}
      aria-label={label}
      autoComplete="off"
      suffix={type === "money" ? unit.unit : undefined}
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        onChange(
          next.trim() === ""
            ? null
            : type === "money"
              ? money(next)
              : integerOf(next),
        );
      }}
    />
  );
}

/**
 * A 时间 (docs/judge-wake-design.md §7): datetime-local, in this device's
 * zone as 定时开放's is; the value is that time in ms. What is typed stays
 * as typed: a year half typed is a time too, long past.
 */
function TimeInput({
  id,
  value,
  onChange,
  disabled,
  invalid,
  label,
  warning,
  onEnter,
  onLeave,
}: {
  id: string;
  value: unknown;
  onChange: (value: number | null) => void;
  disabled: boolean;
  invalid: boolean;
  label?: string;
  /** The id of the yellow line under it, while there is one. */
  warning?: string;
  /** Come to it, and done with it (left, or ↵): not each digit typed. */
  onEnter?: () => void;
  onLeave?: () => void;
}) {
  const of = (at: unknown) => (typeof at === "number" ? localInput(at) : "");
  const [text, setText] = useState(() => of(value));
  // Changed from outside (a row taken away above it): show that.
  const outside = (value ?? null) !== localTime(text);
  return (
    <TextInput
      id={id}
      type="datetime-local"
      // Four digits of a year, no more: what the site takes.
      min="2000-01-01T00:00"
      max="2100-12-31T23:59"
      // As wide as what it shows, and in a narrow card no wider than that.
      className="w-fit max-w-full min-w-0"
      value={outside ? of(value) : text}
      disabled={disabled}
      invalid={invalid}
      aria-label={label}
      {...(warning ? { "aria-describedby": warning } : {})}
      onFocus={onEnter}
      onBlur={onLeave}
      onKeyDown={(event) => {
        if (event.key === "Enter") onLeave?.();
      }}
      onChange={(event) => {
        setText(event.target.value);
        onChange(localTime(event.target.value));
      }}
    />
  );
}

/**
 * The last row taken away takes the button pressed with it (an earlier
 * one's goes to the row after): the keyboard goes on to the last one left,
 * or to 加一行 with none.
 */
function useRowRemoval(count: number) {
  const box = useRef<HTMLDivElement>(null);
  const removed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as the rows change in number.
  useLayoutEffect(() => {
    if (!removed.current) return;
    removed.current = false;
    if (!focusLost()) return;
    const left = box.current?.querySelectorAll<HTMLElement>("[data-remove]");
    (
      left?.[left.length - 1] ??
      box.current?.querySelector<HTMLElement>("[data-add]")
    )?.focus();
  }, [count]);
  return {
    box,
    removing: () => {
      removed.current = true;
    },
  };
}

/** One line of a list, or a table's rows: added and taken away. */
function Rows({
  count,
  add,
  remove,
  addLabel,
  disabled,
  children,
}: {
  count: number;
  add: () => void;
  remove: (index: number) => void;
  addLabel: string;
  disabled: boolean;
  children: (index: number) => React.ReactNode;
}) {
  const { box, removing } = useRowRemoval(count);
  return (
    <div ref={box} className="grid gap-2">
      {Array.from({ length: count }, (_, index) => (
        // Rows have no identity of their own: their place is it.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        <div key={index} className="flex min-w-0 items-start gap-2">
          <div className="min-w-0 flex-1">{children(index)}</div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`删掉第 ${index + 1} 项`}
            data-remove=""
            disabled={disabled}
            onClick={() => {
              removing();
              remove(index);
            }}
          >
            <X />
          </Button>
        </div>
      ))}
      <AddButton label={addLabel} disabled={disabled} onClick={add} />
    </div>
  );
}

function AddButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <div>
      <Button size="xs" data-add="" disabled={disabled} onClick={onClick}>
        <Plus />
        {label}
      </Button>
    </div>
  );
}

/** A cell of a table drawn a row a line: none is 多行文字 or 时间 there. */
function CellInput({
  column,
  id,
  value,
  onChange,
  disabled,
  invalid = false,
  label,
}: {
  column: Column;
  id: string;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
  invalid?: boolean;
  label: string;
}) {
  return column.type === "integer" || column.type === "money" ? (
    <NumberInput
      id={id}
      type={column.type}
      value={value}
      disabled={disabled}
      invalid={invalid}
      label={label}
      onChange={onChange}
    />
  ) : (
    <TextInput
      id={id}
      value={shown(value, "text")}
      disabled={disabled}
      invalid={invalid}
      aria-label={label}
      autoComplete="off"
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/**
 * A table drawn as a card a row (docs/judge-wake-design.md §7): three
 * columns or more, a time or 多行文字 are too much for one line.
 */
const inCards = (item: JudgeParam) =>
  item.type === "table" &&
  (item.columns.length >= 3 ||
    hasTimes([item]) ||
    item.columns.some((column) => column.type === "textarea"));

const blank = (value: unknown) =>
  value === undefined || value === null || String(value).trim() === "";

/** A text cell with more than its column takes. */
const overlong = (column: Column, value: unknown) =>
  (column.type === "text" || column.type === "textarea") &&
  column.maxLength !== undefined &&
  typeof value === "string" &&
  Array.from(value.trim()).length > column.maxLength;

/** A text short enough to share its line with another. */
const shortText = (item: { type: string; maxLength?: number }) =>
  item.type === "text" && (item.maxLength ?? 200) <= 40;

/** Half a line does for it: a short text, a number, an amount. */
const halfLine = (column: Column) =>
  column.type === "integer" || column.type === "money" || shortText(column);

/** A card's lines: a column each, two short ones running side by side. */
function linesOf(columns: readonly Column[]) {
  const lines: Column[][] = [];
  for (const column of columns) {
    const last = lines.at(-1);
    if (last?.length === 1 && last.every(halfLine) && halfLine(column))
      last.push(column);
    else lines.push([column]);
  }
  return lines;
}

/** What explain() or the form warns of: amber, shown, stopping no one. */
function Warning({
  id,
  className,
  children,
}: {
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span id={id} className={cn("block text-warning", className)}>
      <TriangleAlert
        aria-hidden="true"
        className="mr-1 inline size-3.5 align-[-0.15em]"
      />
      {children}
    </span>
  );
}

/** One column of a card: its name, its control, a time's warning under it. */
function CardCell({
  column,
  id,
  label,
  value,
  onChange,
  disabled,
  invalid,
  early,
  onEnter,
  onLeave,
}: {
  column: Column;
  id: string;
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
  invalid: boolean;
  /** A time not later than the row above's: what is said of it. */
  early: string | null;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const warning = useId();
  const max = column.type === "textarea" ? column.maxLength : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3 text-xs text-ink-3">
        <label htmlFor={id} className="min-w-0 truncate">
          {column.label}
          {column.required === false && "（选填）"}
        </label>
        {max !== undefined && (
          <span className="shrink-0">{counter(shown(value, "text"), max)}</span>
        )}
      </div>
      {column.type === "textarea" ? (
        <TextArea
          id={id}
          grow
          rows={2}
          value={shown(value, "text")}
          disabled={disabled}
          invalid={invalid}
          aria-label={label}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : column.type === "time" ? (
        <TimeInput
          id={id}
          value={value}
          disabled={disabled}
          invalid={invalid}
          label={label}
          warning={early === null ? undefined : warning}
          onEnter={onEnter}
          onLeave={onLeave}
          onChange={onChange}
        />
      ) : (
        <CellInput
          column={column}
          id={id}
          value={value}
          disabled={disabled}
          invalid={invalid}
          label={label}
          onChange={onChange}
        />
      )}
      {column.type === "time" && (
        <Reveal show={early !== null}>
          <Warning id={warning} className="text-xs">
            {early}
          </Warning>
        </Reveal>
      )}
    </div>
  );
}

type Row = Record<string, unknown>;

/**
 * A table's rows as cards, each named by the table and its number. Its 时间
 * column goes on by itself (§7): once the first two rows have theirs, those
 * still empty below, then each row added.
 */
function TableCards({
  item,
  id,
  rows,
  empty,
  onChange,
  disabled,
  invalid,
}: {
  item: Table;
  id: string;
  rows: Row[];
  empty: () => Row;
  onChange: (rows: Row[]) => void;
  disabled: boolean;
  /** The table is wrong: a cell still to fill, or too long, is marked. */
  invalid: boolean;
}) {
  const time = item.columns.find((column) => column.type === "time")?.key;
  // Filled as the first two come to say how the rest go, not whenever they
  // do: a time cleared since stays empty. And only as one leaves the field:
  // while it is typed it is another time at each digit (20:03 before 20:30).
  const said = useRef(false);
  const visited = useRef<number | null>(null);
  const arrive = (index: number) => {
    // A focus sent again with no blur between is the same visit: what was
    // typed since is not what they said as one came to it.
    if (visited.current === index) return;
    visited.current = index;
    said.current = time !== undefined && timesSet(rows, time);
  };
  const leave = () => {
    visited.current = null;
    if (time === undefined || said.current || !timesSet(rows, time)) return;
    said.current = true;
    const filled = withTimes(rows, time);
    if (filled.some((row, index) => row !== rows[index])) onChange(filled);
  };
  const { box, removing } = useRowRemoval(rows.length);
  return (
    <div
      id={id}
      ref={box}
      tabIndex={-1}
      className="grid grid-cols-[minmax(0,1fr)] gap-2 outline-none"
    >
      {rows.map((row, index) => {
        const name = `${item.label} ${index + 1}`;
        return (
          // As Rows: their place is it.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          <Squircle key={index} radius={radius.card}>
            <fieldset
              aria-label={name}
              className="grid min-w-0 gap-3 bg-fill px-3.5 pt-2 pb-3.5"
            >
              <div className="-mr-2 flex min-h-9 items-center justify-between gap-2">
                <span className="min-w-0 truncate text-sm font-medium text-ink">
                  {name}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`删掉${name}`}
                  data-remove=""
                  disabled={disabled}
                  onClick={() => {
                    removing();
                    onChange(rows.filter((_, place) => place !== index));
                  }}
                >
                  <X />
                </Button>
              </div>
              {linesOf(item.columns).map((line) => (
                <div
                  key={line[0]?.key}
                  className={cn(
                    "grid gap-3",
                    line.length === 2 && "grid-cols-2",
                  )}
                >
                  {line.map((column) => {
                    const value = row?.[column.key];
                    return (
                      <CardCell
                        key={column.key}
                        column={column}
                        id={`${id}-${index}-${column.key}`}
                        label={`第 ${index + 1} 行的${column.label}`}
                        value={value}
                        disabled={disabled}
                        invalid={
                          invalid &&
                          ((column.required !== false && blank(value)) ||
                            overlong(column, value))
                        }
                        early={
                          column.key === time
                            ? earlyWords(rows, index, time)
                            : null
                        }
                        onEnter={() => arrive(index)}
                        onLeave={leave}
                        onChange={(cell) =>
                          onChange(
                            rows.map((other, place) =>
                              place === index
                                ? { ...other, [column.key]: cell }
                                : other,
                            ),
                          )
                        }
                      />
                    );
                  })}
                </div>
              ))}
            </fieldset>
          </Squircle>
        );
      })}
      <AddButton
        label="加一行"
        disabled={disabled}
        onClick={() =>
          onChange([
            ...rows,
            time === undefined
              ? empty()
              : { ...empty(), [time]: nextTime(rows, time) },
          ])
        }
      />
    </div>
  );
}

/** 选项联动 (judge-square §3): what choosing `value` of a choice sets. */
export function setBy(
  item: JudgeParam,
  value: unknown,
  params: readonly JudgeParam[],
) {
  if (item.type !== "choice") return [];
  const chosen = item.options.find((option) => option.value === value);
  return Object.entries(chosen?.set ?? {}).filter(([key]) =>
    params.some((other) => other.key === key),
  );
}

/** One declared item's control. */
function ParamControl({
  item,
  id,
  value,
  onChange,
  disabled,
  invalid,
}: {
  item: JudgeParam;
  id: string;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
  invalid: boolean;
}) {
  switch (item.type) {
    case "text":
      return (
        <TextInput
          id={id}
          value={shown(value, "text")}
          disabled={disabled}
          invalid={invalid}
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case "url":
      // 地址 (docs/judge-address-design.md §4): put as it is kept, ending
      // in /, once left; what is wrong is said under it as it is typed.
      return (
        <TextInput
          id={id}
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          placeholder="https://…"
          value={shown(value, "text")}
          disabled={disabled}
          invalid={invalid}
          onChange={(event) => onChange(event.target.value)}
          onBlur={() => {
            const read = readAddress(value);
            if ("address" in read && read.address !== value)
              onChange(read.address);
          }}
        />
      );
    case "textarea":
      return (
        <TextArea
          id={id}
          value={shown(value, "text")}
          disabled={disabled}
          invalid={invalid}
          rows={3}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case "integer":
    case "money":
      return (
        <NumberInput
          id={id}
          type={item.type}
          value={value}
          disabled={disabled}
          invalid={invalid}
          onChange={onChange}
        />
      );
    case "time":
      return (
        <TimeInput
          id={id}
          value={value}
          disabled={disabled}
          invalid={invalid}
          onChange={onChange}
        />
      );
    case "choice":
      return item.options.length <= 4 ? (
        <div id={id} tabIndex={-1} className="outline-none">
          <Segmented
            label={item.label}
            value={typeof value === "string" ? value : ""}
            options={item.options.map((option) => ({
              value: option.value,
              label: option.label,
            }))}
            disabled={disabled}
            onChange={onChange}
          />
        </div>
      ) : (
        <select
          id={id}
          className="field h-11 px-3.5 text-base text-ink"
          value={typeof value === "string" ? value : ""}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">请选择</option>
          {item.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    case "list": {
      const items = Array.isArray(value) ? (value as unknown[]) : [];
      return (
        <div id={id} tabIndex={-1} className="outline-none">
          <Rows
            count={items.length}
            add={() => onChange([...items, ""])}
            remove={(index) =>
              onChange(items.filter((_, place) => place !== index))
            }
            addLabel="加一项"
            disabled={disabled}
          >
            {(index) => (
              <TextInput
                value={shown(items[index], "text")}
                disabled={disabled}
                aria-label={`${item.label} 第 ${index + 1} 项`}
                autoComplete="off"
                onChange={(event) =>
                  onChange(
                    items.map((entry, place) =>
                      place === index ? event.target.value : entry,
                    ),
                  )
                }
              />
            )}
          </Rows>
        </div>
      );
    }
    case "table": {
      const rows = Array.isArray(value) ? (value as Row[]) : [];
      const empty = () =>
        Object.fromEntries(item.columns.map((column) => [column.key, null]));
      if (inCards(item))
        return (
          <TableCards
            item={item}
            id={id}
            rows={rows}
            empty={empty}
            disabled={disabled}
            invalid={invalid}
            onChange={onChange}
          />
        );
      return (
        <div id={id} tabIndex={-1} className="grid gap-1.5 outline-none">
          {rows.length > 0 && <ColumnNames columns={item.columns} />}
          <Rows
            count={rows.length}
            add={() => onChange([...rows, empty()])}
            remove={(index) =>
              onChange(rows.filter((_, place) => place !== index))
            }
            addLabel="加一行"
            disabled={disabled}
          >
            {(index) => (
              <div
                className="grid gap-2"
                style={{
                  gridTemplateColumns: `repeat(${item.columns.length}, minmax(0, 1fr))`,
                }}
              >
                {item.columns.map((column) => (
                  <CellInput
                    key={column.key}
                    column={column}
                    id={`${id}-${index}-${column.key}`}
                    value={rows[index]?.[column.key]}
                    disabled={disabled}
                    label={`第 ${index + 1} 行的${column.label}`}
                    onChange={(cell) =>
                      onChange(
                        rows.map((row, place) =>
                          place === index
                            ? { ...row, [column.key]: cell }
                            : row,
                        ),
                      )
                    }
                  />
                ))}
              </div>
            )}
          </Rows>
        </div>
      );
    }
    default:
      return null;
  }
}

/** A table's column names, over its rows. */
function ColumnNames({ columns }: { columns: Column[] }) {
  return (
    <div
      aria-hidden="true"
      className="grid gap-2 pr-10 text-xs text-ink-3"
      style={{
        gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`,
      }}
    >
      {columns.map((column) => (
        <span key={column.key} className="truncate px-1">
          {column.label}
        </span>
      ))}
    </div>
  );
}

/** 怎么填 ↗ (docs/judge-address-design.md §3): the item's guide, in a new tab. */
function Guide({ item }: { item: JudgeParam }) {
  if (!item.guide) return null;
  return (
    <a
      href={item.guide}
      target="_blank"
      rel="noreferrer"
      className="text-accent-ink hover:underline"
    >
      怎么填 ↗
    </a>
  );
}

/** An item's hint, then what more it says, a line each. */
function hintLines(...lines: ReactNode[]) {
  const shownLines = lines.filter(Boolean);
  if (shownLines.length === 0) return undefined;
  return (
    <>
      {shownLines.map((line, index) => (
        // The lines are fixed for the item: their place is it.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        <span key={index} className="block">
          {line}
        </span>
      ))}
    </>
  );
}

/**
 * 密钥 (docs/judge-key-design.md §3): a password box, or 已填写 once one is
 * kept (never shown again) with 换一个; what it is and where it goes under
 * it. It may change after opening too.
 */
function KeyField({
  item,
  params,
  id,
  error,
  filled,
  typed,
  onType,
}: {
  item: Extract<JudgeParam, { type: "key" }>;
  params: readonly JudgeParam[];
  id: string;
  error: string | undefined;
  filled: boolean;
  typed: string | undefined;
  onType: (key: string, value: string | null) => void;
}) {
  const kept = filled && typed === undefined;
  // To an 地址参数 (docs/judge-address-design.md §4): the one filled above.
  const to =
    typeof item.to === "string"
      ? item.to
      : `你填的${addressLabel(params, item.to.param)}`;
  return (
    <div className="grid min-w-0 gap-1.5">
      <Field
        label={
          <span className="inline-flex items-center gap-1.5">
            {item.label}
            {item.required === false && (
              <span className="text-ink-3">（选填）</span>
            )}
            <ParamTags item={item} params={params} />
          </span>
        }
        htmlFor={kept ? undefined : id}
        hint={hintLines(
          item.hint,
          <>
            只会发给{typeof item.to === "string" && " "}
            <span className="break-all">{to}</span>
            ，判定器的代码读不到。保存后不再显示，红包结束后删除。调用产生的费用算在这个密钥的账户上。
          </>,
          item.guide && <Guide item={item} />,
        )}
        error={error}
      >
        {kept ? (
          <div
            id={id}
            tabIndex={-1}
            className="flex h-11 items-center gap-3 outline-none"
          >
            <span className="text-sm text-ink-2">已填写</span>
            <Button size="xs" onClick={() => onType(item.key, "")}>
              换一个
            </Button>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            <SecretInput
              id={id}
              placeholder="填你自己的密钥"
              className="min-w-0 flex-1"
              value={typed ?? ""}
              invalid={Boolean(error)}
              onChange={(event) => onType(item.key, event.target.value)}
            />
            {filled && (
              <Button
                size="xs"
                variant="quiet"
                onClick={() => onType(item.key, null)}
              >
                不换了
              </Button>
            )}
          </div>
        )}
      </Field>
    </div>
  );
}

/**
 * The params form: each item with its name and line as the code wrote
 * them, short ones two to a row, each tagged with when it is shown (结束后
 * 公开, or a 密钥's 不公开).
 */
export function ParamsFields({
  params,
  only,
  values,
  onChange,
  errorsOf,
  locked,
  keys,
  network = null,
  ownId,
  idPrefix = "hb-param-",
  explanation = null,
  explaining = false,
}: {
  params: JudgeParam[];
  /**
   * Draw these alone: beside a page that fills the others (params-page.tsx),
   * the 密钥 and 地址, and the summary under them.
   */
  only?: (item: JudgeParam) => boolean;
  values: Values;
  onChange: (key: string, value: unknown) => void;
  /** Its problems: the first shows under it, a table's cards list them all. */
  errorsOf: (key: string) => string[];
  locked: boolean;
  /**
   * 密钥 (docs/judge-key-design.md §3): those kept, what is typed, and
   * typing (null: keep the one kept). Without it they are left out (试一试
   * never goes online).
   */
  keys?: {
    filled: readonly string[];
    typed: Readonly<Record<string, string>>;
    onType: (key: string, value: string | null) => void;
  };
  /** Its 联网, for what an 地址参数 is asked for. */
  network?: readonly JudgeNetworkEntry[] | null;
  /**
   * The sender's LINUX DO 数字 ID, under an 地址参数 (a service they deploy
   * is told it, docs/judge-address-design.md §4); none in 试一试.
   */
  ownId?: string;
  /**
   * The form's own ids (its problems go to them) unless another place
   * shows these too: the 判定器页's 试一试, beside the form while the pages
   * change.
   */
  idPrefix?: string;
  /**
   * What explain() last said of these params (§3.3, 填表试算): a line under
   * an item in place of its hint, a warning there, a summary under all;
   * null while it has said nothing (or has no explain).
   */
  explanation?: JudgeExplanation | null;
  /** The params are being asked about: what it said sweeps till it answers. */
  explaining?: boolean;
}) {
  const short = (item: JudgeParam) =>
    item.type === "integer" ||
    item.type === "money" ||
    item.type === "time" ||
    shortText(item);
  // 看情况显示 (§3.2): the items shown for these values.
  const shown = shownParams(params, values);
  const visible = params.filter(
    (item) =>
      shown.has(item.key) &&
      (item.type !== "key" || keys) &&
      (!only || only(item)),
  );
  const which = visible.map((item) => item.key).join(" ");
  const grid = useHeightTween(which);
  // explain()'s line for an item, else what it wrote: a warning (amber,
  // shown, stopping no one) before a computed line.
  const lineOf = (item: JudgeParam, written: ReactNode) => {
    const warning = explanation?.warnings[item.key];
    const computed = explanation?.hints[item.key];
    if (warning)
      return (
        <Warning className={explaining ? "loading-sheen" : undefined}>
          {warning}
        </Warning>
      );
    if (computed)
      return (
        <span className={cn("block", explaining && "loading-sheen")}>
          {computed}
        </span>
      );
    return written;
  };
  const summary = explanation?.summary ?? [];
  // It warns of one drawn elsewhere: said here, by its name.
  const elsewhere = only
    ? params.filter(
        (item) =>
          shown.has(item.key) && !only(item) && explanation?.warnings[item.key],
      )
    : [];
  return (
    <div className="@container/params flex flex-col gap-4">
      <div
        ref={grid}
        className="relative grid gap-4 empty:hidden @min-[30rem]/params:grid-cols-2"
      >
        <AnimatePresence initial={false} mode="popLayout">
          {visible.map((item) => {
            const errors = errorsOf(item.key);
            const error = errors[0];
            const cards = inCards(item);
            const wide = item.type === "switch" || !short(item);
            return (
              <ParamCell
                key={item.key}
                which={which}
                className={cn(
                  "min-w-0",
                  wide && "@min-[30rem]/params:col-span-2",
                )}
              >
                {(() => {
                  if (item.type === "key")
                    return keys ? (
                      <KeyField
                        item={item}
                        params={params}
                        id={`${idPrefix}${item.key}`}
                        error={error}
                        filled={keys.filled.includes(item.key)}
                        typed={keys.typed[item.key]}
                        onType={keys.onType}
                      />
                    ) : null;
                  const label = (
                    <span className="inline-flex items-center gap-1.5">
                      {item.label}
                      {item.required === false && (
                        <span className="text-ink-3">（选填）</span>
                      )}
                      <ParamTags item={item} params={params} />
                    </span>
                  );
                  // 地址 (docs/judge-address-design.md §4): what it is asked for,
                  // that it is shown, and who the sender is to a service they deploy.
                  const more =
                    item.type === "url"
                      ? [
                          `${
                            (network ?? []).some(
                              (entry) =>
                                typeof entry !== "string" &&
                                "param" in entry &&
                                entry.param === item.key,
                            )
                              ? "判定器会请求这个地址，"
                              : ""
                          }领的人看得到它。开放后不能改。`,
                          ownId &&
                            `你的 LINUX DO 数字 ID 是 ${ownId}，部署说明里要填 ID 时就填这个。`,
                        ]
                      : hasTimes([item])
                        ? ["时间按这台设备的时区。"]
                        : [];
                  if (item.type === "switch")
                    return (
                      <div
                        id={`${idPrefix}${item.key}`}
                        tabIndex={-1}
                        className="outline-none"
                      >
                        <Switch
                          label={label}
                          description={
                            error ??
                            hintLines(
                              lineOf(item, item.hint),
                              item.guide && <Guide item={item} />,
                            )
                          }
                          checked={values[item.key] === true}
                          disabled={locked}
                          onChange={(checked) => onChange(item.key, checked)}
                        />
                      </div>
                    );
                  // 选项联动 (judge-square §3): the chosen option's own hint, and
                  // the params it sets, set as it is chosen.
                  const chosen =
                    item.type === "choice"
                      ? item.options.find(
                          (option) => option.value === values[item.key],
                        )
                      : undefined;
                  return (
                    <Field
                      label={label}
                      htmlFor={
                        item.type === "list" || item.type === "table"
                          ? undefined
                          : `${idPrefix}${item.key}`
                      }
                      hint={hintLines(
                        lineOf(item, chosen?.hint ?? item.hint),
                        ...more,
                        item.guide && <Guide item={item} />,
                      )}
                      error={cards ? hintLines(...errors) : error}
                      noteAbove={cards}
                    >
                      <ParamControl
                        item={item}
                        id={`${idPrefix}${item.key}`}
                        value={values[item.key]}
                        disabled={locked}
                        invalid={Boolean(error)}
                        onChange={(value) => {
                          onChange(item.key, value);
                          for (const [key, next] of setBy(item, value, params))
                            onChange(key, next);
                        }}
                      />
                    </Field>
                  );
                })()}
              </ParamCell>
            );
          })}
        </AnimatePresence>
      </div>
      <Reveal show={elsewhere.length > 0}>
        <div
          className={cn("grid gap-1 text-sm", explaining && "loading-sheen")}
        >
          {elsewhere.map((item) => (
            <Warning key={item.key}>
              {item.label}：{explanation?.warnings[item.key]}
            </Warning>
          ))}
        </div>
      </Reveal>
      <Reveal show={summary.length > 0}>
        {/* A fill box: the squircle every surface has (04), the callout's
            radius (sweep 2026-11-21). */}
        <Squircle radius={radius.callout}>
          <div
            className={cn(
              "bg-fill px-3 py-2 text-sm text-ink-2",
              explaining && "loading-sheen",
            )}
          >
            {summary.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </Squircle>
      </Reveal>
    </div>
  );
}

/**
 * One item of the params grid: as items show and hide (§3.2) it fades in
 * or out in its place, and the others slide to theirs — measured only when
 * the items shown change, not as values are typed.
 */
function ParamCell({
  ref,
  which,
  className,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  which: string;
  className?: string;
  children: ReactNode;
}) {
  const reduced = useReducedMotionPref();
  return (
    <motion.div
      ref={ref}
      layout={reduced ? false : "position"}
      layoutDependency={which}
      className={className}
      initial={{ opacity: 0 }}
      animate={{
        opacity: 1,
        transition: { duration: durations.crossFade, ease },
      }}
      exit={{
        opacity: 0,
        transition: { duration: durations.crossFade, ease },
      }}
      transition={{ layout: { duration: durations.reveal, ease } }}
    >
      {children}
    </motion.div>
  );
}

/**
 * The params grid's height eases to the new one as items show and hide
 * (Swap's way, without remounting what is in it): `which` names the items.
 */
function useHeightTween(which: string) {
  const reduced = useReducedMotionPref();
  const surface = useRef<HTMLDivElement>(null);
  const height = useRef<number | null>(null);
  const shownWhich = useRef(which);
  const running = useRef<AnimationPlaybackControls | null>(null);
  useLayoutEffect(() => {
    const element = surface.current;
    if (!element) return;
    height.current = element.offsetHeight;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.borderBoxSize?.[0];
      height.current = box ? box.blockSize : element.offsetHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const element = surface.current;
    if (!element || shownWhich.current === which) return;
    shownWhich.current = which;
    const from = height.current ?? element.offsetHeight;
    running.current?.stop();
    element.style.height = "";
    const to = element.offsetHeight;
    if (reduced || Math.abs(from - to) < 1) return;
    element.style.height = `${from}px`;
    element.style.overflow = "clip";
    running.current = animate(
      element,
      { height: [`${from}px`, `${to}px`] },
      {
        duration: durations.reveal,
        ease,
        onComplete: () => {
          element.style.height = "";
          element.style.overflow = "";
        },
      },
    );
  }, [which, reduced]);
  return surface;
}

/**
 * The values a version's params start from: those still declared as they
 * were, the rest their defaults (§14.4: changing versions keeps what fits),
 * or what the option chosen to start with sets (选项联动, judge-square §3;
 * the two agree where both are written).
 */
export function paramsFor(params: JudgeParam[], current: Values): Values {
  const next: Values = {};
  // 密钥 are never among the params (docs/judge-key-design.md).
  for (const item of params)
    if (item.type === "key") continue;
    else if (Object.hasOwn(current, item.key))
      next[item.key] = current[item.key];
    else if ("default" in item && item.default !== undefined)
      next[item.key] = item.default;
    else if (item.type === "list" || item.type === "table") next[item.key] = [];
  for (const item of params) {
    if (item.type !== "choice" || Object.hasOwn(current, item.key)) continue;
    const set = item.options.find(
      (option) => option.value === item.default,
    )?.set;
    for (const [key, value] of Object.entries(set ?? {}))
      if (
        !Object.hasOwn(current, key) &&
        params.some((other) => other.key === key)
      )
        next[key] = value;
  }
  return next;
}
