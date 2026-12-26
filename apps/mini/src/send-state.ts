import {
  ACTIVITY_LIMITS,
  amountToMinor,
  formatAmount,
  formatCount,
  formatFullAmount,
  MINI_HOP_MAX_CHARACTERS,
  MINI_SEND_FIELD_TYPES,
  type MiniSendField,
  type MiniSendFunding,
  type MiniSendInput,
  type MiniSendMode,
  type MiniSendOpenInput,
  type MiniSendOptions,
  type MiniSendResult,
  type MiniSendSource,
  type MiniSendValue,
  miniFieldShown,
  miniSendOpenSchema,
  miniSendSchema,
  ungroupDigits,
} from "@hb/contracts";
import { atom, type createStore } from "jotai";
import { MAINTENANCE } from "../../web/src/lib/maintenance";
import { inspectPassword } from "../../web/src/lib/password-rules";
import {
  HongbaoError,
  openSent,
  sendHongbao,
  submissionId,
  TIMEOUT_MS,
} from "./api";
import type { MiniSdk } from "./sdk";

// 发红包 (docs/mini-app-design.md §13): what is filled in, whether it can be
// sent, and the one being sent. Kept outside the page, so going to the home
// and back loses neither.

export type FieldValues = Record<string, MiniSendValue | undefined>;

export type SendForm = {
  /** Null until one that can pay is offered: it is theirs from then on. */
  funding: MiniSendFunding | null;
  mode: MiniSendMode;
  /** 固定均分: one share; 拼手气: all together. */
  each: string;
  total: string;
  count: string;
  participation: "password" | "direct";
  passwords: { id: number; text: string }[];
  title: string;
  beforeInfo: string;
  deadline: string;
  unit: "minutes" | "hours" | "days";
  /** 更多设置 by key; a number as it is typed. */
  more: FieldValues;
};

let rows = 0;
export const passwordRow = (text = "") => {
  rows += 1;
  return { id: rows, text };
};

export const emptyForm = (): SendForm => ({
  funding: null,
  mode: "fixed",
  each: "",
  total: "",
  count: "",
  participation: "password",
  passwords: [passwordRow()],
  title: "",
  beforeInfo: "",
  deadline: "24",
  unit: "hours",
  more: {},
});

export const sendFormAtom = atom(emptyForm());

type Saved = Pick<MiniSendOpenInput, "id" | "version">;
/** What goes again: the send, or, once 红包站 has saved it, its opening. */
type Unsent = { input: MiniSendInput; saved: Saved | null };

/**
 * No answer came, so it may be out already; only the very same request goes
 * again (its requestId or id keeps it one 红包).
 */
export type Unsure = Unsent & {
  phase: "unsure";
  /** Found in the storage: from before a reload, or from another window. */
  earlier: boolean;
  asking: boolean;
  /** What was answered since: no proof that the lost one did not go through. */
  reason: string | null;
};

/** The one being sent. */
export type Sending =
  | { phase: "sending"; input: MiniSendInput }
  | Unsure
  | {
      phase: "checking" | "opening" | "draft" | "opened";
      input: MiniSendInput;
      result: MiniSendResult;
    };

export const sendingAtom = atom<Sending | null>(null);
/**
 * Who sends, by their 社区 id; `unknown`: the 社区 did not say; null: being
 * asked. Without it nothing can be kept for them, nor found.
 */
export const senderAtom = atom<number | "guest" | "unknown" | null>(null);
/**
 * The one shown was found as another was to go. That other one is still in
 * the form, and stays there until it is sent itself.
 */
export const heldAtom = atom(false);
/** Why the last one was refused; nothing was saved of it. */
export const refusedAtom = atom<string | null>(null);

type Store = ReturnType<typeof createStore>;

// ── What is filled in ────────────────────────────────────────────────

/** Typed text in 分; copied off a page it has its thousands separators. */
const minorOf = (text: string) => {
  try {
    return amountToMinor(ungroupDigits(text.trim()));
  } catch {
    return null;
  }
};
const whole = (text: string) => {
  const typed = ungroupDigits(text.trim());
  return /^\d{1,9}$/u.test(typed) ? Number(typed) : null;
};

const unitDays = { minutes: 1 / 1440, hours: 1 / 24, days: 1 } as const;

/** What it is paid from; undefined: the one chosen is no longer offered. */
export const sourceOf = (form: SendForm, options: MiniSendOptions) =>
  form.funding
    ? options.sources.find(({ key }) => key === form.funding)
    : (options.sources.find(({ ok }) => ok) ?? options.sources[0]);

