import {
  MINI_APP_HONGBAO_PARAM,
  MINI_APP_PAGE_PARAM,
  MINI_APP_TIP_PARAM,
  MINI_NOTICE_COUNT_PARAM,
  MINI_NOTICE_FOR_PARAM,
  MINI_NOTICE_PAGE,
} from "@hb/contracts";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App, createMiniRouter } from "./app";
import { getSdk, type MiniTheme } from "./sdk";
import "./mini.css";

// Started by the forum once its SDK is installed: the root comes with the
// body fragment (template.html). The forum link names the 红包 (`?hb=`);
// the forum's theme picks light or dark and reduced motion.
// lifecycle.ready() follows the first render at once, not on the next frame:
// the forum may keep the frame hidden until then, and a frame that is
// display: none gets no frames — the first sandbox build waited for one and
// showed 加载失败 (docs/mini-app-design.md §5). It is called on an error
// too, with the error shown, as the developer guide asks.

const systemTheme = () => ({
  mode: window.matchMedia("(prefers-color-scheme: dark)").matches
    ? ("dark" as const)
    : ("light" as const),
  reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
});

function showError(element: HTMLElement, error: unknown) {
  const message = document.createElement("p");
  message.className = "px-5 py-8 text-center text-sm text-danger";
  message.textContent = `小程序没能启动：${error instanceof Error ? error.message : String(error)}`;
  element.replaceChildren(message);
}

/**
 * In a post a page that can scroll takes a phone's whole swipe, and the
 * post under it stops (docs/mini-app-design.md §4). The 社区 grows the frame
 * to the page, so the page scrolls only once the frame has stopped short of
 * it (the 社区's limit), not in the moment before the frame catches up.
 */
function holdScrollWhileItFits() {
  const page = document.documentElement;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cut = () => page.scrollHeight - window.innerHeight > 2;
  const check = () => {
    clearTimeout(timer);
    if (!cut()) {
      page.dataset.holdScroll = "";
      return;
    }
    timer = setTimeout(() => {
      if (cut()) delete page.dataset.holdScroll;
    }, 500);
  };
  const observer = new ResizeObserver(check);
  observer.observe(page);
  observer.observe(document.body);
  window.addEventListener("resize", check);
  check();
}

async function start() {
  holdScrollWhileItFits();
  const element =
    document.getElementById("hb-mini-root") ??
    document.body.appendChild(document.createElement("div"));
  const sdk = getSdk();
  if (!sdk) {
    showError(element, new Error("要在社区里打开。"));
    return;
  }
  const root = createRoot(element, {
    onUncaughtError: (error) => showError(element, error),
  });
  try {
    await sdk.ready;
    const [launch, theme] = await Promise.all([
      sdk.permissions.has("launch.read")
        ? sdk.launch.getParameters().catch(() => null)
        : null,
      sdk.permissions.has("theme.read")
        ? sdk.theme.get().catch(systemTheme)
        : systemTheme(),
    ]);
    const id = launch?.query[MINI_APP_HONGBAO_PARAM]?.[0]?.trim() || null;
    // 打赏 (docs/tip-design.md §7): `?tip=<卡号>` names a 打赏卡.
    const tip = launch?.query[MINI_APP_TIP_PARAM]?.[0]?.trim() || null;
    // 通知测试页 (docs/mini-app-design.md §11): `?page=test`; 发红包 (§13):
    // `?page=send`; 增加微通知 (§15): `?page=notice&for=`, of the 红包 `hb`.
    const named = launch?.query[MINI_APP_PAGE_PARAM]?.[0];
    const page = named === "test" || named === "send" ? named : null;
    const notice =
      named === MINI_NOTICE_PAGE
        ? {
            what: launch?.query[MINI_NOTICE_FOR_PARAM]?.[0]?.trim() || "any",
            id,
            count: launch?.query[MINI_NOTICE_COUNT_PARAM]?.[0]?.trim() || null,
          }
        : null;
    // The site's parts read a router: one page in memory, loaded before
    // the first render so that render has it.
    const router = createMiniRouter();
    await router.load();
    const render = (
      next: Pick<MiniTheme, "mode" | "reducedMotion"> &
        Partial<Pick<MiniTheme, "background">>,
    ) => {
      const html = document.documentElement;
      html.dataset.mode = next.mode;
      // In dark the page is the forum's own background (mini.css); 增加微通知
      // always, as it is shorter than the small window it opens in, and the
      // forum's shows under it.
      if (
        (next.mode === "dark" || notice) &&
        next.background &&
        CSS.supports("color", next.background)
      )
        html.style.setProperty("--mini-page", next.background);
      else html.style.removeProperty("--mini-page");
      root.render(
        <App
          sdk={sdk}
          id={id}
          tip={tip}
          page={page}
          notice={notice}
          mode={next.mode}
          reduced={next.reducedMotion}
          router={router}
        />,
      );
    };
    flushSync(() => render(theme));
    if (sdk.permissions.has("theme.read")) sdk.theme.onChange(render);
  } catch (error) {
    showError(element, error);
  } finally {
    void sdk.lifecycle.ready();
  }
}

void start();
