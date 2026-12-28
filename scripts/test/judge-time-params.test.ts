import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  copyFormOf,
  emptyForm,
  type FormState,
} from "../../apps/web/src/components/hongbao-form/form-state";
import {
  judgeIssuesOf,
  paramsLineOf,
  triedHongbao,
} from "../../apps/web/src/components/hongbao-form/judge-issues";
import {
  earlyWords,
  nextTime,
  timesSet,
  withTimes,
} from "../../apps/web/src/components/hongbao-form/row-times";
import { localInput, localTime } from "../../apps/web/src/lib/local-time";
import {
  type CommandOptions,
  checkCommand,
  simulateCommand,
  testCommand,
} from "../../kit/cli/index.mjs";
import type { ParamDeclaration } from "../../kit/judge";
import {
  optionLines,
  PARAM_LIMITS,
  paramLine,
  paramsCommitment,
  paramValues,
  readParams,
  splitParams,
} from "../../kit/runtime/index.mjs";
import {
  emptyActivityInput,
  type JudgeDeclarations,
  type ManagedActivity,
} from "../../packages/contracts/src/index";

// The 时间 params (docs/judge-wake-design.md §7): what a declaration may say,
// what a value may be, what check() is told of the 红包's own times, and what
// the 发红包 form does with them.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A whole minute: 2026-12-28 20:00 in Shanghai. */
const AT = Date.UTC(2026, 11, 28, 12);

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function listOf(value: unknown): ParamDeclaration[] {
  const read = readParams(value);
  if ("problems" in read) throw new Error(read.problems.join("；"));
  return read.list;
}
const problemsOf = (value: unknown) => {
  const read = readParams(value);
  return "problems" in read ? read.problems.join("；") : "";
};
const problemOf = (list: ParamDeclaration[], given: unknown) => {
  const read = paramValues(list, given);
  return "problems" in read ? read.problems.map((item) => item.message) : [];
};

const TIME = { key: "at", label: "开奖时间", type: "time" };
const ROUNDS = {
  key: "rounds",
  label: "回合",
  type: "table",
  minRows: 1,
  maxRows: 5,
  columns: [
    { key: "question", label: "题目", type: "text", maxLength: 80 },
    { key: "closesAt", label: "收答案到", type: "time" },
    { key: "note", label: "备注", type: "text", required: false },
  ],
};

