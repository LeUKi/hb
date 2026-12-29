import { LDC_UNIT } from "@hb/contracts";
import { useRouter } from "@tanstack/react-router";
import { useAtom, useSetAtom } from "jotai";
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useCoverLook } from "../../lib/activity-facts";
import { cn } from "../../lib/cn";
import { type HongbaoActivity, sealedNow } from "../../lib/hongbao";
import { useActivityLive } from "../../lib/live";
import { openOverlay, switchOverlay } from "../../lib/overlay";
import { raiseOpenAtom } from "../../lib/raise";
import { forgetRaiseReturn } from "../../lib/raise-return";
import { useSessionUser } from "../../lib/session";
import { activeUnitAtom } from "../../lib/units";
import { AuthorTools } from "../hongbao/author-tools";
import { CardCover } from "../hongbao/card-cover";
import { dropFlight, liftedCard, pageArrived } from "../hongbao/card-flight";
import { CodeEntry } from "../hongbao/code-section";
import { InfoNote } from "../hongbao/details";
import { HongbaoHero, sizeVars } from "../hongbao/hero";
import { HongbaoSkeleton } from "../hongbao/hongbao-skeleton";
import { JudgeBoard } from "../hongbao/judge-board";
import { LiveViewers } from "../hongbao/live-viewers";
import { MyJudgments } from "../hongbao/my-judgments";
import { PageActions } from "../hongbao/page-actions";
import { usePageTellsFirst } from "../hongbao/page-tells-first";
import { PasswordSection } from "../hongbao/passwords";
import { PlayAgain } from "../hongbao/play-again";
import { RaiseDialog } from "../hongbao/raise-dialog";
import {
  RaiseEntry,
  useRaiseAccess,
  useRaiseNews,
} from "../hongbao/raise-entry";
import { pageOfSent } from "../hongbao/send-off";
import { type HongbaoData, useHongbao } from "../hongbao/use-hongbao";
import { useHongbaoPageData } from "../hongbao/use-hongbao-data";
import { RefreshContext, RefreshNotice } from "../page/page";
import { LoadError, usePageLoad } from "../page/page-state";
import { HongbaoIcon } from "../ui/hongbao-icon";
import { Reveal } from "../ui/reveal";
import { MessageView } from "./message-view";

export function HongbaoView({ id }: { id: string }) {
  const page = useHongbaoPageData(id);
  // A signed-in viewer has its changes pushed; guests poll.
  useActivityLive(id, page.identity.user?.id ?? null, page.liveWant);
  const article = useRef<HTMLElement>(null);
  const skeleton = useRef<number | null>(null);
  // What the skeleton drew: a 代码判定红包 drawn red fades into its lacquer.
  const look = useCoverLook(id);
  const skeletonCode = useRef(false);
  // Opened from its card in 红包广场: the first frame is the card's own
  // data, not a skeleton (card-flight.ts).
  const [card] = useState(() => liftedCard(id));
  const load = usePageLoad(page.load, () =>
    article.current?.querySelector<HTMLElement>("h1[tabindex]"),
  );
  const failed = page.missing || load.state === "error";
  useLayoutEffect(() => {
    if (failed) dropFlight(id);
  }, [failed, id]);
  // Anyone with its link reads a 草稿 too: missing is missing.
  if (page.missing)
    return (
      <MessageView
        icon={HongbaoIcon}
        title="未找到红包"
        text="红包不存在，或链接已经失效。"
      />
    );
  if (load.state === "error") return <LoadError onRetry={load.retryLoad} />;
  // One the card says was taken part in waits for their part as well: the
  // page would come with its big cover, and fold it.
  if (
    card &&
    (!page.data || (card.joined && !page.data.mine && page.partLoading))
  )
    return <CardCover record={card} />;
  if (!page.data)
    return (
      <HongbaoSkeleton
        focus={load.retried}
        small={false}
        // Red keeps its own skeleton; only a 代码判定红包 is drawn as known.
        ended={look?.code ? look.ended : false}
        code={look?.code ?? false}
        onMeasure={(height) => {
          skeleton.current = height;
          skeletonCode.current = look?.code ?? false;
        }}
      />
    );
  return (
    <RefreshContext.Provider value={load.refresh}>
      <HongbaoPage
        data={page.data}
        running={page.liveWant === "running"}
        articleRef={article}
        said={load.said}
        arriveFrom={load.loaded ? skeleton.current : null}
        fromRed={
          load.loaded && skeleton.current !== null && !skeletonCode.current
        }
      />
    </RefreshContext.Provider>
  );
}

/**
 * 「上红下数据」, with the data on the red: the cover carries the sender,
 * title, 说明 and 公开数据, the seal sits on its curved edge; below it on the
 * glass the hint or 我的结果, the 结束说明 and the 口令. Once taken part the
 * cover turns small when the page scrolls (see hero.tsx). The roster and a
 * long 说明 open in their own dialogs; 分享 stays pinned under the avatar.
 */
