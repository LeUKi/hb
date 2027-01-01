// 红包站附带网页 SDK v1 的类型：网页里引用
// <script src="https://hb.lafi.sh/sdk/v1.js"></script> 以后的全局 hb。
// 说明见开发包的 AGENTS.md“SDK”。

/** 红包的公开信息。 */
export interface HbHongbao {
  id: string;
  title: string;
  /** 红包页的地址 */
  url: string;
  /** 是不是代码判定红包（只有它能提交） */
  code: boolean;
  /** 要先参加才能提交（判定器写了 onUserJoin）：没参加过的人（hb.me() 的 joined）先调 hb.join() */
  joins: boolean;
  /** draft 未开放，active 进行中，ended 已结束 */
  status: "draft" | "active" | "ended";
  /** 判定器用 end 结束了它 */
  endedByCode: boolean;
  /** "LDC"、"🐟"，或三方积分的单位（以前只有前两种） */
  unit: string;
  /** 最小单位，比如 "0.01"（LDC 和🐟）、"1"；下面的金额都按它的小数位写 */
  step: string;
  /** 三方积分红包：积分的名称、单位和发行方的域名；别的红包是 null */
  points: { name: string; unit: string; host: string } | null;
  /** 红包没公开份数时是 null；代码判定红包没有份数，也是 null */
  shares: { total: number; claimed: number; remaining: number } | null;
  /** 奖池总额，比如 "10.00"，有人加注以后含加注的；没有时 null */
  pool: string | null;
  /**
   * 奖池里有多少是开放以后加注来的，比如 "5.00"，没有是 "0.00"；红包没公开份数时
   * null。有人加注时 hb.on("hongbao") 会收到新的数
   */
  raised: string | null;
  /**
   * 代码判定红包的奖池还剩多少，比如 "12.50"：总奖池减去已经结算的和大家的
   * 待结算；别的红包是 null
   */
  unclaimed: string | null;
  deadlineAt: string | null;
  /** 已判定几次 */
  judged: number | null;
  /** 发红包的人：昵称和头像地址（没有头像时 null），同红包页上显示的；可能是伪造的，只用来显示 */
  sender: { name: string; avatar: string | null };
  /**
   * 代码判定红包现在公开的参数（key → 值），同红包页代码一节列出的：结束后公开的
   * 结束后才有，判定器先公开几行的表格和列表（reveal）只有那几行，密钥永远没有；
   * 没有参数时是 {}。地址参数是规范后的地址，以 / 结尾。
   * 只用来显示：后端要用的从红包信息接口读，网页交上去的能被改
   */
  params: Record<string, unknown>;
  /**
   * params 里只公开了前几行的表格和列表的 key，比如 ["rounds"]（判定器用 reveal 先
   * 公开的，其余的结束后公开）：别把现有的行当成全部。没有这样的就不带。又公开几行时
   * hb.on("hongbao") 会收到新的，和 hb.on("view") 哪个先到不一定
   */
  partialParams?: string[];
}

/** 看的人：登录了只给昵称和头像地址（没有头像时 null），不给编号。 */
export type HbViewer =
  | { signedIn: true; name: string; avatar: string | null }
  | { signedIn: false };

/** 判定器写的公开数据（判定结果的 view）。 */
export interface HbView {
  summary: string | null;
  data: unknown;
  /** 什么时候写的 */
  at: string;
}

/** 一条动态。 */
export interface HbAnnouncement {
  /** 第几条，从 0 起 */
  n: number;
  at: string;
  user: { name: string; avatar: string | null };
  text: string;
}

