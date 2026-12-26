// 三方积分 (/points, docs/third-party-points-design.md §1): the points
// anyone may send now, with whether one's own key is in; under them the
// systems one registered, each with where it stands, and a way to register
// one (PLUS, at most three at a time).
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import {
  type MyPointsKey,
  type PointsKeyView,
  type PointsOwnerView,
  type PointsSystemView,
  statusWords,
  useMyPoints,
  useMyPointsKeys,
  useOnlinePoints,
} from "../../lib/points";
import { clockLabel } from "../../lib/roster-time";
import { useSessionUser } from "../../lib/session";
import { OwnerLink } from "../help/help-doc";
import {
  Callout,
  EmptyNote,
  Page,
  PageHeader,
  PageSection,
  Panel,
} from "../page/page";
import { PageLoad, queriesLoad } from "../page/page-state";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { PointsCapsule } from "../ui/points-mark";
import { radius, Squircle } from "../ui/squircle";
import { type ChipTone, StatusChip } from "../ui/status-chip";

export const statusTones: Record<string, ChipTone> = {
  draft: "neutral",
  reviewing: "warning",
  online: "success",
  paused: "warning",
  retired: "neutral",
};

export function PointsView() {
  const user = useSessionUser();
  const navigate = useNavigate();
  const online = useOnlinePoints();
  const keys = useMyPointsKeys(user?.id ?? "");
  const mine = useMyPoints(user?.id ?? "");
  const data = mine.data;
  const guide = (
    <ButtonLink
      variant="secondary"
      href="/help/points"
      onGo={() => void navigate({ href: "/help/points" })}
    >
      接口说明
    </ButtonLink>
  );
  return (
    <PageLoad load={queriesLoad(online, keys, mine)}>
      {data && online.data && keys.data && (
        <Page>
          <PageHeader
            title="三方积分"
            description={
              // No single character left for a line of its own.
              <span className="block text-pretty">
                用别的网站的积分发红包，领到的直接进领取者在那个网站的账户。
              </span>
            }
            actions={
              data.plus ? (
                <>
                  {guide}
                  <Button
                    variant="primary"
                    size="sm"
                    aria-disabled={!data.canAdd || undefined}
                    data-disabled={!data.canAdd || undefined}
                    onClick={() => {
                      if (data.canAdd) void navigate({ href: "/points/new" });
                    }}
                  >
                    添加积分
                  </Button>
                </>
              ) : undefined
            }
          />
          <UsableSection
            enabled={online.data.enabled}
            online={online.data.items}
            keys={keys.data.items}
          />
          {(data.plus || data.items.length > 0) && (
            <MySection items={data.items} max={data.max} />
          )}
          {!data.plus && (
            <Callout tone="warning" title="开通🐟额 PLUS 才能添加">
              要在你的网站上做好三个接口（查余额、发放、查单），通过接口测试，再等站长审核。还没开通的，可以在社区
              <OwnerLink />
              ，说说你的网站和积分，正常的请求都会收到开通邀请。
              <span className="mt-2.5 mb-0.5 block">{guide}</span>
            </Callout>
          )}
        </Page>
      )}
    </PageLoad>
  );
}

type Usable = {
  system: Pick<PointsSystemView, "id" | "name" | "issuerName" | "host"> & {
    status: PointsOwnerView["status"];
  };
  /** One's own key for it, when pasted. */
  saved?: PointsKeyView;
};

/**
 * 能用的积分: every one on line, then those one has a key for that are not
 * (such a key can still be removed on its page).
 */
function UsableSection({
  enabled,
  online,
  keys,
}: {
  /** 三方积分红包 are on (网站管理): off, none can be sent. */
  enabled: boolean;
  online: PointsSystemView[];
  keys: MyPointsKey[];
}) {
  const shown = enabled ? online : [];
  const rows: Usable[] = [
    ...shown.map((system) => ({
      system,
      saved: keys.find((item) => item.system.id === system.id)?.key,
    })),
    ...keys
      .filter((item) => !shown.some((system) => system.id === item.system.id))
      .map((item) => ({ system: item.system, saved: item.key })),
  ];
  const none = !enabled
    ? "三方积分红包暂时关闭。"
    : shown.length === 0
      ? "现在没有能用的三方积分。"
      : null;
  return (
    <PageSection title="能用的积分">
      {none && <Panel className="p-4 text-sm text-ink-2">{none}</Panel>}
      {rows.length > 0 && (
        <Panel
          as="ul"
          className="arrive-rows arrive-few flex flex-col gap-0.5 p-1.5"
        >
          {rows.map((row) => (
            <UsableRow key={row.system.id} {...row} />
          ))}
        </Panel>
      )}
    </PageSection>
  );
}

