import { formatCount, type RaiseInput, scopeTag } from "@hb/contracts";
import { Coins, RotateCw, UserPlus, Wallet } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { refused } from "../../lib/activities";
import { useBalanceFunding, writeFailureText } from "../../lib/balance";
import { dropGold } from "../../lib/gold";
import type { HongbaoActivity, PublicView } from "../../lib/hongbao";
import { useOwnNumbers, useRaise } from "../../lib/raise";
import {
  planRaise,
  type RaiseFacts,
  type RaiseField,
  type RaiseForm,
  raiseFacts,
  raiseFormOf,
  raiseLines,
  raiseQuestion,
} from "../../lib/raise-plan";
import { keepRaiseReturn } from "../../lib/raise-return";
import type { SessionUser } from "../../lib/session";
import { useRereadShareQuota, useShareQuota } from "../../lib/share-quota";
import { shortOfShares } from "../../lib/share-quota-plan";
import { amountText } from "../../lib/units";
import { useKeptOnceRequest } from "../balance/transfer";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { ShareQuotaLine, ShortOfSharesDialog } from "../quota/share-packs";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { ChoiceCards, Field, TextArea, TextInput } from "../ui/field";
import { fishText } from "../ui/fish";
import { Swap } from "../ui/reveal";

const unsureText =
  "没有收到结果，这笔加注可能已经加上了。再点一次“确认加注”就知道结果，不会重复扣。";
/** The same on the form, whose button is 加注: 确认加注 comes after it. */
const unsureFormText =
  "没有收到结果，这笔加注可能已经加上了。点“加注”再确认一次就知道结果，不会重复扣。";

/**
 * The numbers moved meanwhile: the confirmation closes, and what the server
 * said goes under the field they are about (docs/raise-design.md §3.3).
 */
const movedCodes = new Set([
  "RAISE_CHANGED",
  "RAISE_SHARES_TOO_SMALL",
  "RAISE_TOO_SMALL",
  "SHARE_QUOTA_INSUFFICIENT",
]);

/** Where a 加注 whose answer never came is kept (useKeptOnceRequest). */
export const raiseOnceKey = (activityId: string) => `raise:${activityId}`;

/**
 * 加注 (docs/raise-design.md §3.2): more on each unclaimed share, or more
 * shares after them, from one's own 🐟额. What is under each field follows
 * the page's numbers; a confirmation on top, since it cannot be taken back.
 */
