// 小程序里发红包 (docs/mini-app-design.md §13): what one can be sent with
// here, then a 固定均分 or 拼手气 made and opened. The 红包 goes the way
// 红包站's own form does: the same rules (newActivityInputSchema), the same
// objects, createActivity and openActivity in them. What would stop it from
// opening is asked first with those same checks, so a refusal here leaves
// no draft behind.
import {
  ACTIVITY_LIMITS,
  DEADLINE_MAX_DAYS,
  emptyActivityInput,
  formatCount,
  formatFullAmount,
  type LdcActivityInput,
  ldcRewardCount,
  type MiniSendField,
  type MiniSendInput,
  type MiniSendOpenInput,
  type MiniSendOptions,
  type MiniSendResult,
  type MiniSendSource,
  type MiniSendValue,
  type MiniSettings,
  miniFieldShown,
  miniSendTitle,
  newActivityInputSchema,
  normalizeTopicLink,
  shareCapOf,
  shareCapProblem,
} from "@hb/contracts";
import {
  ActivityError,
  activityNotFound,
  invalidActivity,
} from "../activities/errors";
import { openMsFrom } from "../activities/service";
import { findActivity } from "../activities/storage";
import {
  balanceOpeningBlocked,
  balancePaymentMode,
  insufficientMessage,
} from "../balance/hongbao";
import { readAccount } from "../balance/ledger";
import { balanceAccessFor, readBalanceSettings } from "../balance/settings";
import type { ApiBindings } from "../env";
import { readMiniSettings } from "../notices/mini";
import { dbCurrentMerchant, getMerchant } from "../payments/merchants";
import {
  publicationEligibility,
  publicationMessages,
} from "../payments/publication";
import { beginCredentialVerification } from "../payments/verification";
import { checkTake, staysTooLong, tooFewShares } from "../quota/shares";
import {
  allowsRealOpening,
  readPlatformControls,
  stageBalanceHongbao,
} from "../runtime/controls";
import { activityObject, creationObject } from "../runtime/objects";

const NOT_OPEN = "红包站暂时没有开放发 LDC 红包。";

// ── 从哪发 ────────────────────────────────────────────────────────────

/** Goes on after the answer is given (waitUntil). */
export type Later = (work: Promise<void>) => void;

/**
 * Theirs to pay from, and the 商户 a 商户直发 红包 would be paid by; `later`:
 * its key may be checked now (merchantStands).
 */
async function sourcesOf(
  env: ApiBindings,
  { id: userId, isAdmin }: MiniSender,
  later: Later | null,
) {
  const [merchant, settings, access, account, controls] = await Promise.all([
    dbCurrentMerchant(env, userId),
    readBalanceSettings(env),
    balanceAccessFor(env, userId, isAdmin),
    readAccount(env, userId),
    readPlatformControls(env),
  ]);
  const sources: MiniSendSource[] = [
    {
      key: "merchant",
      title: "LDC 商户",
      description: "每有人领取，从你的集市应用直接付给对方",
      availableMinor: null,
      maxShareMinor: shareCapOf({ funding: "merchant" }),
      unit: "LDC",
      ...(await merchantStands(env, merchant, later)),
    },
  ];
  // As 红包站's form offers it: its switch on, and 🐟额 theirs to use.
  if (settings.hongbaoEnabled && access.entry) {
    const available = Math.max(0, account.availableMinor);
    const open =
      balancePaymentMode(env) !== "real" ||
      stageBalanceHongbao(env, "balance") ||
      allowsRealOpening(env, controls);
    sources.push({
      key: "balance",
      title: "🐟额",
      description: "领到的进领取者的🐟额",
      ok: open && available > 0,
      text: !open
        ? NOT_OPEN
        : available > 0
          ? `可用 ${formatFullAmount(available)} 🐟`
          : "🐟额里没有可用的🐟",
      link: open ? { label: "去🐟额", to: "/balance" } : null,
      availableMinor: available,
      maxShareMinor: null,
      unit: "🐟",
    });
  }
  return { sources, merchantId: merchant?.id ?? "" };
}

/**
 * How their 商户 stands, by the check opening makes. A key with no pass
 * lately is no problem: opening checks it first (`checking`). One turned
 * down, or not reached, the last time is checked again here with `later`,
 * so that the opening mostly finds it done; within the check's own cooldown
 * none begins, and what the last one found stands. Never one that stands
 * passed, however old: a check takes that away until it ends well, and the
 * 红包 they have out are only paid on a passed key (credentialPassed in
 * payments/recovery.ts). A key is only ever typed on 红包站.
 */
