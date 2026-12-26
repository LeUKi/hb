// A 商户 that cannot pay out, as 付款记录, 付款详情 and /merchant say it
// (docs/redesign/07-pages.md §8, §9): the words, and the way to what puts
// it right.
import type { Merchant } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, PauseCircle } from "lucide-react";
import type { ReactNode } from "react";
import {
  CREDIT_MERCHANT_URL,
  merchantPause,
  merchantPausedFor,
} from "../../lib/payment-display";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { Callout } from "../page/page";
import { ButtonLink, MoreLink } from "../ui/button-link";
import { Reveal } from "../ui/reveal";

/** Where the balance is topped up. */
export function CreditMerchantLink() {
  return (
    <ButtonLink href={CREDIT_MERCHANT_URL} className="gap-1.5">
      前往 Credit 站
      <ArrowUpRight aria-hidden="true" />
    </ButtonLink>
  );
}

/** To this merchant's settings: the current one's page, or a 历史商户's own. */
export function MerchantFixLink({
  merchant,
  children,
}: {
  merchant: Pick<Merchant, "id" | "usageStatus">;
  children: string;
}) {
  const { leaveTo } = useOmniboxController();
  const navigate = useNavigate();
  const current = merchant.usageStatus === "current";
  return (
    <MoreLink
      // Its text in line with the note's, also on a line of its own.
      className="-my-1 -ml-2.5"
      href={
        current ? "/merchant" : `/merchant/${encodeURIComponent(merchant.id)}`
      }
      onGo={() =>
        void (current
          ? leaveTo({ to: "/merchant" })
          : navigate({
              to: "/merchant/$merchantId",
              params: { merchantId: merchant.id },
            }))
      }
    >
      {children}
    </MoreLink>
  );
}

/**
 * On 付款记录: this merchant's payments wait for something its owner has to
 * do, the balance, the 密钥 or both (one put right alone, nothing goes on).
 * The day's limit passes by itself: the figure 未完成 says when, and there
 * is no note.
 */
export function MerchantPauseNote({
  merchant,
  paying,
  named,
}: {
  merchant: Merchant;
  /** Payments of its are still to go out: else there is no note. */
  paying: boolean;
  /** The account has more than one: which. */
  named: boolean;
}) {
  const pausedFor = paying ? merchantPausedFor(merchant) : null;
  const note = (kind: "funds" | "credentials", way: ReactNode) => {
    const pause = merchantPause(kind, {
      stopAt: merchant.fundsStopAt,
      brief: true,
    });
    return (
      <Callout
        tone="warning"
        icon={PauseCircle}
        title={`${pause.title}${named ? `（${merchant.label}）` : ""}`}
        // On a phone no line of it is one character by itself.
        className="text-pretty"
      >
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span>{pause.text}</span>
          {way}
        </span>
      </Callout>
    );
  };
  return (
    <>
      <Reveal show={pausedFor === "funds"}>
        {note("funds", <CreditMerchantLink />)}
      </Reveal>
      <Reveal
        show={
          pausedFor === "credentials" ||
          (paying && merchant.credentialVerification.status === "rejected")
        }
      >
        {note(
          "credentials",
          <MerchantFixLink merchant={merchant}>去更新</MerchantFixLink>,
        )}
      </Reveal>
    </>
  );
}
