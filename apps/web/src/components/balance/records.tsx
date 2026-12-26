import type { BalanceTopup, BalanceWithdrawal } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowDownToLine, ArrowUpFromLine, Gift, PenLine } from "lucide-react";
import { activityPath } from "../../lib/activity-route";
import type { BalanceRecord } from "../../lib/balance";
import { clockLabel } from "../../lib/roster-time";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { MoneyRow, RowIcon } from "../page/money-row";
import { Fish } from "../ui/fish";
import { Handle, Parts } from "./parts";
import {
  topupState,
  waitNote,
  withdrawalStatusText,
  withdrawalStatusTone,
} from "./states";
import { CheckoutRow, TransferRow } from "./transfer";

// 明细's rows (docs/balance-design.md §8, docs/redesign/07-pages.md §14):
// what was done first, then who or which 红包 it was with, then when. The
// amounts are ink both ways, pale while nothing has come or gone.

/** One line of 明细, whatever kind it is. */
export function BalanceRow({
  record,
  onOpenTransfer,
}: {
  record: BalanceRecord;
  onOpenTransfer: (id: string) => void;
}) {
  switch (record.type) {
    case "topup":
      return <TopupRow topup={record.topup} />;
    case "withdrawal":
      return <WithdrawalRow withdrawal={record.withdrawal} />;
    case "hongbao":
      return <HongbaoRow hongbao={record.hongbao} />;
    case "transfer":
      return <TransferRow transfer={record.transfer} onOpen={onOpenTransfer} />;
    case "checkout":
      return <CheckoutRow checkout={record.checkout} />;
    default:
      return <AdjustmentRow adjustment={record.adjustment} />;
  }
}

/** Its own id, for the list's keys. */
export function balanceRecordId(record: BalanceRecord) {
  switch (record.type) {
    case "topup":
      return record.topup.id;
    case "withdrawal":
      return record.withdrawal.id;
    case "hongbao":
      return record.hongbao.id;
    case "transfer":
      return record.transfer.id;
    case "checkout":
      return record.checkout.id;
    default:
      return record.adjustment.id;
  }
}

function TopupRow({ topup }: { topup: BalanceTopup }) {
  const navigate = useNavigate();
  return (
    <MoneyRow
      lead={<RowIcon icon={ArrowDownToLine} />}
      title="转入"
      at={topup.createdAt}
      amount={<Fish minor={topup.creditMinor} signed />}
      amountTone={topup.status === "credited" ? "ink" : "quiet"}
      status={topupState(topup)}
      href={`/balance/${topup.id}`}
      onGo={() =>
        void navigate({
          to: "/balance/$topupId",
          params: { topupId: topup.id },
        })
      }
    />
  );
}

function WithdrawalRow({ withdrawal }: { withdrawal: BalanceWithdrawal }) {
  const navigate = useNavigate();
  return (
    <MoneyRow
      lead={<RowIcon icon={ArrowUpFromLine} />}
      // 验证 LINUX DO Credit 账户: the 站长's 0.01 to someone.
      title={withdrawal.verification ? "验证 Credit 账户" : "转出"}
      line={
        withdrawal.verification ? (
          <Handle username={withdrawal.recipientUsername} />
        ) : undefined
      }
      at={withdrawal.createdAt}
      when={
        <Parts of={[clockLabel(withdrawal.createdAt), waitNote(withdrawal)]} />
      }
      amount={<Fish minor={-withdrawal.debitMinor} signed />}
      amountTone={withdrawal.status === "sent" ? "ink" : "quiet"}
      status={{
        text: withdrawalStatusText[withdrawal.status],
        tone: withdrawalStatusTone[withdrawal.status],
      }}
      href={`/balance/out/${withdrawal.id}`}
      onGo={() =>
        void navigate({
          to: "/balance/out/$withdrawalId",
          params: { withdrawalId: withdrawal.id },
        })
      }
    />
  );
}

function AdjustmentRow({
  adjustment,
}: {
  adjustment: Extract<BalanceRecord, { type: "adjustment" }>["adjustment"];
}) {
  const add = adjustment.direction === "add";
  return (
    <MoneyRow
      lead={<RowIcon icon={PenLine} />}
      title={add ? "站长补加" : "站长扣回"}
      line={adjustment.reason}
      lineInFull
      at={adjustment.createdAt}
      amount={
        <Fish
          minor={add ? adjustment.amountMinor : -adjustment.amountMinor}
          signed
        />
      }
    />
  );
}

export const hongbaoWords = {
  sent: "发红包",
  raised: "加注",
  // An admin's read only (balance/ledger.ts): what others added to theirs.
  raiseLocked: "收到加注（锁定）",
  refund: "红包结束退回",
  untimed: "取消定时退回",
  received: "领到红包",
  converted: "奖励转入",
} as const;

/** A 🐟额红包 in 明细 (balance-design §14): a row opens the 红包. */
function HongbaoRow({
  hongbao,
}: {
  hongbao: Extract<BalanceRecord, { type: "hongbao" }>["hongbao"];
}) {
  const { leaveTo } = useOmniboxController();
  return (
    <MoneyRow
      lead={<RowIcon icon={Gift} />}
      title={hongbaoWords[hongbao.kind]}
      line={hongbao.title}
      at={hongbao.createdAt}
      amount={<Fish minor={hongbao.amountMinor} signed />}
      href={activityPath(hongbao.activityId)}
      onGo={() => void leaveTo({ to: "activity", id: hongbao.activityId })}
    />
  );
}
