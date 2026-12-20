import { describe, expect, it } from "vitest";
import {
  activityInputSchema,
  blockedHas,
  CLAIM_BLOCK_LIMITS,
  claimBlockedSchema,
  claimScopeSchema,
  emptyActivityInput,
  levelsText,
  readClaimScope,
  readUsernameFile,
  readUsernameList,
  sameBlocked,
  sameNamedPerson,
  scopeAllows,
  scopeSentence,
  scopeTag,
} from "../src/index";

// 领取范围 (docs/claim-scope-design.md).
const viewer = { linuxDoId: "100", username: "Alice", trustLevel: 1 };
const named = (username: string, linuxDoId: string | null = null) => ({
  username,
  linuxDoId,
});

describe("领取范围", () => {
  it("lets in either part: a level picked, or a name", () => {
    expect(scopeAllows(undefined, viewer)).toBe(true);
    expect(scopeAllows({ levels: [2, 3, 4] }, viewer)).toBe(false);
    expect(scopeAllows({ levels: [0, 1] }, viewer)).toBe(true);
    // Any levels, not only a range: Lv0 and Lv2 leave Lv1 out.
    expect(scopeAllows({ levels: [0, 2] }, viewer)).toBe(false);
    // Not known yet: no level takes them; a name still does.
    const unknown = { ...viewer, trustLevel: null };
    expect(scopeAllows({ levels: [0, 1, 2, 3] }, unknown)).toBe(false);
    const both = { levels: [2, 3, 4], users: [named("alice")] };
    expect(scopeAllows(both, unknown)).toBe(true);
    expect(scopeAllows(both, { ...viewer, username: "bob" })).toBe(false);
  });

  it("knows someone by LINUX DO ID once noted, renamed or not; by name otherwise", () => {
    const byId = { users: [named("old-name", "100")] };
    expect(scopeAllows(byId, viewer)).toBe(true);
    expect(
      scopeAllows(byId, { ...viewer, linuxDoId: "200", username: "old-name" }),
    ).toBe(false);
    expect(scopeAllows({ users: [named("ALICE")] }, viewer)).toBe(true);
  });

  it("asks for at least one part, not every level, and no repeated names", () => {
    expect(claimScopeSchema.safeParse({}).success).toBe(false);
    expect(claimScopeSchema.safeParse({ users: [] }).success).toBe(false);
    expect(claimScopeSchema.safeParse({ levels: [] }).success).toBe(false);
    expect(
      claimScopeSchema.safeParse({ levels: [4, 0, 2, 1, 3] }).success,
    ).toBe(false);
    expect(claimScopeSchema.safeParse({ levels: [5] }).success).toBe(false);
    // Low to high, each once.
    expect(claimScopeSchema.parse({ levels: [3, 1, 3] }).levels).toEqual([
      1, 3,
    ]);
    // The first version's range still reads, as its levels.
    expect(
      claimScopeSchema.parse({ levels: { min: 0, max: 2 } }).levels,
    ).toEqual([0, 1, 2]);
    expect(
      claimScopeSchema.safeParse({ levels: { min: 0, max: 4 } }).success,
    ).toBe(false);
    expect(
      claimScopeSchema.safeParse({ levels: { min: 3, max: 1 } }).success,
    ).toBe(false);
    expect(
      claimScopeSchema.safeParse({ users: [named("a"), named("A")] }).success,
    ).toBe(false);
    expect(
      claimScopeSchema.safeParse({ users: [named("@bob")] }).data?.users?.[0]
        ?.username,
    ).toBe("bob");
    expect(
      claimScopeSchema.safeParse({
        users: Array.from({ length: 101 }, (_, index) => named(`u${index}`)),
      }).success,
    ).toBe(false);
  });

  it("reads a 红包 saved with a range as its levels", () => {
    expect(readClaimScope({ levels: { min: 3, max: 3 } })).toEqual({
      levels: [3],
    });
    expect(
      readClaimScope({ levels: { min: 0, max: 2 }, users: [named("a")] }),
    ).toEqual({ levels: [0, 1, 2], users: [named("a")] });
    expect(readClaimScope({ levels: [2, 0] })).toEqual({ levels: [0, 2] });
    expect(readClaimScope({ users: [named("a")] })).toEqual({
      users: [named("a")],
    });
    expect(readClaimScope(undefined)).toBeUndefined();
  });

  it("says it the same way everywhere, its 或 plain", () => {
    expect(levelsText([2, 3, 4])).toBe("Lv2 及以上");
    expect(levelsText([0, 1, 2])).toBe("Lv0–2");
    expect(levelsText([1, 2, 3])).toBe("Lv1–3");
    expect(levelsText([3])).toBe("Lv3");
    expect(levelsText([4])).toBe("Lv4");
    expect(levelsText([3, 1])).toBe("Lv1、Lv3");
    expect(levelsText([0, 1, 3, 4])).toBe("Lv0–1、Lv3–4");
    expect(levelsText([0, 2, 3, 4])).toBe("Lv0、Lv2–4");
    const both = {
      levels: [2, 3, 4],
      users: [{ username: "a" }, { username: "b" }, { username: "c" }],
    };
    expect(scopeTag(both)).toBe("仅限 Lv2 及以上或指定的 3 人");
    expect(scopeTag({ ...both, levels: [1, 2, 3] })).toBe(
      "仅限 Lv1–3 或指定的 3 人",
    );
    expect(scopeTag({ ...both, levels: [1, 3] })).toBe(
      "仅限 Lv1、Lv3 或指定的 3 人",
    );
    expect(scopeTag({ levels: [1, 2, 3] })).toBe("仅限 Lv1–3");
    expect(scopeTag({ levels: [1, 3] })).toBe("仅限 Lv1、Lv3");
    expect(scopeTag({ users: [{ username: "a" }] })).toBe("仅限指定的 1 人");
    expect(scopeSentence(both, "领")).toBe(
      "Lv2 及以上的人，或指定的 3 位，都能领。",
    );
    expect(scopeSentence({ users: [{ username: "a" }] }, "报名")).toBe(
      "只有指定的 1 位能报名。",
    );
    expect(scopeSentence({ levels: [2] }, "领")).toBe("Lv2 的人能领。");
    expect(scopeSentence({ ...both, levels: [1, 3] }, "领")).toBe(
      "Lv1、Lv3 的人，或指定的 3 位，都能领。",
    );
  });

  it("reads names pasted all at once, each once, and gives back the rest", () => {
    expect(
      readUsernameList(`@Alice bob,carol，dave、eve;frank；grace
https://linux.do/u/Heidi/summary
linux.do/u/ivan  @@judy\talice ALICE
张三 a/b https://example.com/u/x`),
    ).toEqual({
      names: [
        "Alice",
        "bob",
        "carol",
        "dave",
        "eve",
        "frank",
        "grace",
        "Heidi",
        "ivan",
        "judy",
      ],
      invalid: ["张三", "a/b", "https://example.com/u/x"],
    });
    expect(readUsernameList("  \n ")).toEqual({ names: [], invalid: [] });
    // Too long for a name, and the same bad piece shown once.
    expect(readUsernameList(`${"x".repeat(61)} @ @`)).toEqual({
      names: [],
      invalid: ["x".repeat(61), "@"],
    });
  });

  it("从网址读到的文件：JSON、引号和注释行", () => {
    expect(
      readUsernameFile(
        '\uFEFF# 名单 2026\r\n"alice","bob"\r\n// 下面是后来加的\r\n@carol https://linux.do/u/dave\r\n张三',
      ),
    ).toEqual({ names: ["alice", "bob", "carol", "dave"], invalid: ["张三"] });
    // Strings, or objects that say `username`, at any depth.
    expect(readUsernameFile('["alice", "Bob", "alice"]').names).toEqual([
      "alice",
      "Bob",
    ]);
    expect(
      readUsernameFile(
        '{"updated":"2026","users":[{"username":"alice","name":"Alice Li"},{"username":"bob","id":7}]}',
      ).names,
    ).toEqual(["alice", "bob"]);
    // Looks like JSON and is not: read as text.
    expect(readUsernameFile("[alice bob").names).toEqual(["bob"]);
    expect(readUsernameFile("{}")).toEqual({ names: [], invalid: [] });
  });
});

