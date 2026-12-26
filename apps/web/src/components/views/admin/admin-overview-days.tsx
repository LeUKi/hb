import { ADMIN_DAYS, type AdminDay, adminDayOf } from "@hb/contracts";
import { type ReactNode, useState } from "react";
import { useAdminDays } from "../../../lib/admin-days";
import { Facts, PageSection, Panel } from "../../page/page";
import { Bone } from "../../page/page-state";
import { DayColumns, type DaySeries } from "../../ui/day-columns";
import { Segmented } from "../../ui/segmented";
import { DetailRetry } from "./admin-frame";
import { AdminLink } from "./admin-links";

const figure = new Intl.NumberFormat("zh-CN");
/** A number as 概览 writes them all: "1,520". */
export const count = (value: number) => figure.format(value);
const cents = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
/** LDC, with both decimals as everywhere: "1,234.50". */
const ldc = (day: AdminDay) => cents.format(Number(day.amount));

type Kind = "claims" | "people" | "amount" | "opened" | "users";

/** What the columns can show: each its values, and a day in words. */
const kinds: Record<
  Kind,
  {
    label: string;
    /** For a screen reader, after "最近 30 天，". */
    about: string;
    series: DaySeries[];
    values: (day: AdminDay) => number[];
    text: (day: AdminDay) => string;
  }
> = {
  claims: {
    label: "领取",
    about: "每天领走几份",
    series: [
      { key: "claims", label: "领取", color: "var(--chart-1)" },
      { key: "failed", label: "发放失败", color: "var(--chart-2)" },
    ],
    values: (day) => [day.claims - day.failed, day.failed],
    text: (day) =>
      `${count(day.claims)} 份${day.failed ? `，${count(day.failed)} 份发放失败` : ""}`,
  },
  people: {
    label: "人数",
    about: "每天多少人领到",
    series: [{ key: "people", label: "人数", color: "var(--chart-1)" }],
    values: (day) => [day.people],
    text: (day) => `${count(day.people)} 人`,
  },
  amount: {
    label: "金额",
    about: "每天发出多少",
    series: [{ key: "amount", label: "金额", color: "var(--chart-1)" }],
    values: (day) => [Number(day.amount)],
    text: (day) => `${ldc(day)} LDC`,
  },
  opened: {
    label: "红包",
    about: "每天开放几个红包",
    series: [{ key: "opened", label: "红包", color: "var(--chart-1)" }],
    values: (day) => [day.opened],
    text: (day) => `${count(day.opened)} 个`,
  },
  users: {
    label: "新用户",
    about: "每天多少人第一次登录",
    series: [{ key: "users", label: "新用户", color: "var(--chart-1)" }],
    values: (day) => [day.users],
    text: (day) => `${count(day.users)} 人`,
  },
};

const options = (Object.keys(kinds) as Kind[]).map((value) => ({
  value,
  label: kinds[value].label,
}));

const reading = "正在读取…";

/** "2026-12-26" as "12月26日". */
const dayLabel = (day: string) =>
  `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;

/** The same days while they are read, for the height: no number of theirs. */
const blank = (now: number): AdminDay[] =>
  Array.from({ length: ADMIN_DAYS }, (_, index) => ({
    day: adminDayOf(now, ADMIN_DAYS - 1 - index),
    opened: 0,
    claims: 0,
    people: 0,
    amount: "0.00",
    failed: 0,
    users: 0,
  }));

/**
 * 今天, beside yesterday's whole day, and the last 30 days as columns, one
 * number of them at a time; then the whole site. Its own read (admin-days),
 * so it holds its place while that is on its way.
 */
export function AdminDaysSection({ openPayments }: { openPayments: number }) {
  const query = useAdminDays();
  const [kind, setKind] = useState<Kind>("claims");
  const [openedAt] = useState(Date.now);
  const days = query.data?.days ?? blank(openedAt);
  const today = days.at(-1);
  const before = days.at(-2);
  const shown = kinds[kind];
  const value = (text: (day: AdminDay) => string) =>
    query.data && today ? text(today) : <Bone className="my-1.5 h-4 w-12" />;
  const note = (text: (day: AdminDay) => string): ReactNode =>
    query.data && before ? (
      `昨天 ${text(before)}`
    ) : (
      <Bone className="my-1 h-3 w-16" />
    );
  const fact = (label: string, text: (day: AdminDay) => string) => ({
    label,
    value: value(text),
    note: note(text),
  });
  const totals = query.data?.totals;
  return (
    <PageSection title="今天">
      <Panel className="grid gap-5 p-5">
        {query.isError && !query.data ? (
          <DetailRetry query={query} what="每天的数字" />
        ) : (
          <>
            <Facts
              className="@wide/window:grid-cols-6"
              items={[
                fact("开放红包", (day) => count(day.opened)),
                fact("领取份数", (day) => count(day.claims)),
                fact("领到的人", (day) => count(day.people)),
                fact("发出 LDC", ldc),
                fact("新用户", (day) => count(day.users)),
                fact("发放失败", (day) => count(day.failed)),
              ]}
            />
            <div className="grid gap-3 border-line border-t pt-4">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <h3 className="text-sm text-ink-3">最近 {ADMIN_DAYS} 天</h3>
                <Segmented
                  size="sm"
                  label="看哪个数"
                  value={kind}
                  options={options}
                  onChange={setKind}
                />
              </div>
              {/* The legend's line is kept, so the columns stay in place. */}
              <div className="grid min-h-[9.75rem] content-end">
                <DayColumns
                  label={`最近 ${ADMIN_DAYS} 天，${shown.about}`}
                  series={shown.series}
                  days={days.map((day) => ({
                    key: day.day,
                    label: dayLabel(day.day),
                    values: shown.values(day),
                    text: query.data ? shown.text(day) : reading,
                  }))}
                  empty={query.data ? undefined : reading}
                />
              </div>
            </div>
          </>
        )}
        <p className="flex min-h-5 flex-wrap gap-x-4 gap-y-1 border-line border-t pt-4 text-sm text-ink-3 tabular-nums">
          {totals ? (
            <>
              <span>一共 {count(totals.users)} 人登录过</span>
              <span>
                {count(totals.opened)} 个红包，另有 {count(totals.drafts)}{" "}
                个草稿
              </span>
              <span>{count(totals.payments)} 笔付款</span>
            </>
          ) : (
            // As three, that go on to a second line where the words do.
            !query.isError &&
            ["w-32", "w-48", "w-24"].map((width) => (
              <Bone key={width} className={`my-[5px] h-3 ${width}`} />
            ))
          )}
          <AdminLink
            to="/admin/payments"
            search={{ state: "open" }}
            className="text-ink-2"
          >
            {openPayments
              ? `${count(openPayments)} 笔还没发完`
              : "付款都发完了"}
          </AdminLink>
        </p>
      </Panel>
    </PageSection>
  );
}