/** 没判定的原因。 */
export type HbReason =
  /** 看的人没允许网页替他提交（领自己的红包时点了返回也是） */
  | "denied"
  /** 没登录：红包页弹出了登录卡片，登录回来以后网页再提交 */
  | "login"
  /** 冷却中，seconds 是还剩几秒 */
  | "cooldown"
  /** 上一次提交还没有结果 */
  | "busy"
  /** 没完成或没通过人机验证 */
  | "human_check"
  /**
   * 第一次提交要预留微通知，看的人关掉了弹窗（没预留，或者还不够），没有提交。是他
   * 自己不参加，不是出错；弹窗开着时 hb.submit() 一直等着
   */
  | "notices"
  /** 不在领取范围，或在黑名单里（hb.submit() 会带 message，先显示它） */
  | "not_in_scope"
  /** 还没参加（判定器写了 onUserJoin）：先调 hb.join()，参加了再提交 */
  | "not_joined"
  /** hb.join()：已经参加过了，可以直接提交 */
  | "already_joined"
  /** hb.join()：判定器不让他参加，或者参加的人满了，message 是原因，先显示它 */
  | "refused"
  /** 已经领到过或已经结算了 */
  | "already_claimed"
  /** 还没开放 */
  | "not_open"
  /** 红包已结束 */
  | "ended"
  /** 暂停领取（判定器出错，或红包作者的 LDC 商户余额不足；余额不足时 message 是原因） */
  | "paused"
  /** 判定器出错了，这次没有判定，可以再提交 */
  | "judge_failed"
  /**
   * 提交的人太多、太频繁，或判定暂时不可用；判定器正在定时更新（wake()）时
   * message 是原因，先显示它
   */
  | "try_later"
  /** 输入不合规则（空、超过 200 字、有换行），message 是原因 */
  | "invalid_input"
  /** 没收到回应，可能已经提交了，用 hb.mine() 看 */
  | "unconfirmed"
  /** 看的人不在这个红包页上（网页还开着，但没在显示） */
  | "away"
  /** 不是代码判定红包 */
  | "not_code"
  /** 其他错误，message 是原因 */
  | "error";

/** 代码判定红包的一次判定给提交的人带来的变化。 */
export interface HbMoved {
  /** 这次加减了多少，比如 "0.50"、"-0.20"、"0.00" */
  added: string;
  /** 这次以后的待结算，比如 "1.20"；结算以后是 "0.00" */
  pending: string;
  /** 这次结算了他（之后不能再提交） */
  settled: boolean;
}

/** hb.submit() 和 hb.join() 的结果。 */
export type HbSubmitResult =
  | ({
      judged: true;
      /** 结算了，领到了钱 */
      claimed: true;
      /** 领到多少，比如 "0.30" */
      amount: string;
      unit: string;
      /** 判定器的回复，没有就不带 */
      reply?: string;
    } & Partial<HbMoved>)
  | ({ judged: true; claimed: false; reply?: string } & Partial<HbMoved>)
  | {
      judged: false;
      reason: HbReason;
      seconds?: number;
      message?: string;
    };

/** hb.fill() 没填进去的原因。 */
export type HbFillReason =
  /**
   * 不用输入：直接领的红包点「开」就领（限时开奖点「报」就报名）；只能在网页里玩的
   * （meta.pageOnly）没有指令框
   */
  | "no_input"
  /** 还没参加（判定器写了 onUserJoin）：点「开」或调 hb.join()，参加了才有指令框 */
  | "not_joined"
  /** 没登录：红包页弹出了登录卡片 */
  | "login"
  /** 还没开放 */
  | "not_open"
  /** 红包已结束 */
  | "ended"
  /** 暂停领取（判定器出错，或红包作者的 LDC 商户余额不足） */
  | "paused"
  /** 已经领到过、报过名或已经结算了 */
  | "already_claimed"
  /** 不在领取范围，或在黑名单里（hb.submit() 会带 message，先显示它） */
  | "not_in_scope"
  /** 指令框正在提交，等有了结果再填；或者刚被关掉，等一会儿再填 */
  | "busy"
  /** 超过 200 字或有换行，message 是原因 */
  | "invalid_input"
  /** 看的人不在这个红包页上（网页还开着，但没在显示） */
  | "away";

/** hb.fill() 的结果。 */
export type HbFillResult =
  | { filled: true }
  | { filled: false; reason: HbFillReason; message?: string };

