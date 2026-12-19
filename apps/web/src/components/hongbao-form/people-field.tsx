import { readUsernameList, sameNamedPerson } from "@hb/contracts";
import { Plus, X } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { cn } from "../../lib/cn";
import { haptic } from "../../lib/haptics";
import { usePeople, usePerson } from "../../lib/people";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { Field, isPlainEnter, TextArea, TextInput } from "../ui/field";
import { MorphLabel } from "../ui/morph-label";
import { PersonLine } from "../ui/person-line";
import { Reveal } from "../ui/reveal";
import type { ScopePerson } from "./form-state";

// People by name, one at a time or pasted: 领取范围's 指定的人
// (docs/claim-scope-design.md §5) and 黑名单 (docs/claim-blocklist-design.md
// §7), each with its own words.

export type PeopleWords = {
  /** 指定的人 / 黑名单. */
  label: string;
  hint: string;
  /** The list is full, said under the input. */
  full: string;
  /** Nobody here by that name, said under the input. */
  unknown: string;
  /** The same of someone added, on their chip. */
  unknownChip: string;
  /** 批量添加's own title and lines. */
  batchTitle: string;
  batchUnknown: (count: number) => string;
  batchRoom: (room: number, over: number) => string;
  batchFull: string;
};

const keyOf = (person: ScopePerson) =>
  person.linuxDoId ?? person.username.toLowerCase();

/**
 * One person added: face (when found), @用户名, and a way to take them off
 * (none while they are only about to be added).
 */
function PersonChip({
  person,
  unknownNote,
  onRemove,
}: {
  person: ScopePerson;
  unknownNote: string;
  onRemove?: () => void;
}) {
  const unknown = person.known === false;
  return (
    <span
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-full bg-fill pl-1.5 text-sm",
        onRemove ? "pr-1" : "pr-3",
      )}
      title={unknown ? unknownNote : undefined}
    >
      <Avatar
        name={person.displayName ?? person.username}
        src={person.avatarUrl ?? null}
        size={20}
      />
      <span className={unknown ? "text-ink-3" : "text-ink"}>
        @{person.username}
      </span>
      {onRemove && (
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={onRemove}
          aria-label={`去掉 @${person.username}`}
          className="text-ink-3"
        >
          <X />
        </Button>
      )}
    </span>
  );
}

/** Pasted names shown before “等 N 个”. */
const namedAtMost = 8;

/**
 * 批量添加 (docs/claim-scope-design.md §5): names pasted all at once, each
 * looked up as the single 添加 does (in one request), seen with their
 * faces, then added together.
 */
function BatchPeopleDialog({
  open,
  onClose,
  people,
  onChange,
  limit,
  words,
}: {
  open: boolean;
  onClose: () => void;
  people: ScopePerson[];
  onChange: (people: ScopePerson[]) => void;
  limit: number;
  words: PeopleWords;
}) {
  const textId = useId();
  const [text, setText] = useState("");
  // Typing settles before the names are looked up; a paste comes whole.
  const [read, setRead] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setRead(text), 300);
    return () => window.clearTimeout(timer);
  }, [text]);
  const { names, invalid } = useMemo(() => readUsernameList(read), [read]);
  const added = (person: ScopePerson) =>
    people.some((other) => sameNamedPerson(other, person));
  // Added by name only, a name needs no asking; added with an ID, it may be
  // someone else's by now, so it is asked too.
  const asked = names.filter(
    (name) =>
      !people.some(
        (other) =>
          !other.linuxDoId && sameNamedPerson(other, { username: name }),
      ),
  );
  const lookup = usePeople(asked.slice(0, limit));
  const settled =
    read === text && lookup.isSuccess && !lookup.isPlaceholderData;
  const found = new Map(
    (lookup.data ?? []).map((person) => [
      person.username.toLowerCase(),
      person,
    ]),
  );
  const fresh = asked
    .map((name): ScopePerson => {
      const person = found.get(name.toLowerCase());
      return person
        ? {
            username: person.username,
            displayName: person.displayName,
            avatarUrl: person.avatarUrl,
            linuxDoId: person.linuxDoId,
            known: true,
          }
        : { username: name, known: settled ? false : undefined };
    })
    .filter((person) => !added(person));
  const room = Math.max(0, limit - people.length);
  const taken = fresh.slice(0, room);
  const unknown = taken.filter((person) => person.known === false).length;
  const ready = settled && taken.length > 0;
  const add = () => {
    if (!ready) return;
    haptic("selection");
    onChange([...people, ...taken]);
    onClose();
  };
  const already = names.length - fresh.length;
  const over = fresh.length - taken.length;
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setText("");
        setRead("");
      }}
      title={words.batchTitle}
      text="粘贴 LINUX DO 用户名，换行、空格、逗号隔开都行；带 @ 或贴主页链接也认得。"
      error={
        lookup.isError && !lookup.isFetching
          ? "没查到这些用户名是谁，稍后再试。"
          : null
      }
      actions={
        <>
          <Button onClick={onClose}>返回</Button>
          <Button
            variant="primary"
            onClick={add}
            aria-disabled={!ready || undefined}
            data-disabled={!ready || undefined}
          >
            <MorphLabel>
              {taken.length > 0 ? `添加 ${taken.length} 人` : "添加"}
            </MorphLabel>
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <TextArea
          id={textId}
          aria-label="用户名"
          rows={5}
          value={text}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={"@alice\nbob, carol\nhttps://linux.do/u/dave"}
          onChange={(event) => setText(event.target.value)}
        />
        {/* Looked up as they arrive: the sheen until all are known. No
            fill of its own, so no corner to draw (04 §8 has no plain
            rounded ones; sweep 2026-11-21). */}
        <Reveal show={taken.length > 0}>
          <div
            className={cn(
              "flex max-h-48 flex-wrap gap-1.5 overflow-y-auto",
              !settled && "loading-sheen",
            )}
          >
            {taken.map((person) => (
              <PersonChip
                // By name: the chip stays itself as its face comes.
                key={person.username.toLowerCase()}
                person={person}
                unknownNote={words.unknownChip}
              />
            ))}
          </div>
        </Reveal>
        <div className="grid gap-1 text-xs">
          <Reveal show={unknown > 0}>
            <p className="text-ink-3">{words.batchUnknown(unknown)}</p>
          </Reveal>
          <Reveal show={already > 0}>
            <p className="text-ink-3">已经加过的 {already} 人不再加。</p>
          </Reveal>
          <Reveal show={over > 0}>
            <p className="text-danger">
              {room > 0 ? words.batchRoom(room, over) : words.batchFull}
            </p>
          </Reveal>
          <Reveal show={invalid.length > 0}>
            <p className="text-danger [overflow-wrap:anywhere]">
              这些不是用户名，不会加：
              {invalid.slice(0, namedAtMost).join("、")}
              {invalid.length > namedAtMost && ` 等 ${invalid.length} 个`}
            </p>
          </Reveal>
        </div>
      </div>
    </ConfirmDialog>
  );
}

