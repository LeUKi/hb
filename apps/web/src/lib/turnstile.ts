// Cloudflare Turnstile in the browser, for 领取前人机验证: its script, loaded
// once on demand (it must come from Cloudflare, never bundled or proxied),
// and the few widget calls the human check dialog makes.

const SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
/** Past this, the script is taken as unreachable (it may still arrive). */
const LOAD_TIMEOUT_MS = 15_000;

export type TurnstileOptions = {
  sitekey: string;
  action?: string;
  cData?: string;
  theme?: "light" | "dark" | "auto";
  language?: string;
  size?: "normal" | "flexible" | "compact";
  appearance?: "always" | "execute" | "interaction-only";
  retry?: "auto" | "never";
  "refresh-expired"?: "auto" | "manual" | "never";
  callback?: (token: string) => void;
  "error-callback"?: (code: string) => void;
  "expired-callback"?: () => void;
  "timeout-callback"?: () => void;
  "unsupported-callback"?: () => void;
};

export type Turnstile = {
  render(container: HTMLElement, options: TurnstileOptions): string | undefined;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
};

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let script: HTMLScriptElement | null = null;

/**
 * The Turnstile script, added once. Each call waits for it afresh: one that
 * timed out may still arrive, and one that failed is added again next time.
 */
export function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!script) {
    const created = document.createElement("script");
    created.src = SCRIPT_URL;
    created.async = true;
    // Its end is heard whether or not a call still waits on it: one that
    // failed (or loaded with nothing defined: an extension swapped it)
    // after every wait timed out is added again by the next 重试, not
    // waited on until a reload (sweep 2026-11-21, E7).
    const drop = () => {
      if (script !== created) return;
      created.remove();
      script = null;
    };
    created.addEventListener("error", drop);
    created.addEventListener("load", () => {
      if (!window.turnstile) drop();
    });
    document.head.append(created);
    script = created;
  }
  const element = script;
  return new Promise<Turnstile>((resolve, reject) => {
    const settle = (turnstile: Turnstile | undefined) => {
      window.clearTimeout(timer);
      element.removeEventListener("load", loaded);
      element.removeEventListener("error", failed);
      if (turnstile) resolve(turnstile);
      else reject(new Error("TURNSTILE_UNREACHABLE"));
    };
    // Loaded yet nothing defined: as if it failed (dropped above).
    const loaded = () => settle(window.turnstile);
    const failed = () => settle(undefined);
    const timer = window.setTimeout(() => settle(undefined), LOAD_TIMEOUT_MS);
    element.addEventListener("load", loaded);
    element.addEventListener("error", failed);
  });
}

/**
 * What went wrong, said to the person; Turnstile's code kept for a report.
 * `retry` says how to try again where it is shown: the 红包's dialog has
 * 重试, the 领红包 help's test its own button.
 */
export function turnstileProblemText(code: string, retry: string) {
  if (code === "unreachable" || code.startsWith("2005"))
    return `人机验证加载不出来，可能是网络连不上 Cloudflare 的验证服务（中国大陆网络常见）。换个网络后${retry}。`;
  if (code === "unsupported")
    return "这个浏览器不支持人机验证，换个浏览器再试。";
  if (code.startsWith("110"))
    return `本站的人机验证设置有问题（错误码 ${code}），请稍后再试。`;
  return `人机验证没有通过（错误码 ${code}）。${retry}；一直不过的话，关掉广告拦截插件或换个浏览器再试。`;
}
