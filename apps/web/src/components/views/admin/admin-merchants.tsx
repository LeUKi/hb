import type { AdminMerchantListItem, AdminMerchantStop } from "@hb/contracts";
import { ASIDE_MAX, formatCount } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, Clock3 } from "lucide-react";
import type { ReactNode } from "react";
import {
  holdNote,
  merchantLabel,
  quotaAgain,
  useAdminMerchant,
  useAdminMerchants,
  useChosenRow,
} from "../../../lib/admin-payments";
import {
  agoLabel,
  clockLabel,
  openingLabel,
  sinceOpen,
} from "../../../lib/roster-time";
import { fullAmount } from "../../../lib/units";
import type { AdminSearch } from "../../../router";
import type { LazyList } from "../../page/lazy-list";
import { Callout, EmptyNote } from "../../page/page";
import { PageLoad, resultOf } from "../../page/page-state";
import { Avatar } from "../../ui/avatar";
import { MoreLink } from "../../ui/button-link";
import { CopyButton } from "../../ui/copy-button";
import { Segmented } from "../../ui/field";
import { ShareBar } from "../../ui/share-bar";
import { StatusChip } from "../../ui/status-chip";
import {
  AdminFrame,
  DetailPart,
  DetailRows,
  ListDetail,
  listLoad,
} from "./admin-frame";
import { ActivityLink, UserLink } from "./admin-links";

/** The merchants come in one answer (200 at most): nothing more to load. */
const wholeList: LazyList = {
  shown: Number.POSITIVE_INFINITY,
  endRef: () => {},
  state: "done",
  retry: () => {},
  paged: false,
};

/** What makes a stopped merchant go on, on its row. */
function goesOn(stop: AdminMerchantStop, platform: boolean) {
  switch (stop.by) {
    case "quota":
      return `${quotaAgain(stop.until)}继续`;
    case "funds":
      return stop.until === null
        ? platform
          ? "余额要补足"
          : "等红包作者补足余额"
        : `重试到 ${openingLabel(stop.until)}`;
    case "credentials":
      return platform ? "等换上能用的密钥" : "等红包作者换密钥";
    case "unknown":
      return stop.since === null
        ? "最前面一笔结果不明"
        : `${agoLabel(stop.since, undefined, { days: true })}发出的一笔结果不明`;
    case "idle":
      return "轮到发放了，还没有进展";
  }
}

function RowBody({
  merchant,
  sending,
}: {
  merchant: AdminMerchantListItem;
  sending: boolean;
}) {
  const label = merchantLabel(merchant, sending);
  return (
    <>
      <Avatar
        name={merchant.author.displayName}
        src={merchant.author.avatarUrl}
        size={36}
      />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-base text-ink">{merchant.label}</span>
        <span className="truncate text-xs text-ink-3">
          {merchant.kind === "platform"
            ? "🐟额转出"
            : `@${merchant.author.username}`}
          {merchant.oldestAt !== null &&
            ` · 最早一笔 ${agoLabel(merchant.oldestAt, undefined, { days: true })}`}
          {merchant.mode === "simulation" ? " · 模拟" : ""}
        </span>
        {merchant.stop && (
          <span className="text-xs text-ink-2 [overflow-wrap:anywhere]">
            {goesOn(merchant.stop, merchant.kind === "platform")}
          </span>
        )}
      </span>
      <span className="grid shrink-0 justify-items-end gap-1 self-start">
        <span className="text-sm font-semibold text-ink tabular-nums">
          {formatCount(merchant.open)} 笔
        </span>
        <StatusChip tone={label.tone} dot>
          {label.text}
        </StatusChip>
      </span>
    </>
  );
}

/** The ones with their result unknown, and what they mean for the rest. */
function asideNote({ stop, aside }: AdminMerchantListItem) {
  const count = `${formatCount(aside)} 笔`;
  if (stop?.by === "credentials") return `${count}，换好密钥以后接着查`;
  if (stop?.by === "unknown" && aside >= ASIDE_MAX)
    return `${count}，还在查。再多一笔就先停下，后面的付款在等最前面那笔`;
  return `${count}，还在查，后面的付款不用等它`;
}

