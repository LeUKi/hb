// 发红包 in the 社区 (docs/mini-app-design.md §13): an answer that never came
// is never read as “not sent”, and never makes a second 红包.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MiniSdk } from "../../apps/mini/src/sdk";
import {
  arrive,
  askAgain,
  changedValues,
  emptyForm,
  fieldProblems,
  figuresOf,
  formOf,
  inputOf,
  leave,
  openAgain,
  passwordRow,
  problemsOf,
  refusedAtom,
  type SendForm,
  type Sending,
  send,
  senderAtom,
  sendFormAtom,
  sendingAtom,
  sourceOf,
  type Unsure,
  valuesWith,
  withFilled,
} from "../../apps/mini/src/send-state";
import { fillInHref, namesInHref } from "../../apps/web/src/lib/link-fill";
import type {
  MiniSendField,
  MiniSendInput,
  MiniSendOptions,
  MiniSendResult,
  MiniSendSource,
} from "../../packages/contracts/src/index";
import {
  MINI_HOP_MAX_CHARACTERS,
  miniSendSchema,
} from "../../packages/contracts/src/index";

type Store = Parameters<typeof arrive>[1];

/** jotai is the app's own dependency: what its plain atoms need of a store. */
function newStore() {
  const values = new Map<unknown, unknown>();
  return {
    get: (atom: { init: unknown }) =>
      values.has(atom) ? values.get(atom) : atom.init,
    set: (atom: unknown, value: unknown) => void values.set(atom, value),
  } as unknown as Store;
}

type Answer =
  | { status: number; body: unknown }
  | "TIMEOUT"
  | "NETWORK"
  | "ACCESS_REVOKED";

/** The 社区, answering each request with the next of `answers`. */
function forum(...answers: Answer[]) {
  const asked: { endpoint: string; json: unknown; timeoutMs?: number }[] = [];
  const kept = new Map<string, string>();
  const sdk = {
    user: { getCurrent: async () => ({ id: 332940 }) },
    http: {
      request: async (
        endpoint: string,
        options: { json?: unknown; timeoutMs?: number },
      ) => {
        asked.push({ endpoint, json: options.json, ...options });
        const answer = answers.shift();
        if (!answer) throw new Error(`nothing to answer ${endpoint} with`);
        if (typeof answer === "string")
          throw Object.assign(new Error(answer), { code: answer });
        return { headers: {}, ...answer };
      },
    },
    localStorage: {
      getItem: async (key: string) => kept.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        kept.set(key, value);
        return null;
      },
      removeItem: async (key: string) => {
        kept.delete(key);
        return null;
      },
    },
  };
  return { sdk: sdk as unknown as MiniSdk, asked, kept, answers };
}

const id = "0199a000-0000-7000-8000-000000000001";
const input: MiniSendInput = {
  requestId: "3f0c1f0e-8f0a-4b7e-9d1f-2f1f7a1c0001",
  funding: "balance",
  mode: "fixed",
  totalAmount: "10.00",
  count: 10,
  participation: "password",
  passwords: ["周末口令2026"],
  title: "",
  beforeInfo: "",
  deadline: { value: 24, unit: "hours" },
  more: {},
};
const other = "3f0c1f0e-8f0a-4b7e-9d1f-2f1f7a1c0002";
const answered = (
  state: MiniSendResult["state"],
  version = 1,
  reason: string | null = null,
): Answer => ({
  status: 200,
  body: { state, id, version, reason, activity: { id } },
});
const refused = (status: number, code: string, message: string): Answer => ({
  status,
  body: { error: { code, message } },
});
const maintenance = refused(503, "MAINTENANCE", "系统维护中，请稍后再试。");