export function RaiseDialog({
  open,
  onClose,
  activity,
  view,
  author,
  user,
}: {
  open: boolean;
  onClose: () => void;
  activity: HongbaoActivity;
  view: PublicView;
  author: boolean;
  user: SessionUser;
}) {
  const once = useKeptOnceRequest<RaiseInput>(
    raiseOnceKey(activity.id),
    user.id,
  );
  // Blank, or the one whose outcome is unknown as it was: pressing again
  // is the same request (07 §1).
  const keptForm = () => raiseFormOf(once.kept(), activity.mode);
  const [form, setForm] = useState<RaiseForm>(keptForm);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  // The server took it: gold off the button it was opened from, once this
  // has gone back into it (11-motion §4).
  const added = useRef(false);
  const funding = useBalanceFunding(user.id, open);
  const raise = useRaise(activity.id, author);
  useOwnNumbers(activity.id, user.id, open && activity.own !== undefined);
  const facts = raiseFacts(activity, view);
  const plan = planRaise(facts, form);
  const { ask } = plan;
  const code = facts.poolMinor !== null;
  const busy = raise.isPending;
  // It goes again as it was, whatever the numbers are by now: the 红包 may
  // be 领完, or this very one may have made them what they are.
  const retrying = ask !== null && once.unsure(ask);
  const available = funding.data
    ? Math.max(0, funding.data.availableMinor)
    : null;
  const short =
    !retrying &&
    plan.minor !== null &&
    available !== null &&
    plan.minor > available;
  // 加名额 are one's own 份 this week (docs/send-quota-design.md §2).
  const shareQuota = useShareQuota(user.id, open && form.kind === "shares");
  const shortShares =
    retrying || form.kind !== "shares" || plan.minor === null
      ? null
      : shortOfShares(
          shareQuota,
          {
            shares: ask?.count ?? ask?.amounts?.length ?? 0,
            unit: facts.draw ? "个名额" : "份",
          },
          Date.now(),
        );
  const [shortOpen, setShortOpen] = useState(false);
  const fieldId = useId();
  const rereadShares = useRereadShareQuota(user.id);
  const ready =
    retrying ||
    (plan.minor !== null && available !== null && !short && !shortShares);
  const change = (patch: Partial<RaiseForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setMoved(null);
  };
  // The server's answer first: it also says nothing was taken.
  const errorOf = (field: RaiseField) =>
    retrying
      ? undefined
      : moved && plan.field === field
        ? moved
        : plan.errors[field];
  const send = async () => {
    if (busy || !ask) return;
    // The numbers moved under the question: what is wrong is at its field.
    if (!ready) {
      setConfirming(false);
      return;
    }
    setError(null);
    try {
      await raise.mutateAsync(once.input(ask, plan.rest));
      once.settle();
      added.current = true;
      setConfirming(false);
      onClose();
    } catch (failure) {
      once.settle(failure);
      rereadShares();
      if (refused(failure) && movedCodes.has(failure.code ?? "")) {
        setMoved(failure.message);
        setConfirming(false);
      } else setError(writeFailureText(failure, unsureText));
    }
  };
  const back = () => {
    setConfirming(false);
    setError(null);
  };
  const unsure = retrying && !busy ? unsureText : null;
  const asked = retrying
    ? once.kept()
    : ask && plan.minor !== null
      ? { ...ask, ...plan.rest }
      : null;

  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setForm(keptForm());
        setConfirming(false);
        setError(null);
        setMoved(null);
        // The 加注 that opened it gave way to what was just said there.
        if (document.activeElement === document.body)
          document
            .getElementById("roster-entry")
            ?.focus({ preventScroll: true });
        if (added.current && document.activeElement !== document.body)
          dropGold(document.activeElement);
        added.current = false;
      }}
      busy={busy}
      title="加注"
      text={<About activity={activity} facts={facts} />}
      error={confirming || !unsure ? null : unsureFormText}
      actions={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button
            variant="primary"
            onClick={() => {
              if (!ready || busy) return;
              setMoved(null);
              setConfirming(true);
            }}
            aria-disabled={!ready || busy || undefined}
            data-disabled={!ready || undefined}
          >
            加注
          </Button>
        </>
      }
    >
      {/* 代码判定 has only its pool to add to (§10). */}
      {!code && (
        <ChoiceCards
          label="怎么加"
          value={form.kind}
          onChange={(kind) => change({ kind })}
          options={[
            {
              value: "amount",
              title: "加金额",
              description: "名额不变，加到还没领的份上。",
              icon: Coins,
            },
            {
              value: "shares",
              title: "加名额",
              description: facts.draw
                ? "多几个中奖名额。"
                : "多出几份，排在现在的后面。",
              icon: UserPlus,
            },
          ]}
        />
      )}
      <Swap id={form.kind} place={form.kind === "amount" ? 0 : 1}>
        <RaiseFields
          facts={facts}
          form={form}
          id={fieldId}
          change={change}
          hints={plan.hints}
          errorOf={errorOf}
        />
      </Swap>
      <ShareQuotaLine short={shortShares} onOpen={() => setShortOpen(true)} />
      <Available
        state={
          available === null
            ? funding.isError && !funding.isFetching
              ? "error"
              : "loading"
            : short
              ? "short"
              : "ok"
        }
        minor={available ?? 0}
        onRetry={() => void funding.refetch()}
        // Only who has a 🐟额 page (07 从哪发).
        link={
          user.balance === true ? (
            <FishLink
              onGo={() =>
                keepRaiseReturn(user.id, {
                  id: activity.id,
                  title: activity.title,
                })
              }
            />
          ) : null
        }
      />
      <ShortOfSharesDialog
        open={shortOpen}
        short={shortShares}
        onClose={() => setShortOpen(false)}
        onClosed={() => {
          // The line that opened it is gone once there is enough.
          if (document.activeElement !== document.body) return;
          const field = facts.mode === "custom" ? "lines" : "count";
          document
            .getElementById(`${fieldId}-${field}`)
            ?.focus({ preventScroll: true });
        }}
      />
      <ConfirmDialog
        open={confirming}
        onClose={back}
        busy={busy}
        title={asked ? raiseQuestion(asked, facts.draw) : "加注"}
        text={`加注不能撤回。红包结束时没${code ? "发" : "领"}完的，退回红包作者。`}
        error={error ?? unsure}
        actions={
          <>
            <Button onClick={back} aria-disabled={busy || undefined}>
              返回
            </Button>
            <Button
              variant="primary"
              onClick={() => void send()}
              aria-disabled={busy || undefined}
            >
              {busy ? "正在加注…" : "确认加注"}
            </Button>
          </>
        }
      />
    </ConfirmDialog>
  );
}

