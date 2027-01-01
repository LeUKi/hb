// The mini app's page that adds 微通知 (`?page=notice`): what they are for,
// how many it still takes, and the button. Every word of it is 红包站's, so
// a released version shows a new use as it is.

import {
  judgeNoticesFit,
  MINI_NOTICE_TEMPLATE,
  MINI_PERMIT_MAX,
  MINI_SQUARE_MAX,
  type MiniNoticeAdd,
  type MiniPermitFor,
  type MiniSettings,
} from "@hb/contracts";
import type { ApiBindings } from "../env";
import { findJudgeRow } from "../judge/storage";
import { JUDGE_LASTING_MS, judgedHere, nextTold, noticesWanted } from "./judge";
import {
  type AskedActivity,
  askReasons,
  drawAhead,
  drawStanding,
  drawUntil,
  fullWords,
  OPENING_ROOM_MS,
  permitCount,
  setAside,
  setAsideForNext,
  tooFarForNew,
} from "./mini";

const TITLE = "增加微通知";
const STAYS = "每条能让社区私信你一次，30 天内有效。";
const HOW = "点下面的按钮，社区会弹窗问你，同意一次增加 1 条。";
const HOW_PRACTICE =
  "这里是练习：点一次直接增加 1 条，社区不会弹窗，也不会真的私信你。";
const CLOSE = "可以关掉这一页了。";

/** `n` as the address has it: that many set aside for it in all. */
const wantedOf = (value: string | undefined, most: number) => {
  const n = /^\d{1,3}$/.test(value ?? "") ? Number(value) : 1;
  return Math.min(Math.max(n, 1), most);
};

