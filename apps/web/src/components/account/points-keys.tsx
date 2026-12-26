import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import {
  type MyPointsKey,
  statusWords,
  useMyPointsKeys,
} from "../../lib/points";
import { clockLabel } from "../../lib/roster-time";
import type { SessionUser } from "../../lib/session";
import { PageSection, Panel } from "../page/page";
import { useWindowInfo } from "../shell/window-info";
import { DotLine } from "../ui/dot-line";
import { PointsMark } from "../ui/points-mark";
import { ListItem, Reveal } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";
import { statusTones } from "../views/points-view";

// 我的 → 三方积分密钥 (docs/third-party-points-design.md §8): where one has
// pasted a key, at a glance. Changing or removing one stays on its system's
// page (/points/:id, 我的密钥), where removing says what it ends.

function KeyRow({ item }: { item: MyPointsKey }) {
  const { compact } = useWindowInfo();
  const { system, key } = item;
  const online = system.status === "online";
  // Paused or taken down, its key cannot be changed: it is as it was.
  const change = online && key.status === "invalid";
  const checked = key.status === "ok" && !compact;
  return (
    <ListItem>
      <Squircle radius={radius.row}>
        <Link
          to="/points/$id"
          params={{ id: system.id }}
          hash="my-key"
          className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-fill-2"
        >
          <PointsMark
            className="size-[18px] shrink-0 text-ink-3"
            aria-hidden="true"
          />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="truncate text-sm font-medium text-ink">
              {system.name}
            </span>
            {/* The address goes on a line of its own where it must, and never
                runs under the chip. */}
            <DotLine
              className="text-xs text-ink-3 tabular-nums"
              parts={[
                change
                  ? "点开更换密钥"
                  : `从 @${key.accountUsername ?? "?"} 的账户扣`,
                <span key="host" className="font-mono">
                  {system.host}
                </span>,
                ...(checked ? [`${clockLabel(key.checkedAt)} 核对`] : []),
              ]}
            />
          </span>
          {!online ? (
            <StatusChip tone={statusTones[system.status] ?? "neutral"}>
              {statusWords[system.status]}
            </StatusChip>
          ) : key.status === "invalid" ? (
            <StatusChip tone="danger">无效</StatusChip>
          ) : null}
          <ChevronRight
            className="size-4 shrink-0 text-ink-3"
            aria-hidden="true"
          />
        </Link>
      </Squircle>
    </ListItem>
  );
}

/** Only for those who have pasted one: most never see it. */
export function PointsKeysSection({ user }: { user: SessionUser }) {
  const items = useMyPointsKeys(user.id).data?.items ?? [];
  return (
    <Reveal show={items.length > 0}>
      {items.length > 0 && (
        <PageSection
          title="三方积分密钥"
          id="me-points-keys"
          description="发红包时从这些密钥的账户扣积分。要换密钥或删掉，点开那一行。"
        >
          <Panel as="ul" className="flex flex-col gap-0.5 p-1.5">
            {items.map((item) => (
              <KeyRow key={item.system.id} item={item} />
            ))}
          </Panel>
        </PageSection>
      )}
    </Reveal>
  );
}
