import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blockedAndNamed,
  blockedFormOf,
  copyFormOf,
  emptyForm,
  type FormState,
  formOf,
  inputOf,
  openedInputOf,
} from "../../apps/web/src/components/hongbao-form/form-state";
import {
  keepForm,
  takeKeptForm,
} from "../../apps/web/src/components/hongbao-form/kept-form";
import {
  type ClaimBlocked,
  emptyActivityInput,
  type ManagedActivity,
} from "../../packages/contracts/src/index";

// 黑名单 in the 发红包 form (docs/claim-blocklist-design.md §7): 📝 reads
// its 红包 again while the form stays as it is, so what is sent must not
// undo a list changed elsewhere meanwhile.

const a = { username: "a", linuxDoId: "1" };
const b = { username: "b", linuxDoId: "2" };

function saved(
  blocked: ClaimBlocked | undefined,
  more: Partial<ManagedActivity> = {},
  config: Partial<ManagedActivity["config"]> = {},
) {
  return {
    id: "activity",
    status: "active",
    participationMode: "password",
    config: {
      ...emptyActivityInput(),
      title: "红包",
      passwords: ["表单口令2026"],
      money: { mode: "fixed", totalAmount: "0.30", count: 3 },
      ...(blocked ? { blocked } : {}),
      ...config,
    },
    ...more,
  } as ManagedActivity;
}

/** What 📝 sends: opened on `from`, changed by `change`, `now` as last read. */
function sentBy(
  from: ManagedActivity,
  now: ManagedActivity,
  change: (form: FormState) => FormState = (form) => form,
) {
  const before = formOf(from);
  const form = change({ ...before, title: "改过的标题" });
  return {
    opened: openedInputOf(now, form, before.blocked).blocked,
    draft: inputOf(form, "", {
      before: before.blocked,
      now: now.config.blocked,
    }).blocked,
  };
}

const only =
  (...blocked: ClaimBlocked) =>
  (form: FormState) => ({ ...form, blocked: blockedFormOf(blocked) });

describe("黑名单 as 📝 sends it", () => {
  it("sends the list last read when it was left alone here: added to, taken off or cleared elsewhere", () => {
    for (const [from, now] of [
      [undefined, [a]],
      [[a], [a, b]],
      [[a, b], [b]],
      [[a], undefined],
    ] as const)
      expect(sentBy(saved(from && [...from]), saved(now && [...now]))).toEqual({
        opened: now,
        draft: now,
      });
  });

  it("sends the list as changed here, an empty one to take everyone off", () => {
    expect(sentBy(saved([a]), saved([a]), only(a, b))).toEqual({
      opened: [a, b],
      draft: [a, b],
    });
    expect(sentBy(saved([a]), saved([a]), only())).toEqual({
      opened: [],
      draft: [],
    });
  });

  it("sends what is saved once it is over", () => {
    const over = saved([a], { status: "ended" });
    expect(
      openedInputOf(over, only(b)(formOf(over)), blockedFormOf([a])).blocked,
    ).toEqual([a]);
  });

  it("keeps a copy's list on a new 红包, and says nothing without one", () => {
    const copy = copyFormOf(saved([a], { status: "ended" }), new Set());
    expect(inputOf(copy, "").blocked).toEqual([a]);
    expect("blocked" in inputOf(formOf(saved(undefined)), "")).toBe(false);
  });
});

describe("in 黑名单 and among 指定的人", () => {
  const named = [{ username: "old", linuxDoId: "1" }];

  it("tells someone renamed since, and whoever has the old name now, once the range is fixed", () => {
    const form = formOf(saved(undefined, {}, { scope: { users: named } }));
    const both = (user: ClaimBlocked[number]) =>
      blockedAndNamed(only(user)(form), named).length;
    expect(both({ username: "new", linuxDoId: "1" })).toBe(1);
    expect(both({ username: "old", linuxDoId: "2" })).toBe(0);
  });

  it("goes by the form's own 指定的人 in a draft", () => {
    const form = formOf(saved([a], { status: "draft" }));
    const scope = { limited: true, levels: [], users: [{ username: "A" }] };
    expect(blockedAndNamed({ ...form, scope })).toHaveLength(1);
    expect(
      blockedAndNamed({ ...form, scope: { ...scope, limited: false } }),
    ).toHaveLength(0);
  });
});

describe("a form kept by an older build", () => {
  beforeEach(() => {
    const items = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("comes back to a 红包 now answered with 允许加注 and 改发到对方的🐟额 off, not with one turned on since", () => {
    const typed = (activity: ManagedActivity) => {
      const older = saved(undefined);
      keepForm("user", older, { ...formOf(older), title: "没存的标题" });
      return takeKeptForm("user", activity)?.form.title;
    };
    const off = { allowRaise: false, convertToBalance: false };
    expect(typed(saved(undefined, {}, off))).toBe("没存的标题");
    for (const on of [{ allowRaise: true }, { convertToBalance: true }])
      expect(typed(saved(undefined, {}, { ...off, ...on }))).toBeUndefined();
  });

  it("comes back with the 黑名单 its 红包 has, or an empty one on /new", () => {
    const older = ({ blocked: _blocked, ...form }: FormState) =>
      ({ ...form, title: "没存的标题" }) as FormState;
    const activity = saved([a]);
    keepForm("user", activity, older(formOf(activity)));
    const kept = takeKeptForm("user", activity);
    expect(kept?.form.title).toBe("没存的标题");
    expect(kept?.form.blocked).toEqual(blockedFormOf([a]));
    keepForm("user", undefined, older(emptyForm()));
    expect(takeKeptForm("user")?.form.blocked).toEqual([]);
  });
});
