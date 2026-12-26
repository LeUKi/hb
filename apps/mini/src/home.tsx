import { useQuery } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { HongbaoCard } from "../../web/src/components/hongbao/hongbao-card";
import { JoinedRowButton } from "../../web/src/components/hongbao/joined-row";
import { Button } from "../../web/src/components/ui/button";
import { HongbaoIcon } from "../../web/src/components/ui/hongbao-icon";
import {
  joinedRecordOf,
  squareRecordOf,
} from "../../web/src/lib/record-shapes";
import { readHome } from "./api";
import { Board, Notices, useExtras } from "./extras";
import { OpenLink } from "./open-link";
import type { MiniSdk } from "./sdk";

// The app's own page above one's 打赏卡 (docs/mini-app-design.md §12): 公告,
// 发红包 (§13), 小程序通知, 我领到的 and 红包广场, each a short list whose whole is on
// 红包站. A 红包 in it opens here.

function Section({
  title,
  link,
  children,
}: {
  title: string;
  link: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-2">
      <div className="flex min-h-9 items-center justify-between gap-3">
        <h2 className="text-base font-bold text-ink">{title}</h2>
        {link}
      </div>
      {children}
    </section>
  );
}

const Empty = ({ children }: { children: string }) => (
  <p className="rounded-[16px] bg-fill px-3.5 py-3 text-sm text-ink-2">
    {children}
  </p>
);

export function HomeLists({
  sdk,
  onOpen,
  onSend,
  onTest,
}: {
  sdk: MiniSdk;
  onOpen: (id: string) => void;
  onSend: () => void;
  onTest: () => void;
}) {
  const source = useExtras(sdk, "home", null, "", true);
  const home = useQuery({
    queryKey: ["mini-home"],
    queryFn: () => readHome(sdk),
    // Back from a 红包 a moment later: as it was.
    staleTime: 15_000,
  });
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    sdk.user.getCurrent().then(
      (user) => setName(user?.username ?? null),
      () => {},
    );
  }, [sdk]);
  const joined = home.data?.joined;
  const square = home.data?.square;
  return (
    <>
      <Board sdk={sdk} extras={source.extras} />
      <Button variant="primary" size="lg" className="w-full" onClick={onSend}>
        <HongbaoIcon aria-hidden="true" />
        发红包
      </Button>
      <Notices sdk={sdk} place="home" id={null} source={source} />
      {home.isPending ? (
        <div className="loading-sheen h-56 rounded-[22px] bg-fill" />
      ) : !home.data ? (
        <div className="grid justify-items-center gap-3 rounded-[16px] bg-fill px-3.5 py-4 text-sm text-ink-2">
          <p role="alert">{home.error?.message}</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void home.refetch()}
          >
            <RotateCcw aria-hidden="true" />
            {home.isFetching ? "正在读取…" : "再试一次"}
          </Button>
        </div>
      ) : (
        <>
          <Section
            title="我领到的"
            link={
              joined && joined.total > joined.items.length ? (
                <OpenLink
                  sdk={sdk}
                  to="/history?tab=joined"
                  label={`查看全部 ${joined.total} 个`}
                />
              ) : null
            }
          >
            {joined?.items.length ? (
              <div className="grid">
                {joined.items.map(joinedRecordOf).map((item) => (
                  <JoinedRowButton
                    key={item.key}
                    item={item}
                    onOpen={() => onOpen(item.activityId)}
                  />
                ))}
              </div>
            ) : (
              <Empty>还没有领过红包。</Empty>
            )}
          </Section>
          <Section
            title="红包广场"
            link={<OpenLink sdk={sdk} to="/square" label="去红包站看全部" />}
          >
            {square?.length ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-3">
                {square.map((card) => {
                  const { activity, view, mine } = squareRecordOf(card, null);
                  return (
                    <HongbaoCard
                      key={card.id}
                      activity={activity}
                      view={view}
                      mine={
                        name !== null && card.author.username === name
                          ? { text: "你发的", tone: "gold" }
                          : mine
                      }
                      onOpen={() => onOpen(card.id)}
                    />
                  );
                })}
              </div>
            ) : (
              <Empty>现在没有正在进行的红包。</Empty>
            )}
          </Section>
        </>
      )}
      {source.extras?.tester && (
        <button
          type="button"
          onClick={onTest}
          className="justify-self-start text-xs text-ink-3 underline underline-offset-2 hover:text-ink"
        >
          通知测试页（只有站长能看到）
        </button>
      )}
    </>
  );
}
