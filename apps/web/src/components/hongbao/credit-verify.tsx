import { CREDIT_VERIFY, type CreditVerifyView } from "@hb/contracts";
import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { ActivityRequestError } from "../../lib/activities";
import { useCreditVerify, useStartCreditVerify } from "../../lib/credit-verify";
import { useEmbedded } from "../../lib/embedded";
import { clockLabel } from "../../lib/roster-time";
import { useIdentity } from "../../lib/session";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { Reveal } from "../ui/reveal";

// 验证 LINUX DO Credit 账户 (docs/ldc-verify-design.md): 0.01 LDC to the
// viewer's own Credit account, to know it can be paid. In the 领红包 help's
// “提示没有 Credit 账户怎么办？” (`help`: says why when it cannot be used),
// and under a payment that ended for want of an account (`result`: only
// when it can be, or a try is going). On 红包站 alone: the mini app only
// says where.

const CREDIT_URL = "https://credit.linux.do";
const NAME = "验证 LINUX DO Credit 账户";

/** Why it cannot be used, said where `help` shows it. */
const shut: Record<"owner" | "paid" | "off", string> = {
  owner: "站长不能验证：Credit 不能付款给自己。",
  paid: "你在本站收到过 LDC，你的 Credit 账户没问题，不用验证。",
  off: "现在没有开放验证。",
};

/** How the latest try went, in a sentence. */
function latestText(view: CreditVerifyView) {
  const latest = view.latest;
  if (!latest) return null;
  if (latest.result === "passed")
    return "验证通过：你的 Credit 账户能收到红包站的付款。";
  if (latest.result === "no_account")
    return "Credit 站没有找到你的账户。去 credit.linux.do 开通后，再回来验证。";
  if (latest.result === "unavailable")
    return "红包站这边暂时付不出，稍后再试。";
  if (
    latest.wait === "funds" ||
    latest.wait === "quota" ||
    latest.wait === "credentials"
  )
    return "红包站这边暂时付不出，会自动接着付，有结果后这里会更新。";
  if (latest.wait === "checking") return "正在核对结果，核对清楚之前不会再付。";
  if (latest.wait === "attention")
    return "这一笔要站长看一下，有结果后这里会更新。";
  return "正在给你的 Credit 账户打 0.01 LDC，稍等十几秒。";
}

/** When the next try may start, in a sentence. */
function retryText(view: CreditVerifyView) {
  if (view.block === "daily")
    return `每天最多验证 ${CREDIT_VERIFY.triesPerDay} 次，今天的用完了，明天再来。`;
  if (view.block === "wait" && view.retryAt)
    return `${clockLabel(view.retryAt)} 以后可以再验证一次。`;
  return null;
}

export function CreditVerify({ variant }: { variant: "help" | "result" }) {
  const identity = useIdentity();
  const embedded = useEmbedded();
  const signedIn = Boolean(identity.user);
  const query = useCreditVerify(signedIn && !embedded);
  const start = useStartCreditVerify();
  const [asking, setAsking] = useState(false);
  // Started here: its ending stays in sight, though it ends the offer.
  const [startedHere, setStartedHere] = useState(false);
  const view = query.data;

  if (embedded)
    return variant === "result" ? (
      <p className="text-sm text-ink-2">
        开好账户后，可以到红包站验证一下你的 LINUX DO Credit 账户。
      </p>
    ) : null;
  if (!signedIn)
    return variant === "help" ? (
      <p className="text-sm text-ink-2">登录后可以在这里验证。</p>
    ) : null;
  if (!view) return null;

  const block = view.block;
  const usable =
    block === null ||
    block === "sending" ||
    block === "wait" ||
    block === "daily";
  if (variant === "result" && !usable && !startedHere) return null;

  const pending = start.isPending;
  const failure = start.error;
  const error = failure
    ? failure instanceof ActivityRequestError
      ? failure.message
      : "验证没有开始，请稍后再试。"
    : null;
  const close = () => {
    if (!pending) setAsking(false);
  };
  const go = () => {
    if (pending) return;
    start.mutate(
      { requestId: crypto.randomUUID() },
      {
        onSuccess: () => {
          setStartedHere(true);
          setAsking(false);
        },
      },
    );
  };
  const said =
    block === "verified"
      ? `已验证：你的 Credit 账户能收到红包站的付款${
          view.verifiedAt ? `（${clockLabel(view.verifiedAt)}）` : ""
        }。`
      : block === "owner" || block === "paid" || block === "off"
        ? variant === "help"
          ? shut[block]
          : null
        : latestText(view);
  const later = retryText(view);
  const going = view.latest?.result === "sending";

  return (
    <div className="grid gap-2">
      {usable && (
        <>
          <p className="text-sm text-ink-2">
            {variant === "help"
              ? "开好账户后，可以先验证一下：红包站给你的 Credit 账户打 0.01 LDC，到账就说明能收到红包。只能验证通过一次。"
              : "开好账户后，可以验证一下你的 LINUX DO Credit 账户，下次领到的就能到账。"}
          </p>
          <Button
            size="sm"
            className="w-fit"
            aria-haspopup="dialog"
            aria-disabled={block !== null || undefined}
            onClick={() => {
              if (block === null) setAsking(true);
            }}
          >
            {going ? "正在验证…" : NAME}
          </Button>
        </>
      )}
      <Reveal show={Boolean(said)}>
        <p
          role="status"
          className={`text-sm ${
            view.latest?.result === "no_account" && block !== "verified"
              ? "text-warning"
              : "text-ink-2"
          } ${going ? "loading-sheen" : ""}`}
        >
          {said}
        </p>
      </Reveal>
      {view.latest?.result === "no_account" && usable && (
        <ButtonLink
          href={CREDIT_URL}
          variant="secondary"
          size="sm"
          className="w-fit gap-1.5"
        >
          开通 Credit 账户
          <ArrowUpRight aria-hidden="true" />
        </ButtonLink>
      )}
      <Reveal show={Boolean(later)}>
        <p className="text-xs text-ink-3">{later}</p>
      </Reveal>
      <ConfirmDialog
        open={asking}
        onClose={close}
        onClosed={() => start.reset()}
        busy={pending}
        title="确定验证？"
        text="红包站会给你的 LINUX DO Credit 账户打 0.01 LDC，备注是“hb.lafi.sh 账户验证”。到账就说明你的账户能收到红包；验证通过后不能再验证。"
        error={error}
        actions={
          <>
            <Button aria-disabled={pending || undefined} onClick={close}>
              再等等
            </Button>
            <Button
              variant="primary"
              aria-disabled={pending || undefined}
              onClick={go}
            >
              {pending ? "正在开始…" : error ? "再试一次" : "验证"}
            </Button>
          </>
        }
      />
    </div>
  );
}
