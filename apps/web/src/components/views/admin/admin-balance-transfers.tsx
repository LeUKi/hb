import {
  type AdminTransferItem,
  useAdminBalanceList,
  useAdminBalanceRow,
} from "../../../lib/admin-balance";
import { clockSeconds } from "../../../lib/roster-time";
import type { AdminSearch } from "../../../router";
import { transferStatusText } from "../../balance/transfer";
import { EmptyNote } from "../../page/page";
import { Avatar } from "../../ui/avatar";
import { CopyButton } from "../../ui/copy-button";
import { Fish } from "../../ui/fish";
import { StatusChip } from "../../ui/status-chip";
import {
  type BalanceFilter,
  BalanceRows,
  BalanceTools,
  chosenOf,
} from "./admin-balance-list";
import { WithdrawalButton } from "./admin-balance-withdrawals";
import { DetailRows } from "./admin-frame";
import { AdminLink, UserLink } from "./admin-links";

const transferStatusTone = {
  sent: "success",
  sending: "warning",
  not_sent: "neutral",
} as const;

function TransferRowBody({ item }: { item: AdminTransferItem }) {
  return (
    <>
      <Avatar
        name={item.from.displayName}
        src={item.from.avatarUrl}
        size={36}
      />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-base text-ink">
          @{item.from.username} → @{item.to.username}
          {item.destination === "credit" ? "（Credit）" : ""}
        </span>
        {item.remark && (
          <span className="truncate text-xs text-ink-2">{item.remark}</span>
        )}
        <span className="truncate text-xs text-ink-3">
          {/* Always from the page. Here, two long names never cut it off. */}
          {item.returnOf
            ? "退回"
            : item.apiKeyName
              ? `密钥「${item.apiKeyName}」`
              : "网页"}{" "}
          · {clockSeconds(item.createdAt)}
        </span>
      </span>
      <span className="grid shrink-0 justify-items-end gap-1">
        <Fish minor={item.amountMinor} className="text-sm font-semibold" />
        {item.destination === "credit" && (
          <StatusChip tone={transferStatusTone[item.status]} dot>
            {transferStatusText[item.status]}
          </StatusChip>
        )}
      </span>
    </>
  );
}

/** Someone in a 转账: avatar, a way to them here, and 数字 ID. */
function TransferParty({
  party,
  id,
}: {
  party: AdminTransferItem["from"];
  /** Their id here; null for one who has not been here. */
  id: string | null;
}) {
  return (
    <span className="grid gap-0.5">
      <span className="flex min-w-0 items-center gap-2">
        <Avatar name={party.displayName} src={party.avatarUrl} size={20} />
        <span className="min-w-0">
          <UserLink
            id={id}
            name={party.displayName}
            username={party.username}
          />
        </span>
      </span>
      <span className="text-xs text-ink-3">LINUX DO ID {party.userId}</span>
    </span>
  );
}

/**
 * One 转账, from what its row already carries (balance-design §16): who to
 * whom, how much, where to, how it went, the remark, by web or which key,
 * when, and its numbers. One to a Credit account is also a 转出: its
 * sending is in that list.
 */
