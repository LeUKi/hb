import {
  ACTIVITY_LIMITS,
  type AmountUnit,
  formatCount,
  LDC_UNIT,
} from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangle,
  Braces,
  ChevronRight,
  Equal,
  KeyRound,
  ListOrdered,
  Lock,
  Plus,
  Shuffle,
  Store,
  Timer,
  Trash2,
  Wallet,
  Wand,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useRef,
  useState,
} from "react";
import { useBalanceFunding } from "../../lib/balance";
import { cn } from "../../lib/cn";
import { haptic } from "../../lib/haptics";
import { splitNames, splitRules } from "../../lib/hongbao-text";
import { useCurrentMerchant, useMerchant } from "../../lib/merchants";
import { scrollBehavior } from "../../lib/motion";
import { inspectPassword, optimizePassword } from "../../lib/password-rules";
import { useSessionUser } from "../../lib/session";
import { amountText, shownAmount } from "../../lib/units";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { Callout } from "../page/page";
import { Button } from "../ui/button";
import { MoreLink } from "../ui/button-link";
import {
  ChoiceCards,
  Field,
  Segmented,
  Switch,
  TextArea,
  TextInput,
  WrapInput,
} from "../ui/field";
import { RollingNumber, RollingText } from "../ui/morph-label";
import { Reveal, RevealInline, Swap } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import {
  type Algorithm,
  customLines,
  type FormState,
  type Issue,
  LIMITS,
  plan,
  type RewardMode,
  switchTimeUnit,
  type TimeUnit,
  unitLabels,
  wantsLargeShares,
} from "./form-state";
import {
  FishLine,
  FundingLine,
  MerchantLine,
  useMerchantNeedsWork,
} from "./funding-lines";
import { MerchantDialog } from "./merchant-dialog";
import {
  PointsChoice,
  PointsLine,
  useFormUnit,
  useOnlineSystems,
} from "./points-funding";

/**
 * Credit's smallest daily limit, 800 LDC in cents (its lowest pay level): a
 * bigger 红包 may not be paid out in one day (api: payments/quota.ts).
 */
const DAILY_LIMIT_FLOOR = 80_000;

// The 发红包 flow's controls, shared by its steps and the 更多设置 panel.

export type Update = (change: (form: FormState) => FormState) => void;
export type ErrorOf = (field: string) => string | undefined;