describe("a 时间 param", () => {
  it("is declared alone or as one column of a table, with nothing about when", () => {
    expect(listOf([TIME, { ...ROUNDS, revealAtEnd: true }])).toMatchObject([
      TIME,
      { key: "rounds", revealAtEnd: true },
    ]);
    expect(problemsOf([{ ...TIME, default: AT }])).toContain(
      "时间不能写 default，由发红包的人自己填",
    );
    for (const limit of ["min", "max", "step"])
      expect(problemsOf([{ ...TIME, [limit]: AT }])).toContain(
        `时间不能写 ${limit}，先后、早晚写在 check 里`,
      );
    const [question, closesAt] = ROUNDS.columns;
    expect(
      problemsOf([{ ...ROUNDS, columns: [question, { ...closesAt, min: 1 }] }]),
    ).toContain("时间不能写 min");
    expect(
      problemsOf([
        {
          ...ROUNDS,
          columns: [closesAt, { key: "opensAt", label: "开始", type: "time" }],
        },
      ]),
    ).toContain("columns 里的时间最多一列");
  });

  it("is whole minutes in ms from 2000 to 2100, null when optional and not filled", () => {
    const list = listOf([TIME]);
    expect(paramValues(list, { at: AT })).toEqual({ values: { at: AT } });
    for (const at of [PARAM_LIMITS.timeFrom, PARAM_LIMITS.timeUntil - MINUTE])
      expect(problemOf(list, { at })).toEqual([]);
    for (const at of [PARAM_LIMITS.timeFrom - MINUTE, PARAM_LIMITS.timeUntil])
      expect(problemOf(list, { at })).toEqual([
        "开奖时间要在 2000–2100 年之间",
      ]);
    expect(problemOf(list, { at: AT + 1 })).toEqual([
      "开奖时间要精确到分钟，秒和毫秒是 0",
    ]);
    expect(problemOf(list, { at: "2026-12-28T20:00" })).toEqual([
      "开奖时间要是时间（毫秒整数）",
    ]);
    expect(problemOf(list, {})).toEqual(["请填写开奖时间"]);
    expect(paramValues(listOf([{ ...TIME, required: false }]), {})).toEqual({
      values: { at: null },
    });
  });

  it("may be left null in a table's default, for the sender to fill", () => {
    const rows = [{ question: null, closesAt: null, note: null }];
    const list = listOf([{ ...ROUNDS, default: rows }]);
    expect(list[0]).toMatchObject({ default: rows });
    // As an empty cell of a required column always is.
    expect(problemOf(list, {})).toEqual(problemOf(list, { rounds: rows }));
    expect(problemOf(list, { rounds: rows })[0]).toBe("请填写第 1 行的题目");
    expect(
      problemOf(list, { rounds: [{ question: "几点", closesAt: null }] }),
    ).toEqual(["请填写第 1 行的收答案到"]);
    // Null says so; a cell the default leaves out is still a mistake.
    expect(
      problemsOf([{ ...ROUNDS, default: [{ question: "几点" }] }]),
    ).toContain("default 不在范围里");
  });

  it("cannot be set by an option, whose tables may leave cells to fill", () => {
    const choice = (set: Record<string, unknown>) => ({
      key: "way",
      label: "玩法",
      type: "choice",
      default: "a",
      options: [
        { value: "a", label: "甲" },
        { value: "b", label: "乙", set },
      ],
    });
    expect(problemsOf([choice({ at: AT }), TIME])).toContain("不能改时间 at");
    expect(
      problemsOf([
        choice({ rounds: [{ question: "几点", closesAt: null, note: null }] }),
        ROUNDS,
      ]),
    ).toBe("");
  });

  it("is named 时间 where a 判定器's params are listed, and commits as its number", () => {
    const list = listOf([{ ...TIME, revealAtEnd: true }, ROUNDS]);
    expect(paramLine(list[0] as ParamDeclaration)).toContain("时间");
    expect(
      optionLines(list[1] as ParamDeclaration, list).join("\n") +
        paramLine(list[1] as ParamDeclaration),
    ).toContain("收答案到");
    const values = {
      at: AT,
      rounds: [{ question: "几点", closesAt: AT, note: null }],
    };
    const { shown, secret } = splitParams(list, values);
    expect(shown).toEqual({ rounds: values.rounds });
    expect(secret).toEqual({ at: AT });
    expect(paramsCommitment(secret, "ab")).toBe(
      paramsCommitment({ at: AT }, "ab"),
    );
  });
});

/** check() that lets a time through only between opening and the deadline. */
const CODE = `export const params = [{ key: "at", label: "开奖时间", type: "time" }];
export function check(params, hongbao) {
  return params.at >= hongbao.openedAt && params.at <= hongbao.endsAt
    ? []
    : [{ key: "at", message: "开奖要在开放和截止之间：" + hongbao.openedAt + "–" + hongbao.endsAt }];
}
export function explain(params, hongbao) {
  return { summary: ["开 " + hongbao.openedAt] };
}
export function judge(submission, tools) {
  return { add: 1, message: "好" };
}
`;

function kit(files: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), "hb-time-"));
  made.push(dir);
  for (const [name, content] of Object.entries(files))
    writeFileSync(
      join(dir, name),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  return dir;
}
async function run<T extends { exitCode: number }>(
  command: (options: CommandOptions) => Promise<T>,
  options: Omit<CommandOptions, "print">,
) {
  const lines: string[] = [];
  const result = await command({
    ...options,
    print: (line) => lines.push(line),
  });
  return { exitCode: result.exitCode, text: lines.join("\n") };
}