/** Its stop in a sentence; for its balance, how much of the wait is left. */
function StopNote({
  merchant,
  onFront,
}: {
  merchant: AdminMerchantListItem;
  onFront: (id: string) => void;
}) {
  const { stop } = merchant;
  if (!stop) return null;
  const { title, text } = holdNote(
    stop,
    merchant.kind === "platform" ? "withdrawal" : "claim",
    // Nothing is left to send, only to look up.
    stop.by === "credentials" && stop.paymentId === null,
  );
  const front = stop.paymentId;
  const now = Date.now();
  const wait =
    stop.by === "funds" && stop.since !== null && stop.until !== null
      ? { since: stop.since, until: stop.until }
      : null;
  return (
    <Callout
      tone="warning"
      icon={stop.by === "idle" ? AlertTriangle : Clock3}
      title={stop.by === "unknown" ? "最前面一笔结果不明" : title}
    >
      <span className="grid gap-2">
        <span>{text}</span>
        {wait && (
          <span className="grid gap-1.5">
            <ShareBar part={(now - wait.since) / (wait.until - wait.since)} />
            <span className="text-xs text-ink-3">
              {wait.until > now
                ? `还能等 ${sinceOpen(wait.until - now)}`
                : "时间到了，正在结束没发出去的付款"}
            </span>
          </span>
        )}
        {front && (
          <MoreLink
            className="-mb-1 -ml-2 justify-self-start"
            href={`/admin/payments?id=${front}`}
            onGo={() => onFront(front)}
          >
            最前面那笔
          </MoreLink>
        )}
      </span>
    </Callout>
  );
}

