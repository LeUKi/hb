import { useState } from "react";
import {
  useAdminBalanceList,
  useAdminBalanceRow,
  useBalanceOverview,
  useRereadShownBalance,
} from "../../../lib/admin-balance";
import type { AdminSearch } from "../../../router";
import { EmptyNote } from "../../page/page";
import { type Loadable, PageLoad } from "../../page/page-state";
import { Button } from "../../ui/button";
import { Segmented } from "../../ui/field";
import { Swap } from "../../ui/reveal";
import { Adjustments } from "./admin-balance-adjustments";
import { InvitesDialog } from "./admin-balance-invites";
import { BalanceRows, useBalanceAddress } from "./admin-balance-list";
import { BalanceSummary } from "./admin-balance-summary";
import { TopupDetail, TopupRowBody, Topups } from "./admin-balance-topups";
import { Transfers } from "./admin-balance-transfers";
import {
  WithdrawalDetail,
  WithdrawalRowBody,
  Withdrawals,
} from "./admin-balance-withdrawals";
import { AdminFrame, listLoad } from "./admin-frame";

// Used by 用户's detail and 付款's; their own files say what they are.
export { UserBalance } from "./admin-balance-user";
export { WithdrawalButton } from "./admin-balance-withdrawals";

// /admin/balance's address, for links from other pages:
//   status=     the list: none is 待处理, `all` 转入, `withdrawals`,
//               `transfers`, `adjustments`
//   q=          a search in that list (a username, an id, a 业务号…); with
//               no `status` it is searched in 转入
//   id=         the full id of a row, listed here or not; with no `status`,
//               a 转入 or a 转出
//   anomaly=attention   only those to handle (转入, 转出)
//   state=      转入 credited | pending | unpaid; 转出 sending | sent |
//               failed; 转账 balance | credit (where to); 调整 add | deduct
//   type=       转出 own | transfer | verify; 转账 web | key
type View = "attention" | "all" | "withdrawals" | "transfers" | "adjustments";
const viewOf = ({ status, q }: AdminSearch): View =>
  status === "all" ||
  status === "withdrawals" ||
  status === "transfers" ||
  status === "adjustments"
    ? status
    : q
      ? "all"
      : "attention";

/** 待处理: the 转入 and 转出 that need a look, one list. */
function Attention({ search }: { search: AdminSearch }) {
  const query = useAdminBalanceList("attention", {});
  const items = (query.data?.pages ?? []).flatMap((page) => page.items);
  const id = search.id ?? null;
  const missing =
    query.data !== undefined && !items.some((item) => item.id === id);
  // A link that does not say which of the two it is.
  const topup = useAdminBalanceRow("topups", id, missing);
  const withdrawal = useAdminBalanceRow("withdrawals", id, missing);
  const chosen = topup.data
    ? {
        type: "topup" as const,
        id: topup.data.topup.id,
        createdAt: topup.data.topup.createdAt,
        ...topup.data,
      }
    : withdrawal.data
      ? {
          type: "withdrawal" as const,
          id: withdrawal.data.withdrawal.id,
          createdAt: withdrawal.data.withdrawal.createdAt,
          ...withdrawal.data,
        }
      : null;
  return (
    <BalanceRows
      query={query}
      items={items}
      total={query.data?.pages[0]?.total}
      chosen={chosen}
      noun="待处理"
      empty={
        <EmptyNote
          title="没有要处理的"
          text="没法到账或者查单对不上的转入，和发不出去、结果不清楚的转出，会出现在这里。"
        />
      }
      row={(item) =>
        item.type === "topup" ? (
          <TopupRowBody item={item} />
        ) : (
          <WithdrawalRowBody item={item} />
        )
      }
      detail={(item) =>
        item.type === "topup" ? (
          <TopupDetail item={item} />
        ) : (
          <WithdrawalDetail id={item.id} />
        )
      }
    />
  );
}

/**
 * 网站管理 · 🐟额: what is kept for everyone and how it moves, the 转入 and
 * 转出 that need a look, and every 转入, 转出, 转账 and 调整. Settings and
 * the platform app are in 网站设置.
 */
export function AdminBalance({ search }: { search: AdminSearch }) {
  const write = useBalanceAddress();
  const view = viewOf(search);
  const { overview, attention, paying } = useBalanceOverview();
  const rereadShown = useRereadShownBalance();
  const [invitesOpen, setInvitesOpen] = useState(false);
  // 刷新 reads the overview and the list and detail on screen, not the
  // overview alone under an “已刷新” (sweep 2026-11-21 ADM-2).
  const base = listLoad(overview);
  const load: Loadable = {
    ...base,
    refetch: async () => {
      const [ok] = await Promise.all([base.refetch(), rereadShown()]);
      return ok;
    },
  };
  return (
    <PageLoad load={load} area frame>
      <AdminFrame>
        <BalanceSummary data={overview.data} paying={paying} />
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Segmented
              size="sm"
              label="🐟额列表"
              value={view}
              onChange={(value) =>
                write({
                  status: value === "attention" ? undefined : value,
                  // A person looked for in one list is looked for in the
                  // next; the filters and the row are that list's.
                  q: value === "attention" ? undefined : search.q,
                  id: undefined,
                  anomaly: undefined,
                  state: undefined,
                  type: undefined,
                })
              }
              options={[
                {
                  value: "attention",
                  label: "待处理",
                  count: attention && attention.topups + attention.withdrawals,
                },
                { value: "all", label: "转入" },
                { value: "withdrawals", label: "转出" },
                { value: "transfers", label: "转账" },
                { value: "adjustments", label: "调整" },
              ]}
            />
            <Button size="sm" onClick={() => setInvitesOpen(true)}>
              邀请
            </Button>
          </div>
          <Swap id={view}>
            {view === "adjustments" ? (
              <Adjustments search={search} />
            ) : view === "transfers" ? (
              <Transfers search={search} />
            ) : view === "withdrawals" ? (
              <Withdrawals search={search} />
            ) : view === "attention" ? (
              <Attention search={search} />
            ) : (
              <Topups search={search} />
            )}
          </Swap>
        </div>
        <InvitesDialog
          open={invitesOpen}
          onClose={() => setInvitesOpen(false)}
        />
      </AdminFrame>
    </PageLoad>
  );
}