const noop = () => {};
const at = (store: Store) => store.get(sendingAtom);
/** To the end of its waits. */
async function through(work: Promise<unknown>) {
  await vi.runAllTimersAsync();
  await work;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("发红包 in the mini app", () => {
  it("sends the same request again when its answer is lost", async () => {
    const { sdk, asked, kept } = forum("TIMEOUT", answered("opened"));
    const store = newStore();
    await arrive(sdk, store);
    await through(send(sdk, store, input, noop));
    expect(at(store)?.phase).toBe("opened");
    expect(asked.map(({ endpoint }) => endpoint)).toEqual(["send", "send"]);
    expect(asked[1]?.json).toEqual(asked[0]?.json);
    // The SDK waits for ever unless it is told how long.
    expect(asked[0]?.timeoutMs).toBeGreaterThan(0);
    expect(kept.size).toBe(0);
  });

  it("takes no refusal after a lost answer for “not sent”", async () => {
    const { sdk, asked, kept, answers } = forum(
      "TIMEOUT",
      refused(409, "BALANCE_INSUFFICIENT", "🐟额不足。"),
    );
    const store = newStore();
    const no = vi.fn();
    await arrive(sdk, store);
    await through(send(sdk, store, input, no));
    expect(no).not.toHaveBeenCalled();
    expect(store.get(refusedAtom)).toBeNull();
    expect(at(store)).toMatchObject({
      phase: "unsure",
      input,
      reason: "🐟额不足。",
    });
    expect(kept.size).toBe(1);

    // Nor at the next press: the first may still have gone through.
    answers.push(maintenance);
    await through(askAgain(sdk, store, at(store) as Unsure));
    expect(at(store)).toMatchObject({
      phase: "unsure",
      asking: false,
      reason: "系统维护中，请稍后再试。",
    });
    answers.push(answered("opened"));
    await through(askAgain(sdk, store, at(store) as Unsure));
    expect(at(store)?.phase).toBe("opened");
    expect(new Set(asked.map(({ json }) => JSON.stringify(json))).size).toBe(1);
    expect(kept.size).toBe(0);
  });

  it("is unsure when no try is answered, a 5xx among them", async () => {
    const { sdk, asked } = forum(
      "NETWORK",
      { status: 500, body: null },
      "TIMEOUT",
    );
    const store = newStore();
    await arrive(sdk, store);
    await through(send(sdk, store, input, noop));
    expect(asked).toHaveLength(3);
    expect(at(store)).toMatchObject({ phase: "unsure", reason: null });
  });

  it("says 维护模式 at once: nothing was sent", async () => {
    const { sdk, asked, kept } = forum(maintenance);
    const store = newStore();
    const no = vi.fn();
    await arrive(sdk, store);
    await through(send(sdk, store, input, no));
    expect(asked).toHaveLength(1);
    expect(no).toHaveBeenCalledOnce();
    expect(at(store)).toBeNull();
    expect(store.get(refusedAtom)).toBe("系统维护中，请稍后再试。");
    expect(kept.size).toBe(0);
  });

  it("asks once when the 社区 did not let the request out", async () => {
    const { sdk, asked } = forum("ACCESS_REVOKED");
    const store = newStore();
    await through(send(sdk, store, input, noop));
    expect(asked).toHaveLength(1);
    expect(at(store)).toBeNull();
    expect(store.get(refusedAtom)).toBeTruthy();
  });

  it("has words of its own for a 红包站 older than the app", async () => {
    const { sdk } = forum(refused(404, "NOT_FOUND", "API route not found"));
    const store = newStore();
    await through(send(sdk, store, input, noop));
    expect(store.get(refusedAtom)).toBe(
      "红包站还没有开放这个功能，请过一会儿再试。",
    );
  });

  it("does not take a lost opening for a draft", async () => {
    const { sdk, asked, answers, kept } = forum(
      answered("draft", 2, "暂时不能开放新红包，草稿已保存。"),
      "TIMEOUT",
      "TIMEOUT",
      "TIMEOUT",
    );
    const store = newStore();
    await arrive(sdk, store);
    await through(send(sdk, store, input, noop));
    const draft = at(store) as Extract<Sending, { result: MiniSendResult }>;
    expect(draft.phase).toBe("draft");
    expect(kept.size).toBe(0);

    await through(openAgain(sdk, store, draft));
    expect(at(store)).toMatchObject({
      phase: "unsure",
      saved: { id, version: 2 },
    });
    expect(kept.size).toBe(1);

    answers.push(answered("opened", 3));
    await through(askAgain(sdk, store, at(store) as Unsure));
    expect(asked.at(-1)).toMatchObject({
      endpoint: "sendOpen",
      json: { id, version: 2, waiting: false },
    });
    expect(at(store)?.phase).toBe("opened");
  });

  it("keeps a draft whose opening was refused, with why", async () => {
    const { sdk } = forum(answered("draft"), maintenance);
    const store = newStore();
    await arrive(sdk, store);
    await through(send(sdk, store, input, noop));
    const draft = at(store) as Extract<Sending, { result: MiniSendResult }>;
    await through(openAgain(sdk, store, draft));
    expect(at(store)).toMatchObject({
      phase: "draft",
      result: { reason: "系统维护中，请稍后再试。" },
    });
  });

  it("asks while the 商户's key is checked, and says when that is lost", async () => {
    const one = forum(answered("checking"), "NETWORK", answered("opened"));
    const store = newStore();
    await arrive(one.sdk, store);
    await through(send(one.sdk, store, input, noop));
    expect(at(store)?.phase).toBe("opened");
    expect(one.asked.at(-1)?.json).toEqual({ id, version: 1, waiting: true });

    const lost = forum(
      answered("checking"),
      ...Array<Answer>(20).fill("NETWORK"),
    );
    const other = newStore();
    await arrive(lost.sdk, other);
    await through(send(lost.sdk, other, input, noop));
    expect(at(other)).toMatchObject({ phase: "unsure", saved: { id } });

    const slow = forum(...Array<Answer>(21).fill(answered("checking")));
    const third = newStore();
    await arrive(slow.sdk, third);
    await through(send(slow.sdk, third, input, noop));
    expect(at(third)?.phase).toBe("draft");
    expect(slow.kept.size).toBe(0);
  });

  it("finds an unconfirmed send again after a reload", async () => {
    const before = forum("TIMEOUT", "TIMEOUT", "TIMEOUT");
    const closed = newStore();
    await arrive(before.sdk, closed);
    await through(send(before.sdk, closed, input, noop));
    expect(before.kept.size).toBe(1);

    const { sdk, asked, answers, kept } = before;
    const store = newStore();
    await arrive(sdk, store);
    expect(at(store)).toMatchObject({
      phase: "unsure",
      input,
      earlier: true,
      asking: false,
    });
    expect(store.get(sendFormAtom)).toMatchObject({
      each: "1.00",
      count: "10",
    });
    answers.push(answered("opened"));
    await through(askAgain(sdk, store, at(store) as Unsure));
    expect(asked.at(-1)?.json).toEqual(input);
    expect(at(store)?.phase).toBe("opened");
    expect(kept.size).toBe(0);
  });

  it("keeps it for the one who sent it, and lets go of it when told to", async () => {
    const first = forum("TIMEOUT", "TIMEOUT", "TIMEOUT");
    const store = newStore();
    await arrive(first.sdk, store);
    await through(send(first.sdk, store, input, noop));

    const other = newStore();
    const theirs = {
      ...first.sdk,
      user: { getCurrent: async () => ({ id: 7 }) },
    };
    await arrive(theirs as unknown as MiniSdk, other);
    expect(at(other)).toBeNull();

    leave(first.sdk, store, at(store) as Unsure);
    expect(at(store)).toBeNull();
    await vi.runAllTimersAsync();
    expect(first.kept.size).toBe(0);
  });

  it("shows one sent from another window before a new one goes", async () => {
    const { sdk, asked, answers, kept } = forum(
      "TIMEOUT",
      "TIMEOUT",
      "TIMEOUT",
    );
    const one = newStore();
    const two = newStore();
    await arrive(sdk, one);
    await arrive(sdk, two);
    await through(send(sdk, one, input, noop));
    const stored = [...kept.values()];
    const requests = asked.length;

    const second = { ...input, requestId: other, title: "第二个" };
    const typed = formOf(second);
    two.set(sendFormAtom, typed);
    const no = vi.fn();
    await through(send(sdk, two, second, no));
    expect(at(two)).toMatchObject({ phase: "unsure", input, earlier: true });
    expect(asked).toHaveLength(requests);
    expect(no).not.toHaveBeenCalled();
    expect([...kept.values()]).toEqual(stored);

    // Confirmed there; the new one is still filled in, and goes after it.
    answers.push(answered("opened"), answered("opened"));
    await through(askAgain(sdk, two, at(two) as Unsure));
    expect(at(two)?.phase).toBe("opened");
    expect(asked.at(-1)?.json).toEqual(input);
    expect(kept.size).toBe(0);
    expect(two.get(sendFormAtom)).toBe(typed);
    await through(send(sdk, two, second, no));
    expect(asked.at(-1)?.json).toEqual(second);
    expect(at(two)?.phase).toBe("opened");
    expect(two.get(sendFormAtom)).toMatchObject({ title: "", count: "" });
  });

  it("removes and writes over none but its own", async () => {
    const { sdk, answers, kept } = forum("TIMEOUT", "TIMEOUT", "TIMEOUT");
    const store = newStore();
    await arrive(sdk, store);
    await through(send(sdk, store, input, noop));
    const [key = ""] = kept.keys();
    // It was let go of in another window, which then sent one of its own.
    const theirs = JSON.stringify({
      input: { ...input, requestId: other },
      saved: null,
    });
    kept.set(key, theirs);

    const unsure = at(store) as Unsure;
    answers.push(answered("draft"), "TIMEOUT", "TIMEOUT", "TIMEOUT");
    await through(askAgain(sdk, store, unsure));
    expect(kept.get(key)).toBe(theirs);
    const draft = at(store) as Extract<Sending, { result: MiniSendResult }>;
    expect(draft.phase).toBe("draft");
    await through(openAgain(sdk, store, draft));
    expect(kept.get(key)).toBe(theirs);
    leave(sdk, store, at(store) as Unsure);
    await vi.runAllTimersAsync();
    expect(kept.get(key)).toBe(theirs);
  });

  it("asks again who sends when the 社区 did not say in time", async () => {
    const { sdk, kept } = forum("TIMEOUT", "TIMEOUT", "TIMEOUT");
    const closed = newStore();
    await arrive(sdk, closed);
    await through(send(sdk, closed, input, noop));
    expect(kept.size).toBe(1);

    // As the SDK does: a limit of its own, or none.
    const stalled = vi.fn(
      (options?: { timeoutMs?: number }) =>
        new Promise<never>((_, fail) => {
          if (options?.timeoutMs)
            setTimeout(
              () => fail(Object.assign(new Error(), { code: "TIMEOUT" })),
              options.timeoutMs,
            );
        }),
    );
    const slow = { ...sdk, user: { getCurrent: stalled } } as never;
    const store = newStore();
    await through(arrive(slow, store));
    expect(store.get(senderAtom)).toBe("unknown");
    expect(at(store)).toBeNull();

    // Asked again, and on the way back to the page meanwhile: the one not
    // answered takes nothing back.
    const again = arrive(slow, store);
    expect(store.get(senderAtom)).toBeNull();
    await arrive(sdk, store);
    expect(store.get(senderAtom)).toBe(332940);
    expect(at(store)).toMatchObject({ phase: "unsure", input, earlier: true });
    await through(again);
    expect(store.get(senderAtom)).toBe(332940);
  });

  it("knows a guest from one the 社区 did not name", async () => {
    const { sdk } = forum();
    const store = newStore();
    const guest = { ...sdk, user: { getCurrent: async () => null } };
    await arrive(guest as unknown as MiniSdk, store);
    expect(store.get(senderAtom)).toBe("guest");
  });

  it("writes nothing down before it is known who sends", async () => {
    const { sdk, kept } = forum("TIMEOUT", "TIMEOUT", "TIMEOUT");
    const store = newStore();
    await through(send(sdk, store, input, noop));
    expect(at(store)?.phase).toBe("unsure");
    expect(kept.size).toBe(0);
  });

  it("sends all the same where the storage does not answer", async () => {
    const { sdk } = forum(answered("opened"));
    const never = () => new Promise<never>(noop);
    const stuck = {
      ...sdk,
      localStorage: { getItem: never, setItem: never, removeItem: never },
    } as unknown as MiniSdk;
    const store = newStore();
    await through(arrive(stuck, store));
    await through(send(stuck, store, input, noop));
    expect(at(store)?.phase).toBe("opened");
  });
});

const source = (key: MiniSendSource["key"], ok = true) =>
  ({
    key,
    ok,
    text: key,
    unit: "LDC",
    availableMinor: null,
    maxShareMinor: null,
  }) as MiniSendSource;
const options = (...sources: MiniSendSource[]) =>
  ({
    sources,
    fields: [],
    limits: {
      titleCharacters: 100,
      infoCharacters: 10_000,
      passwords: 32,
      count: 1000,
      deadlineDays: 90,
    },
  }) as unknown as MiniSendOptions;
const filled: SendForm = {
  ...emptyForm(),
  each: "1.00",
  count: "10",
  passwords: [passwordRow("周末口令2026")],
};

describe("the form of 发红包", () => {
  it("stays with the source it has, able to pay or not", () => {
    const form: SendForm = { ...filled, funding: "balance" };
    const paused = options(source("merchant"), source("balance", false));
    expect(sourceOf(form, paused)?.key).toBe("balance");
    const gone = options(source("merchant"));
    expect(sourceOf(form, gone)).toBeUndefined();
    expect(problemsOf(form, gone, undefined).funding).toBeTruthy();
    expect(sourceOf(filled, paused)?.key).toBe("merchant");
  });

  it("has no total too large to be an amount", () => {
    const form = { ...filled, each: "100000", count: "999999999" };
    expect(figuresOf(form).total).toBeNull();
    const all = options(source("balance"));
    const most = { ...filled, each: "90071992547409.91", count: "1000" };
    expect(problemsOf(most, all, all.sources[0]).each).toBeTruthy();
    expect(problemsOf(filled, all, all.sources[0])).toEqual({});
  });

  it("takes an amount copied off a page, and sends plain digits", () => {
    const all = options(source("balance"));
    const first = all.sources[0] as MiniSendSource;
    const pasted = { ...filled, each: "1,234.50", count: "1,000" };
    expect(figuresOf(pasted)).toMatchObject({
      count: 1000,
      total: 123_450_000,
    });
    expect(problemsOf(pasted, all, first)).toEqual({});
    const sent = inputOf(pasted, all, first);
    expect(JSON.stringify(sent)).not.toMatch(/\d,\d/);
    expect(miniSendSchema.safeParse(sent).success).toBe(true);
    // 1,5 may be a slip for 1.5: asked again, never read as 15.
    expect(
      problemsOf({ ...filled, each: "1,5" }, all, first).each,
    ).toBeTruthy();
    // What is said about them has separators.
    const poor = {
      ...first,
      availableMinor: 123_450,
    } as MiniSendSource;
    expect(
      problemsOf({ ...filled, each: "200", count: "10" }, options(poor), poor)
        .each,
    ).toContain("一共要 2,000.00 ");
  });

  it("comes back from what was sent", () => {
    const all = options(source("balance"));
    const { requestId: _, ...sent } = input;
    expect(
      inputOf(formOf(input), all, all.sources[0] as MiniSendSource),
    ).toMatchObject(sent);
  });

  it("has a request number without crypto.randomUUID too", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => bytes.fill(255),
    });
    const all = options(source("balance"));
    const sent = inputOf(filled, all, all.sources[0] as MiniSendSource);
    expect(miniSendSchema.safeParse(sent).success).toBe(true);
  });

  it("takes a number as it is typed", () => {
    const fields = [
      { key: "rate", type: "number", label: "", default: 10, min: 1, max: 100 },
    ] as MiniSendField[];
    const typed = (text: string) => valuesWith(fields, {}, { rate: text });
    expect(changedValues(fields, typed("1.05"))).toEqual({ rate: 1.05 });
    expect(changedValues(fields, typed("10"))).toEqual({});
    expect(fieldProblems(fields, typed("1.0"))).toEqual({});
    for (const text of ["", "1.", "0.05", "abc"])
      expect(fieldProblems(fields, typed(text))).toHaveProperty("more-rate");
  });
});