function HongbaoPage({
  data: live,
  running,
  articleRef,
  said,
  arriveFrom,
  fromRed,
}: {
  data: HongbaoData;
  /** Running, for a signed-in viewer: on the live channel. */
  running: boolean;
  articleRef: RefObject<HTMLElement | null>;
  /** "已刷新" after a 重试 that worked. */
  said: string;
  /**
   * Arrived after the skeleton: its cover height. The red goes on from it
   * and only what is on it fades in.
   */
  arriveFrom: number | null;
  /** The skeleton before it was red (a 代码判定红包 not known as one yet). */
  fromRed: boolean;
}) {
  const { data, held, since } = usePageTellsFirst(live);
  const activity: HongbaoActivity = data.activity;
  const hongbao = useHongbao(data);
  // The card it was opened from has been growing into it (card-flight.ts).
  useLayoutEffect(() => {
    if (articleRef.current) pageArrived(activity.id, articleRef.current);
  }, [activity.id, articleRef]);
  // What is drawn outside this tree (my judgments' dialog) reads its unit.
  const setUnit = useSetAtom(activeUnitAtom);
  useEffect(() => {
    setUnit(activity.unit);
    return () => setUnit(LDC_UNIT);
  }, [activity.unit, setUnit]);
  // 加注 (docs/raise-design.md): the 红包's own answer, the same for all.
  const user = useSessionUser();
  const router = useRouter();
  // Just sent from the form: its cover comes down, then 分享 opens by
  // itself (send-off.ts).
  useLayoutEffect(() => {
    if (articleRef.current)
      pageOfSent(activity.id, articleRef.current, () => {
        const { panel, omnibox } = router.history.location.state;
        if (!panel && !omnibox) openOverlay(router, { panel: "share" });
      });
  }, [activity.id, articleRef, router]);
  const { raise } = activity;
  const access = useRaiseAccess(activity, data.author);
  const news = useRaiseNews(activity);
  const raised = (raise?.count ?? 0) > 0;
  // Opened from the cover, the 加注名单 or the 附带网页's title bar.
  const [raiseOpen, setRaiseOpen] = useAtom(raiseOpenAtom);
  const raising = raiseOpen === activity.id;
  useEffect(
    () => () =>
      setRaiseOpen((current) => (current === activity.id ? null : current)),
    [activity.id, setRaiseOpen],
  );
  // Back here: nothing left to go back to from 转入.
  useEffect(() => forgetRaiseReturn(activity.id), [activity.id]);
  const { view, passwords, phase } = hongbao;
  const opened = phase === "open";

  return (
    <article
      ref={articleRef}
      className={cn(
        // No scroll anchoring: as the cover shrinks the browser would pull
        // the page back to the top, which opens the cover again.
        "relative flex flex-col pb-14 [overflow-anchor:none]",
        // Taken part: always room to scroll the small cover back to big.
        opened ? "min-h-[calc(100cqh+var(--hb-reserve)+1rem)]" : "min-h-full",
        arriveFrom !== null && "hb-arrive",
      )}
      style={sizeVars}
      data-phase={phase}
      data-fly-page={activity.id}
      data-cover-pinned={opened || undefined}
    >
      <PageActions />
      <LiveViewers
        activityId={activity.id}
        running={running}
        over={activity.viewers}
        openedAt={activity.openedAt}
      />
      <p className="sr-only" role="status">
        {hongbao.announcement}
      </p>
      <p className="sr-only" role="status">
        {said}
      </p>
      <HongbaoHero
        activity={activity}
        hongbao={hongbao}
        arriveFrom={arriveFrom}
        fromRed={fromRed}
        raise={{
          entry:
            raised || access.mayRaise
              ? (motions) => (
                  <RaiseEntry
                    activity={activity}
                    onOpen={() =>
                      raised
                        ? switchOverlay(router, { panel: "raises" })
                        : access.open()
                    }
                    motions={motions}
                  />
                )
              : null,
          news,
        }}
      />
      {user && (raise || raising) && (
        <RaiseDialog
          key={user.id}
          open={raising}
          onClose={() => setRaiseOpen(null)}
          activity={activity}
          view={view}
          author={data.author}
          user={user}
        />
      )}
      <div
        className="hb-under-cover arrive mx-auto flex w-full max-w-[36rem] flex-col gap-8 px-5 pt-8 transition-[padding] duration-[420ms] ease-[cubic-bezier(0.2,0,0,1)] @wide/window:px-8"
        data-morph-children="move"
      >
        <RefreshNotice />
        {/* 红包状态 and 动态, under the seal's line (judge-page §11.3).
            Mounted for a 草稿 too, closed: when a 定时开放 one opens on
            screen, its first 红包状态 opens in place (sweep 2026-11-21). */}
        {activity.judge && (
          <JudgeBoard
            activity={activity}
            view={view}
            draft={activity.draft}
            held={held}
            waits={
              view.ended ||
              Boolean(
                activity.judge.paused ||
                  activity.judge.stopped ||
                  activity.fundsPaused,
              )
            }
          />
        )}
        {hongbao.author && (
          <AuthorTools activity={activity} view={view} payouts={data.payouts} />
        )}
        {/* Comes with the end, often while people watch: it opens in
            place, and what is under it slides (sweep 2026-11-21). */}
        <Reveal show={Boolean(view.afterEndInfo)}>
          {view.afterEndInfo && (
            <InfoNote
              title="结束说明"
              text={view.afterEndInfo}
              activity={activity}
              part="end-note"
            />
          )}
        </Reveal>
        {/* What a claimant typed and what the code said (05 §3); its
            sender's too once they tried it (自领, docs/self-claim-design.md). */}
        {activity.judge && !activity.draft && (
          <MyJudgments activityId={activity.id} untold={since} />
        )}
        {/* 代码判定红包 has its code where others have their 口令 (05 §9). */}
        {activity.judge ? (
          <CodeEntry
            published={Boolean(activity.judge.code)}
            judge={activity.judge.judge}
            sealed={sealedNow(activity)}
          />
        ) : (
          <PasswordSection
            activityId={activity.id}
            passwords={passwords}
            ended={view.ended}
            onVerify={hongbao.openVerify}
          />
        )}
        {/* 接着玩 (docs/play-again-design.md): once taken part or over. */}
        <PlayAgain
          activity={activity}
          view={view}
          tookPart={opened}
          author={Boolean(hongbao.author)}
        />
      </div>
    </article>
  );
}