async function merchantStands(
  env: ApiBindings,
  merchant: Awaited<ReturnType<typeof dbCurrentMerchant>>,
  later: Later | null,
): Promise<Pick<MiniSendSource, "ok" | "text" | "link">> {
  const manage = { label: "管理商户", to: "/merchant" };
  if (!merchant)
    return {
      ok: false,
      text: "还没有配置 LDC 商户。配置要填密钥，请到红包站操作。",
      link: { label: "去红包站配置", to: "/merchant" },
    };
  const { reason } = await publicationEligibility(env, merchant);
  const check =
    later &&
    (reason === "MERCHANT_CREDENTIALS_UNAVAILABLE" ||
      reason === "MERCHANT_CREDENTIALS_REJECTED")
      ? await beginCredentialVerification(env, merchant.id)
      : null;
  if (check) later?.(check());
  switch (check ? null : reason) {
    case "REAL_LDC_NOT_ENABLED":
      return { ok: false, text: NOT_OPEN, link: null };
    case "MERCHANT_FUNDS_PAUSED":
      return {
        ok: false,
        text: "你的 LDC 商户余额不足，奖励发放已暂停。补足后会自动恢复，恢复后才能发新红包。",
        link: manage,
      };
    case "MERCHANT_CREDENTIALS_REJECTED":
      return {
        ok: false,
        text: "商户的 Client ID 或密钥没通过检查，换好才能发。",
        link: { label: "去红包站换密钥", to: "/merchant" },
      };
    default:
      return { ok: true, text: `从商户「${merchant.label}」付`, link: manage };
  }
}

// ── 更多设置 ──────────────────────────────────────────────────────────

/** A setting as the app draws it, and what it writes into the 红包. */
type Setting = {
  field: MiniSendField;
  write?: (activity: LdcActivityInput, value: MiniSendValue) => void;
};

