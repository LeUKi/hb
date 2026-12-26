import type { BalanceWithdrawal } from "@hb/contracts";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { ActivityRequestError } from "../../lib/activities";
import { useBalancePages, useWithdrawal } from "../../lib/balance";
import type { PaymentStep } from "../../lib/payments";
import { clockSeconds, fullTime } from "../../lib/roster-time";
import { type SessionUser, useSessionUser } from "../../lib/session";
import { inputAmount } from "../../lib/units";
import { OrderMark } from "../balance/order-mark";
import { orderRows } from "../balance/order-rows";
import {
  CREDIT_URL,
  withdrawalStatusText,
  withdrawalStatusTone,
  withdrawalWaitText,
} from "../balance/states";
import { WithdrawDialog } from "../balance/withdraw-dialog";
import { InfoList, Page, PageHeader, PageSection, Panel } from "../page/page";
import { PageLoad, queryLoad } from "../page/page-state";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { Fish, fishText } from "../ui/fish";
import { MorphLabel } from "../ui/morph-label";
import { Reveal, RevealInline } from "../ui/reveal";
import { MessageView } from "./message-view";
import { Timeline } from "./payment-view";

// 网站管理's 🐟额 lists use the same words.
export { withdrawalStatusText, withdrawalStatusTone };

const failureText = {
  recipient:
    "Credit 站里找不到你的账户。先用同一个 LINUX DO 账号登录一次 Credit 站，再转出一次。",
  self_payment: "这个 Credit 账户是本站发 LDC 用的账户，不能发给它。",
  configuration: "本站在 Credit 站的设置出了问题，请稍后再试。",
  validation: "Credit 站没有接受这个数量，换个数量再试。",
} as const;

/**
 * 验证 LINUX DO Credit 账户 (docs/ldc-verify-design.md): the 站长's 0.01 to
 * someone else's account reads as that, not as a 转出 to their own.
 */
const titleOf = (withdrawal: BalanceWithdrawal) =>
  withdrawal.verification
    ? `验证 @${withdrawal.recipientUsername} 的 Credit 账户`
    : "转出";
const accountOf = (withdrawal: BalanceWithdrawal) =>
  withdrawal.verification
    ? `@${withdrawal.recipientUsername} 的 Credit 账户`
    : `你的 Credit 账户 @${withdrawal.recipientUsername}`;

/** What a 转出 has been through, oldest first. */
function withdrawalSteps(withdrawal: BalanceWithdrawal): PaymentStep[] {
  const steps: PaymentStep[] = [
    {
      at: withdrawal.createdAt,
      title: withdrawal.verification ? titleOf(withdrawal) : "申请转出",
      detail: `从可用里转出 ${fishText(withdrawal.debitMinor)} 🐟`,
      tone: "done",
    },
  ];
  if (withdrawal.status === "sent" && withdrawal.sentAt !== null)
    steps.push({
      at: withdrawal.sentAt,
      title: "已发放",
      detail: `发到${accountOf(withdrawal)}`,
      tone: "done",
    });
  else if (withdrawal.status === "failed" && withdrawal.failedAt !== null)
    steps.push({
      at: withdrawal.failedAt,
      title: "转出失败",
      detail: "🐟 已退回可用",
      tone: "warn",
    });
  else
    steps.push({
      at: withdrawal.createdAt,
      title: "发放中",
      // What it waits for is said above, once.
      detail: `发到${accountOf(withdrawal)}`,
      tone: "now",
    });
  return steps;
}

/**
 * One 转出 (/balance/out/<编号>): where it stands. The payment queue moves
 * it; the page reads it again while it is 发放中.
 */
export function BalanceWithdrawalView({ id }: { id: string }) {
  const user = useSessionUser();
  if (!user) return null;
  return <Withdrawal key={user.id} user={user} id={id} />;
}

