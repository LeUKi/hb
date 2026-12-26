import { refundedReason, type TopupTrouble } from "@hb/contracts";
import { AlertTriangle } from "lucide-react";
import { useId, useState } from "react";
import {
  type AdminTopupDetail,
  type AdminTopupItem,
  useAdminBalanceList,
  useAdminBalanceRow,
  useAdminTopup,
  useBalanceAdmin,
} from "../../../lib/admin-balance";
import { writeFailureText } from "../../../lib/balance";
import { clockLabel, clockSeconds } from "../../../lib/roster-time";
import { useIdentity } from "../../../lib/session";
import { inputAmount } from "../../../lib/units";
import type { AdminSearch } from "../../../router";
import { Callout, EmptyNote } from "../../page/page";
import { ConfirmDialog } from "../../shell/confirm-dialog";
import { Avatar } from "../../ui/avatar";
import { Button } from "../../ui/button";
import { CopyButton } from "../../ui/copy-button";
import { Field, TextInput } from "../../ui/field";
import { Fish, fishText } from "../../ui/fish";
import { StatusChip } from "../../ui/status-chip";
import { topupStatusText, topupStatusTone } from "../balance-view";
import { AdjustDialog } from "./admin-balance-adjust";
import {
  type BalanceFilter,
  BalanceRows,
  BalanceTools,
  chosenOf,
} from "./admin-balance-list";
import { DetailPart, DetailRows } from "./admin-frame";
import { AdminLink, UserLink } from "./admin-links";

/** What holds a 转入 in 要处理, in a word (balance/admin-attention.ts). */
const troubleText: Record<TopupTrouble, string> = {
  mismatch: "订单信息对不上",
  reversed: "Credit 站不再说已付款",
  credentials: "密钥被拒，查不了单",
};

function troubleOf(topup: AdminTopupItem["topup"], lastCheck: string | null) {
  return (
    topup.flag ??
    (topup.status !== "credited" && lastCheck === "credentials"
      ? ("credentials" as const)
      : null)
  );
}

const checkResultText: Record<string, string> = {
  paid: "已付款",
  unpaid: "还没付款",
  not_found: "查不到订单",
  credentials: "Credit 站拒绝了平台应用的密钥",
  unavailable: "没连上 Credit 站",
  mismatch: "订单信息对不上",
  settled: "处理好了",
};
const checkTriggerText: Record<string, string> = {
  user: "本人查询",
  page: "打开🐟额页",
  admin: "站长",
  submit: "下单被拒后",
};

export function TopupRowBody({ item }: { item: AdminTopupItem }) {
  const { topup, user } = item;
  const trouble = troubleOf(topup, item.lastCheckResult);
  return (
    <>
      <Avatar name={user.displayName} src={user.avatarUrl} size={36} />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-base text-ink">{user.displayName}</span>
        <span className="truncate text-xs text-ink-3">
          转入 · {clockLabel(topup.createdAt)}
        </span>
        {trouble && (
          <span className="truncate text-xs text-warning">
            {troubleText[trouble]}
          </span>
        )}
      </span>
      <span className="grid shrink-0 justify-items-end gap-1">
        <Fish minor={topup.creditMinor} className="text-sm font-semibold" />
        <StatusChip tone={topupStatusTone[topup.status]} dot>
          {topupStatusText[topup.status]}
        </StatusChip>
      </span>
    </>
  );
}

