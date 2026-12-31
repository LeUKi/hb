import type { SquareJudge } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { radius, Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";
import {
  JudgeMark,
  JudgeSource,
  JudgeTags,
  ownNewer,
  ownUseWords,
  statsLine,
} from "./judge-bits";
import { SendWithJudge } from "./send-with-judge";

/**
 * A 判定器 in the 广场 (§8 卡片): what it is, whose, its numbers and tags;
 * 用它发红包 and 查看; one waiting for its author (在更新, §17, or a
 * 旧判定器) says why instead. One's own is marked 我的 and never waits: it
 * goes with its newest version, which the button names when others are not on
 * it, and says what others have.
 */
export function SquareJudgeCard({
  judge,
  signedIn,
  onPick,
  busy = false,
}: {
  judge: SquareJudge;
  signedIn: boolean;
  /** In 发红包's picker: 用这个 and 查看 ↗ (a new tab) instead. */
  onPick?: () => void;
  busy?: boolean;
}) {
  const navigate = useNavigate();
  const { uses } = judge;
  const waiting = uses ? null : waitingWords(judge);
  const newer = ownNewer(uses);
  const beside = uses && ownUseWords(uses);
  return (
    <Squircle radius={radius.card}>
      {/* As tall as its row: the buttons stand at the foot, in one line
          across the cards. */}
      <article className="panel flex h-full min-w-0 flex-col gap-2.5 p-4">
        <div className="flex min-w-0 items-center gap-3">
          <JudgeMark />
          <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <h3 className="truncate text-base font-semibold text-ink">
                {judge.name}
              </h3>
              {uses && <StatusChip>我的</StatusChip>}
            </span>
            <span className="text-xs text-ink-3">
              <JudgeSource judge={judge} />
            </span>
          </div>
        </div>
        {judge.description && (
          <p className="line-clamp-2 text-sm break-words text-ink-2">
            {judge.description}
          </p>
        )}
        <p className="text-xs break-keep text-ink-3">
          {statsLine(judge.stats)}
        </p>
        <JudgeTags judge={judge} />
        {beside && <p className="text-xs text-ink-2">{beside}</p>}
        <div className="mt-auto flex flex-wrap items-center justify-end gap-2 pt-1">
          {waiting ? (
            <span className="text-sm text-ink-3">{waiting}</span>
          ) : onPick ? (
            <>
              <Button
                variant="primary"
                size="sm"
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) onPick();
                }}
              >
                {newer ? `用第 ${newer} 版` : "用这个"}
              </Button>
              <ButtonLink href={`/judges/${encodeURIComponent(judge.id)}`}>
                查看 ↗
              </ButtonLink>
            </>
          ) : (
            <SendWithJudge
              judgeId={judge.id}
              signedIn={signedIn}
              n={newer}
              share={!uses || uses.others !== null}
            />
          )}
          {onPick && waiting && (
            <ButtonLink href={`/judges/${encodeURIComponent(judge.id)}`}>
              查看 ↗
            </ButtonLink>
          )}
          {!onPick && (
            <ButtonLink
              href={`/judges/${encodeURIComponent(judge.id)}`}
              onGo={() =>
                void navigate({
                  to: "/judges/$judgeId",
                  params: { judgeId: judge.id },
                })
              }
            >
              查看
            </ButtonLink>
          )}
        </div>
      </article>
    </Squircle>
  );
}

/**
 * Why others can't use it now, in place of 用它发红包: it is a 旧判定器
 * (multi-prize §3.6), and its author's newer version has not opened a 红包
 * (在更新, judge-square §17) or there is none; null when they can.
 */
export function waitingWords(judge: Pick<SquareJudge, "old" | "updating">) {
  if (judge.updating !== undefined) return "作者正在更新，暂时用不了";
  if (judge.old) return "作者还没按新规则更新";
  return null;
}
