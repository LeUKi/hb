import { describe, expect, it } from "vitest";
import { PageQuiet } from "../../apps/web/src/lib/page-asks";

// What a 附带网页 may open again after the visitor closed it.
describe("PageQuiet", () => {
  const at = 1_800_000_000_000;

  it("lets a press through soon after, not one that comes with the closing", () => {
    const quiet = new PageQuiet();
    expect(quiet.allows(at)).toBe(true);
    quiet.hush(at);
    expect(quiet.allows(at + 50)).toBe(false);
    expect(quiet.allows(at + 800)).toBe(true);
  });

  it("stays shut for as long as a page keeps asking", () => {
    const quiet = new PageQuiet();
    quiet.hush(at);
    for (let ms = 100; ms < 60_000; ms += 100)
      expect(quiet.allows(at + ms)).toBe(false);
    expect(quiet.allows(at + 63_000)).toBe(true);
  });

  it("waits longer each time it is closed again, and forgets in a while", () => {
    const quiet = new PageQuiet();
    quiet.hush(at);
    quiet.hush(at + 1_000);
    expect(quiet.allows(at + 3_900)).toBe(false);
    expect(quiet.allows(at + 4_100)).toBe(true);
    quiet.hush(at + 5_000);
    expect(quiet.allows(at + 14_900)).toBe(false);
    quiet.hush(at + 60_000);
    expect(quiet.allows(at + 60_800)).toBe(true);
  });
});