/** Where it is stuck, and what the 站长 can do about it. */
function TopupTroubleNote({
  data,
  trouble,
}: {
  data: AdminTopupDetail;
  trouble: TopupTrouble;
}) {
  const fish = `${fishText(data.topup.creditMinor)} 🐟`;
  const credited = data.topup.status === "credited";
  return (
    <Callout tone="warning" icon={AlertTriangle} title={troubleText[trouble]}>
      {trouble === "credentials" ? (
        <>
          平台应用的密钥不能用了，查不到这笔有没有付款。先
          <AdminLink to="/admin/settings" search={{ part: "app" }}>
            去设置
          </AdminLink>
          换上能用的密钥，再回来点“查单”，会用新的密钥去查。
        </>
      ) : trouble === "mismatch" ? (
        credited ? (
          "这笔已经到账了。后来再查，数量、应用或者订单号和 Credit 站对不上。去 Credit 站后台核对，没有问题就点“处理好了”。"
        ) : (
          "Credit 站说已付款，但是数量、应用或者订单号对不上，所以没有到账。去 Credit 站后台核对：钱收到了就点“确认到账”，没收到就点“处理好了”。"
        )
      ) : data.deducted ? (
        `已经在 ${clockLabel(data.deducted.createdAt)} 扣回 ${fishText(data.deducted.amountMinor)} 🐟。没有别的要做，就点“处理好了”。`
      ) : (
        `已经到账 ${fish}，后来再查，Credit 站不再说已付款：可能在争议中，也可能已经退款。去 Credit 站后台核对：退了款就扣回，没有退就点“处理好了”。`
      )}
    </Callout>
  );
}

