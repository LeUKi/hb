import { TIP_LIMITS, type Tip, type TipReceipt } from "@hb/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ActivityRequestError, failureText } from "../../lib/activities";
import { goToCashier } from "../../lib/balance";
import { cameFrom } from "../../lib/history-trail";
import { clockSeconds, fullTime } from "../../lib/roster-time";
import {
  useTipActions,
  useTipCard,
  useTipPay,
  useTipReceipt,
} from "../../lib/tips";
import { OrderMark } from "../balance/order-mark";
import { InfoList, Page, PageHeader, PageSection, Panel } from "../page/page";
import { PageLoad, queryLoad } from "../page/page-state";
import { TipCardView } from "../tips/tip-card";
import {
  hiddenMessageNote,
  tipAmount,
  tipMethodName,
  tipStatus,
} from "../tips/tip-row";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { CopyButton } from "../ui/copy-button";
import { MorphLabel, RollingNumber, RollingText } from "../ui/morph-label";
import { Reveal } from "../ui/reveal";
import { MessageView } from "./message-view";

// A 打赏卡's own page (/☕/<卡号>, docs/tip-design.md §2): the card as it is
// embedded, for anyone. Signed in, it tips as in the 社区; a guest pays at
// Credit 站 only, after Cap.

export function TipCardPageView({ code }: { code: string }) {
  const navigate = useNavigate();
  const query = useTipCard(code);
  const view = query.data;
  const actions = useTipActions(code, view?.viewer.capEndpoint ?? null);
  if (query.error instanceof ActivityRequestError && query.error.status === 404)
    return (
      <MessageView
        title="没有找到这张打赏卡"
        text="链接不对，或者这张打赏卡已经不能用了。"
      />
    );
  return (
    <PageLoad load={queryLoad(query)}>
      {view && (
        <Page>
          <PageHeader
            title={`打赏 ${view.card.owner.displayName}`}
            description={
              !view.viewer.own
                ? `@${view.card.owner.username} 的打赏卡`
                : view.card.active && !view.viewer.paused
                  ? "这是你自己的打赏卡，可以点开看别人看到的样子，不会真的打赏。"
                  : // It takes nothing now and does not open: the card says why.
                    "这是你自己的打赏卡。"
            }
            actions={
              view.viewer.own ? (
                <Button
                  onClick={() =>
                    void navigate({ to: "/tips/$code", params: { code } })
                  }
                >
                  编辑这张卡
                </Button>
              ) : undefined
            }
          />
          <div className="overflow-x-auto py-2">
            <TipCardView
              card={view.card}
              viewer={view.viewer}
              actions={actions}
              onChanged={() => void query.refetch()}
            />
          </div>
        </Page>
      )}
    </PageLoad>
  );
}

/** Where a tip stands, on its page: done says so here, as nowhere else. */
const standing = {
  ...tipStatus,
  done: { text: "已打赏，谢谢。", tone: "success" },
} as const;

/** What happened to it, and what comes next. */
function outcomeText(receipt: TipReceipt, tip: Tip | null, owns: boolean) {
  const fish = receipt.method === "balance";
  switch (receipt.status) {
    case "done":
      return fish
        ? `已经从🐟额转给 @${receipt.card.owner.username}。`
        : receipt.method === "checkout"
          ? "Credit 站确认付款成功，打赏已经到了。"
          : "已经发出，打赏已经到了。";
    case "unpaid":
      if (owns) return "没有查到这笔付款。对方以后付了，点“查一下”会更新。";
      return "没有查到这笔付款。没付过可以重新打赏；已经付了就点“查一下”。";
    case "pending":
      if (owns) return "对方还没有付完，付完以后这里会自己更新。";
      return "付完回到这里会自己更新。付款链接几分钟就过期，过期了可以重新打赏。";
    case "sending":
      return "正在发出，发好了这里会更新。";
    case "not_sent":
      return `没有发出，LDC 没有扣。${tip?.notSentReason ? `原因：${tip.notSentReason}` : ""}`;
  }
}

/**
 * A tip's own page (/☕/<卡号>/🧾/<编号>): where Credit 站 sends its payer
 * back, and what each row of 我打赏的 opens. Reading it asks Credit 站;
 * “查一下” asks again, once every 5 s. Not paid, its own tipper goes back to
 * the cashier while the link lives (payForMs), and anyone can tip again.
 */
