import {
  CLAIM_SCOPE_LIMITS,
  levelsText,
  scopeSentence,
  TRUST_LEVEL_MIN,
  TRUST_LEVEL_NAMES,
} from "@hb/contracts";
import { UserCheck, Users } from "lucide-react";
import { ChoiceCards, Field, ToggleCards } from "../ui/field";
import { Reveal } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import type { ErrorOf, Update } from "./fields";
import type { FormState, ScopeForm } from "./form-state";
import { PeopleField, type PeopleWords } from "./people-field";

// 领取范围 (docs/claim-scope-design.md §5): everyone, or limited by name
// and/or by 等级, either letting someone in — the sentence under it says so.

/** Lv0–Lv4, each with LINUX DO's name for it. */
const levelOptions = TRUST_LEVEL_NAMES.map((name, index) => ({
  value: TRUST_LEVEL_MIN + index,
  title: `Lv${TRUST_LEVEL_MIN + index}`,
  description: name,
}));

/**
 * The 领取范围 in a line: the step's summary and its line to 更多设置.
 * `withBlocked`: how many are on 黑名单 after it, while the step is not
 * locked (docs/claim-blocklist-design.md §4).
 */
export function scopeLine(form: FormState, withBlocked = false) {
  const name = form.mode === "timed_draw" ? "报名范围" : "领取范围";
  const blocked =
    withBlocked && form.blocked.length > 0
      ? ` · 黑名单 ${form.blocked.length} 人`
      : "";
  const { scope } = form;
  if (!scope.limited) return `${name}：所有人${blocked}`;
  const parts = [
    ...(scope.levels.length > 0 ? [levelsText(scope.levels)] : []),
    ...(scope.users.length > 0 ? [`指定的 ${scope.users.length} 人`] : []),
  ];
  return parts.length > 0
    ? `${name}：仅限 ${parts.join("或")}${blocked}`
    : `${name}：限定（还没选）${blocked}`;
}

/** 指定的人 in its own words. */
const namedWords: PeopleWords = {
  label: "指定的人",
  hint: `填 LINUX DO 用户名，最多 ${CLAIM_SCOPE_LIMITS.users} 人。`,
  full: `最多指定 ${CLAIM_SCOPE_LIMITS.users} 人。`,
  unknown: "这个人还没来过本站，等对方登录时按用户名认出来。",
  unknownChip: "还没来过本站，登录时按用户名认出来",
  batchTitle: "批量添加指定的人",
  batchUnknown: (count) =>
    `灰色的 ${count} 人还没来过本站，等对方登录时按用户名认出来。`,
  batchRoom: (room, over) =>
    `最多指定 ${CLAIM_SCOPE_LIMITS.users} 人，只能再加 ${room} 人，后面 ${over} 人加不进去。`,
  batchFull: `已经指定了 ${CLAIM_SCOPE_LIMITS.users} 人，加不了更多。`,
};

/** The setting in 更多设置: 所有人, or 限定 to 指定的人 and/or by 等级. */
export function ScopeFields({
  form,
  update,
  errorOf,
}: {
  form: FormState;
  update: Update;
  errorOf: ErrorOf;
}) {
  const draw = form.mode === "timed_draw";
  const verb = draw ? "报名" : "领";
  const { scope } = form;
  const set = (change: Partial<ScopeForm>) =>
    update((current) => ({
      ...current,
      scope: { ...current.scope, ...change },
    }));
  const levelsError = errorOf("hb-scope-levels");
  const missing = errorOf("hb-scope");
  const sentence =
    scope.levels.length > 0 || scope.users.length > 0
      ? scopeSentence(
          {
            ...(scope.levels.length > 0 ? { levels: scope.levels } : {}),
            users: scope.users,
          },
          verb,
        )
      : null;
  return (
    <div className="grid gap-4">
      <ChoiceCards
        label={draw ? "报名范围" : "领取范围"}
        value={scope.limited ? "limited" : "all"}
        onChange={(value) => set({ limited: value === "limited" })}
        options={[
          {
            value: "all",
            title: "所有人",
            description: `谁都能${verb}`,
            icon: Users,
          },
          {
            value: "limited",
            title: "限定",
            description: "指定的人，或按等级",
            icon: UserCheck,
          },
        ]}
      />
      <Reveal show={scope.limited}>
        <div id="hb-scope" tabIndex={-1} className="grid gap-4 outline-none">
          {/* 指定的人 first: sending to someone in particular is the usual case. */}
          <PeopleField
            id="hb-scope-user"
            people={scope.users}
            onChange={(users) => set({ users })}
            limit={CLAIM_SCOPE_LIMITS.users}
            words={namedWords}
            error={errorOf("hb-scope-user")}
          />
          {/* Any of Lv0–Lv4; none picked, not by level. */}
          <div id="hb-scope-levels" tabIndex={-1} className="outline-none">
            <Field
              label="等级"
              hint="LINUX DO 信任等级，可以多选。"
              error={levelsError}
            >
              <ToggleCards
                label="等级"
                values={scope.levels}
                options={levelOptions}
                onChange={(levels) => set({ levels })}
                invalid={Boolean(levelsError)}
              />
            </Field>
          </div>
          {/* Both parts: “或”, said plainly, so nobody reads it as “and”.
              Nothing picked yet (限定 starts so) is the next step, not a
              mistake: said the same, quietly; the step outside marks it. */}
          <Reveal show={sentence !== null || Boolean(missing)}>
            {/* A fill box: the callout's squircle, as 参数's summary
                (04 §8; sweep 2026-11-21). */}
            <Squircle radius={radius.callout}>
              <p className="bg-fill px-3 py-2 text-sm text-ink-2">
                {missing ?? sentence}
              </p>
            </Squircle>
          </Reveal>
        </div>
      </Reveal>
    </div>
  );
}