describe("check() in the kit", () => {
  const tests = (at: number) => ({
    params: { at },
    tests: [
      {
        name: "领到",
        input: "好",
        now: "2026-12-28T20:00:00+08:00",
        hongbao: {
          openedAt: "2026-12-28T19:00:00+08:00",
          endsAt: "2026-12-28T21:00:00+08:00",
        },
        expect: { pending: 1 },
      },
    ],
  });

  it("is told a test's openedAt and endsAt by npm test and npm run check", async () => {
    const good = kit({ "judge.js": CODE, "tests.json": tests(AT) });
    expect(await run(testCommand, { dir: good })).toMatchObject({
      exitCode: 0,
    });
    expect(await run(checkCommand, { dir: good })).toMatchObject({
      exitCode: 0,
    });
    const late = kit({ "judge.js": CODE, "tests.json": tests(AT + DAY) });
    const refused = await run(testCommand, { dir: late });
    expect(refused.exitCode).not.toBe(0);
    expect(refused.text).toContain(
      `开奖要在开放和截止之间：${AT - HOUR}–${AT + HOUR}`,
    );
  });

  it("is told a simulated 红包's", async () => {
    const simulation = (at: number) => ({
      params: { at },
      hongbao: {
        total: 100,
        openedAt: "2026-12-28T19:00:00+08:00",
        endsAt: "2026-12-28T21:00:00+08:00",
      },
      submissions: [
        { who: "小明", input: "好", at: "2026-12-28T20:00:00+08:00" },
      ],
    });
    const lines = async (at: number) =>
      run(simulateCommand, {
        dir: kit({ "judge.js": CODE, "simulate.json": simulation(at) }),
      });
    expect(await lines(AT)).toMatchObject({ exitCode: 0 });
    expect((await lines(AT + DAY)).text).toContain(
      `开奖要在开放和截止之间：${AT - HOUR}–${AT + HOUR}`,
    );
  });
});

const declarations = (params: ParamDeclaration[]): JudgeDeclarations => ({
  meta: null,
  params,
  hongbao: null,
  check: true,
});

function formWith(params: Record<string, unknown>): FormState {
  const form = emptyForm(AT);
  return {
    ...form,
    mode: "code",
    judge: { ...form.judge, judgeId: "j", params },
  };
}

describe("时间 params in the 发红包 form", () => {
  it("reads datetime-local in this device's zone, and back", () => {
    expect(localTime(localInput(AT))).toBe(AT);
    expect(localTime("")).toBeNull();
    expect(new Date(localTime("2026-12-28T20:00") ?? 0).getHours()).toBe(20);
  });

  it("asks check() about the opening as filled in, never as counted from now", () => {
    const form = formWith({});
    const asked = triedHongbao(form, null);
    expect(asked).toMatchObject({ deadline: { after: DAY } });
    expect(asked).not.toHaveProperty("opensAt");
    expect(triedHongbao(form, null, undefined, AT)).toMatchObject({
      opensAt: AT,
      deadline: { after: DAY },
    });
    const until = (at: string) =>
      triedHongbao(
        { ...form, timing: { ...form.timing, kind: "at", at } },
        null,
      );
    expect(until(localInput(AT))).toMatchObject({ deadline: { at: AT } });
    // Not typed yet: none is said.
    expect(until("")).not.toHaveProperty("deadline");
  });

  it("says a time as one in 参数's strip", () => {
    const line = paramsLineOf(declarations(listOf([TIME])), { at: AT });
    expect(line).toMatch(/^开奖时间 .*\d\d:\d\d$/);
    expect(line).not.toContain(String(AT));
  });

  it("marks what check() said, a draft saving with it, not the site's own rules", () => {
    const list = declarations(listOf([TIME]));
    const said = [{ key: "at", message: "要在截止之前" }];
    expect(judgeIssuesOf(formWith({ at: AT }), list, said)).toContainEqual({
      field: "hb-param-at",
      message: "要在截止之前",
      checked: true,
    });
    expect(judgeIssuesOf(formWith({ at: null }), list, said)).toContainEqual({
      field: "hb-param-at",
      message: "请填写开奖时间",
    });
  });

  it("再发一个 drops what was 结束后公开 and leaves the times to fill in", () => {
    const sent = {
      id: "a",
      status: "ended",
      participationMode: "code",
      config: {
        ...emptyActivityInput(),
        title: "定时答题",
        money: { mode: "code", totalAmount: "1.00", count: 1 },
        judge: {
          code: "x",
          tests: "",
          judgeId: "j",
          params: {
            at: AT,
            rounds: [{ question: "几点", closesAt: AT, note: "快" }],
            answers: [{ answer: "八点", at: AT }],
          },
        },
      },
    } as unknown as ManagedActivity;
    const shown = listOf([
      TIME,
      ROUNDS,
      {
        key: "answers",
        label: "答案",
        type: "table",
        revealAtEnd: true,
        columns: [
          { key: "answer", label: "答案", type: "text" },
          { key: "at", label: "时间", type: "time" },
        ],
      },
    ]).filter((item) => !("revealAtEnd" in item && item.revealAtEnd));
    expect(copyFormOf(sent, shown).judge.params).toEqual({
      at: null,
      rounds: [{ question: "几点", closesAt: null, note: "快" }],
    });
  });
});