// 黑名单 (docs/claim-blocklist-design.md).
describe("黑名单", () => {
  const problem = (value: unknown) =>
    claimBlockedSchema.safeParse(value).error?.issues[0]?.message;

  it("takes 100 people, each once by LINUX DO ID, or by name when there is none", () => {
    const people = Array.from({ length: CLAIM_BLOCK_LIMITS.users }, (_, i) =>
      named(`u${i}`),
    );
    expect(claimBlockedSchema.safeParse(people).success).toBe(true);
    expect(problem([...people, named("one-more")])).toBe("黑名单最多 100 人");
    expect(problem([named("a", "1"), named("b", "1")])).toBe(
      "黑名单里有重复的人",
    );
    expect(problem([named("a"), named("@A")])).toBe("黑名单里有重复的人");
    // The same name here, two people: one renamed and not back since.
    expect(
      claimBlockedSchema.parse([named("a", "1"), named("A", "2"), named("a")]),
    ).toHaveLength(3);
    // A name that is all digits is not someone's ID.
    expect(
      claimBlockedSchema.safeParse([named("1"), named("a", "1")]).success,
    ).toBe(true);
    expect(claimBlockedSchema.parse([named("@bob")])).toEqual([named("bob")]);
    expect(claimBlockedSchema.parse([])).toEqual([]);
  });

  it("knows someone by ID once noted, by name otherwise", () => {
    expect(blockedHas(undefined, viewer)).toBe(false);
    expect(blockedHas([], viewer)).toBe(false);
    expect(blockedHas([named("old-name", "100")], viewer)).toBe(true);
    // Someone else has the name now.
    expect(blockedHas([named("alice", "200")], viewer)).toBe(false);
    expect(blockedHas([named("ALICE")], viewer)).toBe(true);
    expect(blockedHas([named("bob"), named("carol", "300")], viewer)).toBe(
      false,
    );
    // The form's people may have no ID at all.
    expect(sameNamedPerson({ username: "Bob" }, named("bob", "1"))).toBe(true);
    expect(sameNamedPerson(named("bob", "2"), named("bob", "1"))).toBe(false);
  });

  it("compares two lists by who is on them", () => {
    expect(sameBlocked(undefined, [])).toBe(true);
    expect(sameBlocked(undefined, [named("a")])).toBe(false);
    expect(sameBlocked([named("a")], [named("a"), named("b")])).toBe(false);
    expect(
      sameBlocked([named("b"), named("A")], [named("a"), named("b")]),
    ).toBe(true);
    // Noted since, on one side only.
    expect(sameBlocked([named("a", "1")], [named("a")])).toBe(true);
    expect(sameBlocked([named("a", "1")], [named("a", "2")])).toBe(false);
    // One person down twice: by ID, and by the name they have now.
    expect(sameBlocked([named("a", "1"), named("a")], [named("a", "1")])).toBe(
      true,
    );
  });

  it("comes with a 红包's input or not at all", () => {
    const input = {
      ...emptyActivityInput(),
      title: "LDC 活动",
      passwords: ["ABC123"],
      merchantId: "3423508c-4d81-44c5-86c2-0fba29ab868c",
    };
    expect(Object.hasOwn(activityInputSchema.parse(input), "blocked")).toBe(
      false,
    );
    const blocked = [named("someone", "12345"), named("not_here_yet")];
    expect(activityInputSchema.parse({ ...input, blocked }).blocked).toEqual(
      blocked,
    );
    expect(
      activityInputSchema.parse({ ...input, blocked: [] }).blocked,
    ).toEqual([]);
  });
});
