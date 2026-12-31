import {
  env,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import type { ActivityInput } from "@hb/contracts";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { createActivity } from "../src/activities/service";
import { app } from "../src/app";
import { judgeData } from "../src/judge/storage";
import { decryptString } from "../src/security/crypto";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import {
  type Actor,
  actor,
  bindings,
  check,
  coded,
  give,
  judgeSettings,
  origin,
  plus,
  settings,
} from "./code-fixtures";

// What tests of a 红包 written with hooks (docs/judge-hooks-design.md) share:
// one opened, joined, submitted to, its clock and its alarm.

export const MINUTE = 60_000;

/** What the code does as it opens; the rest of it is given. */
export const game = ({
  meta = "",
  open = "return { state: { joined: 0 }, view: { summary: '等人' }, notices: 2, timer: hongbao.openedAt + 90000 };",
  join = "return { state: { joined: state.joined + 1 }, players: [{ id: player.id, state: { joinedAt: now }, message: '进来了', announce: '进来了' }] };",
  timer = "return {};",
  does = [],
  submit = true,
  more = "",
}: {
  meta?: string;
  /** Null: without onHongbaoOpen. */
  open?: string | null;
  join?: string | null;
  timer?: string | null;
  /** onUserSubmit's answer to "do <n>", JS, one after another. */
  does?: string[];
  /** False: without onUserSubmit. */
  submit?: boolean;
  /** Other exports. */
  more?: string;
} = {}) => `export const meta = { name: "钩子", raise: true, ${meta} };
${open === null ? "" : `export function onHongbaoOpen({ now, params, hongbao, state, claims }) { ${open} }`}
${join === null ? "" : `export function onUserJoin({ now, player, input, hongbao, state }) { ${join} }`}
${submit ? "export " : ""}function onUserSubmit(given) {
  const { now, player, input, param, source, hongbao, state } = given;
  const [verb, ...rest] = input.split(" ");
  const mine = (write) => ({ players: [{ id: player.id, ...write }] });
  if (verb === "boom") throw new Error("炸了");
  if (verb === "add") return mine({ add: Number(rest[0]), message: "加了", state: { last: input } });
  if (verb === "cash") return mine({ settle: true, message: "拿走了" });
  if (verb === "do") return [${does.map((answer) => `() => (${answer})`).join(", ")}][Number(rest[0])]();
  if (verb === "end") return { end: true };
  return mine({ view: { summary: "收到", data: { now, player, input, param, source, unclaimed: hongbao.unclaimed, state } } });
}
${timer === null ? "" : `export function onHongbaoTimer({ now, players, state, hongbao }) { ${timer} }`}
${more}
`;

export let admin: Actor;
export let author: Actor;
/** How far the clock is ahead of the machine's: alarms are run by hand. */
export const clock = { ahead: 0 };
const opened: string[] = [];

/** Registers what every test of a file needs: the site on, an author with 🐟. */
export function hookStage() {
  beforeEach(async () => {
    clock.ahead = 0;
    const real = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => real() + clock.ahead);
    admin = await actor();
    author = await actor();
    await settings({ hongbao_enabled: 1, raise_enabled: 1 });
    await judgeSettings({
      enabled: 1,
      hooks_level: 3,
      network_enabled: 1,
      daily_deploy_limit_plus: 100,
      daily_open_limit_plus: 100,
    });
    await plus(author);
    await give(admin, author, "50.00");
  });

  afterEach(async () => {
    for (const id of opened.splice(0))
      await runInDurableObject(object(id), async (_instance, state) => {
        await state.storage.deleteAlarm();
      });
    vi.restoreAllMocks();
  });
}

export const object = (id: string) =>
  env.ACTIVITY_DO.get(env.ACTIVITY_DO.idFromName(id));
export const alarmAt = (id: string) =>
  runInDurableObject(object(id), (_instance, state) =>
    state.storage.getAlarm(),
  );
/** The alarm, as its time coming would run it. */
export const alarm = (id: string) => runDurableObjectAlarm(object(id));

