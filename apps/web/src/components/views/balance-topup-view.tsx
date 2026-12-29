import { ChevronRight, ExternalLink, RotateCw } from "lucide-react";
import { useState } from "react";
import { ActivityRequestError, failureText } from "../../lib/activities";
import { activityPath } from "../../lib/activity-route";
import {
  goToCashier,
  useBalancePages,
  useTopup,
  useTopupActions,
} from "../../lib/balance";
import { cn } from "../../lib/cn";
import { peekRaiseReturn } from "../../lib/raise-return";
import { clockSeconds, fullTime } from "../../lib/roster-time";
import { type SessionUser, useSessionUser } from "../../lib/session";
import { inputAmount } from "../../lib/units";
import { OrderMark } from "../balance/order-mark";
import { orderRows } from "../balance/order-rows";
import { topupMismatch, topupState, topupSteps } from "../balance/states";
import { TopupDialog } from "../balance/topup-dialog";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { InfoList, Page, PageHeader, PageSection, Panel } from "../page/page";
import { PageLoad, queryLoad } from "../page/page-state";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { CopyLabelButton } from "../ui/copy-button";
import { Fish, fishText } from "../ui/fish";
import { MorphLabel } from "../ui/morph-label";
import { Reveal, RevealInline } from "../ui/reveal";
import { MessageView } from "./message-view";
import { Timeline } from "./payment-view";

/**
 * One 转入 (/balance/<编号>): where it stands, and the way back to Credit's
 * cashier while it can still be confirmed. Credit brings the person back
 * here without saying anything, so the page checks the order itself.
 */
export function BalanceTopupView({ id }: { id: string }) {
  const user = useSessionUser();
  if (!user) return null;
  return <Topup key={user.id} user={user} id={id} />;
}