/** hb.me()：看的人自己的情况。 */
export type HbMe =
  | { signedIn: false }
  | {
      signedIn: true;
      /** 昵称 */
      name: string;
      /** 头像地址；没有头像时 null */
      avatar: string | null;
      /**
       * 他在这个浏览器里已经允许过这个网页知道他是谁：hb.identity() 不会再弹出
       * 许可。网页一打开就要认人时先看它，false 就等他点了按钮再要
       */
      allowed: boolean;
      /** 现在能不能参加（领取、报名或提交给判定器） */
      open: boolean;
      /** 不能参加的原因；paused 是暂停领取（判定器出错，或红包作者的 LDC 商户余额不足） */
      why?:
        | "not_open"
        | "ended"
        | "paused"
        | "already_claimed"
        | "not_in_scope";
      /** 冷却到什么时候（服务器时间，毫秒，同 hb.now()）；没在冷却时 null */
      cooldownUntil: number | null;
      /** 领到的；没领到时 null */
      claim: {
        amount: string;
        unit: string;
        /** paid 已发放，paying 发放中，failed 发放失败，none 不发放（发红包的人自己领的） */
        payment: "paid" | "paying" | "failed" | "none";
      } | null;
      /** 限时开奖：已经报了名 */
      registered: boolean;
      /** 代码判定红包：参加过了（判定过他，hb.join() 那一次也算） */
      joined: boolean;
      /** 代码判定红包：待结算，比如 "1.20"；还没被判定过、别的红包时 null */
      pending: string | null;
      /**
       * 代码判定红包：已经结算了（领到的钱在 claim 里，结算时是 0 则 claim 是 null）。
       * 红包结束时还没结算的人一起结算，几秒内 hb.on("me") 告诉网页
       */
      settled: boolean;
      /**
       * 代码判定红包：他给这个红包预留了几条微通知（能用到下次更新的），0 是有新消息
       * 时不会私信他。判定器之后不会再通知他了（没参加过、结算了、没有下次更新、
       * 微通知关着）是 null，这时别请他预留。他一共有几条网页看不到
       */
      notices: number | null;
      /**
       * 代码判定红包：判定器给他一个人定的下次更新（返回里的 player.timers，到时间执行
       * onUserTimer），早的在前；at 是服务器时间，毫秒，同 hb.now()。没有是 []
       */
      timers: { key: string; at: number }[];
    };

/** hb.identity() 没拿到令牌的原因。 */
export type HbIdentityReason =
  /** 没登录：在看的人点了网页里的按钮时调 hb.login() */
  | "login"
  /** 他不允许 */
  | "denied"
  /** 网页不在它的红包页上 */
  | "away"
  /** 上一次 hb.identity() 还没回来 */
  | "busy"
  /** 这个红包没有附带网页，或者红包站暂时签不了 */
  | "unavailable"
  /** 别的错，message 是原因 */
  | "error";

/**
 * hb.identity() 的结果。token 是红包站签名的 JWT（ES256，10 分钟），交给网页
 * 自己的后端验证，后端只信它：公钥在 https://hb.lafi.sh/api/page-identity/keys，
 * 要核对 iss（https://hb.lafi.sh）、aud（你网页的来源）、exp、hongbao（红包
 * 编号）和你发的 nonce。令牌里的 sender 是发这个红包的人的 LINUX DO 数字 ID：
 * 发红包的人自己部署的服务只认自己的红包时核对它；judge、judgeVersion 是代码判定
 * 红包的判定器编号和第几版：大家共用的后端只给自己的判定器用时核对它。要先参加的红包
 * （hongbao.joins）还有 joined，他参加了没有：后端只让参加过的人玩时核对它，没参加的人
 * 赢了也发不到，hb.join() 之后再拿的令牌就是 true。后端要红包的
 * 状态和玩法参数，读 https://hb.lafi.sh/api/hongbao/<红包编号>（见 AGENTS.md 的
 * “后端认人和读红包”）。user 只是方便网页先显示。
 */
export type HbIdentityResult =
  | {
      identified: true;
      token: string;
      /** 令牌什么时候过期（ISO 时间）；过期了再调一次，不会再问他 */
      expiresAt: string;
      user: {
        /** LINUX DO 数字 ID（字符串），同令牌的 sub、判定器的 submission.user.id */
        id: string;
        username: string;
        /** 昵称 */
        name: string;
        /** 信任等级 0–4，没有时 null */
        level: number | null;
        /** 头像地址，同令牌的 avatar；没有头像时 null */
        avatar: string | null;
      };
    }
  | { identified: false; reason: HbIdentityReason; message?: string };

/** hb.reserve() 没预留的原因。 */
export type HbReserveReason =
  /** 他关掉了弹窗（没预留，或者还不够）：一条都没多留。是他自己不要，不是出错 */
  | "notices"
  /** 还没参加过：第一次提交时红包页会自己问，不用网页管 */
  | "not_joined"
  /** 这个红包之后不会再通知他了（hb.me() 的 notices 是 null），或者微通知关着 */
  | "unavailable"
  /** 没登录 */
  | "login"
  /** 红包页上开着别的窗口，或者正在提交、上一次还没回来 */
  | "busy"
  /** 看的人不在这个红包页上（网页还开着，但没在显示） */
  | "away"
  /** 别的错，message 是原因 */
  | "error";