export function post(user: Actor, path: string, body: unknown) {
  return app.request(
    `${origin}${path}`,
    {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: user.cookie,
        "X-CSRF-Token": user.csrf,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    bindings,
  );
}

export const TESTS = JSON.stringify({
  tests: [
    {
      name: "加",
      hook: "onUserSubmit",
      who: "小明",
      input: "add 10",
      players: { 小明: {} },
      expect: { player: { pending: 10 } },
    },
  ],
});

export async function draft(
  parts: Parameters<typeof game>[0] = {},
  extra: Partial<ActivityInput> = {},
  totalAmount = "1.00",
  tests = TESTS,
) {
  const code = game(parts);
  const { body } = await check(author, code, tests, { name: "钩子" });
  expect(
    [
      body.check.declarationProblems ?? [],
      body.check.testsProblem ?? body.check.loadProblem ?? [],
      body.check.tests.map((test) => test.problem ?? []),
    ].flat(2),
  ).toEqual([]);
  expect(body.check).toMatchObject({ passed: true });
  return createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: {
      ...coded(
        { totalAmount },
        {
          code,
          tests,
          judgeId: body.check.judge?.id,
          version: body.check.judge?.version,
        },
      ),
      allowRaise: true,
      ...extra,
    } as ActivityInput,
  });
}

export const opens = (saved: { id: string; version: number }) =>
  post(author, `/api/me/activities/${saved.id}/open`, {
    version: saved.version,
  });

export async function open(...given: Parameters<typeof draft>) {
  const saved = await draft(...given);
  const response = await opens(saved);
  expect(response.status).toBe(200);
  opened.push(saved.id);
  return saved.id;
}

export const code = (id: string) =>
  env.DB.prepare("SELECT * FROM activity_code WHERE activity_id = ?")
    .bind(id)
    .first<Record<string, unknown>>() as Promise<Record<string, unknown>>;
export const activityRow = (id: string) =>
  env.DB.prepare(
    "SELECT opened_at AS openedAt, deadline, ended_at AS endedAt, end_reason AS endReason FROM activities WHERE id = ?",
  )
    .bind(id)
    .first<{
      openedAt: number;
      deadline: number;
      endedAt: number | null;
      endReason: string | null;
    }>() as Promise<{
    openedAt: number;
    deadline: number;
    endedAt: number | null;
    endReason: string | null;
  }>;
export const timers = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT user_id AS userId, kind, key, due_at AS dueAt, tries, title, message, enabled FROM judge_timers WHERE activity_id = ? ORDER BY kind, user_id, due_at",
    )
      .bind(id)
      .all<{ dueAt: number } & Record<string, unknown>>()
  ).results;
export const opening = async (id: string) =>
  JSON.parse(
    await decryptString(
      String((await code(id)).setup_ciphertext),
      env,
      judgeData(id, "setup"),
    ),
  );

export type Answer = {
  status: number;
  error?: { code: string; message: string };
  body: Record<string, unknown>;
};

export async function claim(
  id: string,
  user: Actor,
  body: Record<string, unknown>,
): Promise<Answer> {
  const submissionId = String(body.submissionId ?? crypto.randomUUID());
  await advanceAttemptCooldown(env.DB, user.id, submissionId);
  const response = await post(user, `/api/activities/${id}/claim`, {
    participationMode: "code",
    ...body,
    submissionId,
  });
  const answer = (await response.json()) as Record<string, unknown>;
  return {
    status: response.status,
    body: answer,
    ...(answer.error ? { error: answer.error as Answer["error"] } : {}),
  };
}
export const join = (
  id: string,
  user: Actor,
  more: Record<string, unknown> = {},
) => claim(id, user, { join: true, ...more });
export const submit = (
  id: string,
  user: Actor,
  input: string,
  more: Record<string, unknown> = {},
) => claim(id, user, { input, ...more });
export const said = (answer: Answer) => ({
  status: answer.status,
  code: answer.error?.code,
});
export const uid = (user: Actor) => Number(user.externalId);

export const people = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT user_id AS userId, judged, pending_minor AS pending, settled_minor AS settled, link, notice, told_last AS toldLast FROM code_judge_people WHERE activity_id = ? ORDER BY first_at, rowid",
    )
      .bind(id)
      .all()
  ).results;
export const stateOf = async (id: string) => {
  const kept = (await code(id)).state_ciphertext;
  return kept === null
    ? null
    : JSON.parse(
        await decryptString(String(kept), env, judgeData(id, "state")),
      );
};
/** Up to the whole minute a time asked for comes due at. */
export const minute = (at: number) => Math.ceil(at / MINUTE) * MINUTE;