export function TopupDetail({ item }: { item: AdminTopupItem }) {
  const detail = useAdminTopup(item.topup.id);
  const { csrfToken, user: me } = useIdentity();
  const actions = useBalanceAdmin(csrfToken ?? "");
  const [busy, setBusy] = useState<"check" | "confirm" | "settle" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<"confirm" | "settle" | "deduct" | null>(
    null,
  );
  const [reason, setReason] = useState("");
  // What 处理好了 is about: what was on screen when it was asked.
  const [settling, setSettling] = useState<TopupTrouble>("reversed");
  // Taken back just now: not offered again, whatever the reads after it say.
  const [taken, setTaken] = useState(false);
  const reasonId = useId();
  const run = async (kind: "check" | "confirm" | "settle") => {
    if (busy !== null) return;
    setBusy(kind);
    setError(null);
    try {
      if (kind === "check") await actions.check(item.topup.id);
      else if (kind === "settle") await actions.settle(item.topup.id, settling);
      else await actions.confirm(item.topup.id, reason.trim());
      setAsking(null);
    } catch (failure) {
      setError(
        writeFailureText(
          failure,
          kind === "check"
            ? "查单没有完成，可以再试一次。"
            : "没有收到结果，可以再试一次，不会重复。",
        ),
      );
    } finally {
      setBusy(null);
    }
  };
  return (
    <DetailPart query={detail} lines={6}>
      {(data) => {
        const { topup } = data;
        const trouble = troubleOf(topup, data.lastCheckResult);
        const deductible =
          trouble === "reversed" &&
          !data.deducted &&
          !taken &&
          data.user.id !== me?.id;
        const settle = () => {
          if (busy !== null || !trouble) return;
          setSettling(trouble);
          setAsking("settle");
        };
        return (
          <div className="flex flex-col gap-4">
            {trouble && <TopupTroubleNote data={data} trouble={trouble} />}
            <div className="flex flex-wrap items-center gap-2">
              {deductible && (
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => setAsking("deduct")}
                  aria-disabled={busy !== null || undefined}
                >
                  扣回 {fishText(topup.creditMinor)} 🐟
                </Button>
              )}
              {topup.status !== "credited" && (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => setAsking("confirm")}
                  aria-disabled={busy !== null || undefined}
                >
                  确认到账
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => void run("check")}
                aria-disabled={busy !== null || undefined}
              >
                {busy === "check" ? "正在查单…" : "查单"}
              </Button>
              {trouble && (
                <Button
                  size="sm"
                  onClick={settle}
                  aria-disabled={busy !== null || undefined}
                >
                  处理好了
                </Button>
              )}
            </div>
            {error && asking === null && (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            )}
            <DetailRows
              rows={[
                {
                  label: "用户",
                  value: (
                    <UserLink
                      id={data.user.id}
                      name={data.user.displayName}
                      username={data.user.username}
                    />
                  ),
                },
                {
                  label: "Credit 扣除",
                  value: `${fishText(topup.debitMinor)} LDC`,
                },
                {
                  label: "流转费",
                  value: `${fishText(topup.feeMinor)} LDC（${topup.feePercent}%）`,
                },
                { label: "到账", value: <Fish minor={topup.creditMinor} /> },
                {
                  label: "本站业务号",
                  value: (
                    <span className="flex items-center gap-1">
                      <span className="min-w-0 font-mono text-xs">
                        {topup.businessNo}
                      </span>
                      <CopyButton value={topup.businessNo} label="本站业务号" />
                    </span>
                  ),
                },
                {
                  label: "Credit 订单号",
                  value: topup.externalOrderId ?? "还没收到",
                },
                {
                  label: "平台应用",
                  value: `${data.clientId} · 下单时是第 ${data.credentialVersion} 版密钥`,
                },
                {
                  label: "邀请人",
                  // Not a member now: this 转入 came in through
                  // 转入对所有人开放 (docs/topup-open-design.md §3.7), or
                  // their PLUS was cancelled since.
                  value: !data.member ? (
                    "没有开通🐟额 PLUS"
                  ) : data.member.invitedBy ? (
                    <>
                      <UserLink
                        id={data.member.inviterId}
                        name={data.member.invitedBy.displayName}
                        username={data.member.invitedBy.username}
                      />
                      {data.member.viaLink ? "，通用链接" : ""}
                    </>
                  ) : (
                    "—"
                  ),
                },
                { label: "下单时间", value: clockSeconds(topup.createdAt) },
                ...(topup.creditedAt !== null
                  ? [
                      {
                        label: "到账时间",
                        value: `${clockSeconds(topup.creditedAt)}${data.creditedByAdmin ? `，${data.creditedByAdmin.displayName}确认：${data.creditedByAdmin.reason}` : ""}`,
                      },
                    ]
                  : []),
                // Said here too: the note over it goes with 处理好了.
                ...(data.deducted
                  ? [
                      {
                        label: "扣回",
                        value: `${fishText(data.deducted.amountMinor)} 🐟，${clockSeconds(data.deducted.createdAt)}`,
                      },
                    ]
                  : []),
              ]}
            />
            <section className="grid gap-2">
              <h3 className="text-sm font-medium text-ink">查单记录</h3>
              {data.checks.length === 0 ? (
                <p className="text-sm text-ink-3">还没查过。</p>
              ) : (
                <ul className="grid gap-1 text-sm">
                  {data.checks.map((check) => (
                    <li
                      key={`${check.createdAt}:${check.trigger}:${check.result}`}
                      className="flex flex-wrap gap-x-2 text-ink-2"
                    >
                      <span className="text-ink-3 tabular-nums">
                        {clockSeconds(check.createdAt)}
                      </span>
                      <span>
                        {checkTriggerText[check.trigger] ?? check.trigger}
                      </span>
                      <span className="text-ink">
                        {checkResultText[check.result] ?? check.result}
                      </span>
                      {check.httpStatus !== null && (
                        <span className="text-ink-3">
                          HTTP {check.httpStatus}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <ConfirmDialog
              open={asking === "confirm"}
              onClose={() => setAsking(null)}
              onClosed={() => {
                setReason("");
                setError(null);
              }}
              busy={busy === "confirm"}
              title="确认到账"
              text={`在 Credit 站后台核对过这笔付款以后，把 ${fishText(topup.creditMinor)} 🐟 记进 ${data.user.displayName} 的🐟额。就算之后又自动查到付款，也不会重复记。`}
              error={error}
              actions={
                <>
                  <Button
                    aria-disabled={busy === "confirm" || undefined}
                    onClick={() => {
                      if (busy !== "confirm") setAsking(null);
                    }}
                  >
                    返回
                  </Button>
                  <Button
                    variant="primary"
                    aria-disabled={!reason.trim() || busy !== null || undefined}
                    data-disabled={!reason.trim() || undefined}
                    onClick={() => {
                      if (reason.trim()) void run("confirm");
                    }}
                  >
                    {busy === "confirm" ? "正在确认…" : "确认到账"}
                  </Button>
                </>
              }
            >
              <Field
                label="原因"
                htmlFor={reasonId}
                hint="记在这笔转入的详情里，只有站长能看到。"
              >
                <TextInput
                  id={reasonId}
                  value={reason}
                  maxLength={200}
                  placeholder="例如：Credit 站后台核对过，付款成功"
                  onChange={(event) => setReason(event.target.value)}
                />
              </Field>
            </ConfirmDialog>
            <ConfirmDialog
              open={asking === "settle"}
              onClose={() => setAsking(null)}
              onClosed={() => setError(null)}
              busy={busy === "settle"}
              title="这笔处理好了？"
              text="它不再列在“要处理”里，状态和这个人的🐟额都不变。以后查单再查到问题，会重新列出来。"
              error={error}
              actions={
                <>
                  <Button
                    aria-disabled={busy === "settle" || undefined}
                    onClick={() => {
                      if (busy !== "settle") setAsking(null);
                    }}
                  >
                    返回
                  </Button>
                  <Button
                    variant="primary"
                    aria-disabled={busy !== null || undefined}
                    onClick={() => void run("settle")}
                  >
                    {busy === "settle" ? "正在保存…" : "处理好了"}
                  </Button>
                </>
              }
            />
            {/* Taken back, there is nothing left to look at. */}
            <AdjustDialog
              userId={data.user.id}
              open={asking === "deduct"}
              onClose={() => setAsking(null)}
              start={{
                direction: "deduct",
                amount: inputAmount(topup.creditMinor),
                reason: refundedReason(topup.businessNo),
              }}
              onDone={(made) => {
                // A 补加 made here instead took nothing back.
                if (made.direction !== "deduct") return;
                setTaken(true);
                void actions.settle(topup.id, "reversed").catch(() => {
                  // It stays in 要处理, saying it was taken back: 处理好了
                  // there does the rest.
                });
              }}
            />
          </div>
        );
      }}
    </DetailPart>
  );
}

const filters: BalanceFilter[] = [
  {
    key: "anomaly",
    title: "要处理的",
    options: [
      { value: undefined, label: "全部" },
      { value: "attention", label: "只看要处理的", tag: "要处理的" },
    ],
  },
  {
    key: "state",
    title: "状态",
    options: [
      { value: undefined, label: "全部" },
      ...(["credited", "pending", "unpaid"] as const).map((value) => ({
        value,
        label: topupStatusText[value],
      })),
    ],
  },
];

/** 转入: every one, or those searched and narrowed to. */
export function Topups({ search }: { search: AdminSearch }) {
  const state = chosenOf(search, filters[1] as BalanceFilter);
  const query = useAdminBalanceList("topups", {
    q: search.q,
    anomaly: search.anomaly === "attention" ? "attention" : undefined,
    state: state as "credited" | "pending" | "unpaid" | undefined,
  });
  const items = (query.data?.pages ?? [])
    .flatMap((page) => page.items)
    .map((item) => ({ ...item, id: item.topup.id }));
  const total = query.data?.pages[0]?.total;
  const id = search.id ?? null;
  const chosen = useAdminBalanceRow(
    "topups",
    id,
    query.data !== undefined && !items.some((item) => item.id === id),
  );
  const narrowed = Boolean(search.q || search.anomaly || state);
  return (
    <div className="grid gap-3">
      <BalanceTools
        status="all"
        search={search}
        noun="转入"
        placeholder="用户名、本站业务号或 Credit 订单号"
        filters={filters}
        total={total}
        busy={query.isPlaceholderData}
      />
      <BalanceRows
        query={query}
        items={items}
        total={total}
        listKey={JSON.stringify([search.q, search.anomaly, state])}
        chosen={chosen.data && { ...chosen.data, id: chosen.data.topup.id }}
        chosenRead={chosen}
        noun="转入"
        empty={
          narrowed ? (
            <EmptyNote title="没有符合条件的转入" text="换个词或者筛选看看。" />
          ) : (
            <EmptyNote title="还没有转入" />
          )
        }
        row={(item) => <TopupRowBody item={item} />}
        detail={(item) => <TopupDetail key={item.id} item={item} />}
      />
    </div>
  );
}