/** hb.reserve() 的结果；notices 是现在给这个红包一共预留了几条。 */
export type HbReserveResult =
  | { reserved: true; notices: number }
  | { reserved: false; reason: HbReserveReason; message?: string };

/** 判定器给看的人写的一条提醒（返回里的 player.reminders），还没到时间的。 */
export interface HbReminder {
  key: string;
  /** 什么时候私信他：服务器时间，毫秒，同 hb.now() */
  at: number;
  /** 这条提醒叫什么，写在按钮上给他认的 */
  title: string;
  /** 到时间私信他的话 */
  message: string;
  /** 他打开了没有；没打开的到时间不会私信他 */
  on: boolean;
}

/** hb.remind() 没打开（或没关掉）的原因。 */
export type HbRemindReason =
  /** 他关掉了预留微通知的弹窗：没有打开，missing 是还差几条。是他自己不要，不是出错 */
  | "notices"
  /** 这条提醒（几条一起时是全部）已经没有了：判定器改掉了，或者过了时间。重新调 hb.reminders() */
  | "gone"
  | Exclude<HbReserveReason, "notices">;

/**
 * hb.remind() 的结果；on 是现在打开了没有。几条一起打开，微通知不够，他先打开了最近的几条
 * 时，missing 是剩下的还差几条微通知；都打开了没有 missing。
 */
export type HbRemindResult =
  | { saved: true; on: boolean; missing?: number }
  | {
      saved: false;
      reason: HbRemindReason;
      missing?: number;
      message?: string;
    };

/** hb.share() 没弹出分享窗口的原因。 */
export type HbShareReason =
  /** 看的人不在这个红包页上（网页还开着，但没在显示） */
  | "away"
  /** 红包页上已经开着一个窗口（分享窗口、名单这类），或者刚被关掉，等一会儿再分享 */
  | "busy"
  /** text 不合规则（SDK 先查过，只有绕过 SDK 发的才会走到这里） */
  | "bad_text";

/** hb.share() 的结果：弹出了红包页的分享窗口，分不分享由看的人自己定。 */
export type HbShareResult =
  | { shared: true }
  | { shared: false; reason: HbShareReason };

/** 判定器写给看的人自己的数据（判定结果的 player.view），只有他看得到。 */
export interface HbMyView {
  summary: string | null;
  data: unknown;
}

/**
 * 看的人自己的一条记录：他的一次提交；别人的一次判定通过 others 改到了他（有 by，
 * 没有 input）；或者判定器定时更新改到了他、对他说了话（有 wake，没有 input）。
 * 定时更新只说了话、没动金额的，没有 added、pending、settled；它结束了红包的，结算
 * 也不在这条里，领到多少看 hb.me() 的 claim。
 */
export interface HbMyJudgment extends Partial<HbMoved> {
  /** 第几次，从 1 起；by 时是那个人的第几次，wake 时是第几次定时更新 */
  n: number;
  at: string;
  /** 他提交的输入，参加那一次是空的；by、wake 时没有 */
  input?: string;
  /** 他提交的，但是由判定器的后端推送来的（onBackendUserEvent）；自己提交的没有 */
  source?: "backend";
  /** 别人的判定改到了他：那个人的昵称 */
  by?: string;
  /** 不是谁提交的：定时更新、加注、后端推送给整个红包的事件改到了他，或者对他说了话 */
  wake?: true;
  /** 结算了，领到了钱 */
  claimed: boolean;
  amount?: string;
  /** 判定器的回复；by、wake 时是判定器写给他的话 */
  reply?: string;
}

/** 参与名单里的一个人（hb.people()），同红包页的“参与”，谁都看得到。 */
export interface HbPerson {
  /** LINUX DO 数字 ID，同判定器的 submission.user.id */
  id: number;
  /** 昵称 */
  name: string;
  /** 头像地址；没有头像时 null */
  avatar: string | null;
  /**
   * 他就是发这个红包的人（自己也参加了）；别人没有这个键。他没参加时不在名单里，
   * 昵称和头像看 hongbao.sender，一直都有
   */
  sender?: true;
}

/**
 * 一个参数的值，写法同判定器的 submission.params：金额是多少个最小单位的整数（LDC 和🐟
 * 的最小单位是 0.01，0.50 LDC 是 50），时间是毫秒、精确到分钟，开关是 true、false，选项是
 * 它的 value，列表是文字的数组，表格是一行一个对象。没填的是 null，表格里没填的格子也是。
 * 金额写成文字（<input> 的 value）不收，先换算：
 * Math.round(Number(input.value) / Number(hongbao.step))。
 */
