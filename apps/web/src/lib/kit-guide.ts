import skill from "../../../../kit/.claude/skills/hongbao-judge/SKILL.md?raw";

// What the help pages say from the kit's own words (docs/kit-guide-design.md
// §3, §8): the lines between two marks in the Skill, the same in
// kit/AGENTS.md (a test holds them).

const marked = (name: string) =>
  skill
    .slice(
      skill.indexOf("\n", skill.indexOf(`<!-- ${name}：`)) + 1,
      skill.indexOf(`<!-- ${name}到这里 -->`),
    )
    .trim();

export const keyPoints = marked("要点");

/** A marked table's rows, its header left out; cells keep their own marks. */
const rowsOf = (name: string) =>
  marked(name)
    .split("\n")
    .slice(2) // the header and its rule
    .map((line) =>
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim()),
    );

/** 先想玩法: what to settle first, and what it decides. */
export const questions = rowsOf("先想玩法").map(([ask = "", decides = ""]) => ({
  ask,
  decides,
}));

/** 红包的一生: each time in it, and the function run then. */
export const moments = rowsOf("红包的一生").map(
  ([when = "", happens = "", hooks = "", use = ""]) => ({
    when,
    happens,
    hooks,
    use,
  }),
);

/** 两个真的玩法, one after the other: what each does at each time. */
export const games = ["矿洞夺宝", "得寸进尺"].map((name, index) => ({
  name,
  lines: rowsOf("两个真的玩法")
    .map((cells) => ({ when: cells[0] ?? "", does: cells[index + 1] ?? "" }))
    .filter(({ does }) => does !== "不用写"),
}));

/** 按需要挑能力: an effect, what makes it, what to know, an example's name. */
export const abilities = rowsOf("按需要挑能力").map(
  ([effect = "", use = "", know = "", example = ""]) => ({
    effect,
    use,
    know,
    example: /^`(.+)`$/.exec(example)?.[1] ?? null,
  }),
);

const LEAD = "先按需求选一种。";
/** What to pick first, said above the table of 选做法. */
export const approachLead = skill
  .slice(skill.indexOf(LEAD) + LEAD.length, skill.indexOf("<!-- 选做法："))
  .trim();

/** 选做法, one way a row. */
export const approaches = rowsOf("选做法").map(
  ([need = "", name = "", write = "", cost = "", read = ""]) => ({
    need,
    name,
    write,
    cost,
    read,
  }),
);

/** The tables as lines of a prompt. */
export const guideLines = {
  questions: questions
    .map(({ ask, decides }) => `- ${ask}（决定${decides}）`)
    .join("\n"),
  moments: moments
    .map(
      ({ when, happens, hooks, use }) =>
        `- ${when}：${happens}。${hooks.includes("`") ? `执行 ${hooks}。常用来做：` : `${hooks}，`}${use}`,
    )
    .join("\n"),
  abilities: abilities
    .map(
      ({ effect, use, know, example }) =>
        `- ${effect}：${use}。${know}${example ? `。例子 examples/${example}` : ""}`,
    )
    .join("\n"),
  approaches: approaches
    .map(
      (row) =>
        `- ${row.need}：${row.name}。要写：${row.write}。费用：${row.cost}。接着读：${row.read}`,
    )
    .join("\n"),
};