describe("what goes along to 红包站", () => {
  const searchOf = (to: string) =>
    Object.fromEntries(new URL(to, "https://hb.example").searchParams);
  const text =
    "第一行 & 100% #1 + 1\n\n第二行 😀 a=b [链接](https://x.y/?a=1&b=2)";

  it("reads there just as it was written here", () => {
    const form: SendForm = {
      ...filled,
      title: " a+b & 50% 😀 #1 ",
      beforeInfo: text,
      more: { afterClaimInfo: `谢谢 1+1\n${text}` },
    };
    const to = withFilled("/new?mode=timed_draw", form);
    expect(searchOf(to)).toEqual({
      mode: "timed_draw",
      participation: "password",
      title: "a+b & 50% 😀 #1",
    });
    expect(fillInHref(to)).toEqual({
      password: "周末口令2026",
      beforeInfo: text,
      afterClaimInfo: `谢谢 1+1\n${text}`,
    });
    expect(namesInHref(to)).toEqual(["标题", "口令", "说明", "领取后附言"]);
    // Nothing servers are sent has the 口令 or the notes.
    expect(decodeURIComponent(to.split("#")[0] ?? "")).not.toMatch(
      /周末口令|第一行/,
    );
  });

  it("leaves the address of an untouched form, and any other, alone", () => {
    for (const to of ["/new", "/new?mode=code"])
      expect(withFilled(to, emptyForm())).toBe(to);
    for (const to of ["/", "/points/1", "/new/x", "/new?mode=code#x=1"])
      expect(withFilled(to, filled)).toBe(to);
  });

  it("goes with the link's 玩法, else the form's own, never its amounts", () => {
    const form: SendForm = { ...filled, mode: "random", total: "88.88" };
    expect(searchOf(withFilled("/new", form)).mode).toBe("random");
    const to = withFilled("/new?mode=custom", form);
    expect(searchOf(to).mode).toBe("custom");
    expect(to).not.toContain("88.88");
  });

  it("brings the first 口令 that is one, and none to 直接领取", () => {
    const passwords = ["", "短", "周末口令2026", "另一个口令2026"].map((each) =>
      passwordRow(each),
    );
    const to = withFilled("/new", { ...filled, passwords });
    expect(fillInHref(to)).toEqual({ password: "周末口令2026" });
    const direct = withFilled("/new", {
      ...filled,
      passwords,
      participation: "direct",
    });
    expect(searchOf(direct).participation).toBe("direct");
    expect(direct).not.toContain("#");
  });

  it("leaves behind only the text there is no room for, the 附言 first", () => {
    const long = "长".repeat(3000);
    const both: SendForm = {
      ...filled,
      beforeInfo: long,
      more: { afterClaimInfo: long },
    };
    const to = withFilled("/new", both);
    expect(to.length).toBeLessThanOrEqual(MINI_HOP_MAX_CHARACTERS);
    expect(namesInHref(to)).toEqual(["口令", "说明"]);
    expect(
      namesInHref(withFilled("/new", { ...both, beforeInfo: long.repeat(3) })),
    ).toEqual(["口令", "领取后附言"]);
  });

  it("is named only as far as /new takes it", () => {
    expect(namesInHref("/new")).toEqual([]);
    expect(namesInHref("/new?title=x#password=周末口令2026")).toEqual([]);
    expect(
      namesInHref(withFilled("/new?mode=code", { ...filled, title: "x" })),
    ).toEqual(["标题"]);
  });
});