function TransferDetail({ item }: { item: AdminTransferItem }) {
  const credit = item.destination === "credit";
  return (
    <DetailRows
      rows={[
        {
          label: "转出方",
          value: <TransferParty party={item.from} id={item.fromUserId} />,
        },
        {
          label: "收款人",
          value: <TransferParty party={item.to} id={item.toUserId} />,
        },
        { label: "数量", value: <Fish minor={item.amountMinor} /> },
        {
          label: "到哪",
          value: credit ? "收款人的 Credit 账户" : "收款人的🐟额",
        },
        ...(credit
          ? [
              {
                label: "状态",
                value: (
                  <span className="grid justify-items-start gap-1">
                    <StatusChip tone={transferStatusTone[item.status]} dot>
                      {transferStatusText[item.status]}
                    </StatusChip>
                    <span className="text-xs text-ink-3">
                      {item.status === "not_sent"
                        ? `转出失败，🐟 已退回。原因${item.withdrawalId ? "在这笔转出里" : "见“转出”里的这一笔"}。`
                        : `和转出一样排队发放，经过${item.withdrawalId ? "在这笔转出里" : "在“转出”里的这一笔"}。`}
                    </span>
                    {item.withdrawalId && (
                      <WithdrawalButton id={item.withdrawalId} />
                    )}
                  </span>
                ),
              },
            ]
          : []),
        ...(item.returnOf
          ? [
              {
                label: "原来的转账",
                value: (
                  <AdminLink
                    to="/admin/balance"
                    search={{ status: "transfers", id: item.returnOf }}
                    className="font-mono text-xs [overflow-wrap:anywhere]"
                  >
                    {item.returnOf}
                  </AdminLink>
                ),
              },
            ]
          : []),
        { label: "备注", value: item.remark ?? "未填写" },
        {
          label: "从哪转",
          value: item.apiKeyName ? `密钥「${item.apiKeyName}」` : "网页",
        },
        { label: "时间", value: clockSeconds(item.createdAt) },
        {
          label: "编号",
          value: (
            <span className="flex items-center gap-1">
              <span className="min-w-0 font-mono text-xs">{item.id}</span>
              <CopyButton value={item.id} label="编号" />
            </span>
          ),
        },
        ...(item.outTransferNo
          ? [
              {
                label: "转账单号",
                value: (
                  <span className="font-mono text-xs">
                    {item.outTransferNo}
                  </span>
                ),
              },
            ]
          : []),
      ]}
    />
  );
}

const filters: BalanceFilter[] = [
  {
    key: "state",
    title: "转到哪里",
    options: [
      { value: undefined, label: "全部" },
      { value: "balance", label: "🐟额", tag: "转到🐟额" },
      { value: "credit", label: "Credit 账户", tag: "转到 Credit 账户" },
    ],
  },
  {
    key: "type",
    title: "从哪里转",
    options: [
      { value: undefined, label: "全部" },
      { value: "web", label: "网页", tag: "在网页转的" },
      { value: "key", label: "开放接口", tag: "用开放接口转的" },
    ],
  },
];

/** 转账 (balance-design §16): who to whom, where to, and how it went. */
export function Transfers({ search }: { search: AdminSearch }) {
  const [byPlace, byOrigin] = filters as [BalanceFilter, BalanceFilter];
  const state = chosenOf(search, byPlace);
  const type = chosenOf(search, byOrigin);
  const query = useAdminBalanceList("transfers", {
    q: search.q,
    state: state as "balance" | "credit" | undefined,
    type: type as "web" | "key" | undefined,
  });
  const items = (query.data?.pages ?? []).flatMap((page) => page.items);
  const total = query.data?.pages[0]?.total;
  const id = search.id ?? null;
  const chosen = useAdminBalanceRow(
    "transfers",
    id,
    query.data !== undefined && !items.some((item) => item.id === id),
  );
  return (
    <div className="grid gap-3">
      <BalanceTools
        status="transfers"
        search={search}
        noun="转账"
        placeholder="转出方或收款人的用户名、转账单号"
        filters={filters}
        total={total}
        busy={query.isPlaceholderData}
      />
      <BalanceRows
        query={query}
        items={items}
        total={total}
        listKey={JSON.stringify([search.q, state, type])}
        chosen={chosen.data}
        chosenRead={chosen}
        noun="转账"
        empty={
          search.q || state || type ? (
            <EmptyNote title="没有符合条件的转账" text="换个词或者筛选看看。" />
          ) : (
            <EmptyNote
              title="还没有转账"
              text="开通🐟额 PLUS 的人在网页或开放接口转的，每一笔都在这里。"
            />
          )
        }
        row={(item) => <TransferRowBody item={item} />}
        detail={(item) => <TransferDetail item={item} />}
      />
    </div>
  );
}
