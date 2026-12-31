import type { AdminSettingKind } from "@hb/contracts";
import { formatCount, ungroupDigits } from "@hb/contracts";
import type { UseQueryResult } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Check } from "lucide-react";
import {
  createContext,
  type FormEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { refused } from "../../../lib/activities";
import { useSettingsSaved } from "../../../lib/admin-settings";
import { cn } from "../../../lib/cn";
import { haptic } from "../../../lib/haptics";
import { clockLabel } from "../../../lib/roster-time";
import { useIdentity } from "../../../lib/session";
import { inputAmount, minorOf } from "../../../lib/units";
import { ActionBar } from "../../hongbao-form/action-bar";
import { Panel } from "../../page/page";
import { Bone, ResultLoad, resultOf } from "../../page/page-state";
import { useWindowInfo } from "../../shell/window-info";
import { Button } from "../../ui/button";
import { MoreLink } from "../../ui/button-link";
import { ChoiceCards, Field, Switch, TextInput } from "../../ui/field";
import { fishText } from "../../ui/fish";
import { MorphLabel } from "../../ui/morph-label";
import { Reveal, RevealInline } from "../../ui/reveal";

// What every group of 网站设置 is made of (redesign/07 §10): its fields, the
// form that saves them against the version read, the bar with 保存 and what
// was changed lately. The groups themselves are in admin-settings.tsx.

/**
 * The group a form is in, from the page. One not shown stays mounted, so
 * what was typed in it stays; its bar goes, as only one can stick. `unsaved`
 * tells the page of changes not saved: the group is marked, and leaving
 * asks once for all of them.
 */
export const SettingsPartContext = createContext<{
  shown: boolean;
  unsaved: (on: boolean) => void;
}>({ shown: true, unsaved: () => {} });

/** While `on`, this group has changes not saved. */
export function useUnsaved(on: boolean) {
  const { unsaved } = useContext(SettingsPartContext);
  const tell = useRef(unsaved);
  tell.current = unsaved;
  useEffect(() => {
    if (!on) return;
    tell.current(true);
    return () => tell.current(false);
  }, [on]);
}

type Value = boolean | number;
type Typed = boolean | string;

/** A setting: a switch, one of a few, a whole number, or an amount in 🐟. */
export type SettingField<K extends string> = { key: K; label: string } & (
  | { kind: "switch" }
  /** Kept as the number of the one chosen. */
  | {
      kind: "choice";
      options: readonly { title: string; description: string }[];
    }
  | {
      kind: "whole" | "fish";
      suffix: string;
      min: number;
      max: number;
      hint?: string;
    }
);

type Settings<K extends string> = Record<K, Value> & { version: number };

/**
 * A saved value; one a server before it does not send is off, or the first
 * of a few.
 */
const savedAt = <K extends string>(
  settings: Settings<K>,
  field: SettingField<K>,
) =>
  field.kind === "switch"
    ? settings[field.key] === true
    : field.kind === "choice"
      ? (settings[field.key] ?? 0)
      : settings[field.key];

function typedOf(field: SettingField<string>, value: Value): Typed {
  if (field.kind === "switch") return value === true;
  return field.kind === "fish" ? inputAmount(Number(value)) : String(value);
}

/** What was typed as a value, or null while it is not one. */
function readTyped(field: SettingField<string>, typed: Typed): Value | null {
  if (field.kind === "switch") return typed === true;
  if (field.kind === "choice") return Number(typed);
  const text = ungroupDigits(String(typed).trim());
  const value =
    field.kind === "fish"
      ? minorOf(text)
      : /^\d+$/.test(text)
        ? Number(text)
        : null;
  return value !== null && value >= field.min && value <= field.max
    ? value
    : null;
}

/** A value in words: 开, 12%, 5 秒, 500.00 🐟. */
function inWords(field: SettingField<string>, value: Value) {
  if (field.kind === "switch") return value ? "开" : "关";
  if (field.kind === "choice")
    return field.options[Number(value)]?.title ?? String(value);
  if (field.suffix === "%") return `${value}%`;
  return `${field.kind === "fish" ? fishText(Number(value)) : formatCount(Number(value))} ${field.suffix}`;
}

function rangeWords(field: SettingField<string>) {
  if (field.kind === "switch" || field.kind === "choice") return "";
  return field.kind === "fish"
    ? `请填 ${fishText(field.min)}–${fishText(field.max)}，最多两位小数`
    : `请填 ${formatCount(field.min)}–${formatCount(field.max)} 的整数`;
}

export type SettingsForm<K extends string> = ReturnType<
  typeof useSettingsForm<K, Settings<K>>
>;

/**
 * A group's form: `fields` are its own of `saved`, which may hold others'
 * too (🐟额's one row is three groups). What is typed is kept field by
 * field, and compared by value: put back as it was, there is nothing to
 * save, and the form follows what is saved again.
 *
 * A save is checked against the version typing started from. Someone who
 * saved first in this group is not overwritten: the 站长 is told what it is
 * now and saves again. A version that only moved on elsewhere (another
 * group's save) is nothing to ask about.
 */
export function useSettingsForm<
  K extends string,
  S extends Settings<K> = Settings<K>,
>({
  saved,
  fields,
  save,
  reread,
  check,
}: {
  saved: S;
  fields: readonly SettingField<K>[];
  /** Everything as it should be, `version` the one it was read at. */
  save: (next: S) => Promise<unknown>;
  /** Reads again, past any cache; null when that failed too. */
  reread: () => Promise<S | null>;
  /** What two fields together get wrong, by field. */
  check?: (next: Record<K, Value>) => Partial<Record<K, string>>;
}) {
  const identity = useIdentity();
  const settled = useSettingsSaved();
  /** What was typed, over what the form showed as it was. */
  const [edits, setEdits] = useState<{
    base: S;
    draft: Partial<Record<K, Typed>>;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 2400);
    return () => window.clearTimeout(timer);
  }, [done]);

  const moved = (from: S, to: S) =>
    fields.filter((field) => savedAt(from, field) !== savedAt(to, field));
  const draft: Partial<Record<K, Typed>> = edits?.draft ?? {};
  // Saved elsewhere since: what was typed is against what it began from,
  // until it is saved. With nothing changed there is nothing to hold.
  const shown =
    edits &&
    moved(edits.base, saved).length > 0 &&
    fields.some((field) => {
      const text = draft[field.key];
      return (
        text !== undefined &&
        readTyped(field, text) !== savedAt(edits.base, field)
      );
    })
      ? edits.base
      : saved;

  const typed = (field: SettingField<K>): Typed =>
    draft[field.key] ?? typedOf(field, savedAt(shown, field));
  const values = fields.map((field) => ({
    field,
    value: readTyped(field, typed(field)),
  }));
  const valid = values.every(({ value }) => value !== null);
  /** What is typed; a field that is not a value yet, as saved. */
  const next = Object.fromEntries(
    values.map(({ field, value }) => [
      field.key,
      value ?? savedAt(shown, field),
    ]),
  ) as Record<K, Value>;
  const crossed: Partial<Record<K, string>> = valid
    ? (check?.(next) ?? {})
    : {};
  const ok = valid && Object.keys(crossed).length === 0;
  const changes = values.filter(
    ({ field, value }) =>
      draft[field.key] !== undefined && value !== savedAt(shown, field),
  );
  const changed = changes.length > 0;
  useUnsaved(changed && !busy);

  const reset = () => {
    setEdits(null);
    setError(null);
  };
  // 震动反馈: felt as it answers.
  const fail = (message: string) => {
    haptic("error");
    setError(message);
  };
  const finish = () => {
    haptic("success");
    setError(null);
    // Typed since 保存 was pressed: those are kept, over what is saved now.
    setEdits((current) => {
      const later = Object.fromEntries(
        Object.entries(current?.draft ?? {}).filter(
          ([key, value]) => value !== draft[key as K],
        ),
      ) as Partial<Record<K, Typed>>;
      return Object.keys(later).length > 0
        ? { base: { ...shown, ...next }, draft: later }
        : null;
    });
    setDone(true);
    settled();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!changed || !ok || busy) return;
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      // Twice at most: once more when only another group had moved on.
      for (let against = shown, again = true; ; again = false) {
        try {
          await save({ ...against, ...next });
          finish();
          return;
        } catch (failure) {
          const answered = refused(failure);
          if (answered && failure.status !== 409) {
            if (failure.status === 401 || failure.status === 403) {
              // Signed out, or no longer an admin: the page follows the
              // session once it is read again.
              void identity.retry();
              fail("保存没有完成：登录状态已变化，设置没有改。");
            } else
              fail(
                failure.status === 429
                  ? "尝试过于频繁，请稍后再试。"
                  : (failure.issues[0]?.message ?? failure.message),
              );
            return;
          }
          // Someone saved first, or the answer was lost: what is saved now.
          const fresh = await reread();
          if (!fresh) {
            fail(
              answered
                ? "保存没有完成：设置刚在别处改过，但没能读到新的内容。稍后刷新页面再保存。"
                : "保存结果未知：网络或服务出了问题。稍后刷新，看看是否已经生效。",
            );
            return;
          }
          if (
            changes.every(
              ({ field }) => savedAt(fresh, field) === next[field.key],
            )
          ) {
            // Saved after all (the answer was lost on the way back), or as
            // asked by someone else.
            finish();
            return;
          }
          // The fields typed in stay; the others follow this version.
          const elsewhere = moved(against, fresh);
          if (elsewhere.length === 0) {
            if (answered && again) {
              against = fresh;
              continue;
            }
            fail(
              "保存没有完成：网络或服务出了问题，设置没有改。可以再试一次。",
            );
            return;
          }
          setEdits((current) => ({
            base: fresh,
            draft: current?.draft ?? draft,
          }));
          fail(
            `保存没有完成：这里刚在别处改过，现在是${elsewhere
              .map(
                (field) =>
                  `${field.label} ${inWords(field, savedAt(fresh, field))}`,
              )
              .join("、")}。你的输入还在，确认后再保存一次。`,
          );
          return;
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return {
    fields,
    field: (key: K) => fields.find((field) => field.key === key),
    typed: (key: K) => {
      const field = fields.find((item) => item.key === key);
      return field ? typed(field) : false;
    },
    /** A setting as typed (as saved while it is not a value). */
    now: (key: K) => next[key],
    set: (key: K, value: Typed) => {
      const now: Partial<Record<K, Typed>> = { ...draft, [key]: value };
      // All of it just as it was: nothing typed is left. Not while it is
      // being saved: back to how it was is a change by then.
      if (
        !busy &&
        shown === saved &&
        fields.every(
          (field) =>
            now[field.key] === undefined ||
            now[field.key] === typedOf(field, savedAt(saved, field)),
        )
      )
        reset();
      else setEdits({ base: shown, draft: now });
      setDone(false);
    },
    problem: (key: K) => {
      const field = values.find((item) => item.field.key === key);
      if (!field) return null;
      return field.value === null
        ? rangeWords(field.field)
        : (crossed[key] ?? null);
    },
    changes: changes.map(({ field, value }) => ({
      name: field.label,
      text: `${field.label} ${inWords(field, savedAt(shown, field))} → ${value === null ? "…" : inWords(field, value)}`,
    })),
    changed,
    ok,
    busy,
    done,
    error,
    reset,
    submit,
  };
}

/** What a form and its bar need to know, whichever hook keeps it. */
type Saving = {
  changed: boolean;
  ok: boolean;
  busy: boolean;
  done: boolean;
  error: string | null;
  /** Each change: what it is of, and in words (转出 开 → 关). */
  changes: { name: string; text: string }[];
  reset: () => void;
  submit: (event: FormEvent) => void;
};

/**
 * A group's fields on their panel, and 保存 in a bar under them. With
 * something changed it is at the window's foot, in reach wherever the page
 * is scrolled to, and says what would change; with nothing to save or say it
 * stays under the fields, over none of them.
 */
export function SettingsFormBody({
  form,
  save = "保存设置",
  done = "已保存，马上生效",
  children,
}: {
  form: Saving;
  save?: string;
  done?: string;
  children: ReactNode;
}) {
  const { shown } = useContext(SettingsPartContext);
  const { roomy } = useWindowInfo();
  const { changed, ok, busy, error, changes } = form;
  const saveRef = useRef<HTMLButtonElement>(null);
  const saved = form.done && !changed;
  const count = `改了 ${changes.length} 项`;
  // A phone has room for one change, or the first one's name.
  const brief =
    changes.length > 1
      ? `${changes[0]?.name}等 ${changes.length} 项`
      : (changes[0]?.text ?? count);
  const line =
    error ??
    (saved
      ? done
      : !changed
        ? "没有改动"
        : !ok
          ? `${count}，填对后才能保存`
          : roomy
            ? `${count}：${changes.map(({ text }) => text).join("、")}`
            : brief);
  return (
    <form className="flex flex-col gap-3" onSubmit={form.submit} noValidate>
      <Panel className="flex flex-col gap-4 p-5">{children}</Panel>
      {shown && (
        <ActionBar
          floats={changed || busy || saved || error !== null}
          left={
            <p
              role={error ? "alert" : "status"}
              className={cn(
                "text-sm",
                error ? "text-danger" : saved ? "text-success" : "text-ink-3",
              )}
            >
              <MorphLabel fit={false}>
                {saved ? (
                  <span className="inline-flex items-center gap-1">
                    <Check className="size-4 shrink-0" aria-hidden="true" />
                    {line}
                  </span>
                ) : (
                  <span className={error ? undefined : "line-clamp-2"}>
                    {line}
                  </span>
                )}
              </MorphLabel>
            </p>
          }
        >
          <RevealInline show={changed && !busy}>
            <Button
              variant="quiet"
              size="sm"
              onClick={() => {
                form.reset();
                // It goes away with the changes: focus to 保存.
                saveRef.current?.focus();
              }}
            >
              撤销修改
            </Button>
          </RevealInline>
          <Button
            ref={saveRef}
            type="submit"
            variant="primary"
            size="sm"
            // Focusable while it waits: a disabled button drops focus.
            aria-disabled={!changed || !ok || busy || undefined}
            data-disabled={!changed || !ok || undefined}
          >
            {busy ? "正在保存…" : save}
          </Button>
        </ActionBar>
      )}
    </form>
  );
}

/**
 * One switch. `under`: it only means something with the one above, and
 * stands in under it. `waiting`: why it does nothing for now, said while it
 * is on.
 */
export function SettingSwitch<K extends string>({
  form,
  name,
  description,
  under = false,
  waiting,
}: {
  form: SettingsForm<K>;
  name: K;
  description: ReactNode;
  under?: boolean;
  waiting?: string | null | false;
}) {
  const on = form.typed(name) === true;
  const last = useRef("");
  if (waiting) last.current = waiting;
  return (
    <div className={cn("flex flex-col", under && "pl-4")}>
      <Switch
        label={form.field(name)?.label}
        description={description}
        checked={on}
        onChange={(next) => form.set(name, next)}
      />
      <Reveal show={on && Boolean(waiting)}>
        <p className="pt-0.5 pr-14 text-xs text-warning">
          {waiting || last.current}
        </p>
      </Reveal>
    </div>
  );
}

/** One of a few, each with a line on what it lets through. */
export function SettingChoice<K extends string>({
  form,
  name,
}: {
  form: SettingsForm<K>;
  name: K;
}) {
  const field = form.field(name);
  if (field?.kind !== "choice") return null;
  return (
    <Field label={field.label}>
      <ChoiceCards
        label={field.label}
        columns={field.options.length === 4 ? 4 : 2}
        value={String(form.typed(name))}
        options={field.options.map((option, index) => ({
          value: String(index),
          ...option,
        }))}
        onChange={(value) => form.set(name, value)}
      />
    </Field>
  );
}

/** One number, with its bounds said under it once it is out of them. */
export function SettingInput<K extends string>({
  form,
  name,
}: {
  form: SettingsForm<K>;
  name: K;
}) {
  const id = useId();
  const field = form.field(name);
  if (!field || field.kind === "switch" || field.kind === "choice") return null;
  const problem = form.problem(name);
  return (
    <Field
      label={field.label}
      htmlFor={id}
      hint={field.hint}
      error={problem}
      live
    >
      <TextInput
        id={id}
        inputMode={field.kind === "fish" ? "decimal" : "numeric"}
        suffix={field.suffix}
        value={String(form.typed(name))}
        invalid={problem !== null}
        onChange={(event) => form.set(name, event.target.value)}
      />
    </Field>
  );
}

/** A group's numbers side by side, two to a row in a wide window. */
export function SettingInputs({ children }: { children: ReactNode }) {
  return <div className="grid gap-4 @wide/window:grid-cols-2">{children}</div>;
}

/**
 * A group's own read: bars in the shape of its form until it is in, and
 * 重试 there when it fails. The other groups are not held by it.
 */
export function SettingsLoad<T>({
  query,
  switches = 0,
  inputs = 0,
  children,
}: {
  query: UseQueryResult<T>;
  switches?: number;
  inputs?: number;
  children: (data: T) => ReactNode;
}) {
  return (
    <ResultLoad
      id="settings"
      load={resultOf(query)}
      className="gap-3 @wide/window:gap-3"
      skeleton={
        <Panel className="flex flex-col gap-4 p-5" aria-hidden="true">
          {Array.from({ length: switches }, (_, index) => index).map(
            (index) => (
              <div
                key={index}
                className="flex items-start justify-between gap-4"
              >
                <div className="grid flex-1 gap-1.5 py-0.5">
                  <Bone className="h-4 w-24" radius={5} />
                  <Bone className={cn("h-3", index % 2 ? "w-1/2" : "w-2/3")} />
                </div>
                <Bone className="h-6 w-10" radius={12} />
              </div>
            ),
          )}
          {inputs > 0 && (
            <SettingInputs>
              {Array.from({ length: inputs }, (_, index) => index).map(
                (index) => (
                  <div key={index} className="grid gap-2">
                    <Bone className="h-4 w-20" radius={5} />
                    <Bone className="h-10 w-full" radius={10} />
                  </div>
                ),
              )}
            </SettingInputs>
          )}
        </Panel>
      }
    >
      {query.data !== undefined && children(query.data)}
    </ResultLoad>
  );
}

/** A saved change, as the group's own fields tell it. */
type SavedChange<K extends string> = {
  id: string;
  createdAt: number;
  previous: Partial<Record<K, Value>>;
  next: Partial<Record<K, Value>>;
};

/** How many of them a group lists; the rest are in 操作记录. */
const RECENT = 3;

/**
 * 最近改过: this group's last few changes, what each was and became, and
 * the way to every one of them. Who is not said: only the 站长 can.
 */
export function RecentChanges<K extends string>({
  fields,
  changes,
  type,
}: {
  fields: readonly SettingField<K>[];
  changes: readonly SavedChange<K>[];
  /** 操作记录's kind (`?type=`). */
  type: AdminSettingKind;
}) {
  const navigate = useNavigate();
  const lines = changes
    .map((change) => ({
      id: change.id,
      at: change.createdAt,
      text: fields
        .flatMap((field) => {
          const from = change.previous[field.key];
          const to = change.next[field.key];
          // An old change may not have a setting added since.
          return from === undefined || to === undefined || from === to
            ? []
            : [
                `${field.label} ${inWords(field, from)} → ${inWords(field, to)}`,
              ];
        })
        .join("、"),
    }))
    .filter(({ text }) => text)
    .slice(0, RECENT);
  return (
    <div className="flex items-start justify-between gap-3 px-1 text-xs text-ink-3">
      <div className="grid min-w-0 gap-1">
        <p>{lines.length ? "最近改过" : "最近没有改过。"}</p>
        {lines.length > 0 && (
          <ul className="grid gap-1">
            {lines.map((line) => (
              <li key={line.id} className="flex gap-2 tabular-nums">
                <span className="shrink-0">{clockLabel(line.at)}</span>
                <span className="min-w-0 text-ink-2">{line.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <MoreLink
        className="-my-1"
        href={`/admin/audit?type=${type}`}
        onGo={() => void navigate({ to: "/admin/audit", search: { type } })}
      >
        操作记录
      </MoreLink>
    </div>
  );
}