/** The 红包's figures, each null until it is one. */
export function figuresOf(form: SendForm) {
  const count = whole(form.count);
  const each = form.mode === "fixed" ? minorOf(form.each) : null;
  const total =
    form.mode === "random"
      ? minorOf(form.total)
      : each !== null && count
        ? each * count
        : null;
  return {
    count,
    each,
    // Two long numbers multiply into one no amount can be written from.
    total: Number.isSafeInteger(total) ? total : null,
  };
}

/** 口令 `text` as its row says it, or null. */
function passwordProblem(text: string, before: string[]) {
  const { invalidCount, length } = inspectPassword(text);
  if (invalidCount > 0)
    return `有 ${invalidCount} 个不能用的字符，点“优化”去掉`;
  const { passwordMinCharacters: min, passwordMaxCharacters: max } =
    ACTIVITY_LIMITS;
  if (length < min) return `还差 ${min - length} 个字，至少 ${min} 个字`;
  if (length > max) return `现在有 ${length} 个字，最多 ${max} 个字`;
  return before.includes(text) ? "和前面的重复了" : null;
}

export const SOURCE_GONE = "刚才选的来源现在不能用了，请重新选一个。";

/** What is not right yet, by field; the order is the page's. */
export function problemsOf(
  form: SendForm,
  options: MiniSendOptions,
  source: MiniSendSource | undefined,
) {
  const { limits } = options;
  const problems: Record<string, string> = {};
  const { count, each, total } = figuresOf(form);
  if (!source?.ok) problems.funding = source?.text ?? SOURCE_GONE;
  const amount = form.mode === "fixed" ? "each" : "total";
  if ((form.mode === "fixed" ? each : total) === null)
    problems[amount] =
      form.mode === "fixed"
        ? "每份金额要大于 0，最多两位小数"
        : "总额要大于 0，最多两位小数";
  if (count === null || count < 1 || count > limits.count)
    problems.count = `份数要在 1 到 ${formatCount(limits.count)} 之间`;
  else if (total !== null && total < count)
    problems.total = "总额不够分：每份至少 0.01";
  else if (total === null && each !== null)
    problems.each = "总额太大了，请把每份金额改小";
  if (source && !problems[amount]) {
    const { maxShareMinor, availableMinor, unit } = source;
    if (each !== null && maxShareMinor !== null && each > maxShareMinor)
      problems.each = `在小程序里，每份最多 ${formatFullAmount(maxShareMinor)} ${unit}。要发更多，请到红包站发`;
    else if (
      total !== null &&
      availableMinor !== null &&
      source.ok &&
      total > availableMinor
    )
      problems[amount] =
        `一共要 ${formatFullAmount(total)} ${unit}，现在可用 ${formatFullAmount(availableMinor)} ${unit}`;
  }
  if (form.participation === "password") {
    const filled = form.passwords.filter(({ text }) => text.trim());
    if (filled.length === 0)
      problems[`password-${form.passwords[0]?.id}`] = "至少填写一个口令";
    form.passwords.forEach(({ id, text }, index) => {
      const problem = text.trim()
        ? passwordProblem(
            text,
            form.passwords.slice(0, index).map((row) => row.text),
          )
        : null;
      if (problem) problems[`password-${id}`] = problem;
    });
  }
  const length = whole(form.deadline);
  if (!length) problems.deadline = "时长要是正整数";
  else if (length * unitDays[form.unit] > limits.deadlineDays)
    problems.deadline = `最长 ${limits.deadlineDays} 天`;
  if (Array.from(form.title.trim()).length > limits.titleCharacters)
    problems.title = `标题最多 ${limits.titleCharacters} 个字`;
  if (Array.from(form.beforeInfo).length > limits.infoCharacters)
    problems.beforeInfo = `说明最多 ${formatCount(limits.infoCharacters)} 个字`;
  return {
    ...problems,
    ...fieldProblems(options.fields, formValues(form, options, source)),
  };
}

export const formValues = (
  form: SendForm,
  options: MiniSendOptions,
  source: MiniSendSource | undefined,
) =>
  valuesWith(
    options.fields,
    {
      mode: form.mode,
      funding: source?.key,
      participation: form.participation,
    },
    form.more,
  );

/** The form as 红包站 takes it; only with no problem in it. */
export function inputOf(
  form: SendForm,
  options: MiniSendOptions,
  source: MiniSendSource,
): MiniSendInput {
  const { count, total } = figuresOf(form);
  return {
    requestId: submissionId(),
    funding: source.key,
    mode: form.mode,
    totalAmount: formatAmount(total ?? 0),
    count: count ?? 0,
    participation: form.participation,
    passwords:
      form.participation === "password"
        ? form.passwords.map(({ text }) => text.trim()).filter(Boolean)
        : [],
    title: form.title.trim(),
    beforeInfo: form.beforeInfo,
    deadline: { value: whole(form.deadline) ?? 0, unit: form.unit },
    more: changedValues(options.fields, formValues(form, options, source)),
  };
}