describe("a table's times going on below", () => {
  const rowsAt = (...times: (number | null)[]) =>
    times.map((at, index) => ({ at, question: `第 ${index + 1} 题` }));
  const times = (rows: { at?: unknown }[]) => rows.map(({ at }) => at);

  it("fills those still empty, the first two's gap after the row above", () => {
    const rows = rowsAt(AT, AT + 90 * MINUTE, null, null);
    expect(timesSet(rows, "at")).toBe(true);
    const filled = withTimes(rows, "at");
    expect(times(filled)).toEqual([
      AT,
      AT + 90 * MINUTE,
      AT + 180 * MINUTE,
      AT + 270 * MINUTE,
    ]);
    expect(filled[2]?.question).toBe("第 3 题");
    // One there is never moved: they go on from it.
    expect(
      times(withTimes(rowsAt(AT, AT + HOUR, null, AT + DAY, null), "at")),
    ).toEqual([AT, AT + HOUR, AT + 2 * HOUR, AT + DAY, AT + DAY + HOUR]);
  });

  it("waits for two times that say how the rest go", () => {
    // The year 0202 on its way to 2027 is no time yet.
    const typing = Date.UTC(202, 0, 1);
    for (const [first, second] of [
      [AT, null],
      [null, AT],
      [AT, AT],
      [AT + HOUR, AT],
      [typing, AT],
    ] as const) {
      const rows = rowsAt(first, second, null);
      expect(timesSet(rows, "at")).toBe(false);
      expect(withTimes(rows, "at")).toEqual(rows);
    }
  });

  it("leaves empty what the site would not take", () => {
    const last = PARAM_LIMITS.timeUntil - DAY;
    expect(
      times(withTimes(rowsAt(last - DAY, last, null, null), "at")),
    ).toEqual([last - DAY, last, null, null]);
    expect(nextTime(rowsAt(last - DAY, last), "at")).toBeNull();
    expect(nextTime(rowsAt(last - DAY, last - MINUTE), "at")).toBe(
      last + DAY - 2 * MINUTE,
    );
  });

  it("goes on from the last two there as a row is added", () => {
    expect(nextTime(rowsAt(), "at")).toBeNull();
    expect(nextTime(rowsAt(AT), "at")).toBeNull();
    expect(nextTime(rowsAt(AT, AT + HOUR, AT + DAY), "at")).toBe(
      AT + 2 * DAY - HOUR,
    );
    // The place of one left empty stays free.
    expect(nextTime(rowsAt(AT, AT + HOUR, null), "at")).toBe(AT + 3 * HOUR);
    // Two an odd way apart: still a whole minute.
    expect(nextTime(rowsAt(AT, null, AT + 3 * MINUTE), "at")).toBe(
      AT + 5 * MINUTE,
    );
    expect(nextTime(rowsAt(AT + HOUR, AT), "at")).toBeNull();
  });

  it("counts between the moments, across 夏令时 too", () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = "America/New_York";
      const at = (text: string) => localTime(text) ?? 0;
      // The clocks go on an hour in the night of 2027-03-14.
      const rows = rowsAt(at("2027-03-12T20:00"), at("2027-03-13T20:00"), null);
      const third = withTimes(rows, "at")[2]?.at ?? 0;
      expect(third - (rows[1]?.at ?? 0)).toBe(DAY);
      expect(localInput(third)).toBe("2027-03-14T21:00");
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("says under one not later than the row above that it is not", () => {
    const rows = rowsAt(AT, AT + HOUR, AT + HOUR, AT, null, AT);
    expect(rows.map((_, index) => earlyWords(rows, index, "at"))).toEqual([
      null,
      null,
      "和上一行一样",
      "比上一行早",
      null,
      null,
    ]);
  });
});
