import { readUsernameFile } from "@hb/contracts";

// 批量导入's 从网址读取 (docs/claim-scope-design.md §5): the browser itself
// reads the address, once, when asked; nothing of it is kept or sent here,
// and opening never reads it again.

/** The most a list may weigh: 100 people are a few KB. */
const mostBytes = 1024 * 1024;
const patience = 15_000;

export type RemoteList =
  | { ok: true; names: string[]; skipped: number }
  | { ok: false; message: string };

/** A GitHub file's or Gist's page as the plain file under it. */
function plainFile(url: URL) {
  const blob =
    url.hostname === "github.com" &&
    /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/.exec(url.pathname);
  if (blob)
    return `https://raw.githubusercontent.com/${blob[1]}/${blob[2]}/${blob[3]}`;
  if (
    url.hostname === "gist.github.com" &&
    /^\/[^/]+\/[0-9a-f]+\/?$/.test(url.pathname)
  )
    return `https://gist.githubusercontent.com${url.pathname.replace(/\/$/, "")}/raw`;
  return url.href;
}

/** The body as text, or null once it is over `mostBytes`. */
async function textWithin(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > mostBytes) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

const failed = (message: string): RemoteList => ({ ok: false, message });

/** The names at an address. Throws only when `signal` gives up on it. */
export async function readRemoteList(
  address: string,
  signal: AbortSignal,
): Promise<RemoteList> {
  const typed = address.trim();
  const url = URL.canParse(typed) ? new URL(typed) : null;
  if (url?.protocol !== "https:" || url.username || url.password)
    return failed("请填 https:// 开头的网址。");
  // One signal for both: AbortSignal.any is too new for older iPhones.
  const stop = new AbortController();
  const giveUp = () => stop.abort();
  signal.addEventListener("abort", giveUp);
  const timer = window.setTimeout(giveUp, patience);
  try {
    const response = await fetch(plainFile(url), {
      signal: stop.signal,
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok)
      return failed(
        response.status === 404
          ? "这个网址上没有文件（404）。"
          : `对方网站没有给出名单（${response.status}）。`,
      );
    const text = await textWithin(response);
    if (text === null)
      return failed("这个文件超过 1 MB，请只复制需要的用户名粘贴到上面。");
    if (/^\s*<(?:!doctype|html|\?xml)/i.test(text))
      return failed(
        "这是一个网页，不是名单文件。请打开它，复制用户名粘贴到上面。",
      );
    const { names, invalid } = readUsernameFile(text);
    return names.length > 0
      ? { ok: true, names, skipped: invalid.length }
      : failed("这个文件里没有用户名。");
  } catch (error) {
    if (signal.aborted) throw error;
    // The browser says no more than this: refused by the site (CORS), or
    // not reached at all.
    return failed(
      stop.signal.aborted
        ? "对方网站太久没有回应，稍后再试。"
        : "读不到。网址打不开，或者对方网站不允许别的网站读取。请打开它，复制用户名粘贴到上面。",
    );
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", giveUp);
  }
}