function Detail({
  item,
  sending,
}: {
  item: AdminMerchantListItem;
  sending: boolean;
}) {
  const query = useAdminMerchant(item.id);
  const navigate = useNavigate({ from: "/admin/payments" });
  const merchant = query.data?.merchant ?? item;
  const label = merchantLabel(merchant, query.data?.sending ?? sending);
  const payments = (search: AdminSearch) =>
    void navigate({ to: "/admin/payments", search });
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xl font-semibold text-ink tabular-nums">
          {formatCount(merchant.open)}
          <span className="ml-1 text-sm font-medium text-ink-3">笔没发完</span>
        </p>
        {(merchant.stop || merchant.open > 0) && (
          <StatusChip tone={label.tone} dot>
            {label.text}
          </StatusChip>
        )}
      </div>
      <StopNote merchant={merchant} onFront={(id) => payments({ id })} />
      <DetailPart query={query} lines={6}>
        {({ merchant: detail }) => (
          <>
            <DetailRows
              rows={[
                { label: "商户", value: detail.label },
                {
                  label: detail.kind === "platform" ? "站长" : "红包作者",
                  value: (
                    <UserLink
                      id={detail.author.id}
                      name={detail.author.displayName}
                      username={detail.author.username}
                    />
                  ),
                },
                ...(detail.open > 0
                  ? [
                      {
                        label: "一共",
                        value: `${fullAmount(detail.openAmount)} LDC，发给 ${formatCount(detail.people)} 个人`,
                      },
                    ]
                  : []),
                ...(detail.oldestAt === null
                  ? []
                  : [
                      { label: "最早一笔", value: clockLabel(detail.oldestAt) },
                    ]),
                ...(detail.attention > 0
                  ? [
                      {
                        label: "发放异常",
                        value: `${formatCount(detail.attention)} 笔`,
                      },
                    ]
                  : []),
                ...(detail.aside > 0
                  ? [
                      {
                        label: "结果不明",
                        value: asideNote(detail),
                      },
                    ]
                  : []),
                {
                  label: "Client ID",
                  value: (
                    <span className="flex items-center gap-1">
                      <span className="min-w-0 font-mono text-xs">
                        {detail.clientId}
                      </span>
                      <CopyButton value={detail.clientId} label="Client ID" />
                    </span>
                  ),
                },
              ]}
            />
            {detail.activities.length > 0 && (
              <div className="grid gap-2">
                <h3 className="text-sm font-medium text-ink">
                  来自这些红包
                  {detail.activitiesFrom !== null && (
                    <span className="ml-2 font-normal text-ink-3">
                      按最早的 {formatCount(detail.activitiesFrom)} 笔算
                    </span>
                  )}
                </h3>
                <ul className="grid gap-1.5 text-sm">
                  {detail.activities.map((activity) => (
                    <li
                      key={activity.id}
                      className="flex items-baseline justify-between gap-3"
                    >
                      <span className="min-w-0 truncate">
                        <ActivityLink id={activity.id} title={activity.title} />
                      </span>
                      <span className="shrink-0 text-ink-3 tabular-nums">
                        {formatCount(activity.count)} 笔
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="-ml-2 flex flex-wrap items-center gap-1">
              {detail.open > 0 && (
                <MoreLink
                  href={`/admin/payments?merchant=${detail.id}&state=open&sort=oldest`}
                  onGo={() =>
                    payments({
                      merchant: detail.id,
                      state: "open",
                      sort: "oldest",
                    })
                  }
                >
                  没发完的付款
                </MoreLink>
              )}
              <MoreLink
                href={`/admin/payments?merchant=${detail.id}`}
                onGo={() => payments({ merchant: detail.id })}
              >
                它的全部付款
              </MoreLink>
            </div>
          </>
        )}
      </DetailPart>
    </>
  );
}

/**
 * 付款 · 商户 (redesign/07 §10): a merchant sends one payment at a time, so
 * one that stands still holds all of its others. The stopped ones, how many
 * wait behind each and since when; 全部 has those that are sending too.
 */
export function AdminMerchants({
  search,
  strip,
}: {
  search: AdminSearch;
  strip: ReactNode;
}) {
  const navigate = useNavigate({ from: "/admin/payments" });
  const query = useAdminMerchants();
  const selected = useChosenRow("merchants");
  const detail = useAdminMerchant(selected.value);
  const all = query.data?.items ?? [];
  const stopped = all.filter((merchant) => merchant.stop);
  const everyone = search.filter === "all";
  const merchants = everyone ? all : stopped;
  const sending = query.data?.sending ?? true;
  return (
    <PageLoad load={listLoad(query, selected.value ? detail : null)} area frame>
      <AdminFrame>
        <div className="grid gap-3">
          {strip}
          <div className="flex min-h-11 flex-wrap items-center gap-2">
            <Segmented
              size="sm"
              label="看哪些商户"
              value={everyone ? "all" : "stopped"}
              onChange={(value) =>
                void navigate({
                  search: (prev) => ({
                    ...prev,
                    filter: value === "all" ? value : undefined,
                  }),
                  replace: true,
                  // Kept: whether the chosen row was a step.
                  state: true,
                })
              }
              options={[
                {
                  value: "stopped",
                  label: "停住的",
                  count: stopped.length || undefined,
                },
                {
                  value: "all",
                  label: "全部没发完的",
                  count: query.data?.more ? undefined : all.length || undefined,
                },
              ]}
            />
            {query.data?.more && (
              <span className="ml-auto text-sm text-ink-3">
                只列了等得最久的 {all.length} 个
              </span>
            )}
          </div>
        </div>
        {!sending && (
          <Callout title="网站的真实付款现在关着">
            开关打开以后，系统会接着发。
          </Callout>
        )}
        <ListDetail
          items={merchants}
          list={wholeList}
          listKey={everyone ? "all" : "stopped"}
          total={merchants.length}
          load={resultOf(query)}
          selectedId={selected.value}
          onSelect={selected.select}
          chosen={detail.data?.merchant}
          chosenRead={detail}
          placeholder="点一个商户，看它在等什么。"
          unit="个"
          noun="商户"
          empty={
            everyone ? (
              <EmptyNote title="付款都发完了" text="没有商户在等着发。" />
            ) : (
              <EmptyNote title="没有停住的商户" text="付款都在一笔一笔发。" />
            )
          }
          row={(merchant) => <RowBody merchant={merchant} sending={sending} />}
          detail={(merchant) => <Detail item={merchant} sending={sending} />}
        />
      </AdminFrame>
    </PageLoad>
  );
}
