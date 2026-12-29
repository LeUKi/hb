/**
 * Closed or refused, what a page asked for stays away this long: longer
 * each time it is closed again within AGAIN_MS.
 */
const QUIET_MS = [700, 3_000, 10_000];
const AGAIN_MS = 20_000;
/** Asked this often meanwhile, it is a loop, not a press: it waits on. */
const LOOP = 3;
const LOOP_MS = 2_000;

/**
 * What a 附带网页 asks for that opens something of the site's (登录, 分享,
 * the box, 网页的许可), after the visitor closed it: not again at once, and
 * from a page that keeps asking not until it has stopped. With a dialog up
 * nothing else can be pressed, so one that comes back the moment it is
 * closed leaves no way out of the page.
 */
export class PageQuiet {
  private until = 0;
  private asked = 0;
  private closedAt = 0;
  private times = 0;

  /** The visitor closed it, or said no. */
  hush(now = Date.now()) {
    this.times = now - this.closedAt < AGAIN_MS ? this.times + 1 : 0;
    this.closedAt = now;
    this.until =
      now + (QUIET_MS[Math.min(this.times, QUIET_MS.length - 1)] ?? 0);
    this.asked = 0;
  }

  /** Whether it may be opened, as asked now. */
  allows(now = Date.now()) {
    if (now >= this.until) return true;
    this.asked += 1;
    if (this.asked >= LOOP) this.until = Math.max(this.until, now + LOOP_MS);
    return false;
  }
}