export type HbParamValue =
  | string
  | number
  | boolean
  | null
  | string[]
  | Record<string, string | number | null>[];

/** 参数里还要改的一处：哪个参数、错在哪。判定器的 check() 说的也在里面。 */
export interface HbParamProblem {
  key: string;
  message: string;
}

/** hb.form()：发红包的人现在填的。 */
export interface HbForm {
  /**
   * 每个参数的 key 对值；密钥和地址不在里面，它们在红包站上填。填错的也照原样在，
   * 哪里不对看 problems
   */
  values: Record<string, HbParamValue>;
  /** 还要改的，没有是 []；填参数的网页只显示它，规则写在判定器的 check() 里 */
  problems: HbParamProblem[];
  /** 发红包的表单上别处填的，后面都还会变：标题和定时开放在最后一步才填 */
  hongbao: {
    /** 还没填时是判定器的 hongbao.title，没写就是“代码判定” */
    title: string;
    /** 总奖池，多少个最小单位（同 check() 的 hongbao.total）；还没填时 null */
    total: number | null;
    /** "LDC"、"🐟"，或三方积分的单位 */
    unit: string;
    /** 最小单位，比如 "0.01"、"1" */
    step: string;
    /** 定时开放的时间（毫秒）；马上开放时 null */
    opensAt: number | null;
    /**
     * 截止时间（毫秒），挑判定器那一步定的；没填对时 null。写“开放后多久截止”的，没选
     * 定时开放就从现在算
     */
    endsAt: number | null;
  };
  /** 用的是判定器的第几版；还不知道时 null，模拟器里是 0 */
  version: number | null;
  theme: "light" | "dark";
}