/** The form as it was when `input` was sent. */
export const formOf = (input: MiniSendInput): SendForm => ({
  ...emptyForm(),
  funding: input.funding,
  mode: input.mode,
  ...(input.mode === "fixed"
    ? { each: formatAmount(amountToMinor(input.totalAmount) / input.count) }
    : { total: input.totalAmount }),
  count: String(input.count),
  participation: input.participation,
  ...(input.passwords.length > 0 && {
    passwords: input.passwords.map((text) => passwordRow(text)),
  }),
  title: input.title,
  beforeInfo: input.beforeInfo,
  deadline: String(input.deadline.value),
  unit: input.deadline.unit,
  more: input.more,
});

/**
 * `to` with what is filled in here, where it is 发红包 on 红包站 (/new, with
 * a 玩法 or not): its form starts from that. As any link brings it
 * (docs/attached-page-design.md §2.1): never the amounts or the 份; the 口令
 * and the texts after the #. What 红包站 would not take is left out, and a
 * text 中转 has no room for: the 说明 goes before the 附言.
 */
export function withFilled(to: string, form: SendForm) {
  const [path, search] = to.split("?");
  if (path !== "/new" || to.includes("#")) return to;
  const { mode, participation, title, beforeInfo } = form;
  const afterClaimInfo = String(form.more.afterClaimInfo ?? "");
  const passwords = form.passwords.map(({ text }) => text.trim());
  const start = emptyForm();
  if (
    mode === start.mode &&
    participation === start.participation &&
    [form.each, form.total, form.count, title, beforeInfo, afterClaimInfo]
      .concat(passwords)
      .every((text) => text.trim() === "")
  )
    return to;

  const query = new URLSearchParams(search);
  if (!query.has("mode")) query.set("mode", mode);
  query.set("participation", participation);
  const fits = (text: string, most: number) => {
    const { length } = Array.from(text.trim());
    return length > 0 && length <= most;
  };
  if (fits(title, ACTIVITY_LIMITS.titleCharacters))
    query.set("title", title.trim());

  const password =
    participation === "password" &&
    passwords.find((text) => inspectPassword(text).valid);
  const after = new URLSearchParams(password ? { password } : {});
  const address = () => `/new?${query}${after.size > 0 ? `#${after}` : ""}`;
  for (const [name, text] of Object.entries({ beforeInfo, afterClaimInfo })) {
    if (!fits(text, ACTIVITY_LIMITS.infoCharacters)) continue;
    after.set(name, text);
    if (address().length > MINI_HOP_MAX_CHARACTERS) after.delete(name);
  }
  return address();
}

// 更多设置 (drawn by send-fields.tsx).

export const drawn = (field: MiniSendField) =>
  (MINI_SEND_FIELD_TYPES as readonly string[]).includes(field.type);

/** Every value a `when` may ask for: the form's own, and each field's. */
export function valuesWith(
  fields: MiniSendField[],
  own: FieldValues,
  more: FieldValues,
): FieldValues {
  const values = { ...own };
  for (const field of fields)
    if ("default" in field) {
      const typed = drawn(field) ? more[field.key] : undefined;
      values[field.key] =
        typed === undefined
          ? field.default
          : field.type === "number"
            ? numberOf(String(typed))
            : typed;
    }
  return values;
}

/** A number as typed, which on its way may be none yet (empty, “1.”). */
const numberOf = (text: string) => {
  const typed = ungroupDigits(text.trim());
  return /^-?\d+(\.\d+)?$/u.test(typed) ? Number(typed) : Number.NaN;
};

/** What is wrong with one of them, by its key (`more-<key>`). */
export function fieldProblems(fields: MiniSendField[], values: FieldValues) {
  const problems: Record<string, string> = {};
  for (const field of fields) {
    if (!drawn(field) || !miniFieldShown(field, values)) continue;
    const value = values[field.key];
    if (
      field.type === "text" &&
      Array.from(String(value)).length > field.maxCharacters
    )
      problems[`more-${field.key}`] =
        `最多 ${formatCount(field.maxCharacters)} 个字`;
    if (
      field.type === "number" &&
      !(Number(value) >= field.min && Number(value) <= field.max)
    )
      problems[`more-${field.key}`] = `要在 ${field.min} 到 ${field.max} 之间`;
  }
  return problems;
}

