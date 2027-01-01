/*!
 * lafish的红包站 · 附带网页 SDK v1
 * 说明：https://hb.lafi.sh/help/page#sdk
 * v1 已有的写法不改，只修错、加新的。
 */

// The page beside a 红包 talks to the 红包 page around it (docs/judge-page-
// design.md §3, §11.8): only to the site this file was loaded from, and
// only to the window it is framed in. Everything goes by postMessage; the
// 红包 page answers what it can and pushes what changes.
(() => {
  if (window.hb) return;
  const script = document.currentScript;
  const site =
    script instanceof HTMLScriptElement && script.src
      ? new URL(script.src).origin
      : "https://hb.lafi.sh";
  const host = window.parent;
  const kinds = ["view", "hongbao", "announce", "me", "myView"];
  const listeners = new Map(
    [...kinds, "form"].map((kind) => [kind, new Set()]),
  );
  /** Asks sent and not yet answered, by number. */
  const waiting = new Map();
  let sequence = 0;
  /** What the 红包 page said on connecting, kept up to date by its pushes. */
  let state = null;
  let connecting = null;
  /**
   * 用网页填参数 (docs/judge-wake-design.md §7.2): the site's 发红包 form is
   * around this page and answers it, a 红包 page never is as well.
   */
  let filling = false;
  let asking = null;
  /** hb.setParams() on their way, and a push that came meanwhile. */
  let setting = 0;
  let missed = false;

  const failure = (code, text) => Object.assign(new Error(text), { code });

  function ask(type, fields) {
    return new Promise((resolve, reject) => {
      sequence += 1;
      waiting.set(sequence, { resolve, reject });
      host.postMessage({ hb: 1, id: sequence, type, ...fields }, site);
    });
  }

  function tell(kind, value) {
    for (const listener of listeners.get(kind)) {
      try {
        listener(value);
      } catch (error) {
        // One listener's error is the page's own; the others still hear.
        setTimeout(() => {
          throw error;
        });
      }
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== host || event.origin !== site) return;
    const message = event.data;
    if (message?.hb !== 1) return;
    if (typeof message.re === "number") {
      const pending = waiting.get(message.re);
      if (!pending) return;
      waiting.delete(message.re);
      if (message.error)
        pending.reject(failure(message.error.code, message.error.message));
      else pending.resolve(message.value);
      return;
    }
    if (message.event === "form") {
      if (!filling) return;
      // From before what this page has just set: read again once that is in.
      if (setting > 0) missed = true;
      else tell("form", message.value);
      return;
    }
    // The form is about to be read, or this page to close: a box still being
    // typed in hands over what it holds (`change` comes as it is left), and
    // that is on its way before this is answered.
    if (message.event === "settle") {
      document.activeElement?.blur?.();
      setTimeout(() => {
        host.postMessage({ hb: 1, id: message.id, type: "settled" }, site);
      });
      return;
    }
    if (!state) return;
    // How far the 红包 page's clock (the server's) is from this one.
    if (message.event === "clock") {
      if (typeof message.value === "number") state.clock = message.value;
      return;
    }
    if (!kinds.includes(message.event)) return;
    if (message.event === "announce") {
      // Several at once: oldest first, one by one.
      for (const line of message.value) tell("announce", line);
      return;
    }
    state[message.event] = message.value;
    tell(message.event, message.value);
  });

  /**
   * Knocks until the site's page answers, a quarter second apart, `times`
   * at most. Opened on its own or framed elsewhere, nobody does.
   */
  function knocking(type, times) {
    return new Promise((resolve, reject) => {
      if (host === window) {
        reject(failure("not_embedded", "没有连上红包页：网页要在红包页里打开"));
        return;
      }
      const knocks = [];
      let timer = 0;
      const knock = () => {
        if (knocks.length >= times) {
          clearInterval(timer);
          for (const id of knocks) waiting.delete(id);
          reject(failure("not_embedded", "没有连上红包页"));
          return;
        }
        sequence += 1;
        const id = sequence;
        knocks.push(id);
        waiting.set(id, {
          resolve: (value) => {
            clearInterval(timer);
            for (const other of knocks) waiting.delete(other);
            resolve(value);
          },
          reject,
        });
        host.postMessage({ hb: 1, id, type, version: 1 }, site);
      };
      timer = setInterval(knock, 250);
      knock();
    });
  }

  /** Connected to the 红包 page: ten seconds of knocking. */
  function ready() {
    if (connecting) return connecting;
    connecting = knocking("hello", 40).then((value) => {
      state = value;
      return {
        hongbao: value.hongbao,
        viewer: value.viewer,
        theme: value.theme,
        param: value.param ?? null,
      };
    });
    // Not connected: the next call knocks again.
    connecting.catch(() => {
      connecting = null;
    });
    return connecting;
  }

  /**
   * The 发红包 form around this page as it is now, asked each time (what a
   * page was given is its own to change); null where there is none: beside a
   * 红包, on its own, or a site from before this, which never answers (5 s).
   */
  function form() {
    if (filling) return ask("form", {});
    if (asking) return asking;
    asking = knocking("form", 20).then(
      (value) => {
        filling = value !== null;
        return value;
      },
      () => null,
    );
    // Not connected: the next call asks again.
    asking.then(() => {
      asking = null;
    });
    return asking;
  }

  /** What a push said while hb.setParams() was on its way, read again. */
  async function catchUp() {
    missed = false;
    const value = await form();
    if (setting > 0) missed = true;
    else tell("form", value);
  }

  const hb = Object.freeze({
    version: 1,
    ready,
    /** 判定器的公开数据：{ summary, data, at }，没有时 null。 */
    async view() {
      await ready();
      return state.view;
    },
    /** 看的人自己的情况：能不能参加、冷却到什么时候、领到多少、待结算、给这个红包预留了几条微通知、判定器给他定的下次更新。 */
    async me() {
      await ready();
      return state.me;
    },
    /** 判定器写给看的人自己的数据：{ summary, data }，没有时 null。 */
    async myView() {
      await ready();
      return state.myView ?? null;
    },
    /** 按服务器校准过的当前时间（毫秒）；看的人没登录时是本机时间。 */
    now() {
      return Date.now() + (state?.clock ?? 0);
    },
    /** 请红包页弹出登录卡片；要在看的人点了网页里的按钮时调用。 */
    async login() {
      if (navigator.userActivation && !navigator.userActivation.isActive)
        throw failure(
          "no_gesture",
          "hb.login 要在看的人点了网页里的按钮时调用",
        );
      await ready();
      return ask("login", {});
    },
    /** view、hongbao、announce、me、myView、form 有变化时调用 listener；返回取消订阅的函数。 */
    on(kind, listener) {
      if (!listeners.has(kind))
        throw new TypeError(
          `hb.on：没有“${kind}”，只有 view、hongbao、announce、me、myView、form`,
        );
      if (typeof listener !== "function")
        throw new TypeError("hb.on：第二个参数要是函数");
      listeners.get(kind).add(listener);
      // Listening connects; a page opened on its own just hears nothing.
      (kind === "form" ? form() : ready()).catch(() => {});
      return () => {
        listeners.get(kind).delete(listener);
      };
    },
    /** 替看的人提交一次；第一次会先问他允不允许。 */
    async submit(input) {
      if (typeof input !== "string")
        throw new TypeError("hb.submit：输入要是字符串");
      await ready();
      return ask("submit", { input });
    },
    /**
     * 替看的人参加，不用输入：判定器写了 onUserJoin 的红包（hongbao.joins 是 true），
     * 参加过才能提交。第一次会先问他允不允许；结果和 hb.submit 的一样。
     */
    async join() {
      await ready();
      // A 红包 page opened before this site had 参加 would never answer.
      if (typeof state.hongbao.joins !== "boolean")
        return {
          judged: false,
          reason: "error",
          message: "红包页要刷新一下才能参加",
        };
      return ask("join", {});
    },
    /** 把内容填进这个红包的指令框，不提交；所有红包都能用。 */
    async fill(text) {
      if (typeof text !== "string")
        throw new TypeError("hb.fill：内容要是字符串");
      await ready();
      return ask("fill", { text });
    },
    /**
     * 一个红包站签名的身份令牌，交给网页自己的后端验证（后端只信令牌）；第一次会先问他。
     * nonce 可选：后端先发的一次性随机串，8–128 个字母、数字或 -_.~，原样签进令牌。
     */
    async identity(options) {
      const nonce = options?.nonce;
      if (
        nonce !== undefined &&
        (typeof nonce !== "string" || !/^[A-Za-z0-9._~-]{8,128}$/.test(nonce))
      )
        throw new TypeError(
          "hb.identity：nonce 要是 8–128 个字母、数字或 -_.~",
        );
      await ready();
      return ask("identity", nonce === undefined ? {} : { nonce });
    },
    /**
     * 请红包页弹出分享窗口；要在看的人点了网页里的按钮时调用。链接后面的 ?p=
     * 是判定器给这个人写的（player.param）。text 可选：放在分享内容第一行的一句话，
     * 最多 60 个字。
     */
    async share(options) {
      if (navigator.userActivation && !navigator.userActivation.isActive)
        throw failure(
          "no_gesture",
          "hb.share 要在看的人点了网页里的按钮时调用",
        );
      if (options?.param !== undefined)
        throw new TypeError(
          "hb.share：链接参数由判定器写（player.param），这里只收 text",
        );
      const text = options?.text;
      if (
        text !== undefined &&
        (typeof text !== "string" ||
          /[\r\n]/.test(text) ||
          Array.from(text.trim()).length > 60)
      )
        throw new TypeError("hb.share：text 要是一行字，最多 60 个字");
      await ready();
      return ask("share", text !== undefined ? { text } : {});
    },
    /**
     * 请红包页让看的人给这个红包预留微通知，一共留到 count 条（1–120，已经预留的算在内）；
     * 要在他点了网页里的按钮时调用，先参加过才行。够了直接回；不够就弹窗，他点了才预留。
     */
    async reserve(count) {
      if (!Number.isInteger(count) || count < 1 || count > 120)
        throw new TypeError("hb.reserve：条数要是 1–120 的整数");
      if (navigator.userActivation && !navigator.userActivation.isActive)
        throw failure(
          "no_gesture",
          "hb.reserve 要在看的人点了网页里的按钮时调用",
        );
      await ready();
      return ask("reserve", { count });
    },
    /**
     * 判定器给看的人写的、还没到时间的提醒（player.reminders）：
     * [{ key, at, title, message, on }]，早的在前；on 是他打开了没有。没有、没参加、没登录都是 []。
     */
    async reminders() {
      await ready();
      // As hb.join(): a 红包 page opened before the site had them.
      return typeof state.hongbao.joins === "boolean"
        ? ask("reminders", {})
        : [];
    },
    /**
     * 替看的人打开或关掉一条提醒，或者几条一起（写成数组，最多 120 条）；要在他点了网页里的按钮时
     * 调用。打开的到时间私信他，每条用 1 条微通知：预留的够就直接打开，不够就弹窗，他点了才预留，
     * 几条一起也只弹一次。他可以先打开最近的几条，这时 missing 是还差几条。
     */
    async remind(key, on = true) {
      const keys = Array.isArray(key) ? [...new Set(key)] : [key];
      if (
        !keys.length ||
        keys.length > 120 ||
        keys.some((one) => typeof one !== "string" || !one) ||
        typeof on !== "boolean"
      )
        throw new TypeError(
          "hb.remind：要写成 hb.remind(提醒的 key, true 或 false)，几条一起写成 hb.remind([key, key])，最多 120 条",
        );
      if (navigator.userActivation && !navigator.userActivation.isActive)
        throw failure(
          "no_gesture",
          "hb.remind 要在看的人点了网页里的按钮时调用",
        );
      await ready();
      if (typeof state.hongbao.joins !== "boolean")
        return {
          saved: false,
          reason: "error",
          message: "红包页要刷新一下才能打开提醒",
        };
      return ask("remind", { keys, on });
    },
    /** 看的人自己的记录（他的提交和别人的判定改到他的），新的在前，一次 20 条；没登录时 null。 */
    async mine(next) {
      if (next !== undefined && next !== null && typeof next !== "string")
        throw new TypeError("hb.mine：参数是上一次拿到的 next");
      await ready();
      return ask("mine", { next: next ?? null });
    },
    /** 所有判定过的人 [{ id, name, avatar }]，按第一次被判定的先后；登不登录都有。 */
    async people() {
      await ready();
      return ask("people", {});
    },
    /**
     * 判定器用这个网页填参数时（export const form），发红包的人现在填的：
     * { values, problems, hongbao, version, theme }；别的时候 null。红包站等网页调用过
     * 它才显示网页。values、problems 或 hongbao 在别处变了，hb.on("form") 会收到。
     */
    form,
    /**
     * 改参数：{ key: 值 }，只写要改的；红包站收下以后回 { problems }，check() 说的晚一点由
     * hb.on("form") 给。没有这个参数、是密钥或地址、写法不对、超过 16 KB，都不收，会抛错。
     */
    async setParams(params) {
      if (
        typeof params !== "object" ||
        params === null ||
        Array.isArray(params)
      )
        throw new TypeError("hb.setParams：要写成 { 参数的 key: 值 }");
      if (!filling && (await form()) === null)
        throw failure(
          "not_filling",
          "hb.setParams 只能在发红包的人用这个网页填参数时用",
        );
      setting += 1;
      try {
        return await ask("setParams", { params });
      } finally {
        setting -= 1;
        if (setting === 0 && missed) catchUp();
      }
    },
  });
  Object.defineProperty(window, "hb", { value: hb, enumerable: true });
})();
