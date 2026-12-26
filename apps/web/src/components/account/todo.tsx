import type { ActivitySummary, Merchant } from "@hb/contracts";
import { useRouter } from "@tanstack/react-router";
import {
  AlertTriangle,
  CalendarClock,
  ChevronRight,
  PauseCircle,
} from "lucide-react";
import { AnimatePresence } from "motion/react";
import type { ComponentType } from "react";
import { activityPath } from "../../lib/activity-route";
import { cn } from "../../lib/cn";
import { onLinkClick } from "../../lib/link-click";
import { merchantTrouble } from "../../lib/merchants";
import { merchantPause } from "../../lib/payment-display";
import type { MyPointsKey } from "../../lib/points";
import { openingLabel } from "../../lib/roster-time";
import { PageSection, Panel } from "../page/page";
import { PointsMark } from "../ui/points-mark";
import { ListItem, Reveal } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";

// 账号资料's 需要处理 (07 §4): what stays stuck until its owner does
// something, a row each, over everything else. What goes on by itself (the
// day's limit, a 转入 on its way) is not here, and with nothing to do there
// is no such section.

export type Todo = {
  key: string;
  icon: ComponentType<{ className?: string }>;
  tone: "warning" | "danger";
  /** A name in 「」 before what is wrong. */
  name?: string;
  title: string;
  /** What it means, and what puts it right. */
  text: string;
  href: string;
};

const DAY_MS = 86_400_000;
/** A timing that did not open its 红包 is said for a week: the draft keeps it. */
const SCHEDULE_SAID_DAYS = 7;
const SCHEDULES_MAX = 2;
/** A name longer than this is cut, never the words after it. */
const NAME_MAX = 20;

function cutName(name: string) {
  const characters = [...name];
  return characters.length > NAME_MAX
    ? `${characters
        .slice(0, NAME_MAX - 1)
        .join("")
        .trimEnd()}…`
    : name;
}

export function todosOf({
  merchant,
  sent,
  keys,
  now = Date.now(),
}: {
  merchant: Merchant | null;
  /** The newest of 我发的: an older 红包's timing is not seen from here. */
  sent: ActivitySummary[];
  keys: MyPointsKey[];
  now?: number;
}): Todo[] {
  const { funds, credential } = merchantTrouble(merchant);
  const stopAt = merchant?.fundsStopAt;
  return [
    ...(funds
      ? [
          {
            key: "funds",
            icon: PauseCircle,
            tone: "warning" as const,
            title: merchantPause("funds").title,
            text: stopAt
              ? `${openingLabel(Date.parse(stopAt), now)} 前没有补足，未发放的奖励会终止发放，进行中的红包也会结束。`
              : "在 Credit 站补足余额以后，会自动继续发放。",
            href: "/merchant",
          },
        ]
      : []),
    ...(credential
      ? [
          {
            key: "credential",
            icon: AlertTriangle,
            tone: "danger" as const,
            title: "LDC 商户的凭证未通过",
            text: "新红包暂时不能开放，需要重新填写密钥。",
            href: "/merchant",
          },
        ]
      : []),
    ...sent
      .filter(
        ({ status, scheduledOpenAt, scheduleFailure }) =>
          status === "draft" &&
          !scheduledOpenAt &&
          scheduleFailure &&
          now - Date.parse(scheduleFailure.at) < SCHEDULE_SAID_DAYS * DAY_MS,
      )
      .slice(0, SCHEDULES_MAX)
      .map((activity) => ({
        key: `schedule:${activity.id}`,
        icon: CalendarClock,
        tone: "warning" as const,
        name: activity.title,
        title: "定时开放没有成功",
        // As its own page says it (author-tools.tsx).
        text: `${activity.scheduleFailure?.reason}。已退回草稿，可以重新定时，或者直接开放。`,
        href: activityPath(activity.id),
      })),
    ...keys
      // Paused or taken down, its key cannot be changed for now (points §8).
      .filter(
        ({ system, key }) =>
          system.status === "online" && key.status === "invalid",
      )
      .map(({ system }) => ({
        key: `points:${system.id}`,
        icon: PointsMark,
        tone: "warning" as const,
        name: system.name,
        title: "的密钥无效",
        text: "更换以后才能继续用它发红包。",
        href: `/points/${encodeURIComponent(system.id)}#my-key`,
      })),
  ];
}

function TodoRow({ item }: { item: Todo }) {
  const router = useRouter();
  const { icon: Icon, name } = item;
  return (
    <ListItem>
      <Squircle radius={radius.row}>
        <a
          href={item.href}
          onClick={(event) =>
            onLinkClick(event, () => void router.navigate({ href: item.href }))
          }
          className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-fill-2"
        >
          <Icon
            className={cn(
              "size-[18px] shrink-0",
              item.tone === "danger" ? "text-danger" : "text-warning",
            )}
            aria-hidden="true"
          />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="text-sm font-medium text-pretty text-ink [overflow-wrap:anywhere]">
              {name && `「${cutName(name)}」`}
              {item.title}
            </span>
            <span className="text-xs text-pretty text-ink-3 tabular-nums">
              {item.text}
            </span>
          </span>
          <ChevronRight
            className="size-4 shrink-0 text-ink-3"
            aria-hidden="true"
          />
        </a>
      </Squircle>
    </ListItem>
  );
}

export function TodoSection({ items }: { items: Todo[] }) {
  return (
    <Reveal show={items.length > 0}>
      {items.length > 0 && (
        <PageSection title="需要处理" id="me-todo">
          <Panel as="ul" className="flex flex-col gap-0.5 p-1.5">
            <AnimatePresence initial={false}>
              {items.map((item) => (
                <TodoRow key={item.key} item={item} />
              ))}
            </AnimatePresence>
          </Panel>
        </PageSection>
      )}
    </Reveal>
  );
}