/** Those changed from what they start as: all that need be sent. */
export function changedValues(fields: MiniSendField[], values: FieldValues) {
  const more: Record<string, MiniSendValue> = {};
  for (const field of fields) {
    const value = values[field.key];
    if (
      "default" in field &&
      value !== undefined &&
      value !== field.default &&
      miniFieldShown(field, values)
    )
      more[field.key] = value;
  }
  return more;
}

// ── Sending ──────────────────────────────────────────────────────────

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * The 社区 never let it out, or 红包站 said no: nothing came of this one
 * (维护模式 turns all away before anything is done). Not of one before it
 * whose answer was lost.
 */
const isNo = (error: unknown): error is HongbaoError =>
  error instanceof HongbaoError &&
  !error.lost &&
  (error.status < 500 || error.code === MAINTENANCE);

/** No answer: the same request again after these, before asking the person. */
const AGAIN_MS = [1_500, 4_000];
/** 商户 key check: asked about this often, for this long. */
const CHECK_MS = 3_000;
const CHECK_FOR_MS = 60_000;

const savedOf = ({ id, version }: Saved): Saved => ({ id, version });

// One not confirmed is kept in the 社区's storage for this app, each 社区
// account apart: the app opened anew would not know of it, and what is then
// filled in again would be a second 红包.

const keptKey = (id: number) => `unconfirmed-send-${id}`;

/** The storage may not answer (undefined), and is then done without. */
const soon = <T>(work: Promise<T> | undefined) =>
  Promise.race([work, wait(3_000).then(() => undefined)]).catch(
    () => undefined,
  );

/** The one kept for them, or null; undefined: the storage did not say. */
async function keptFor(sdk: MiniSdk, id: number) {
  const text = await soon(sdk.localStorage?.getItem(keptKey(id)));
  return text ? readKept(text) : text === undefined ? undefined : null;
}

function readKept(text: string): Unsent | null {
  try {
    const { input, saved } = JSON.parse(text);
    return {
      input: miniSendSchema.parse(input),
      saved:
        saved &&
        savedOf(miniSendOpenSchema.parse({ ...saved, waiting: false })),
    };
  } catch {
    return null;
  }
}

// The app may be open twice, both with this one entry: each send writes and
// removes only its own, known by its requestId.

/**
 * Keeps the one being sent. Another's stays as it is, and is given back;
 * where the storage does not say, there may be one, and nothing is written.
 */
async function keep(sdk: MiniSdk, store: Store, { input, saved }: Unsent) {
  const id = store.get(senderAtom);
  if (typeof id !== "number") return null;
  const kept = await keptFor(sdk, id);
  if (kept && kept.input.requestId !== input.requestId) return kept;
  if (kept !== undefined)
    await soon(
      sdk.localStorage?.setItem(keptKey(id), JSON.stringify({ input, saved })),
    );
  return null;
}

/** It is known how this one went. */
async function forget(
  sdk: MiniSdk,
  store: Store,
  { requestId }: MiniSendInput,
) {
  const id = store.get(senderAtom);
  if (typeof id !== "number") return;
  if ((await keptFor(sdk, id))?.input.requestId === requestId)
    await soon(sdk.localStorage?.removeItem(keptKey(id)));
}

/** One found in the storage: asked about before another can go out. */
const showKept = (store: Store, kept: Unsent) =>
  store.set(sendingAtom, {
    phase: "unsure",
    ...kept,
    earlier: true,
    asking: false,
    reason: null,
  });

/**
 * Who is here, asked before anything is sent; and theirs that was not
 * confirmed when the app was last closed. Again once the 社区 did not say:
 * without their id that one would be missed.
 */
export async function arrive(sdk: MiniSdk, store: Store) {
  const known = () => typeof store.get(senderAtom) === "number";
  if (known()) return;
  if (store.get(senderAtom) === "unknown") store.set(senderAtom, null);
  const user = await sdk.user
    .getCurrent({ timeoutMs: TIMEOUT_MS })
    .catch(() => undefined);
  const kept = user && (await keptFor(sdk, user.id));
  // The page was left and opened again meanwhile, and that asking was quicker.
  if (known()) return;
  if (kept && !store.get(sendingAtom)) {
    store.set(sendFormAtom, formOf(kept.input));
    showKept(store, kept);
  }
  store.set(senderAtom, user ? user.id : user === null ? "guest" : "unknown");
}

/** The form for the next one: empty, unless one is held in it. */
export const clearForm = (store: Store) => {
  if (!store.get(heldAtom)) store.set(sendFormAtom, emptyForm());
};

