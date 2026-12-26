// Local only (dev.tsx): 红包站's answers to 发红包 (docs/mini-app-design.md
// §13). `&send=` picks one: `off` (网站管理's switch), `signin`, `nomerchant`, `fish` (🐟额 too),
// `checking` (its 商户's key), `draft` (not opened, then opened), `refused`,
// `lost` (no answer until asked once more), `lostopen` (a draft whose opening
// gets none until then), `maintenance`, `old` (a 红包站 without these routes),
// `new` (settings this version does not know, and a 说明), `look` (a sandbox
// build on the production site), `nowho` (who they are is not said until
// asked again). A second tab is another window of the app: the same storage.
import {
  formatAmount,
  type MiniHongbaoResponse,
  type MiniSendInput,
  type MiniSendOpenInput,
  type MiniSendOptions,
  type MiniSendResult,
  miniSendTitle,
} from "@hb/contracts";
import { caseOf } from "./dev-fixtures";

const variant = new URLSearchParams(window.location.search).get("send");
const sent = new Map<string, MiniSendResult>();
let asked = 0;

const merchant: MiniSendOptions["sources"][number] = {
  key: "merchant",
  title: "LDC 商户",
  description: "每有人领取，从你的集市应用直接付给对方",
  ok: true,
  text: "从商户「我的集市应用」付",
  link: { label: "管理商户", to: "/merchant" },
  availableMinor: null,
  maxShareMinor: 80_000,
  unit: "LDC",
};

const options = (): MiniSendOptions => ({
  instead:
    variant === "off"
      ? {
          text: "小程序里还不能发红包，请到红包站发。",
          link: { label: "去红包站发红包", to: "/new" },
        }
      : variant === "signin"
        ? {
            text: "第一次在小程序里发红包，要先到红包站用 LINUX DO 登录一次。登录后回到这里就能发。",
            link: { label: "去红包站登录", to: "/new" },
          }
        : null,
  lookOnly: variant === "look",
  sources: [
    variant === "nomerchant"
      ? {
          ...merchant,
          ok: false,
          text: "还没有配置 LDC 商户。配置要填密钥，请到红包站操作。",
          link: { label: "去红包站配置", to: "/merchant" },
        }
      : merchant,
    ...(variant === "fish"
      ? [
          {
            key: "balance" as const,
            title: "🐟额",
            description: "领到的进领取者的🐟额",
            ok: true,
            text: "可用 86.50 🐟",
            link: { label: "去🐟额", to: "/balance" },
            availableMinor: 8650,
            maxShareMinor: null,
            unit: "🐟",
          },
        ]
      : []),
  ],
  fields: [
    {
      key: "split",
      type: "choice",
      label: "分法",
      default: "double_mean_v1",
      options: [
        {
          value: "double_mean_v1",
          title: "微信同款",
          description:
            "二倍均值：每份在 0.01 和剩下金额平均值的两倍之间随机，金额差距较大",
        },
        {
          value: "bounded_mean_v1",
          title: "支付宝同款",
          description:
            "均值上下 50%：每份在平均值上下 50% 之间随机，金额比较接近",
        },
      ],
      when: [{ key: "mode", in: ["random"] }],
    },
    {
      key: "afterClaimInfo",
      type: "text",
      label: "领取后附言",
      hint: "只有领到的人能看到。支持 Markdown。",
      placeholder: "例如：谢谢捧场！",
      default: "",
      maxCharacters: 10_000,
      lines: 3,
    },
    {
      key: "topicUrl",
      type: "text",
      label: "关联帖子",
      hint: "选填。填了以后，在红包站粘贴这个帖子的链接就能找到这个红包。",
      placeholder: "https://linux.do/t/topic/…",
      default: "",
      maxCharacters: 2048,
      input: "url",
    },
    {
      key: "quantityVisibility",
      type: "choice",
      label: "数量展示",
      default: "exact",
      options: [
        {
          value: "exact",
          title: "精确",
          description: "显示总数、已领和剩余",
        },
        {
          value: "fuzzy",
          title: "模糊",
          description: "只显示“充足 / 有限 / 少量”",
        },
      ],
    },
    {
      key: "joinSquare",
      type: "switch",
      label: "加入红包广场",
      hint: "开放后在红包广场公开展示，谁都能看到。开放之后不能撤回。",
      default: false,
    },
    ...(variant === "new"
      ? ([
          {
            key: "raise",
            type: "note",
            label: "加注",
            text: "红包开着的时候，别人也能往里加钱。这一项在红包站设置。",
            link: { label: "去看看加注", to: "/help" },
          },
          {
            key: "perHour",
            type: "number",
            label: "每小时最多领",
            default: 10,
            min: 1,
            max: 100,
            unit: "份",
          },
          { key: "palette", type: "colour", label: "封面颜色", default: "red" },
          // As a later version of 红包站 would: a type unknown here.
        ] as unknown as MiniSendOptions["fields"])
      : []),
  ],
  limits: {
    titleCharacters: 100,
    infoCharacters: 10_000,
    passwords: 32,
    count: 1000,
    deadlineDays: 90,
  },
  more: {
    title: "红包站有更多玩法",
    modes: [
      {
        icon: "timer",
        title: "限时开奖",
        text: "先报名，到时抽奖",
        to: "/new?mode=timed_draw",
      },
      {
        icon: "list",
        title: "自定义金额",
        text: "每份金额自己定",
        to: "/new?mode=custom",
      },
      {
        icon: "code",
        title: "代码判定",
        text: "谁领多少，代码说了算",
        to: "/new?mode=code",
      },
    ],
    text: "定时开放、人机验证、领取范围和黑名单也在那边设置。填好的标题、口令和说明会带过去，金额和份数要重填。",
    link: { label: "去红包站发", to: "/new" },
    rest: {
      text: "没找到要的设置？红包站还有定时开放、人机验证、领取范围和黑名单。",
      link: { label: "去红包站设置", to: "/new" },
    },
  },
});