/** Who may take it, and where it stands: numbers the page already has. */
function About({
  activity,
  facts,
}: {
  activity: HongbaoActivity;
  facts: RaiseFacts;
}) {
  return (
    <>
      <span className="block">
        领取范围：{activity.scope ? scopeTag(activity.scope) : "所有人"}
        {activity.participation === "password" &&
          `，要填对口令才能${facts.draw ? "报名" : "领"}`}
      </span>
      <span className="block tabular-nums">
        {facts.poolMinor !== null
          ? `奖池还剩 ${amountText(facts.poolMinor)}`
          : facts.draw
            ? `${facts.registered === null ? "" : `已报名 ${formatCount(facts.registered)} 人，`}抽 ${formatCount(facts.shares)} 人，奖池 ${amountText(facts.totalMinor)}`
            : `还没领的：${formatCount(facts.left)} 份`}
      </span>
    </>
  );
}

/** The fields of the chosen 加法, by 玩法 (§3.2). */
function RaiseFields({
  facts,
  form,
  id,
  change,
  hints,
  errorOf,
}: {
  facts: RaiseFacts;
  form: RaiseForm;
  id: string;
  change: (patch: Partial<RaiseForm>) => void;
  hints: Partial<Record<RaiseField, string>>;
  errorOf: (field: RaiseField) => string | undefined;
}) {
  const input = (
    field: "amount" | "count" | "total",
    label: string,
    suffix: string,
    placeholder: string,
  ) => (
    <Field
      label={label}
      htmlFor={`${id}-${field}`}
      hint={hints[field]}
      error={errorOf(field)}
      live
    >
      <TextInput
        id={`${id}-${field}`}
        inputMode={field === "count" ? "numeric" : "decimal"}
        autoComplete="off"
        suffix={suffix}
        placeholder={placeholder}
        value={form[field]}
        invalid={Boolean(errorOf(field))}
        onChange={(event) => change({ [field]: event.target.value })}
      />
    </Field>
  );
  if (form.kind === "amount")
    return facts.mode === "fixed"
      ? input("amount", "每份加多少", "LDC", "1.00")
      : input("amount", "加多少", "🐟", "10.00");
  if (facts.mode === "fixed") return input("count", "加几份", "份", "2");
  if (facts.mode === "custom")
    return (
      <Field
        label="每份金额"
        htmlFor={`${id}-lines`}
        hint={hints.lines}
        error={errorOf("lines")}
        aside={`${formatCount(raiseLines(form.lines).length)} 份`}
        live
      >
        <TextArea
          id={`${id}-lines`}
          rows={4}
          className="font-mono"
          inputMode="decimal"
          placeholder={"8.88\n6.66"}
          value={form.lines}
          invalid={Boolean(errorOf("lines"))}
          onChange={(event) => change({ lines: event.target.value })}
        />
      </Field>
    );
  return (
    <div className="flex flex-col gap-4">
      {facts.draw
        ? input("count", "加几个中奖名额", "个", "2")
        : input("count", "加几份", "份", "2")}
      {input("total", "一共多少", "🐟", "20.00")}
    </div>
  );
}

/** 🐟额可用, read as the dialog opens; short of it, the way to 转入. */
function Available({
  state,
  minor,
  onRetry,
  link,
}: {
  state: "loading" | "error" | "short" | "ok";
  minor: number;
  onRetry: () => void;
  link: ReactNode;
}) {
  return (
    <Swap id={state}>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
        {state === "loading" ? (
          <span role="status" className="loading-sheen text-ink-3">
            正在读取🐟额…
          </span>
        ) : state === "error" ? (
          <>
            <span role="alert" className="text-warning">
              读取失败
            </span>
            <Button size="sm" variant="quiet" onClick={onRetry}>
              <RotateCw aria-hidden="true" />
              重试
            </Button>
          </>
        ) : (
          <>
            <span
              className={
                state === "short"
                  ? "text-warning tabular-nums"
                  : "text-ink-2 tabular-nums"
              }
            >
              🐟额可用 {fishText(minor)} 🐟
              {state === "short" && "，不够这笔加注"}
            </span>
            {state === "short" && link}
          </>
        )}
      </div>
    </Swap>
  );
}

/** 去🐟额: this 红包 is kept in mind, for the way back once 转入 is in. */
function FishLink({ onGo }: { onGo: () => void }) {
  const { leaveTo } = useOmniboxController();
  return (
    <ButtonLink
      href="/balance"
      onGo={() => {
        onGo();
        void leaveTo({ to: "/balance" });
      }}
      className="shrink-0 gap-1.5"
    >
      <Wallet aria-hidden="true" />
      去🐟额
    </ButtonLink>
  );
}