function UsableRow({ system, saved }: Usable) {
  return (
    <PointsRow
      to="/points/$id"
      system={system}
      line={system.host}
      end={
        system.status !== "online" ? (
          <StatusChip tone={statusTones[system.status]}>
            {statusWords[system.status]}
          </StatusChip>
        ) : saved?.status === "invalid" ? (
          <StatusChip tone="danger">密钥已失效</StatusChip>
        ) : saved ? (
          <StatusChip tone="success">已填密钥</StatusChip>
        ) : undefined
      }
    />
  );
}

function MySection({ items, max }: { items: PointsOwnerView[]; max: number }) {
  const live = items.filter((item) => item.status !== "retired");
  const retired = items.filter((item) => item.status === "retired");
  return (
    <PageSection
      title="我添加的积分"
      action={
        <span className="shrink-0 text-sm text-ink-3 tabular-nums">
          用了 {live.length} 个，最多 {max} 个
        </span>
      }
    >
      {items.length === 0 ? (
        <EmptyNote
          title="还没有添加积分"
          text="添加以后，这里会显示它的状态、站长的审核意见和接口测试的结果。"
        />
      ) : (
        <Panel
          as="ul"
          className="arrive-rows arrive-few flex flex-col gap-0.5 p-1.5"
        >
          {[...live, ...retired].map((item) => (
            <MyPointsRow key={item.id} item={item} />
          ))}
        </Panel>
      )}
    </PageSection>
  );
}

/** What its owner most needs to know as it stands now. */
function standing(item: PointsOwnerView) {
  const because = (reason: string | null) => (reason ? `：${reason}` : "");
  switch (item.status) {
    case "paused":
      return `${item.pausedBy === "admin" ? "站长暂停了它" : "你暂停了它"}${because(item.pauseReason)}`;
    case "draft":
      // Its note may be from the review it once passed: a changed 接口
      // takes one that was on line back to 草稿.
      if (item.reviewNote)
        return `${item.onlineAt === null ? "站长退回" : "站长说"}：${item.reviewNote}`;
      return item.passed ? "接口测试已通过，可以提交审核" : "还没通过接口测试";
    case "reviewing":
      return item.submittedAt === null
        ? "等站长审核"
        : `${clockLabel(item.submittedAt)} 提交，等站长审核`;
    default:
      return item.host;
  }
}

/**
 * One of mine, as 我的判定器 lists them: the whole row goes to its 设置页
 * (status, actions, settings, 接口测试), where 详情页 and 发放记录 are too.
 */
function MyPointsRow({ item }: { item: PointsOwnerView }) {
  const resting =
    item.status === "online" &&
    item.breakerUntil !== null &&
    item.breakerUntil > Date.now();
  return (
    <PointsRow
      to="/points/$id/edit"
      system={item}
      line={standing(item)}
      end={
        <StatusChip tone={statusTones[item.status]}>
          {statusWords[item.status]}
        </StatusChip>
      }
      below={
        resting && (
          <StatusChip tone="warning">连不上你的网站，暂停发放中</StatusChip>
        )
      }
    />
  );
}

/** Its capsule and its site, one line under them, where it stands at the end. */
function PointsRow({
  to,
  system,
  line,
  end,
  below,
}: {
  to: "/points/$id" | "/points/$id/edit";
  system: Usable["system"];
  line: string;
  end?: ReactNode;
  below?: ReactNode;
}) {
  return (
    <li>
      <Squircle radius={radius.row}>
        <Link
          to={to}
          params={{ id: system.id }}
          className="press flex w-full items-center gap-3 p-3 text-left hover:bg-fill-2"
        >
          <span className="grid min-w-0 flex-1 justify-items-start gap-1 text-sm">
            <span className="flex max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <PointsCapsule name={system.name} small />
              <span className="truncate text-base font-medium text-ink">
                {system.issuerName}
              </span>
            </span>
            <span className="line-clamp-2 text-ink-2 [overflow-wrap:anywhere]">
              {line}
            </span>
            {below}
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {end}
            <ChevronRight className="size-5 text-ink-3" aria-hidden="true" />
          </span>
        </Link>
      </Squircle>
    </li>
  );
}

/**
 * 三方积分's capsule as the cover draws it, on a scrap of the cover's red
 * (the 设置页's preview): the cover's version is made for the red.
 */
export function PointsTag({ name }: { name: string }) {
  return (
    <span
      className="inline-flex rounded-full p-1"
      style={{
        background:
          "linear-gradient(var(--color-cover-top), var(--color-cover-bottom))",
      }}
    >
      <PointsCapsule name={name} tone="cover" />
    </span>
  );
}