export async function noticeAddOf(
  env: ApiBindings,
  settings: MiniSettings,
  userId: string | null,
  asked: {
    /** `for`, `n` and the 红包 as the address names them: anyone's words. */
    what: string | undefined;
    n: string | undefined;
    activity:
      | (AskedActivity & { title: string; endedAt: number | null })
      | null;
  },
  practice: boolean,
  now = Date.now(),
): Promise<MiniNoticeAdd | null> {
  if (!settings.noticesOn) return null;
  const { what, activity } = asked;
  /** None to add, and why; or all there already, and what comes of it. */
  const none = (
    lines: string[],
    status: string,
    enough: string | null = null,
  ): MiniNoticeAdd => ({
    title: TITLE,
    lines,
    status,
    missing: 0,
    enough,
    ask: null,
    practice,
  });
  /** `usable`: 可用 that would do. */
  const page = async (
    target: MiniPermitFor,
    told: string,
    wanted: number,
    stands: { kept: number; usable: number },
    enough: string,
    after = "",
  ): Promise<MiniNoticeAdd> => {
    const { kept, usable } = stands;
    const missing = Math.max(0, wanted - kept - usable);
    const count = userId ? await permitCount(env, userId, now) : null;
    const full =
      count && count.ready >= MINI_PERMIT_MAX
        ? fullWords("all")
        : target.kind === "square" && kept >= MINI_SQUARE_MAX
          ? fullWords("square")
          : null;
    if (full && missing) return none([told, STAYS], full);
    const status = [
      kept && `已预留 ${kept} 条`,
      usable && `可用 ${usable} 条`,
      missing && `还差 ${missing} 条`,
    ].filter(Boolean);
    return {
      title: TITLE,
      lines: [
        told,
        STAYS,
        ...(after ? [after] : []),
        full ?? (practice ? HOW_PRACTICE : HOW),
      ],
      status: status.join("，"),
      missing,
      enough: missing ? null : enough,
      ask: full
        ? null
        : {
            for: target,
            template: MINI_NOTICE_TEMPLATE,
            reason: askReasons[target.kind],
            title: "",
            button: missing ? "增加 1 条" : "再加 1 条",
            done: "",
            on: false,
          },
      practice,
    };
  };
  const stands = (label: string, until = now) =>
    userId
      ? setAside(env, userId, label, until, now)
      : { reserved: 0, lasting: 0, free: 0, fit: 0 };

  if (what === "any") {
    const { free } = await stands("any");
    return page(
      { kind: "any" },
      "你等的红包开放、红包广场有新红包、参加的开奖中奖时，社区会私信你，每次用 1 条。",
      wantedOf(asked.n, MINI_PERMIT_MAX),
      { kept: 0, usable: free },
      `够了，${CLOSE}`,
    );
  }
  if (what === "square") {
    const told = "红包广场有新红包时，社区会私信你，每个新红包用 1 条。";
    if (!settings.kinds.square) return none([told], "红包广场的通知暂时关闭。");
    const wanted = wantedOf(asked.n, MINI_SQUARE_MAX);
    const { reserved, free } = await stands("square");
    return page(
      { kind: "square" },
      told,
      wanted,
      { kept: reserved, usable: free },
      reserved >= wanted ? `预留好了，${CLOSE}` : "够了，回红包站就能预留。",
    );
  }
  if (what === "opening" || what === "draw") {
    // One not open and without a time is its sender's alone: not named here.
    if (
      !activity ||
      (activity.openedAt === null && activity.scheduledOpenAt === null)
    )
      return none([], "没有找到这个红包，请回红包站重新打开。");
    const name = `“${activity.title}”`;
    if (what === "opening") {
      const told = `${name}开放时，社区会私信你，用 1 条。`;
      if (activity.openedAt !== null || activity.scheduledOpenAt === null)
        return none([], `${name}已经开放了，不用再等通知。`);
      if (activity.authorId === userId)
        return none([], "这是你自己发的红包，开放时不会通知你。");
      if (!settings.kinds.opening)
        return none([told], "红包开放的通知暂时关闭。");
      const until = activity.scheduledOpenAt + OPENING_ROOM_MS;
      const { reserved, free, fit } = await stands(
        `opening:${activity.id}`,
        until,
      );
      if (reserved) return none([told], "已预留 1 条", `预留好了，${CLOSE}`);
      // One got today would lapse before it opens.
      if (tooFarForNew(until, now))
        return none(
          [told],
          "离开放还有 30 天以上，今天增加的到那时已经过期，过些天再来。",
        );
      return page(
        { kind: "opening", id: activity.id },
        told,
        1,
        { kept: 0, usable: fit },
        "够了，回红包站就能预留。",
        free > fit
          ? `你可用的 ${free} 条${fit ? `里有 ${free - fit} 条` : ""}在红包开放前就会过期，这次用不上。`
          : "",
      );
    }
    const told = `${name}开奖后，中奖了社区会私信你，用 1 条。`;
    if (!drawAhead(activity.drawState))
      return none(
        [],
        activity.drawState === null
          ? `${name}不是限时开奖，不用等结果。`
          : `${name}已经开奖了。`,
      );
    if (!settings.kinds.draw) return none([told], "限时开奖的通知暂时关闭。");
    const standing = userId
      ? await drawStanding(env, activity.id, userId)
      : null;
    if (!standing) return none([told], "你还没有报名这个红包，先报名再来。");
    if (!standing.told)
      return none(
        [told],
        "你在红包站的“私信通知”里关掉了“限时开奖中了”，打开以后再来。",
      );
    const until = drawUntil(activity, now);
    if (until === null)
      return none(
        [told],
        "离开奖还有 30 天以上，今天增加的到那时已经过期，过些天再来。",
      );
    const { reserved, lasting, free, fit } = await stands(
      `draw:${activity.id}`,
      until,
    );
    // A free one does without being set aside: the result takes it.
    if (lasting || fit)
      return none(
        [told],
        lasting ? "已预留 1 条" : `可用 ${fit} 条`,
        `中奖了会私信你，${CLOSE}`,
      );
    const early = reserved + free;
    return page(
      { kind: "draw", id: activity.id },
      told,
      1,
      { kept: 0, usable: 0 },
      "",
      early
        ? `你已有的 ${early} 条在最晚开奖时间前就会过期，要再加 1 条。`
        : "",
    );
  }
  if (what === "judge") {
    // docs/judge-wake-design.md §4: how many a newcomer needs is the 红包's to
    // say, not the address's (`n`), which was right as the page was opened;
    // someone taking part, theirs.
    if (!activity || activity.openedAt === null)
      return none([], "没有找到这个红包，请回红包站重新打开。");
    const name = `“${activity.title}”`;
    if (
      activity.endedAt !== null ||
      (activity.deadline !== null && activity.deadline <= now)
    )
      return none([], `${name}已经结束了。`);
    const each = `${name}有新消息时，社区会私信你，每次用 1 条。`;
    if (!settings.kinds.judge)
      return none([each], "新消息的通知暂时关闭，不用预留。");
    if (userId && (await judgedHere(env, activity.id, userId))) {
      const next = await nextTold(env, activity.id, userId, now);
      if (!next) return none([], `${name}不会再通知你了，不用再预留。`);
      const stand = await setAsideForNext(
        env,
        userId,
        `judge:${activity.id}`,
        next,
        now,
      );
      const { reserved, free } = stand;
      if (!reserved && !stand.fit && tooFarForNew(next.until, now))
        return none(
          [each],
          "离下次更新还有 30 天以上，今天增加的到那时已经过期，过些天再来。",
        );
      // For its reminders, those of theirs that lapse too soon count on top.
      const wanted = wantedOf(asked.n, MINI_PERMIT_MAX);
      const fit = judgeNoticesFit(stand, wanted);
      return page(
        { kind: "judge", id: activity.id },
        each,
        wanted,
        { kept: reserved, usable: fit },
        reserved >= wanted
          ? "预留好了，有新消息时会私信你。"
          : "够了，回红包页就能预留。",
        free > fit
          ? `你可用的有几条${wanted > 1 ? "快过期了" : "在下次更新前就会过期"}，这次用不上。`
          : "",
      );
    }
    const row = await findJudgeRow(env, activity.id);
    const { need, until } = row
      ? await noticesWanted(env, row, now)
      : { need: 0, until: now };
    if (!need) return none([], `${name}现在不用预留微通知。`);
    const { reserved, free, fit } = await stands(`judge:${activity.id}`, until);
    return page(
      { kind: "judge", id: activity.id },
      `${each}参加前要先预留 ${need} 条。`,
      need,
      { kept: reserved, usable: fit },
      `${reserved >= need ? "预留好了" : "够了"}，回红包站就能提交。`,
      free > fit
        ? `你可用的 ${free} 条${fit ? `里有 ${free - fit} 条` : ""}${until < now + JUDGE_LASTING_MS ? "等不到红包结束" : "不到 7 天"}就会过期，这次用不上。`
        : "",
    );
  }
  return none([], "没有找到要通知的事，请回红包站重新打开。");
}