function Topup({ user, id }: { user: SessionUser; id: string }) {
  const query = useTopup(user.id, id);
  const topup = query.data?.topup;
  const unpaid = topup?.status === "unpaid" && !topupMismatch(topup);
  // 重新转入: only where nothing was found paid, and by someone who may 转入
  // now; whether they may is read only then.
  const balance = useBalancePages(user.id, "all", unpaid).data?.pages[0];
  const canAgain =
    unpaid && balance?.access.topup === true && balance.settings.topupEnabled;
  const [againOpen, setAgainOpen] = useState(false);
  const { pay } = useTopupActions(user.id);
  const [error, setError] = useState<string | null>(null);
  // Came here from a 加注 short of 🐟 (docs/raise-design.md §3.2).
  const { leaveTo } = useOmniboxController();
  const [from] = useState(() => peekRaiseReturn(user.id));
  if (query.error instanceof ActivityRequestError && query.error.status === 404)
    return (
      <MessageView
        title="没有找到这笔转入"
        text="编号不对，或者不是你的转入。"
      />
    );
  const mismatch = topup !== undefined && topupMismatch(topup);
  const payable =
    !mismatch && topup?.status === "pending" && Date.now() < topup.payableUntil;
  const again = async () => {
    setError(null);
    try {
      const result = await pay.mutateAsync(id);
      if (result.cashierUrl) goToCashier(result.cashierUrl);
      else setError("Credit 站暂时没有回应，请稍后再试。");
    } catch (failure) {
      // Pressing again asks for this same order's cashier (07 §1; sweep
      // 2026-11-21 E5).
      setError(
        failureText(
          failure,
          "网络或服务出了问题，还没打开 Credit 站。再点一次“去 Credit 站确认”，还是这一笔，不会重复付款。",
        ),
      );
    }
  };
  return (
    <PageLoad load={queryLoad(query)}>
      {topup && (
        <Page>
          <PageHeader
            back={{ label: "🐟额", href: "/balance" }}
            title="转入"
            description={
              <span title={fullTime(topup.createdAt)}>
                {clockSeconds(topup.createdAt)}
              </span>
            }
          />
          <Panel className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* 未完成 or 核对中: nothing came in that is known of, so it
                  reads as nothing, as in 明细. */}
              <p
                className={cn(
                  "text-2xl font-semibold",
                  topup.status === "unpaid" || mismatch
                    ? "text-ink-3"
                    : "text-ink",
                )}
              >
                <Fish minor={topup.creditMinor} signed arrive />
              </p>
              <OrderMark
                key={topup.id}
                id={topup.id}
                tone={topupState(topup).tone}
                done={topup.status === "credited"}
                at={topup.creditedAt}
                gold
              >
                {topupState(topup).text}
              </OrderMark>
            </div>
            <p role="status" className="text-sm text-ink-2">
              <MorphLabel fit={false}>
                {topup.status === "credited"
                  ? `已记进你的🐟额，${clockSeconds(topup.creditedAt ?? topup.createdAt)} 到账。`
                  : mismatch
                    ? "Credit 站的回复和这笔转入对不上，站长会核对。先不要再付一次。"
                    : topup.status === "unpaid"
                      ? `没有查到这笔转入。在 Credit 站付过的，点“重新查询”${canAgain ? "；没付过的，重新转入一笔就行" : ""}。`
                      : query.isFetching
                        ? "正在向 Credit 站确认…"
                        : "等你在 Credit 站确认。"}
              </MorphLabel>
            </p>
            <Reveal show={topup.status === "credited" && from !== null}>
              {from && (
                <ButtonLink
                  href={activityPath(from.id)}
                  onGo={() => void leaveTo({ to: "activity", id: from.id })}
                  variant="secondary"
                  title={from.title}
                >
                  回到刚才的红包
                  <ChevronRight aria-hidden="true" />
                </ButtonLink>
              )}
            </Reveal>
            <Reveal show={payable || topup.status === "unpaid" || mismatch}>
              <div className="flex flex-wrap items-center gap-2">
                {payable && (
                  <Button
                    variant="primary"
                    onClick={() => void again()}
                    aria-disabled={pay.isPending || undefined}
                  >
                    <ExternalLink />
                    {pay.isPending ? "正在打开…" : "去 Credit 站确认"}
                  </Button>
                )}
                {mismatch && (
                  <CopyLabelButton value={topup.businessNo}>
                    复制本站业务号
                  </CopyLabelButton>
                )}
                {unpaid && (
                  <Button
                    variant="primary"
                    onClick={() => void query.refetch()}
                    aria-disabled={query.isFetching || undefined}
                  >
                    <RotateCw
                      className={
                        query.isFetching ? "motion-safe:animate-spin" : ""
                      }
                    />
                    {query.isFetching ? "正在查询…" : "重新查询"}
                  </Button>
                )}
                <RevealInline show={canAgain}>
                  <Button onClick={() => setAgainOpen(true)}>重新转入</Button>
                </RevealInline>
              </div>
            </Reveal>
            <Reveal show={Boolean(error)}>
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            </Reveal>
          </Panel>

          <PageSection title="经过">
            <Panel className="p-5">
              <Timeline steps={topupSteps(topup)} />
            </Panel>
          </PageSection>

          <PageSection
            title="订单"
            description="向站长询问这笔转入时，提供本站业务号。"
          >
            <InfoList
              items={[
                ...orderRows(topup),
                {
                  label: "Credit 扣除",
                  value: (
                    <>
                      {fishText(topup.debitMinor)} LDC，
                      {/* Whole on the next line where it does not fit. */}
                      <span className="inline-block">
                        含流转费 {fishText(topup.feeMinor)} LDC（
                        {topup.feePercent}%）
                      </span>
                    </>
                  ),
                },
              ]}
            />
          </PageSection>
          {balance && (
            <TopupDialog
              // Another 转入 opened from this one's page starts anew.
              key={topup.id}
              open={againOpen}
              onClose={() => setAgainOpen(false)}
              user={user}
              settings={balance.settings}
              plusOnly={!balance.plus.topupOpen}
              prefill={inputAmount(topup.creditMinor)}
            />
          )}
        </Page>
      )}
    </PageLoad>
  );
}