export function TipReceiptView({ code, id }: { code: string; id: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  const query = useTipReceipt(code, id);
  const pay = useTipPay(code, id);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [cool, setCool] = useState(0);
  useEffect(() => {
    if (!cool) return;
    const timer = window.setTimeout(() => setCool((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cool]);
  // Opened from 我的打赏: the way up goes back there, as it was left.
  const [fromList] = useState(() =>
    cameFrom(router.history.location.state.__TSR_index, "/tips"),
  );
  if (query.error instanceof ActivityRequestError && query.error.status === 404)
    return (
      <MessageView title="没有找到这笔打赏" text="链接不对，或者已经不在了。" />
    );
  const receipt = query.data?.receipt;
  const tip = query.data?.tip ?? null;
  const amount = receipt ? tipAmount(receipt.amountMinor, receipt.method) : "";
  const status = receipt?.status;
  const mine = tip?.direction === "out";
  // The card's name is told to its owner alone, who cannot tip on it.
  const owns = tip !== null && tip.card.name !== null;
  // Only a Credit 站 tip is ever asked about, and only while not paid.
  const askable =
    receipt?.method === "checkout" &&
    (status === "pending" || status === "unpaid");
  // Its own tipper can go on with a waiting one; anyone else's way on (a
  // guest's too), and past that, is a new tip.
  const payable =
    askable &&
    status === "pending" &&
    mine &&
    Date.now() < receipt.createdAt + TIP_LIMITS.payForMs;
  const retry =
    !owns &&
    (status === "unpaid" ||
      status === "not_sent" ||
      (status === "pending" && !payable));
  const more = !owns && status === "done";
  const check = async () => {
    if (asking || cool) return;
    setAsking(true);
    setProblem(null);
    await query.refetch();
    setAsking(false);
    setCool(5);
  };
  const goPay = async () => {
    if (pay.isPending) return;
    setProblem(null);
    try {
      const result = await pay.mutateAsync();
      if (result.payUrl) return goToCashier(result.payUrl);
      if (result.tip.status === "pending")
        return setProblem("Credit 站暂时没有回应，请稍后再试。");
      // Expired, or paid meanwhile: its state says what comes next.
      await query.refetch();
      if (result.tip.status === "unpaid")
        setProblem("这个付款链接已经失效，没有打开 Credit 站。");
    } catch (failure) {
      setProblem(
        failureText(
          failure,
          "网络或服务出了问题，还没打开 Credit 站。可以再试一次，还是这一笔，不会重复付款。",
        ),
      );
    }
  };
  const tipAgain = (
    <ButtonLink
      href={`/☕/${code}`}
      onGo={() => void navigate({ to: "/☕/$code", params: { code } })}
      variant={retry && status !== "pending" ? "primary" : "secondary"}
      size="md"
    >
      {more ? "再打赏一次" : "重新打赏"}
    </ButtonLink>
  );
  return (
    <PageLoad load={queryLoad(query)}>
      {receipt && status && (
        <Page>
          <PageHeader
            back={
              fromList
                ? { label: "我的打赏", href: "/tips" }
                : {
                    label: `打赏 ${receipt.card.owner.displayName}`,
                    href: `/☕/${code}`,
                  }
            }
            title={`打赏 ${amount}`}
            description={`给 @${receipt.card.owner.username}`}
          />
          <Panel className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-2xl font-semibold tabular-nums">
                <RollingText arrive text={amount} />
              </p>
              <OrderMark
                key={receipt.id}
                id={receipt.id}
                tone={standing[status].tone}
                done={status === "done"}
                at={receipt.doneAt}
              >
                {standing[status].text}
              </OrderMark>
            </div>
            <p role="status" className="text-sm text-ink-2">
              <MorphLabel fit={false}>
                {outcomeText(receipt, tip, owns)}
              </MorphLabel>
            </p>
            <Reveal show={askable || retry || more}>
              <div className="flex flex-wrap items-center gap-2">
                {payable && (
                  <Button
                    variant="primary"
                    aria-disabled={pay.isPending || undefined}
                    onClick={() => void goPay()}
                  >
                    {pay.isPending ? "正在打开…" : "去 Credit 站付款"}
                  </Button>
                )}
                {status !== "pending" && (retry || more) && tipAgain}
                {askable && (
                  <Button
                    variant={
                      status === "pending" && retry ? "primary" : "secondary"
                    }
                    // Focusable while it waits: a keyboard stays on it.
                    aria-disabled={asking || cool > 0 || undefined}
                    data-disabled={asking || cool > 0 || undefined}
                    onClick={() => void check()}
                  >
                    {asking ? (
                      "正在查…"
                    ) : cool ? (
                      <>
                        <RollingNumber value={cool} /> 秒后再查
                      </>
                    ) : status === "pending" && retry ? (
                      "我付好了，查一下"
                    ) : (
                      "查一下"
                    )}
                  </Button>
                )}
                {status === "pending" && retry && tipAgain}
              </div>
            </Reveal>
            <Reveal show={problem !== null && status !== "done"}>
              <p role="alert" className="text-sm text-danger">
                {problem}
              </p>
            </Reveal>
          </Panel>
          <PageSection title="这笔打赏">
            <InfoList
              items={[
                { label: "付款方式", value: tipMethodName[receipt.method] },
                // Its tipper and its card's owner read it; nobody else is
                // told even that there is one.
                ...(tip?.message && (mine || owns)
                  ? [
                      {
                        label: "留言",
                        value: `“${tip.message}”`,
                        note: tip.messageHidden
                          ? hiddenMessageNote(tip)
                          : undefined,
                      },
                    ]
                  : []),
                {
                  label: "打赏时间",
                  value: (
                    <span title={fullTime(receipt.createdAt)}>
                      {clockSeconds(receipt.createdAt)}
                    </span>
                  ),
                },
                ...(receipt.status === "done" && receipt.doneAt
                  ? [
                      {
                        label: "到账时间",
                        value: (
                          <span title={fullTime(receipt.doneAt)}>
                            {clockSeconds(receipt.doneAt)}
                          </span>
                        ),
                      },
                    ]
                  : []),
                {
                  label: "编号",
                  value: (
                    <span className="font-mono text-sm">{receipt.id}</span>
                  ),
                  action: <CopyButton value={receipt.id} label="编号" />,
                },
              ]}
            />
          </PageSection>
        </Page>
      )}
    </PageLoad>
  );
}
