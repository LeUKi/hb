// What the mini app keeps for itself (docs/mini-app-design.md §12), and how
// it takes a request that was never answered.
import { describe, expect, it } from "vitest";
import { HongbaoError, readHome } from "../../apps/mini/src/api";
import {
  type RecentPassword,
  readRecent,
  withRecent,
} from "../../apps/mini/src/recent-passwords";

const entry = (
  password: string,
  status: RecentPassword["status"] = "unmatched",
): RecentPassword => ({ password, status });

describe("最近输入 in the mini app", () => {
  it("is newest first, each 口令 once, ten at most", () => {
    let list: RecentPassword[] = [];
    for (let index = 0; index < 12; index += 1)
      list = withRecent(list, entry(`口令${index}`));
    expect(list).toHaveLength(10);
    expect(list[0]?.password).toBe("口令11");
    list = withRecent(list, entry("口令5", "matched"));
    expect(list[0]).toEqual(entry("口令5", "matched"));
    expect(list.filter(({ password }) => password === "口令5")).toHaveLength(1);
  });

  it("reads nothing out of what it did not write", () => {
    for (const text of [null, "", "{", "{}", "null", '"x"'])
      expect(readRecent(text)).toEqual([]);
    expect(
      readRecent(
        JSON.stringify([null, { password: 1, status: "matched" }, entry("好")]),
      ),
    ).toEqual([entry("好")]);
  });
});

describe("an answer the mini app never got", () => {
  it("is lost, unless the 社区 kept the request back", () => {
    expect(new HongbaoError(0, "TIMEOUT", "").lost).toBe(true);
    expect(new HongbaoError(0, "ANYTHING_ELSE", "").lost).toBe(true);
    expect(new HongbaoError(0, "PERMISSION_DENIED", "").lost).toBe(false);
    expect(new HongbaoError(409, "ALREADY", "").lost).toBe(false);
  });

  it("is waited for so long only: the SDK sets no limit", async () => {
    const asked: unknown[] = [];
    const sdk = {
      http: {
        request: async (_: string, options: unknown) => {
          asked.push(options);
          throw Object.assign(new Error(), { code: "TIMEOUT" });
        },
      },
    } as unknown as Parameters<typeof readHome>[0];
    await expect(readHome(sdk)).rejects.toMatchObject({ lost: true });
    expect(asked).toEqual([{ timeoutMs: 15_000 }]);
  });
});
