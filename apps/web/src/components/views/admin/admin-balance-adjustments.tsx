import {
  type AdminAdjustmentItem,
  useAdminBalanceList,
  useAdminBalanceRow,
} from "../../../lib/admin-balance";
import { clockLabel, clockSeconds } from "../../../lib/roster-time";
import type { AdminSearch } from "../../../router";
import { EmptyNote } from "../../page/page";
import { Avatar } from "../../ui/avatar";
import { Fish } from "../../ui/fish";
import {
  type BalanceFilter,
  BalanceRows,
  BalanceTools,
  chosenOf,
} from "./admin-balance-list";
import { DetailRows } from "./admin-frame";
import { UserLink } from "./admin-links";

const signed = (item: AdminAdjustmentItem) =>
  item.direction === "add" ? item.amountMinor : -item.amountMinor;

function AdjustmentRowBody({ item }: { item: AdminAdjustmentItem }) {
  return (
    <>
      <Avatar
        name={item.user.displayName}
        src={item.user.avatarUrl}
        size={36}
      />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-base text-ink">
          {item.user.displayName}
        </span>
        <span className="truncate text-xs text-ink-2">{item.reason}</span>
        <span className="truncate text-xs text-ink-3">
          {clockLabel(item.createdAt)}
        </span>
      </span>
      <Fish
        minor={signed(item)}
        signed
        className="shrink-0 text-sm font-semibold"
      />
    </>
  );
}

const filters: BalanceFilter[] = [
  {
    key: "state",
    title: "补加还是扣回",
    options: [
      { value: undefined, label: "全部" },
      { value: "add", label: "补加" },
      { value: "deduct", label: "扣回" },
    ],
  },
];

/** 调整: each 补加 and 扣回, for whom and why. */
export function Adjustments({ search }: { search: AdminSearch }) {
  const state = chosenOf(search, filters[0] as BalanceFilter);
  const query = useAdminBalanceList("adjustments", {
    q: search.q,
    state: state as "add" | "deduct" | undefined,
  });
  const items = (query.data?.pages ?? []).flatMap((page) => page.items);
  const total = query.data?.pages[0]?.total;
  const id = search.id ?? null;
  const chosen = useAdminBalanceRow(
    "adjustments",
    id,
    query.data !== undefined && !items.some((item) => item.id === id),
  );
  return (
    <div className="grid gap-3">
      <BalanceTools
        status="adjustments"
        search={search}
        noun="调整"
        placeholder="用户名或原因"
        filters={filters}
        total={total}
        busy={query.isPlaceholderData}
      />
      <BalanceRows
        query={query}
        items={items}
        total={total}
        listKey={JSON.stringify([search.q, state])}
        chosen={chosen.data}
        chosenRead={chosen}
        noun="调整"
        empty={
          search.q || state ? (
            <EmptyNote title="没有符合条件的调整" text="换个词或者筛选看看。" />
          ) : (
            <EmptyNote
              title="还没有调整"
              text="在用户详情里补加或扣回🐟额，每一笔都记在这里。"
            />
          )
        }
        row={(item) => <AdjustmentRowBody item={item} />}
        detail={(item) => (
          <DetailRows
            rows={[
              {
                label: "用户",
                value: (
                  <UserLink
                    id={item.user.id}
                    name={item.user.displayName}
                    username={item.user.username}
                  />
                ),
              },
              {
                label: item.direction === "add" ? "补加" : "扣回",
                value: <Fish minor={signed(item)} signed />,
              },
              { label: "原因", value: item.reason },
              { label: "谁调整的", value: item.actorDisplayName },
              { label: "时间", value: clockSeconds(item.createdAt) },
            ]}
          />
        )}
      />
    </div>
  );
}
