import { CLAIM_BLOCK_LIMITS, type ClaimScope } from "@hb/contracts";
import { useContext } from "react";
import { Reveal } from "../ui/reveal";
import { type ErrorOf, LockedBy, LockNote, type Update } from "./fields";
import { blockedAndNamed, type FormState } from "./form-state";
import { PeopleField, type PeopleWords } from "./people-field";

// 黑名单 (docs/claim-blocklist-design.md §4): who may not claim this 红包,
// by name, as 指定的人 is filled. It may change until the 红包 is over.

const most = CLAIM_BLOCK_LIMITS.users;

/** 黑名单 in its own words: 领, or 报名 for a 限时开奖. */
const wordsOf = (draw: boolean): PeopleWords => ({
  label: "黑名单",
  hint: draw
    ? `填 LINUX DO 用户名，最多 ${most} 人。这些人不能报名这个红包，来报名的时候会知道自己在黑名单里。名单只有你看得到。`
    : `填 LINUX DO 用户名，最多 ${most} 人。这些人不能领这个红包，来领的时候会知道自己在黑名单里。名单只有你看得到。`,
  full: `黑名单最多 ${most} 人。`,
  unknown:
    "本站没有这个用户名的记录，先按用户名拦。对方改过用户名的话，可能拦不住。",
  unknownChip: "本站没有这个用户名的记录，按用户名拦",
  batchTitle: "批量导入到黑名单",
  batchUnknown: (count) =>
    `灰色的 ${count} 人在本站没有记录，先按用户名拦。改过用户名的人可能拦不住。`,
  batchRoom: (room, over) =>
    `黑名单最多 ${most} 人，只能再加 ${room} 人，后面 ${over} 人加不进去。`,
  batchFull: `黑名单已经有 ${most} 人，加不了更多。`,
});

/**
 * What a change to a running 红包's 黑名单 leaves as it is: of a 封票 one,
 * whoever submitted before (docs/judge-wake-design.md §5).
 */
const runningNote = (mode: FormState["mode"], sealed: boolean) =>
  mode === "timed_draw"
    ? "保存后马上生效。已经报名的人照常参加开奖。"
    : mode === "code"
      ? sealed
        ? "保存后马上生效。这个红包封票，已经提交过的人不受影响，还能继续提交。"
        : "保存后马上生效。已经领到的和待结算的照常发放。"
      : "保存后马上生效。已经领到的人不受影响。";

/** The setting in 更多设置, after 领取范围. */
export function BlockedFields({
  form,
  update,
  errorOf,
  opened,
  over,
  sealed,
  scopeUsers,
  batch,
}: {
  form: FormState;
  update: Update;
  errorOf: ErrorOf;
  /** Open, or timed to open. */
  opened: boolean;
  /** Ended or archived: only who is in it. */
  over: boolean;
  /** 封票 and not over. */
  sealed: boolean;
  /** 指定的人 as saved, IDs and all. */
  scopeUsers?: ClaimScope["users"];
  /** 批量导入, opened from the setting's heading. */
  batch: { open: boolean; onClose: () => void };
}) {
  const by = useContext(LockedBy);
  const draw = form.mode === "timed_draw";
  // Its range is fixed by now: someone named in it may still be blocked.
  const named = opened && !over ? blockedAndNamed(form, scopeUsers).length : 0;
  return (
    <div className="flex flex-col gap-2">
      <PeopleField
        id="hb-blocked-user"
        people={form.blocked}
        onChange={(blocked) => update((current) => ({ ...current, blocked }))}
        limit={most}
        words={wordsOf(draw)}
        error={errorOf("hb-blocked-user")}
        batch={batch}
        readOnly={over}
      />
      <Reveal show={named > 0}>
        <p className="text-xs text-warning">
          {draw
            ? `“指定的人”里有 ${named} 人也在黑名单里，这些人不能报名。红包页上的报名范围仍然写着他们。`
            : `“指定的人”里有 ${named} 人也在黑名单里，这些人不能领。红包页上的领取范围仍然写着他们。`}
        </p>
      </Reveal>
      {opened && !over && by === "opened" && (
        <p className="text-xs text-ink-3">{runningNote(form.mode, sealed)}</p>
      )}
      {over && <LockNote>红包已经结束，黑名单不能再修改。</LockNote>}
    </div>
  );
}