/** A list of people: type a name, see who it is (as 转账 and 邀请 do), add them. */
export function PeopleField({
  id,
  people,
  onChange,
  limit,
  words,
  error,
  labelHidden = false,
  readOnly = false,
}: {
  /** The input's id. */
  id: string;
  people: ScopePerson[];
  onChange: (people: ScopePerson[]) => void;
  limit: number;
  words: PeopleWords;
  error?: string;
  /** The heading above already names it (Field). */
  labelHidden?: boolean;
  /** Only who is in it: nothing to add or take off with. */
  readOnly?: boolean;
}) {
  const [typed, setTyped] = useState("");
  const [batch, setBatch] = useState(false);
  const name = typed.trim().replace(/^@/, "");
  const lookup = usePerson(name);
  const valid = /^[A-Za-z0-9_.-]{1,60}$/.test(name);
  const settled = valid && !lookup.isPlaceholderData && lookup.isSuccess;
  const found = settled ? lookup.data : undefined;
  const duplicate = people.some((person) =>
    sameNamedPerson(person, found ?? { username: name }),
  );
  const full = people.length >= limit;
  const ready = settled && !duplicate && !full;
  const add = () => {
    if (!ready) return;
    haptic("selection");
    onChange([
      ...people,
      found
        ? {
            username: found.username,
            displayName: found.displayName,
            avatarUrl: found.avatarUrl,
            linuxDoId: found.linuxDoId,
            known: true,
          }
        : { username: name, known: false },
    ]);
    setTyped("");
  };
  const chips = (
    <div className="flex flex-wrap gap-1.5">
      {people.map((person) => (
        <PersonChip
          key={keyOf(person)}
          person={person}
          unknownNote={words.unknownChip}
          onRemove={
            readOnly
              ? undefined
              : () => {
                  haptic("selection");
                  onChange(people.filter((other) => other !== person));
                }
          }
        />
      ))}
    </div>
  );
  if (readOnly) return chips;
  // The hint stays under the input; the people added follow it.
  return (
    <div className="grid gap-2">
      <Field
        label={words.label}
        labelHidden={labelHidden}
        htmlFor={id}
        hint={words.hint}
        error={error}
        aside={
          <button
            type="button"
            className="-my-1 px-1 py-1 text-accent-ink hover:underline"
            onClick={() => setBatch(true)}
          >
            批量添加
          </button>
        }
      >
        <div className="flex gap-2">
          {/* No width of its own: on a narrow window it gives way to 添加. */}
          <div className="w-0 min-w-0 flex-1">
            <TextInput
              id={id}
              value={typed}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              prefix="@"
              placeholder="LINUX DO 用户名"
              onChange={(event) =>
                // The @ is already there: a pasted “@name” keeps just one.
                setTyped(event.target.value.replace(/^\s*@+/, ""))
              }
              onKeyDown={(event) => {
                if (!isPlainEnter(event)) return;
                event.preventDefault();
                add();
              }}
            />
          </div>
          <Button
            onClick={add}
            aria-disabled={!ready || undefined}
            data-disabled={!ready || undefined}
          >
            <Plus />
            添加
          </Button>
        </div>
        <Reveal show={name.length > 0 && (settled || !valid)}>
          {!valid ? (
            <p className="text-xs text-danger">用户名只有字母、数字和 _ . -</p>
          ) : duplicate ? (
            <p className="text-xs text-ink-3">已经加过了。</p>
          ) : full ? (
            <p className="text-xs text-danger">{words.full}</p>
          ) : found ? (
            <PersonLine person={found} />
          ) : (
            <p className="text-xs text-ink-3">{words.unknown}</p>
          )}
        </Reveal>
      </Field>
      <Reveal show={people.length > 0}>{chips}</Reveal>
      <BatchPeopleDialog
        open={batch}
        onClose={() => setBatch(false)}
        people={people}
        onChange={onChange}
        limit={limit}
        words={words}
      />
    </div>
  );
}