/**
 * Sends `input`; `refused` once 红包站 has said no to it. Not while another
 * is unconfirmed (sent from another window): that one is shown instead.
 */
export async function send(
  sdk: MiniSdk,
  store: Store,
  input: MiniSendInput,
  refused: () => void,
) {
  store.set(refusedAtom, null);
  store.set(sendingAtom, { phase: "sending", input });
  const unsent = { input, saved: null };
  const other = await keep(sdk, store, unsent);
  store.set(heldAtom, other !== null);
  if (other) return showKept(store, other);
  const no = await ask(sdk, store, unsent);
  if (!no) return;
  store.set(sendingAtom, null);
  store.set(refusedAtom, no.message);
  refused();
}

/** Opens a saved one (再试一次). */
export async function openAgain(
  sdk: MiniSdk,
  store: Store,
  { input, result }: { input: MiniSendInput; result: MiniSendResult },
) {
  store.set(sendingAtom, { phase: "opening", input, result });
  const unsent = { input, saved: savedOf(result) };
  await keep(sdk, store, unsent);
  const no = await ask(sdk, store, unsent);
  if (no)
    store.set(sendingAtom, {
      phase: "draft",
      input,
      result: { ...result, state: "draft", reason: no.message },
    });
}

/** The very same one again (再确认一次). */
export async function askAgain(sdk: MiniSdk, store: Store, unsure: Unsure) {
  store.set(sendingAtom, { ...unsure, asking: true, reason: null });
  await keep(sdk, store, unsure);
  await ask(sdk, store, unsure, unsure);
}

/** Back to the form (返回修改): the person has seen that it is not out. */
export function leave(sdk: MiniSdk, store: Store, { input }: Unsure) {
  void forget(sdk, store, input);
  store.set(sendingAtom, null);
}

/**
 * Asks for it to be out, and again when no answer comes. Gives 红包站's no,
 * where it is one: once an answer was lost (`before`: an earlier press's),
 * that one may have gone through whatever is said after it, so it stays
 * unsure.
 */
async function ask(
  sdk: MiniSdk,
  store: Store,
  { input, saved }: Unsent,
  before?: Unsure,
): Promise<HongbaoError | null> {
  let lost = before !== undefined;
  let reason: string | null = null;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const result = await (saved
        ? openSent(sdk, { ...saved, waiting: false })
        : sendHongbao(sdk, input));
      await follow(sdk, store, input, result);
      return null;
    } catch (error) {
      if (isNo(error)) {
        if (!lost) {
          // Before the form can go again: it would be found there as another.
          await forget(sdk, store, input);
          return error;
        }
        reason = error.message;
        break;
      }
      lost = true;
      const pause = AGAIN_MS[attempt];
      if (pause === undefined) break;
      await wait(pause);
    }
  }
  store.set(sendingAtom, {
    phase: "unsure",
    input,
    saved,
    earlier: before?.earlier ?? false,
    asking: false,
    reason,
  });
  return null;
}

/** On from an answer: done, or waiting for its 商户's key check. */
async function follow(
  sdk: MiniSdk,
  store: Store,
  input: MiniSendInput,
  first: MiniSendResult,
) {
  let result = first;
  if (result.state === "checking") {
    store.set(sendingAtom, { phase: "checking", input, result });
    // Only this page opens it once checked: still kept, should it be closed.
    void keep(sdk, store, { input, saved: savedOf(result) });
  }
  // Each time asked about may be the one that opens it.
  let lost = false;
  const unsure = (reason: string | null) =>
    store.set(sendingAtom, {
      phase: "unsure",
      input,
      saved: savedOf(result),
      earlier: false,
      asking: false,
      reason,
    });
  const until = Date.now() + CHECK_FOR_MS;
  while (result.state === "checking") {
    if (Date.now() >= until) {
      if (lost) return unsure(null);
      result = {
        ...result,
        state: "draft",
        reason: "商户的密钥还没有检查完，草稿已保存。过一会儿再试一次。",
      };
      break;
    }
    await wait(CHECK_MS);
    try {
      result = await openSent(sdk, { ...savedOf(result), waiting: true });
      lost = false;
    } catch (error) {
      if (!isNo(error)) lost = true;
      else if (lost) return unsure(error.message);
      else result = { ...result, state: "draft", reason: error.message };
    }
  }
  void forget(sdk, store, input);
  if (result.state === "opened") clearForm(store);
  store.set(sendingAtom, {
    phase: result.state === "opened" ? "opened" : "draft",
    input,
    result,
  });
}
