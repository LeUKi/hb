// 我的结果's 称号 (apps/web/src/lib/hongbao.ts): 手气王 is told by the share,
// wherever its row is in the 名单, 20 of which are read.
import { describe, expect, it } from "vitest";
import {
  luckOf,
  mineOf,
  type PublicView,
  type Roster,
  type RosterRow,
} from "../../apps/web/src/lib/hongbao";

const view = {} as PublicView;
const claim = {
  id: "mine",
  amount: "9.99",
  claimedAt: "2026-12-26T00:00:00.000Z",
};
const mine = (roster: Roster) =>
  mineOf({ claim, registration: null } as never, view, roster)?.titles;
const row = (titles: RosterRow["titles"]) =>
  ({ id: "mine", you: true, titles }) as RosterRow;

describe("我的结果's 称号", () => {
  it("are there without its row", () => {
    const luck = { highestClaimIds: ["mine"], lowestClaimIds: ["other"] };
    expect(mine({ kind: "claims", rows: [], luck })).toEqual(["highest"]);
    expect(luckOf(luck, "other")).toEqual(["lowest"]);
    expect(luckOf(luck, undefined)).toEqual([]);
  });

  it("go by what is said of the whole 名单, over a row's own", () => {
    const luck = { highestClaimIds: ["other"], lowestClaimIds: [] };
    expect(
      mine({ kind: "claims", rows: [row(["highest", "fastest"])], luck }),
    ).toEqual(["fastest"]);
  });

  it("are the row's where nothing is said of the whole", () => {
    expect(mine({ kind: "claims", rows: [row(["highest"])] })).toEqual([
      "highest",
    ]);
    expect(mine({ kind: "registrations", rows: [] })).toEqual([]);
  });
});