const settings: Setting[] = [
  {
    field: {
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
    write: (activity, value) => {
      if (activity.money.mode === "random")
        activity.money.algorithm =
          value === "bounded_mean_v1" ? "bounded_mean_v1" : "double_mean_v1";
    },
  },
  {
    field: {
      key: "afterClaimInfo",
      type: "text",
      label: "领取后附言",
      hint: "只有领到的人能看到。支持 Markdown。",
      placeholder: "例如：谢谢捧场！",
      default: "",
      maxCharacters: ACTIVITY_LIMITS.infoCharacters,
      lines: 3,
    },
    write: (activity, value) => {
      activity.afterClaimInfo = String(value);
    },
  },
  {
    field: {
      key: "topicUrl",
      type: "text",
      label: "关联帖子",
      hint: "选填。填了以后，在红包站粘贴这个帖子的链接就能找到这个红包。",
      placeholder: "https://linux.do/t/topic/…",
      default: "",
      maxCharacters: 2048,
      input: "url",
    },
    write: (activity, value) => {
      const text = String(value).trim();
      const link =
        text && !/^https?:\/\//iu.test(text) ? `https://${text}` : text;
      activity.topicUrl = normalizeTopicLink(link)?.topicUrl ?? text;
    },
  },
  {
    field: {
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
    write: (activity, value) => {
      activity.quantityVisibility = value === "fuzzy" ? "fuzzy" : "exact";
    },
  },
  {
    field: {
      key: "joinSquare",
      type: "switch",
      label: "加入红包广场",
      hint: "开放后在红包广场公开展示，谁都能看到。开放之后不能撤回。",
      default: false,
    },
    write: (activity, value) => {
      activity.joinSquare = value === true;
    },
  },
];

/** A value sent for a field, as its description allows; or refused. */
function checkedValue(
  field: MiniSendField,
  sent: MiniSendValue,
): MiniSendValue {
  const wrong = () => invalidActivity(`“${field.label}”填得不对，请改一改。`);
  switch (field.type) {
    case "switch":
      return typeof sent === "boolean" ? sent : wrong();
    case "choice":
      return field.options.some((option) => option.value === sent)
        ? sent
        : wrong();
    case "text":
      if (typeof sent !== "string") return wrong();
      return Array.from(sent).length <= field.maxCharacters
        ? sent
        : invalidActivity(
            `${field.label}最多 ${formatCount(field.maxCharacters)} 个字`,
          );
    case "number":
      return typeof sent === "number" && sent >= field.min && sent <= field.max
        ? sent
        : wrong();
    case "note":
      return wrong();
  }
}

/** What was sent, as 红包站's form would have written it. */
function activityOf(
  input: MiniSendInput,
  merchantId: string,
): LdcActivityInput {
  const { mode, count, totalAmount } = input;
  const password = input.participation === "password";
  const activity: LdcActivityInput = {
    ...emptyActivityInput(),
    title: input.title.trim() || miniSendTitle(mode, count),
    beforeInfo: input.beforeInfo,
    participationMode: input.participation,
    passwords: password
      ? input.passwords.map((item) => item.trim()).filter(Boolean)
      : [],
    allowTokens: true,
    allocation: mode === "random" ? "random" : "sequential",
    deadline: { mode: "duration", ...input.deadline },
    ...(input.funding === "balance"
      ? { funding: "balance" as const, merchantId: "" }
      : { merchantId }),
    money:
      mode === "random"
        ? { mode, algorithm: "double_mean_v1", totalAmount, count }
        : { mode, totalAmount, count },
  };
  const unknown = Object.keys(input.more).find(
    (key) => !settings.some((setting) => setting.field.key === key),
  );
  if (unknown !== undefined)
    throw new ActivityError(
      409,
      "SETTING_UNKNOWN",
      "更多设置刚有调整，请重新打开小程序再发。",
    );
  const values: Record<string, MiniSendValue> = {
    mode,
    funding: input.funding,
    participation: input.participation,
  };
  for (const { field } of settings)
    if (field.type !== "note") {
      const sent = input.more[field.key];
      values[field.key] =
        sent === undefined ? field.default : checkedValue(field, sent);
    }
  // One that does not stand with the rest is as if it were not there.
  for (const { field, write } of settings) {
    const value = values[field.key];
    if (write && value !== undefined && miniFieldShown(field, values))
      write(activity, value);
  }
  return activity;
}

// ── Sending ───────────────────────────────────────────────────────────

/** An account 红包站 has seen sign in, not one made by a claim here. */
export type MiniSender = { id: string; isAdmin: boolean };

const signIn: NonNullable<MiniSendOptions["instead"]> = {
  text: "第一次在小程序里发红包，要先到红包站用 LINUX DO 登录一次。登录后回到这里就能发。",
  link: { label: "去红包站登录", to: "/new" },
};

/** 网站管理's switch for it is off, as it starts. */
const switchedOff: NonNullable<MiniSendOptions["instead"]> = {
  text: "小程序里还不能发红包，请到红包站发。",
  link: { label: "去红包站发红包", to: "/new" },
};

/**
 * Off, the 站长 alone sends from here: to try it before it is opened. Only
 * a new one is held back: one taken in before is followed to its end, or it
 * would be called a draft while its object is still opening it.
 */
export const sendingOn = (
  settings: Pick<MiniSettings, "sendOn">,
  isAdmin: boolean,
) => settings.sendOn || isAdmin;

export const requireSender = (sender: MiniSender | null) => {
  if (!sender) throw new ActivityError(403, "SIGN_IN_FIRST", signIn.text);
  return sender;
};

/** What the app sends people to 红包站 for (lib/link-fill.ts there). */
const onSite: MiniSendOptions["more"] = {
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
  text: "定时开放、人机验证、领取范围和黑名单也在那边设置。填好的标题、第一个口令和说明会带过去，别的要重填。",
  link: { label: "去红包站发", to: "/new" },
  rest: {
    text: "没找到要的设置？红包站还有定时开放、人机验证、领取范围和黑名单。",
    link: { label: "去红包站设置", to: "/new" },
  },
};

export async function sendOptionsOf(
  env: ApiBindings,
  /** `isAdmin` by who the 社区 says they are, signed in here ever or not. */
  { sender, isAdmin }: { sender: MiniSender | null; isAdmin: boolean },
  lookOnly: boolean,
  later: Later,
): Promise<MiniSendOptions> {
  // Off comes first: signing in would not open it to them.
  const instead = !sendingOn(await readMiniSettings(env), isAdmin)
    ? switchedOff
    : sender
      ? null
      : signIn;
  return {
    instead,
    lookOnly,
    sources:
      sender && !instead
        ? (await sourcesOf(env, sender, lookOnly ? null : later)).sources
        : [],
    fields: settings.map(({ field }) => field),
    limits: {
      titleCharacters: ACTIVITY_LIMITS.titleCharacters,
      infoCharacters: ACTIVITY_LIMITS.infoCharacters,
      passwords: ACTIVITY_LIMITS.passwords,
      count: ACTIVITY_LIMITS.rewards,
      deadlineDays: DEADLINE_MAX_DAYS,
    },
    more: onSite,
  };
}

/**
 * What would stop it from opening, asked before anything is saved: the
 * checks are the opening's own, said without 草稿已保存.
 */
async function requireOpenable(
  env: ApiBindings,
  sender: MiniSender,
  source: MiniSendSource | undefined,
  activity: LdcActivityInput,
) {
  if (!source)
    throw new ActivityError(
      409,
      "SOURCE_UNAVAILABLE",
      "这个来源现在不能用，请换一个。",
    );
  if (!source.ok)
    throw new ActivityError(409, "SOURCE_UNAVAILABLE", source.text);
  // 每人上限 can be raised on 红包站 alone (docs/payout-cap-design.md §1).
  const capped = shareCapProblem(activity);
  if (capped)
    invalidActivity(
      `在小程序里，每份最多 ${formatFullAmount(capped.cap)} LDC。要发更多，请到红包站发。`,
    );
  const checked = newActivityInputSchema.safeParse(activity);
  if (!checked.success)
    invalidActivity(checked.error.issues[0]?.message ?? "请检查红包的内容。");
  const now = Date.now();
  const openMs = openMsFrom(activity, now);
  if (!(openMs > 0) || staysTooLong(openMs))
    throw new ActivityError(
      409,
      "DEADLINE_TOO_LONG",
      `截止时间最长 ${DEADLINE_MAX_DAYS} 天，请改短一点。`,
    );
  if (
    source.key === "balance" &&
    (await balanceOpeningBlocked(env, sender.id, activity)) ===
      "BALANCE_INSUFFICIENT"
  )
    throw new ActivityError(
      409,
      "BALANCE_INSUFFICIENT",
      await insufficientMessage(env, sender.id),
    );
  const take = {
    userId: sender.id,
    activityId: "",
    shares: ldcRewardCount(activity),
    firstPosition: 0,
    opensAt: now,
    openMs,
  };
  const taken = await checkTake(env, take);
  if (taken && !taken.enough)
    throw tooFewShares(
      take,
      taken,
      "不够发。把份数改少或截止时间改短就能发，也可以到红包站买额度包。",
    );
}

/**
 * POST /api/mini/send: made, then opened; the same request, the same 红包.
 * One changed on 红包站 since is given back a draft, as by openHongbao.
 */
export async function sendHongbao(
  env: ApiBindings,
  sender: MiniSender,
  input: MiniSendInput,
  later: Later,
): Promise<Omit<MiniSendResult, "activity">> {
  // Sent already, its answer lost: what was made then is the answer, before
  // anything here can say no. Its 🐟 and 份 are taken by now, and a setting
  // it was sent with may be gone.
  const made = () =>
    env.DB.prepare(
      "SELECT id,version,opened_at AS openedAt FROM activities WHERE author_id=? AND creation_request_id=? AND deleted_at IS NULL",
    )
      .bind(sender.id, input.requestId)
      .first<Saved & { openedAt: number | null }>();
  // One never changed has version 1: before it opens, only its sender on
  // 红包站 (changed, timed) raises that, never making it or the key check.
  // What they made of it there is not opened as what was sent from here.
  const goOn = (saved: Saved & { openedAt: number | string | null }) => {
    if (saved.openedAt !== null) return opened(saved);
    return saved.version === 1
      ? openDraft(env, sender.id, saved)
      : kept(saved, CHANGED);
  };
  const earlier = await made();
  if (earlier) return goOn(earlier);
  if (!sendingOn(await readMiniSettings(env), sender.isAdmin))
    throw new ActivityError(403, "MINI_SEND_OFF", switchedOff.text);
  const { sources, merchantId } = await sourcesOf(
    env,
    sender,
    input.funding === "merchant" ? later : null,
  );
  let activity: LdcActivityInput;
  try {
    activity = activityOf(input, merchantId);
    await requireOpenable(
      env,
      sender,
      sources.find((source) => source.key === input.funding),
      activity,
    );
  } catch (error) {
    // The first one may have come through while this one was looking.
    const first = await made();
    if (!first) throw error;
    return goOn(first);
  }
  const saved = await answerOf(
    await creationObject(env, sender.id).fetch(
      "https://activity.internal/internal/activities/create",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-HB-Actor-ID": sender.id,
        },
        body: JSON.stringify({ requestId: input.requestId, activity }),
      },
    ),
  );
  if (!saved.ok) throw new ActivityError(saved.status, saved.code, saved.text);
  return goOn(saved);
}