export interface Hb {
  version: 1;
  /** 等连上红包页；不在红包页里打开时报错（error.code 是 not_embedded）。 */
  ready(): Promise<{
    hongbao: HbHongbao;
    viewer: HbViewer;
    theme: "light" | "dark";
    /**
     * 链接参数：看的人打开红包页时，链接后面带的 ?p= 的值（1–64 个字母、数字、
     * - 或 _），没有时 null。只用来显示（比如“你是来帮谁砍的”）：他提交时红包站把它
     * 交给判定器（submission.param），网页不用转交。谁都能改链接，只能当线索。
     */
    param: string | null;
  }>;
  /** 判定器的公开数据，没有时 null。 */
  view(): Promise<HbView | null>;
  /** 有变化时调用 listener；返回取消订阅的函数。 */
  on(kind: "view", listener: (view: HbView | null) => void): () => void;
  on(kind: "hongbao", listener: (hongbao: HbHongbao) => void): () => void;
  on(
    kind: "announce",
    listener: (announcement: HbAnnouncement) => void,
  ): () => void;
  on(kind: "me", listener: (me: HbMe) => void): () => void;
  on(kind: "myView", listener: (myView: HbMyView | null) => void): () => void;
  /** 参数或红包在网页外面改了（金额、时间），或者 check() 有了结果。 */
  on(kind: "form", listener: (form: HbForm) => void): () => void;
  /** 看的人自己的情况，变了用 hb.on("me", fn) 订阅。 */
  me(): Promise<HbMe>;
  /**
   * 代码判定红包里判定器写给看的人自己的数据，没有、没登录时 null；变了用
   * hb.on("myView", fn) 订阅。
   */
  myView(): Promise<HbMyView | null>;
  /** 按服务器校准过的当前时间（毫秒）；看的人没登录时是本机时间。 */
  now(): number;
  /**
   * 请红包页弹出登录卡片。要在看的人点了网页里的按钮时调用，否则报错
   * （error.code 是 no_gesture）。已经登录时 { signedIn: true }。
   */
  login(): Promise<{ signedIn: true } | { signedIn: false; opened: boolean }>;
  /** 替看的人提交一次，只有代码判定红包能用；同一个红包第一次会先问他允不允许。 */
  submit(input: string): Promise<HbSubmitResult>;
  /**
   * 替看的人参加，不用输入：判定器写了 onUserJoin 的红包（hongbao.joins 是 true）用它，
   * 参加过（hb.me() 的 joined）才能 submit。同一个红包第一次会先问他允不允许，要预留微通知
   * 的也在这时问；它算他的第 1 次提交，提交间隔照算。
   */
  join(): Promise<HbSubmitResult>;
  /**
   * 把内容填进这个红包的指令框（和点红包打开的一样），不提交，按提交的是看的人
   * 自己；所有红包都能用。text 可以是空的，最多 200 个字，不能有换行。
   */
  fill(text: string): Promise<HbFillResult>;
  /**
   * 拿一个红包站签名的身份令牌，交给网页自己的后端验证；所有带附带网页的红包都
   * 能用。同一个红包第一次会先问他（代码判定红包和替你提交一起问）。nonce 可选：
   * 后端先发的一次性随机串，8–128 个字母、数字或 -_.~，原样签进令牌，防重放。
   */
  identity(options?: { nonce?: string }): Promise<HbIdentityResult>;
  /**
   * 请红包页弹出它的分享窗口；所有带附带网页的红包都能用。要在看的人点了网页里的
   * 按钮时调用，否则报错（error.code 是 no_gesture）。链接后面的 ?p= 是判定器给
   * 这个人写的 player.param，没写就不带；网页定不了它。text 可选：一行字，最多 60 个字，
   * 放在分享内容的第一行；写错了报 TypeError。
   */
  share(options?: { text?: string }): Promise<HbShareResult>;
  /**
   * 请红包页让看的人给这个红包预留微通知，一共留到 count 条（1–120 的整数，已经预留的
   * 算在内，只会变多）。要在他点了网页里的按钮时调用，否则报错（error.code 是
   * no_gesture）；先参加过才行。已经够了直接回；不够就弹窗，他点一次才预留，
   * 条数不够的在弹窗里去小程序增加，够了自己预留。弹窗开着时一直等着。
   */
  reserve(count: number): Promise<HbReserveResult>;
  /**
   * 判定器给看的人写的、还没到时间的提醒，早的在前。没有、没参加、没登录都是 []。
   * hb.on("me") 或 hb.on("myView") 变了以后再调一次：提醒是跟着判定改的。
   */
  reminders(): Promise<HbReminder[]>;
  /**
   * 替看的人打开（默认）或关掉一条提醒，或者几条一起（写成数组，最多 120 条）。要在他点了
   * 网页里的按钮时调用，否则报错（error.code 是 no_gesture）。打开的到时间私信他，每条用 1 条
   * 微通知：预留的够就直接打开，不够就弹窗，他点了才预留，弹窗开着时一直等着。几条一起只弹
   * 一次：都打开，或者他先打开最近的几条（结果里有 missing），或者都不动；已经没有了的，
   * 和 30 天以后的，跳过。之后调 hb.reminders() 看哪几条开着。
   */
  remind(key: string | string[], on?: boolean): Promise<HbRemindResult>;
  /** 看的人自己的记录（他的提交和别人的判定改到他的），新的在前，一次 20 条；没登录时 null。 */
  mine(next?: string | null): Promise<{
    total: number;
    items: HbMyJudgment[];
    next: string | null;
  } | null>;
  /**
   * 所有判定过的人，按第一次被判定的先后，已经在里面的人顺序不会变；看的人没登录
   * 也有，不是代码判定红包时是 []。选人、画座位用它，不用让判定器把名单写进公开
   * 数据。有人提交时 hb.on("hongbao") 会收到新的 judged，那时再调一次就有新来的人。
   */
  people(): Promise<HbPerson[]>;
  /**
   * 用网页填参数（判定器的 `form`）时，发红包的人现在填的；别的时候（在红包页旁边、
   * 单独打开）是 null。网页一打开就要调用它：调用以后红包站才显示网页，约 12 秒
   * 没有就写“这个网页没有反应”。这时 ready()、me()、submit() 这些都用不了。
   */
  form(): Promise<HbForm | null>;
  /**
   * 改参数，只写要改的。红包站收下以后回还要改的；check() 说的晚一点从 hb.on("form") 来。
   * 每改一下就调用（文字框用 input 事件，不用 change）：他点“存草稿”时，红包站不等网页里
   * 还攒着的。没有这个参数、是密钥或地址、写法不对、超过 16 KB 时整次不收，报错
   * （error.code 是 bad_params，message 是写给网页作者看的原因）；一下子发来几百次时 code 是
   * busy；不是在填参数时是 not_filling。正在保存时改的，存完再收，那时才回。
   */
  setParams(
    params: Record<string, HbParamValue>,
  ): Promise<{ problems: HbParamProblem[] }>;
}

declare global {
  interface Window {
    hb: Hb;
  }
  const hb: Hb;
}