/** A note that a field cannot change any more, with the reason. */
export function LockNote({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-1.5 text-xs text-ink-3">
      <Lock className="size-3.5 shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}

/** What locked the form's steps: opening, or a 定时开放 (scheduled-opening §2). */
export const LockedBy = createContext<"opened" | "scheduled">("opened");

/**
 * “开放后不能修改” on a locked step; “定时以后不能修改” when timed. A running
 * 口令红包 can still take more 口令 (business-spec 开放后修改).
 */
export function LockedNote({
  addsPasswords,
  what = "",
}: {
  addsPasswords?: boolean;
  /** Only this part of the step is: the rest still changes. */
  what?: string;
}) {
  const by = useContext(LockedBy);
  const when = by === "scheduled" ? "定时以后" : "开放后";
  return (
    <LockNote>
      {addsPasswords
        ? `${when}只能添加口令，别的不能修改。`
        : `${when}${what}不能修改。`}
    </LockNote>
  );
}

export function counter(text: string, max: number) {
  const length = Array.from(text).length;
  return (
    <span className={length > max ? "text-danger" : undefined}>
      {formatCount(length)} / {formatCount(max)}
    </span>
  );
}

/**
 * The 玩法, the most used first (拼手气, 限时开奖); 代码判定 while its
 * switch is on (07 §5).
 */
export const modeOptions: {
  value: RewardMode;
  title: string;
  description: string;
  icon: typeof Equal;
  /** Only while 代码判定红包 can be sent (its switch). */
  code?: boolean;
}[] = [
  {
    value: "random",
    title: "拼手气",
    description: "总额随机分成几份",
    icon: Shuffle,
  },
  {
    value: "timed_draw",
    title: "限时开奖",
    description: "先报名，到时抽奖",
    icon: Timer,
  },
  {
    value: "fixed",
    title: "固定均分",
    description: "每人金额一样",
    icon: Equal,
  },
  {
    value: "custom",
    title: "自定义金额",
    description: "一行一份，自己定",
    icon: ListOrdered,
  },
  {
    value: "code",
    title: "代码判定",
    description: "挑一个判定器，决定谁领多少",
    icon: Braces,
    code: true,
  },
];

/**
 * How a pool is split, named after the red packets everyone knows (the
 * algorithm's own name in the small print).
 */
export const algorithmLabels: Record<Algorithm, string> = splitNames;

const algorithmOptions: {
  value: Algorithm;
  title: string;
  description: string;
}[] = [
  {
    value: "double_mean",
    title: algorithmLabels.double_mean,
    description: splitRules.double_mean,
  },
  {
    value: "bounded_mean",
    title: algorithmLabels.bounded_mean,
    description: splitRules.bounded_mean,
  },
];

/**
 * One quiet line that opens the 更多设置 panel at a group: what is set now,
 * and 改. Red with the first problem when the panel holds one.
 */
export function QuietLine({
  id,
  text,
  error,
  action = "改",
  onOpen,
}: {
  id: string;
  text: ReactNode;
  error?: string;
  /** What pressing it does, after the line: 改, or 定时 (scheduled-opening §1). */
  action?: string;
  onOpen: () => void;
}) {
  return (
    <Squircle radius={radius.row}>
      <button
        id={id}
        type="button"
        aria-haspopup="dialog"
        onClick={onOpen}
        className={cn(
          "flex min-h-11 w-full items-center gap-3 px-3 text-left text-sm press hover:bg-fill-2",
          error ? "text-danger" : "text-ink-2",
        )}
      >
        <span className="grid min-w-0 flex-1">
          <span className="truncate">{text}</span>
          {error && <span className="text-xs">{error}</span>}
        </span>
        <span className="flex shrink-0 items-center text-accent-ink">
          {action}
          <ChevronRight className="lead-on size-4" aria-hidden="true" />
        </span>
      </button>
    </Squircle>
  );
}

/** Step ②: the amounts for the chosen 玩法, and what they add up to. */
export function AmountFields({
  form,
  update,
  errorOf,
  locked,
}: {
  form: FormState;
  update: Update;
  errorOf: ErrorOf;
  locked: boolean;
}) {
  const { total, shares, unit } = plan(form);
  // LDC, or the chosen 三方积分's unit and 最小单位 (§2).
  const money = useFormUnit(form);
  const whole = money.step % 100 === 0;
  const amountProps = (field: string) => ({
    id: field,
    inputMode: whole ? ("numeric" as const) : ("decimal" as const),
    suffix: money.unit,
    invalid: Boolean(errorOf(field)),
    disabled: locked,
    autoComplete: "off",
  });
  const countProps = (field: string, suffix: string) => ({
    id: field,
    inputMode: "numeric" as const,
    suffix,
    invalid: Boolean(errorOf(field)),
    disabled: locked,
    autoComplete: "off",
  });
  type Entry = [
    field: string,
    label: string,
    placeholder: string,
    value: string,
    set: (current: FormState, value: string) => FormState,
  ];
  const pair = (first: Entry, second: Entry) => (
    <div className="grid gap-4 @wide/window:grid-cols-2">
      {[first, second].map(([field, label, placeholder, value, set], index) => (
        <Field key={field} label={label} htmlFor={field} error={errorOf(field)}>
          <TextInput
            {...(index === 0
              ? amountProps(field)
              : countProps(field, form.mode === "timed_draw" ? "人" : "份"))}
            placeholder={placeholder}
            value={value}
            onChange={(event) => {
              const next = event.target.value;
              update((current) => set(current, next));
            }}
          />
        </Field>
      ))}
    </div>
  );

  return (
    <>
      {form.mode === "random" &&
        pair(
          [
            "hb-random-total",
            "总额",
            whole ? "30" : "30.00",
            form.random.total,
            (current, total) => ({
              ...current,
              random: { ...current.random, total },
            }),
          ],
          [
            "hb-random-count",
            "份数",
            "30",
            form.random.count,
            (current, count) => ({
              ...current,
              random: { ...current.random, count },
            }),
          ],
        )}
      {form.mode === "timed_draw" &&
        pair(
          [
            "hb-draw-pool",
            "奖池",
            whole ? "20" : "20.00",
            form.draw.pool,
            (current, pool) => ({
              ...current,
              draw: { ...current.draw, pool },
            }),
          ],
          [
            "hb-draw-winners",
            "获奖名额",
            "5",
            form.draw.winners,
            (current, winners) => ({
              ...current,
              draw: { ...current.draw, winners },
            }),
          ],
        )}
      {form.mode === "fixed" &&
        pair(
          [
            "hb-fixed-unit",
            "每份金额",
            whole ? "8" : "0.88",
            form.fixed.unit,
            (current, unit) => ({
              ...current,
              fixed: { ...current.fixed, unit },
            }),
          ],
          [
            "hb-fixed-count",
            "份数",
            "20",
            form.fixed.count,
            (current, count) => ({
              ...current,
              fixed: { ...current.fixed, count },
            }),
          ],
        )}
      {/* Protocol 5: only the pool (docs/multi-prize-design.md §4.2). */}
      {form.mode === "code" && (
        <Field
          label="总奖池"
          htmlFor="hb-code-total"
          hint={
            form.judge.sharesBefore
              ? "新规则下不再有份数和每份至少，只按总奖池。"
              : undefined
          }
          error={errorOf("hb-code-total")}
        >
          <TextInput
            {...amountProps("hb-code-total")}
            className="@wide/window:w-[calc(50%-0.5rem)]"
            placeholder={whole ? "100" : "100.00"}
            value={form.judge.total}
            onChange={(event) => {
              const total = event.target.value;
              update((current) => ({
                ...current,
                judge: { ...current.judge, total },
              }));
            }}
          />
        </Field>
      )}
      {form.mode === "custom" && (
        <Field
          label="每份金额"
          htmlFor="hb-custom-lines"
          hint="一行一份；最多 1,000 行。"
          error={errorOf("hb-custom-lines")}
          aside={`${formatCount(customLines(form).length)} 份`}
        >
          <TextArea
            id="hb-custom-lines"
            rows={5}
            className="font-mono"
            placeholder={whole ? "8\n6\n5" : "8.88\n6.66\n5.20"}
            value={form.custom.lines}
            disabled={locked}
            invalid={Boolean(errorOf("hb-custom-lines"))}
            onChange={(event) => {
              const lines = event.target.value;
              update((current) => ({
                ...current,
                custom: { ...current.custom, lines },
              }));
            }}
          />
        </Field>
      )}
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-line border-t pt-4 text-sm text-ink-2">
        {total !== null ? (
          <span>
            {form.mode === "timed_draw"
              ? "奖池"
              : form.mode === "code"
                ? "总奖池"
                : "总额"}{" "}
            <span className="text-base font-semibold text-ink tabular-nums">
              {/* It rolls as the amounts are typed (11-motion). */}
              <RollingNumber value={shownAmount(total, money).text} />
            </span>{" "}
            {money.unit}
          </span>
        ) : (
          <span>
            {form.mode === "timed_draw"
              ? "奖池未填"
              : form.mode === "code"
                ? "总奖池未填"
                : "总额未填"}
          </span>
        )}
        <span className="text-ink-3">
          ·{" "}
          {form.mode === "code" ? (
            "谁领多少由判定器定"
          ) : shares !== null ? (
            <RollingText
              text={`${formatCount(shares)} ${form.mode === "timed_draw" ? "个名额" : "份"}`}
            />
          ) : (
            "份数未填"
          )}
          {unit !== null && ` · 每份 ${amountText(unit, money)}`}
        </span>
      </p>
      <div className="-mt-3 flex flex-col gap-1">
        {form.mode === "code" ? (
          <p className="text-xs text-ink-3">
            {stepRule(money)}
            什么时候结算由判定器决定。红包结束时，还没结算的人按各自待结算的金额发放，剩下的
            {form.funding === "balance" ? "退回你的🐟额" : "不再发放"}。
            {fundingNote(form)}
          </p>
        ) : (
          <p className="text-xs text-ink-3">
            最多 1,000 份，每份至少 {amountText(money.step, money)}，
            {stepRule(money)}填的是每份发出的金额。
            {fundingNote(form)}
          </p>
        )}
        {/* Opens as the total passes 800 LDC, and closes under it; 🐟额
            does not go through Credit at all. */}
        <Reveal
          show={
            form.funding === "merchant" &&
            total !== null &&
            total > DAILY_LIMIT_FLOOR
          }
        >
          <p className="text-xs text-warning">
            Credit 站每天最多能发 800–2,000 LDC（按你在 Credit
            站的等级），超出的部分可能顺延到第二天发放。
          </p>
        </Reveal>
        {/* 每人上限 (docs/payout-cap-design.md §1): offered once one
            person could get more than 800 LDC, and while it is on. */}
        <Reveal
          show={
            !locked &&
            form.funding === "merchant" &&
            (form.largeShares || wantsLargeShares(form))
          }
        >
          <div className="pt-2">
            <Switch
              label="单份可以超过 800 LDC"
              description="Credit 站每天能发 800–2,000 LDC，看你在 Credit 站的等级。打开后每人最多 2,000 LDC。额度不够时，这一份第二天再试一次，还发不出就发放失败。"
              checked={form.largeShares}
              onChange={(largeShares) =>
                update((current) => ({ ...current, largeShares }))
              }
            />
          </div>
        </Reveal>
      </div>
    </>
  );
}

/**
 * Where a share goes once taken, by 从哪发. 三方积分 says none: its card
 * and key line above already say where the points come from and go.
 */
const fundingNote = (form: FormState) =>
  form.funding === "balance"
    ? "领到的直接存进领取者的🐟额。"
    : form.funding === "points"
      ? null
      : "领取者到账时，Credit 站会按你在 Credit 站的等级扣分发费（4%–15%）。";

/** How amounts are written in this unit (§2). */
const stepRule = (money: AmountUnit) =>
  money.step === 1
    ? "金额最多两位小数。"
    : `金额只能是 ${amountText(money.step, money)}的整数倍。`;

/** 微信同款 or 支付宝同款, and what that gives with the amounts filled in. */
/**
 * 从哪发 (docs/redesign/07-pages.md 发多少; balance-design §14), over the
 * amounts. With more than one source, cards that only say what each is —
 * none grey, any may be picked — and under them one line for the chosen
 * one: where it stands, and one button that fixes or manages it. With the
 * merchant only, no cards: its line shows when there is work. Drafts save
 * whatever it says; opening checks.
 */
export function FundingChoice({
  form,
  update,
  locked,
  judgeRefusesPoints = false,
}: {
  form: FormState;
  update: Update;
  locked: boolean;
  /**
   * 代码判定 with a 判定器 that does not count in 最小单位 (meta.points,
   * third-party-points §10; judge-issues.ts): 三方积分 says so as soon as
   * both are picked, not at opening (sweep 2026-11-21).
   */
  judgeRefusesPoints?: boolean;
}) {
  const user = useSessionUser();
  const funding = useBalanceFunding(user?.id ?? "", !locked);
  // 三方积分 (docs/third-party-points-design.md §8): on, and one online.
  const points = useOnlineSystems(!locked);
  const pointsOffered = points.enabled && points.items.length > 0;
  const merchantWork = useMerchantNeedsWork();
  const { total } = plan(form);
  if (locked) return null;
  if (
    form.funding === "merchant" &&
    !(funding.data?.enabled && user?.balance) &&
    !pointsOffered
  )
    return merchantWork ? <MerchantLine /> : null;
  const system =
    form.funding === "points"
      ? points.items.find((item) => item.id === form.pointsSystemId)
      : undefined;
  // Amber, not a form issue: a draft still saves (07 从哪发); opening is
  // what refuses it.
  const refused = form.funding === "points" && judgeRefusesPoints;
  const otherSources =
    funding.data?.enabled && user?.balance ? "LDC 商户或🐟额" : "LDC 商户";
  return (
    <div className="flex flex-col gap-2">
      <ChoiceCards
        label="从哪发"
        value={form.funding}
        onChange={(value) =>
          update((current) => ({ ...current, funding: value }))
        }
        options={[
          {
            value: "merchant",
            title: "LDC 商户",
            description: "每有人领取，从你的集市应用直接付给对方",
            icon: Store,
          },
          {
            value: "balance",
            title: "🐟额",
            // 🐟额 itself is written in 🐟 (balance-design §14).
            description: "领到的进领取者的🐟额",
            icon: Wallet,
          },
        ]}
      >
        {/* 三方积分 (third-party-points §8): picked in a dialog. */}
        {(pointsOffered || form.funding === "points") && (
          <PointsChoice
            form={form}
            onPick={(id) =>
              update((current) => ({
                ...current,
                funding: "points",
                pointsSystemId: id,
              }))
            }
          />
        )}
      </ChoiceCards>
      <Swap
        id={
          refused
            ? "points:judge"
            : system
              ? `points:${system.id}`
              : form.funding
        }
      >
        {form.funding === "merchant" ? (
          <MerchantLine />
        ) : form.funding === "balance" ? (
          <FishLine total={total} />
        ) : refused ? (
          <FundingLine
            state="points:judge"
            tone="warn"
            text={`这个判定器不能用在三方积分红包上，换成${otherSources}，或者换一个判定器`}
          />
        ) : system ? (
          <PointsLine system={system} total={total} />
        ) : null}
      </Swap>
    </div>
  );
}

export function AlgorithmCards({
  label,
  value,
  onChange,
  range,
  shares,
  money = LDC_UNIT,
  pool = false,
}: {
  label: string;
  value: Algorithm;
  onChange: (value: Algorithm) => void;
  range: [number, number] | null;
  shares: number | null;
  /** LDC, or the chosen 三方积分's. */
  money?: AmountUnit;
  /** A timed draw's prizes add up to its 奖池, not a 总额. */
  pool?: boolean;
}) {
  return (
    <div className="grid gap-2">
      <ChoiceCards
        label={label}
        value={value}
        onChange={onChange}
        options={algorithmOptions}
      />
      {range && (
        <p className="text-xs text-ink-3">
          {shares === 1
            ? `只有一份：就是全部 ${amountText(range[0], money)}。`
            : range[0] === range[1]
              ? `按现在的金额，每份都是 ${amountText(range[0], money)}。`
              : `按现在的金额，每份 ${shownAmount(range[0], money).text}–${amountText(range[1], money)}，加起来正好是${pool ? "奖池" : "总额"}。`}
        </p>
      )}
    </div>
  );
}

/**
 * After opening: the merchant that pays this 红包. It was the current one
 * when the 红包 opened and stays so, even if the account changes merchant.
 */
export function PaidByRow({ merchantId }: { merchantId: string }) {
  const user = useSessionUser();
  const { leaveTo } = useOmniboxController();
  const navigate = useNavigate();
  const merchant = useMerchant(user?.id ?? "", merchantId).data?.merchant;
  if (!merchant) return null;
  const current = merchant.usageStatus === "current";
  return (
    <div className="grid min-w-0 gap-2">
      <Squircle radius={12}>
        <div className="flex min-w-0 items-center gap-3 bg-fill px-3.5 py-2.5">
          <KeyRound className="size-4 shrink-0 text-ink-3" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-sm text-ink">
            {merchant.label}
            <span className="ml-2 font-mono text-xs text-ink-3">
              {merchant.clientId}
            </span>
            {!current && (
              <span className="ml-2 text-xs text-ink-3">历史商户</span>
            )}
          </span>
          <MoreLink
            href={current ? "/merchant" : `/merchant/${merchant.id}`}
            onGo={() =>
              current
                ? void leaveTo({ to: "/merchant" })
                : void navigate({
                    to: "/merchant/$merchantId",
                    params: { merchantId: merchant.id },
                  })
            }
          >
            查看
          </MoreLink>
        </div>
      </Squircle>
      <p className="text-xs text-ink-3">
        这个红包一直由开放时用的商户付款，之后你换了商户也不影响它。
      </p>
    </div>
  );
}

const credentialWords = {
  passed: "密钥检查通过 · 开放时会自动再查一次",
  checking: "正在检查密钥",
  rejected: "Client ID 或密钥没通过检查",
  unverified: "密钥还没检查 · 开放时会自动检查",
  unavailable: "暂时查不了密钥",
} as const;

/**
 * The current merchant and its 密钥 (more settings · 付款). None yet: 配置商户
 * opens the same window as 从哪发's (07 发多少), over this panel.
 */
export function MerchantRow() {
  const user = useSessionUser();
  const { leaveTo } = useOmniboxController();
  const { merchant } = useCurrentMerchant(user?.id ?? "");
  const [open, setOpen] = useState(false);
  return (
    <div className="grid gap-2">
      <Squircle radius={12}>
        <div className="flex items-center gap-3 bg-fill px-3.5 py-2.5">
          <KeyRound className="size-4 shrink-0 text-ink-3" aria-hidden="true" />
          {merchant ? (
            <div className="grid min-w-0 flex-1">
              <span className="truncate text-sm text-ink">
                {merchant.label}
                <span className="ml-2 font-mono text-xs text-ink-3">
                  {merchant.clientId}
                </span>
              </span>
              {/* The check is a wait: the sheen while it runs, and its
                  answer fades in over it (sweep 2026-11-21). */}
              <Swap id={merchant.credentialVerification.status}>
                <span
                  className={cn(
                    // Its own width, as 发多少's line: the sheen on the
                    // words, not across the empty row.
                    "block w-fit max-w-full text-xs text-ink-3",
                    merchant.credentialVerification.status === "checking" &&
                      "loading-sheen",
                  )}
                >
                  {credentialWords[merchant.credentialVerification.status]}
                </span>
              </Swap>
            </div>
          ) : (
            <span className="min-w-0 flex-1 text-sm text-ink-2">
              还没有配置 LDC 商户
            </span>
          )}
          {merchant ? (
            <MoreLink
              href="/merchant"
              onGo={() => void leaveTo({ to: "/merchant" })}
            >
              管理
            </MoreLink>
          ) : (
            <Button
              variant="quiet"
              size="sm"
              className="shrink-0"
              aria-haspopup="dialog"
              onClick={() => setOpen(true)}
            >
              配置商户
            </Button>
          )}
        </div>
      </Squircle>
      <p className="text-xs text-ink-3">
        不用预先付款：每次有人领取，本站从这个集市应用直接付给领取者。请让商户里留有足够的
        LDC。
      </p>
      <MerchantDialog
        open={open}
        merchant={null}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}

export function PasswordList({
  form,
  update,
  errorOf,
  locked,
  kept,
}: {
  form: FormState;
  update: Update;
  errorOf: ErrorOf;
  locked: boolean;
  /**
   * Locked, but still running or timed: the 口令 it has (the first ones)
   * stay as they are, and more can be added after them.
   */
  kept?: number;
}) {
  const by = useContext(LockedBy);
  // Rows that cannot change, and whether rows can be added.
  const fixedRows = locked ? (kept ?? form.passwords.length) : 0;
  const adding = !locked || kept !== undefined;
  // Rows past these were added since the list showed: they come up.
  const [atFirst] = useState(form.passwords.length);
  const setAt = (index: number, value: string) =>
    update((current) => ({
      ...current,
      passwords: current.passwords.map((item, at) =>
        at === index ? value : item,
      ),
    }));
  // 粘贴多行 (07 §5): the lines left out past the limit, said under the
  // list (by the last row, where focus lands) until a 口令 is typed. Hidden,
  // the count stays while the note folds away.
  const [leftOut, setLeftOut] = useState<{
    lines: number;
    shown: boolean;
  } | null>(null);
  const leftOutLines = leftOut?.lines ?? 0;
  // A row an input method is composing in, as it was before: letters on
  // their way to a word have gaps between them, not characters to take out
  // (优化 came and went beside every 拼音 word, and the field with it).
  const [composing, setComposing] = useState<{
    index: number;
    fixable: boolean;
    error: ReturnType<ErrorOf>;
  } | null>(null);
  /**
   * Several lines pasted: one 口令 each, from this row down — into it if it
   * is empty, else in new rows under it — up to the limit.
   */
  const pasteLines = (index: number, lines: string[]) => {
    const own = form.passwords[index]?.trim() === "";
    const room = LIMITS.passwords - form.passwords.length + (own ? 1 : 0);
    const taken = lines.slice(0, Math.max(0, room));
    update((current) => {
      const next = [...current.passwords];
      next.splice(index + (own ? 0 : 1), own ? 1 : 0, ...taken);
      return { ...current, passwords: next };
    });
    setLeftOut(
      lines.length > taken.length
        ? { lines: lines.length - taken.length, shown: true }
        : null,
    );
    // Focus on the last one put in, scrolled into the middle, once the
    // step's card holds it: while the card is still opening it keeps its
    // height, and a scroll then stops at the card's old bottom.
    const last = index + (own ? 0 : 1) + taken.length - 1;
    const field = `hb-password-${Math.max(index, last)}`;
    const started = performance.now();
    const reveal = () => {
      const card = document.getElementById(field)?.closest(".step-card");
      if (
        card &&
        card.scrollHeight > card.clientHeight &&
        performance.now() - started < 2000
      )
        requestAnimationFrame(reveal);
      else jumpTo(field);
    };
    requestAnimationFrame(reveal);
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium text-ink">口令</span>
        <span className="text-xs text-ink-3">
          {form.passwords.length} / {LIMITS.passwords}
        </span>
      </div>
      <ul className="grid gap-2">
        {form.passwords.map((password, index) => {
          const field = `hb-password-${index}`;
          const inspection = inspectPassword(password);
          const held = composing?.index === index ? composing : null;
          const error = held ? held.error : errorOf(field);
          const fixable = held
            ? held.fixable
            : password.length > 0 && optimizePassword(password) !== password;
          return (
            // Rows are only added at the end and removed by position.
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: see above
              key={index}
              className={cn(
                "flex flex-col gap-1",
                index >= atFirst && "row-added",
              )}
            >
              <div className="flex items-center gap-2">
                {/* A long 口令 wraps: the whole of it in view while typing. */}
                <WrapInput
                  id={field}
                  aria-label={`口令 ${index + 1}`}
                  className="flex-1"
                  value={password}
                  placeholder={
                    index === 0 ? "例如 周末口令2026" : "再加一个口令"
                  }
                  // A sentence pasted with its punctuation still fits; 优化
                  // takes the punctuation out.
                  maxLength={64}
                  disabled={index < fixedRows}
                  invalid={Boolean(error)}
                  autoComplete="off"
                  spellCheck={false}
                  suffix={`${inspection.length} / ${ACTIVITY_LIMITS.passwordMaxCharacters}`}
                  aria-describedby={error ? `${field}-error` : undefined}
                  onCompositionStart={() =>
                    setComposing({ index, fixable, error })
                  }
                  onCompositionEnd={() => setComposing(null)}
                  onBlur={() => setComposing(null)}
                  onChange={(event) => {
                    setLeftOut(
                      (current) => current && { ...current, shown: false },
                    );
                    setAt(index, event.target.value);
                  }}
                  onPaste={(event) => {
                    const lines = event.clipboardData
                      .getData("text")
                      .split(/\r\n|\r|\n/)
                      .map((line) => line.trim().slice(0, 64))
                      .filter((line) => line !== "");
                    if (lines.length < 2) return;
                    event.preventDefault();
                    pasteLines(index, lines);
                  }}
                />
                {/* Named as in the command box (一键优化 → 优化); it grows in
                    beside the 口令 and folds away once the 口令 is clean. */}
                <RevealInline show={index >= fixedRows && fixable}>
                  <Button
                    size="sm"
                    variant="quiet"
                    title="一键优化：全角字母数字转半角，去掉不能用的字符"
                    aria-label={`优化口令 ${index + 1}`}
                    onClick={() => {
                      setAt(index, optimizePassword(password));
                      // The button goes once the 口令 is clean: stay in it.
                      document.getElementById(field)?.focus();
                    }}
                  >
                    {/* The smallest phones: the width goes to the 口令. */}
                    <Wand className="@max-[22rem]/window:hidden" />
                    优化
                  </Button>
                </RevealInline>
                <RevealInline
                  show={index >= fixedRows && form.passwords.length > 1}
                >
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`删除口令 ${index + 1}`}
                    onClick={() => {
                      haptic("selection");
                      // Rows move up: the note would sit under another.
                      setLeftOut(
                        (current) => current && { ...current, shown: false },
                      );
                      update((current) => ({
                        ...current,
                        passwords: current.passwords.filter(
                          (_, at) => at !== index,
                        ),
                      }));
                      // Rows are kept by position: the one above (or the
                      // next one, now in this place) takes the focus.
                      document
                        .getElementById(`hb-password-${Math.max(0, index - 1)}`)
                        ?.focus();
                    }}
                  >
                    <Trash2 />
                  </Button>
                </RevealInline>
              </div>
              <Reveal show={Boolean(error)}>
                <p id={`${field}-error`} className="text-xs text-danger">
                  {error}
                </p>
              </Reveal>
            </li>
          );
        })}
      </ul>
      <Reveal show={Boolean(leftOut?.shown)}>
        <p aria-hidden="true" className="text-xs text-warning">
          最多 {LIMITS.passwords} 个口令，后面 {leftOutLines} 行没有加进来。
        </p>
      </Reveal>
      {/* Said from a line that stays, as heard right after the paste: put
          in with its words, the note above is often not read out (sweep
          2026-11-21 I8). */}
      <p role="status" className="sr-only">
        {leftOut?.shown
          ? `粘贴的后面 ${leftOutLines} 行没有加进来：最多 ${LIMITS.passwords} 个口令。`
          : ""}
      </p>
      {/* Locked: the step's own 开放后不能修改 covers the 口令 too. */}
      {adding && (
        <div className="flex flex-wrap items-center gap-3">
          <RevealInline show={form.passwords.length < LIMITS.passwords}>
            <Button
              size="sm"
              onClick={() => {
                haptic("selection");
                update((current) => ({
                  ...current,
                  passwords: [...current.passwords, ""],
                }));
              }}
            >
              <Plus />
              再加一个
            </Button>
          </RevealInline>
          <span className="text-xs text-ink-3">
            {locked
              ? `6–32 个字：汉字、英文字母或数字，区分大小写。保存后马上能用，之前输过这个口令的人要再输一次。${
                  by === "opened"
                    ? "红包结束、口令公开时，会标出哪些是开放后添加的。"
                    : ""
                }`
              : "6–32 个字：汉字、英文字母或数字，区分大小写。几个口令共用同一个红包，每人只能领一次。粘贴多行会拆成多个口令。"}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * When it closes (a timed draw: the latest draw): so long after opening,
 * or at a set time. The heading above names it; the 报名上限 of a timed
 * draw is a setting of its own (DrawLimitField).
 */
export function TimingFields({
  form,
  update,
  errorOf,
  hint,
}: {
  form: FormState;
  update: Update;
  errorOf: ErrorOf;
  /** Open past 3 days: what its 份 count for (send-quota-design §7). */
  hint?: string;
}) {
  const draw = form.mode === "timed_draw";
  // The length as it was typed, while only its unit changes.
  const typed = useRef<Parameters<typeof switchTimeUnit>[2]>(null);
  return (
    <div className="grid gap-3">
      <ChoiceCards
        label={draw ? "开奖时间的定法" : "截止时间的定法"}
        value={form.timing.kind}
        onChange={(kind) =>
          update((current) => ({
            ...current,
            timing: { ...current.timing, kind },
          }))
        }
        options={[
          {
            value: "duration",
            title: draw ? "开放后多久开奖" : "开放后多久截止",
            description: "从开放的那一刻开始计时",
          },
          {
            value: "at",
            title: draw ? "指定开奖时间" : "指定截止时间",
            description: "按这台设备的时区",
          },
        ]}
      />
      {/* 多久 and 什么时候 fade into each other in place. */}
      <Swap id={form.timing.kind}>
        {form.timing.kind === "duration" ? (
          <Field
            label={draw ? "开放后多久开奖" : "开放多久"}
            labelHidden
            htmlFor="hb-timing-value"
            hint={hint}
            error={errorOf("hb-timing-value")}
            live
          >
            <div className="flex flex-wrap items-center gap-2">
              <TextInput
                id="hb-timing-value"
                inputMode="numeric"
                className="w-32"
                value={form.timing.value}
                invalid={Boolean(errorOf("hb-timing-value"))}
                onChange={(event) => {
                  const value = event.target.value;
                  update((current) => ({
                    ...current,
                    timing: { ...current.timing, value },
                  }));
                }}
              />
              <Segmented
                label="时长单位"
                value={form.timing.unit}
                onChange={(unit: TimeUnit) => {
                  const next = switchTimeUnit(form.timing, unit, typed.current);
                  typed.current = next.kept;
                  update((current) => ({ ...current, timing: next.timing }));
                }}
                // Seconds only for a timed draw's countdown.
                options={(Object.keys(unitLabels) as TimeUnit[])
                  .filter((value) => draw || value !== "seconds")
                  .map((value) => ({
                    value,
                    label: unitLabels[value],
                  }))}
              />
            </div>
          </Field>
        ) : (
          <Field
            label={draw ? "开奖时间" : "截止时间"}
            labelHidden
            htmlFor="hb-timing-at"
            hint={hint}
            error={errorOf("hb-timing-at")}
            live
          >
            <TextInput
              id="hb-timing-at"
              type="datetime-local"
              className="w-fit"
              value={form.timing.at}
              invalid={Boolean(errorOf("hb-timing-at"))}
              onChange={(event) => {
                const at = event.target.value;
                update((current) => ({
                  ...current,
                  timing: { ...current.timing, at },
                }));
              }}
            />
          </Field>
        )}
      </Swap>
    </div>
  );
}

/** A timed draw's 报名上限: optional; full means the draw happens at once. */
export function DrawLimitField({
  form,
  update,
  errorOf,
}: {
  form: FormState;
  update: Update;
  errorOf: ErrorOf;
}) {
  return (
    <Field
      label="报名上限"
      labelHidden
      htmlFor="hb-draw-limit"
      hint="选填。留空不限；报满时立即开奖。"
      error={errorOf("hb-draw-limit")}
      live
    >
      <TextInput
        id="hb-draw-limit"
        inputMode="numeric"
        className="w-40"
        suffix="人"
        placeholder="不限"
        value={form.draw.limit}
        invalid={Boolean(errorOf("hb-draw-limit"))}
        onChange={(event) => {
          const limit = event.target.value;
          update((current) => ({
            ...current,
            draw: { ...current.draw, limit },
          }));
        }}
      />
    </Field>
  );
}

/** When 跳到 last moved focus itself (it does its own scrolling). */
let jumpedAt = 0;

export function justJumped() {
  return Date.now() - jumpedAt < 1000;
}

/** Scroll a field into the middle of its scroller and focus it. */
export function jumpTo(field: string) {
  const element = document.getElementById(field);
  if (!element) return;
  // The bar's reveal on focus must not cut this centring short.
  jumpedAt = Date.now();
  // iOS Safari moves the page out of its keyboard's way only for a focus
  // that may scroll, and that focus would cut a smooth scroll short.
  const touch = matchMedia("(pointer: coarse)").matches;
  // Cards, which may be longer than the screen: what is wrong is over them.
  const long = element.closest("[data-note-above]");
  (long ?? element).scrollIntoView({
    block: long ? "start" : "center",
    behavior: touch ? "auto" : scrollBehavior(),
  });
  element.focus({ preventScroll: !touch || long !== null });
}

/** Mark focus moved by the flow itself (a new step): no reveal on it. */
export function markJumped() {
  jumpedAt = Date.now();
}

export function IssueList({
  issues,
  onJump,
}: {
  issues: Issue[];
  onJump: (field: string) => void;
}) {
  return (
    <Callout
      tone="danger"
      icon={AlertTriangle}
      title={`还有 ${issues.length} 处要改`}
    >
      <ul className="grid gap-0.5">
        {issues.slice(0, 6).map((issue) => (
          <li key={`${issue.field}:${issue.message}`}>
            <button
              type="button"
              onClick={() => onJump(issue.field)}
              className="text-left text-sm text-danger underline decoration-danger/30 underline-offset-2 hover:decoration-danger"
            >
              {issue.message}
            </button>
          </li>
        ))}
        {issues.length > 6 && (
          <li className="text-xs text-ink-3">还有 {issues.length - 6} 处…</li>
        )}
      </ul>
    </Callout>
  );
}