/** POST /api/mini/send-open: a draft of theirs, opened or asked about. */
export async function openHongbao(
  env: ApiBindings,
  sender: MiniSender,
  { id, version, waiting }: MiniSendOpenInput,
): Promise<Omit<MiniSendResult, "activity">> {
  const row = await findActivity(env, id);
  if (!row || row.authorId !== sender.id) activityNotFound();
  if (row.openedAt !== null) return opened(row);
  // Not opened as something they have not seen here; the next press is with
  // the version given back.
  if (row.version !== version) return kept(row, CHANGED);
  if (waiting && row.merchantId) {
    const { status } = (await getMerchant(env, row.merchantId, sender.id))
      .credentialVerification;
    if (status === "checking")
      return { state: "checking", id, version, reason: null };
    if (status === "rejected" || status === "unavailable")
      return kept(
        row,
        publicationMessages[
          status === "rejected"
            ? "MERCHANT_CREDENTIALS_REJECTED"
            : "MERCHANT_CREDENTIALS_UNAVAILABLE"
        ],
      );
  }
  return openDraft(env, sender.id, row);
}

type Saved = { id: string; version: number };

const CHANGED = "这个红包在红包站改过了。确认没有问题，就可以再试一次。";

const opened = ({ id, version }: Saved) => ({
  state: "opened" as const,
  id,
  version,
  reason: null,
});