function Withdrawal({ user, id }: { user: SessionUser; id: string }) {
  const query = useWithdrawal(user.id, id);
  const [againOpen, setAgainOpen] = useState(false);
  // 再转出一次: one's own that Credit 站 turned down, where trying again
  // can help. What it takes (可用, the most one may be) is read only then.
  const failed = query.data?.withdrawal;
  const again =
    failed?.status === "failed" &&
    !failed.verification &&
    failed.failure !== "self_payment";
  const balance = useBalancePages(user.id, "all", again).data?.pages[0];
  const canAgain = again && balance?.settings.withdrawEnabled === true;
  const toRegister = again && failed.failure === "recipient";
  if (query.error instanceof ActivityRequestError && query.error.status === 404)
    return (
      <MessageView
        title="没有找到这笔转出"
        text="编号不对，或者不是你的转出。"
      />
    );
  const withdrawal = query.data?.withdrawal;
  return (
    <PageLoad load={queryLoad(query)}>
      {withdrawal && (
        <Page>
          <PageHeader
            back={{ label: "🐟额", href: "/balance" }}
            title={titleOf(withdrawal)}
            description={
              <span title={fullTime(withdrawal.createdAt)}>
                {clockSeconds(withdrawal.createdAt)}
              </span>
            }
          />
          <Panel className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* 转出失败: nothing left 🐟额, so it reads as nothing taken. */}
              <p
                className={
                  withdrawal.status === "failed"
                    ? "text-2xl font-semibold text-ink-3"
                    : "text-2xl font-semibold text-ink"
                }
              >
                <Fish minor={-withdrawal.debitMinor} signed arrive />
              </p>
              <OrderMark
                key={withdrawal.id}
                id={withdrawal.id}
                tone={withdrawalStatusTone[withdrawal.status]}
                done={withdrawal.status === "sent"}
                at={withdrawal.sentAt}
              >
                {withdrawalStatusText[withdrawal.status]}
              </OrderMark>
            </div>
            <p role="status" className="text-sm text-ink-2">
              <MorphLabel fit={false}>
                {withdrawal.status === "sent"
                  ? `已发到${accountOf(withdrawal)}。`
                  : withdrawal.status === "failed"
                    ? `转出失败，🐟 已退回你的🐟额。${
                        withdrawal.verification &&
                        withdrawal.failure === "recipient"
                          ? `Credit 站里找不到 @${withdrawal.recipientUsername} 的账户。`
                          : withdrawal.failure
                            ? failureText[withdrawal.failure]
                            : ""
                      }`
                    : withdrawalWaitText(withdrawal)}
              </MorphLabel>
            </p>
            <Reveal show={toRegister || canAgain}>
              <div className="flex flex-wrap items-center gap-2">
                {/* First things first: signing in there once is what the
                    next try needs. */}
                {toRegister && (
                  <ButtonLink href={CREDIT_URL} variant="primary" size="md">
                    去登录 Credit 站
                    {/* The two buttons keep to one line on a narrow phone. */}
                    <ExternalLink
                      className="hidden @min-[370px]/window:block"
                      aria-hidden="true"
                    />
                  </ButtonLink>
                )}
                <RevealInline show={canAgain}>
                  <Button
                    variant={toRegister ? "secondary" : "primary"}
                    onClick={() => setAgainOpen(true)}
                  >
                    再转出一次
                  </Button>
                </RevealInline>
              </div>
            </Reveal>
          </Panel>

          <PageSection title="经过">
            <Panel className="p-5">
              <Timeline steps={withdrawalSteps(withdrawal)} />
            </Panel>
          </PageSection>

          <PageSection
            title="订单"
            description="向站长询问这笔转出时，提供本站业务号。"
          >
            <InfoList items={orderRows(withdrawal)} />
          </PageSection>
          {balance && (
            <WithdrawDialog
              // Another 转出 opened from this one's page starts anew.
              key={withdrawal.id}
              open={againOpen}
              onClose={() => setAgainOpen(false)}
              user={user}
              settings={balance.settings}
              availableMinor={balance.account.availableMinor}
              prefill={inputAmount(withdrawal.debitMinor)}
            />
          )}
        </Page>
      )}
    </PageLoad>
  );
}
