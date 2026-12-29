import { describe, expect, it } from "vitest";
import { PageQuiet } from "../../apps/web/src/lib/page-asks";

// What a 附带网页 may open again after the visitor closed it.
describe("PageQuiet", () => {
  const at = 1_800_000_000_000;

  it("lets a press through soon after, not one that comes with the closing", () => {
    const quiet = new PageQuiet();
    expect(quiet.allows(at)).toBe(true);
    quiet.hush(false, at);
    expect(quiet.allows(at + 50)).toBe(false);
    expect(quiet.allows(at + 800)).toBe(true);
  });

  it("stays shut for as long as a page keeps asking", () => {
    const quiet = new PageQuiet();
    quiet.hush(false, at);
    for (let ms = 100; ms < 60_000; ms += 100)
      expect(quiet.allows(at + ms)).toBe(false);
    expect(quiet.allows(at + 63_000)).toBe(true);
  });

  it("takes someone pressing again and again for that, not for a loop", () => {
    const quiet = new PageQuiet();
    quiet.hush(false, at);
    quiet.hush(false, at + 1_000);
    for (let ms = 2_000; ms < 4_000; ms += 500)
      expect(quiet.allows(at + ms)).toBe(false);
    expect(quiet.allows(at + 4_000)).toBe(true);
  });

  it("never waits long after what was put to use, however often", () => {
    const quiet = new PageQuiet();
    for (let round = 0; round < 6; round += 1) {
      const closed = at + round * 4_000;
      quiet.hush(true, closed);
      expect(quiet.allows(closed + 100)).toBe(false);
      expect(quiet.allows(closed + 800)).toBe(true);
    }
    // One sent away after that is the first again.
    quiet.hush(false, at + 24_000);
    expect(quiet.allows(at + 24_800)).toBe(true);
  });

  it("waits longer each time it is closed again, and forgets in a while", () => {
    const quiet = new PageQuiet();
    quiet.hush(false, at);
    quiet.hush(false, at + 1_000);
    expect(quiet.allows(at + 3_900)).toBe(false);
    expect(quiet.allows(at + 4_100)).toBe(true);
    quiet.hush(false, at + 5_000);
    expect(quiet.allows(at + 14_900)).toBe(false);
    quiet.hush(false, at + 60_000);
    expect(quiet.allows(at + 60_800)).toBe(true);
  });
});