/** Saved, not opened: said once that the draft is there. */
const kept = ({ id, version }: Saved, reason: string) => ({
  state: "draft" as const,
  id,
  version,
  reason: reason.includes("草稿已保存")
    ? reason
    : `${reason}${/[。！？]$/u.test(reason) ? "" : "。"}草稿已保存。`,
});

/** Through its own object, as 保存并开放 on 红包站. */
async function openDraft(env: ApiBindings, authorId: string, saved: Saved) {
  const answer = await activityObject(env, saved.id)
    .fetch(
      `https://activity.internal/internal/activities/${encodeURIComponent(saved.id)}/open`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ authorId, version: saved.version }),
      },
    )
    // Its object went away under it: as little known as with a 5xx.
    .then(answerOf, () => null);
  if (answer?.ok) return opened(answer);
  // Its 商户's key is checked before it opens: asked about until it is.
  if (answer?.code === "MERCHANT_CREDENTIALS_CHECKING")
    return {
      state: "checking" as const,
      id: saved.id,
      version: saved.version,
      reason: null,
    };
  // What fails after the opening is written still answers 5xx: the row says
  // whether it is open. Only a refusal means that it is not; without one
  // nobody is told so, and the app asks again.
  const row = await findActivity(env, saved.id);
  if (!row) activityNotFound();
  if (row.openedAt !== null) return opened(row);
  if (!answer || answer.status >= 500)
    throw new ActivityError(
      500,
      "OPENING_UNCONFIRMED",
      "还没确认这个红包有没有开放，请再试一次。",
    );
  return kept(
    row,
    answer.code === "ACTIVITY_VERSION_CONFLICT" ? CHANGED : answer.text,
  );
}

/** What a 红包's object answered: the 红包, or its refusal in words. */
async function answerOf(response: Response) {
  const body = (await response.json().catch(() => null)) as {
    activity?: Saved & { openedAt: string | null };
    error?: {
      code?: string;
      message?: string;
      issues?: { message?: string }[];
    };
  } | null;
  if (response.ok && body?.activity) {
    const { id, version, openedAt } = body.activity;
    return { ok: true as const, id, version, openedAt };
  }
  return {
    ok: false as const,
    status: (response.ok ? 500 : response.status) as ActivityError["status"],
    code: body?.error?.code ?? "SEND_FAILED",
    text:
      body?.error?.issues?.[0]?.message ??
      body?.error?.message ??
      "红包站出了点问题，请再试一次。",
  };
}
