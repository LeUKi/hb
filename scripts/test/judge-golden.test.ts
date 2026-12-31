import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { GOLDEN_FILE, goldenAnswers } from "../judge-golden";

// 旧写法的标准答案 (docs/judge-hooks-design.md §1): a 判定器 written before
// the hooks is told, read and paid as it was, word for word.
it("answers a 判定器 of the old style as it did before the hooks", async () => {
  const golden = JSON.parse(readFileSync(GOLDEN_FILE, "utf8")) as Record<
    string,
    unknown
  >;
  const answers = await goldenAnswers();
  expect(Object.keys(answers)).toEqual(Object.keys(golden));
  for (const [part, wanted] of Object.entries(golden))
    expect(answers[part], part).toEqual(wanted);
}, 120_000);