function made(input: MiniSendInput): MiniSendResult {
  const base = caseOf("direct")?.read.activity;
  if (!base) throw new Error("no sample");
  const id = crypto.randomUUID();
  const minor = Math.round(Number(input.totalAmount) * 100);
  const hours = { minutes: 1 / 60, hours: 1, days: 24 }[input.deadline.unit];
  return {
    state: "opened",
    id,
    version: 1,
    reason: null,
    activity: {
      ...base,
      id,
      title: input.title || miniSendTitle(input.mode, input.count),
      participationMode: input.participation,
      funding: input.funding,
      beforeInfo: input.beforeInfo,
      openedAt: new Date().toISOString(),
      deadlineAt: new Date(
        Date.now() + input.deadline.value * hours * 3_600_000,
      ).toISOString(),
      quantity: {
        mode: "exact",
        total: input.count,
        claimed: 0,
        remaining: input.count,
      },
      reward: {
        mode: input.mode,
        totalAmount: input.totalAmount,
        count: input.count,
        ...(input.mode === "fixed"
          ? { unitAmount: formatAmount(minor / input.count) }
          : { algorithm: "double_mean_v1" as const }),
      },
    },
  };
}

const refusal = (status: number, code: string, message: string) => ({
  status,
  body: { error: { code, message } },
});
const timedOut = () =>
  Object.assign(new Error("Timed out"), { code: "TIMEOUT" });
/** The tries of one press all time out; the next press is answered. */
function loseFirst() {
  if (asked <= 3) throw timedOut();
}
let unsaid = variant === "nowho";
/** Before who they are is said to this page, the one that sets a limit. */
export function askWho(options?: { timeoutMs?: number }) {
  if (!unsaid || !options?.timeoutMs) return;
  unsaid = false;
  throw timedOut();
}

/** The answer to `endpoint`; null when it is not one of these. */
export function sendRequest(
  endpoint: string,
  request?: { query?: Record<string, string>; json?: unknown },
): { status: number; body: unknown } | null {
  if (endpoint === "hongbao") {
    const own = sent.get(request?.query?.id ?? "");
    const read = caseOf("direct")?.read;
    return own && read
      ? {
          status: 200,
          body: {
            ...read,
            activity: own.activity,
          } satisfies MiniHongbaoResponse,
        }
      : null;
  }
  if (!endpoint.startsWith("send")) return null;
  if (variant === "old")
    return refusal(404, "NOT_FOUND", "API route not found");
  if (endpoint === "sendOptions") return { status: 200, body: options() };
  if (variant === "maintenance")
    return refusal(503, "MAINTENANCE", "系统维护中，请稍后再试。");
  if (endpoint === "sendOpen") {
    asked += 1;
    const open = request?.json as MiniSendOpenInput | undefined;
    const result = sent.get(open?.id ?? "");
    // Those of before a reload are gone from here.
    if (!result) return refusal(404, "ACTIVITY_NOT_FOUND", "未找到红包");
    if (variant === "lostopen") loseFirst();
    return {
      status: 200,
      body:
        open?.waiting && asked < 3
          ? { ...result, state: "checking" }
          : { ...result, state: "opened", reason: null },
    };
  }
  asked += 1;
  console.info("[stand-in SDK] send", request?.json);
  if (variant === "refused")
    return refusal(
      409,
      "SHARE_QUOTA_INSUFFICIENT",
      "本周还能发 4 份，这个红包要 10 份，不够发。把份数改少或截止时间改短就能发，也可以到红包站买额度包。",
    );
  if (variant === "lost") loseFirst();
  const result = made(request?.json as MiniSendInput);
  if (variant === "checking") result.state = variant;
  if (variant === "draft" || variant === "lostopen") {
    result.state = "draft";
    result.reason = "暂时不能开放新红包，草稿已保存。";
  }
  asked = 0;
  sent.set(result.id, result);
  return { status: 200, body: result };
}
