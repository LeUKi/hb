// 代码判定红包 (docs/programmable-hongbao-design.md): what the forms and the
// API agree on about a sender's code. What the code itself is given and
// returns is kit/judge.d.ts.
import { z } from "zod";
import type {
  HongbaoRules,
  HookName,
  Json,
  Meta,
  ParamDeclaration,
  ParamProblem,
  Params,
} from "../../../kit/judge";
import type { PublicUserProfile } from "./profile";

/** 协议第三版 (docs/judge-square-design.md §3, §4), as kit/judge.d.ts has them. */
export type {
  HongbaoRules as JudgeHongbaoRules,
  HookName as JudgeHookName,
  Meta as JudgeMeta,
  ParamDeclaration as JudgeParam,
  ParamProblem as JudgeParamProblem,
  Params as JudgeParams,
};

/**
 * One entry of a 判定器's `network` (§9; docs/judge-address-design.md §2,
 * §12.2): an address prefix, `{ param }`, the 地址参数 its sender fills
 * in, or `{ url, token }`, an address that takes the site's token.
 */
export type JudgeNetworkEntry =
  | string
  | { param: string }
  | { url: string; token?: true };
export const judgeNetworkSchema = z
  .array(
    z.union([
      z.string().max(200),
      z.strictObject({ param: z.string().min(1).max(32) }),
      z.strictObject({
        url: z.string().max(200),
        token: z.literal(true).optional(),
      }),
    ]),
  )
  .min(1)
  .max(3);

/**
 * judge.js's `form` (docs/judge-wake-design.md §7.2): its author's own page,
 * the one place a sender fills the params. `plain` once offered the site's own
 * fields beside it: still taken from a judge.js, and the site no longer reads
 * it (2026-12-29).
 */
export type JudgeForm = { page: string; plain: boolean };

/**
 * What a judge.js written with hooks exports of them
 * (docs/judge-hooks-design.md §3): their names; the site that may push to
 * it, a `{ param }` an 地址参数 its sender fills in; and for each entry of
 * its `network` the hooks that may ask it, null for all; and meta.pageOnly.
 */
export type JudgeHooks = {
  names: HookName[];
  backend: string | { param: string } | null;
  only: (HookName[] | null)[];
  pageOnly?: true;
};

/** What a v3 judge.js exports besides judge, as its deploy read it. */
export type JudgeDeclarations = {
  meta: Meta | null;
  params: ParamDeclaration[];
  hongbao: HongbaoRules | null;
  /** It exports check(params, hongbao). */
  check: boolean;
  /** v4: it exports setup(params, hongbao); absent from a v3 run. */
  setup?: boolean;
  /** It exports explain(params, hongbao) (§3.3); absent before it was read. */
  explain?: boolean;
  /**
   * It exports wake(input, tools) (docs/judge-wake-design.md §1): only then
   * does the wakeAt it writes count; absent before it was read.
   */
  wake?: boolean;
  /** Null for none; absent before it was read, the same. */
  form?: JudgeForm | null;
  /** Written with hooks; absent when written with judge(), wake() and setup(). */
  hooks?: JudgeHooks;
};

/**
 * The protocol code is run on now (§4.7, §9; docs/judge-square-design.md
 * §5; docs/judge-page-design.md §2): v2 is v1 with 联网, v3 is v2 with
 * params, v4 is v3 with view, announce, end and setup(), v5 has no shares:
 * each person's pending, settled once (docs/multi-prize-design.md). An
 * opened 红包 keeps the one it opened with.
 */
export const JUDGE_PROTOCOL = 5;
/**
 * The oldest protocol a 红包 still opens on: code whose tests passed on it
 * opens on the newest protocol they passed on, as it was run; code last
 * run on an older one runs again first (free, a rerun). From 5 there are
 * no shares, so a 旧判定器 (on 4 or before) runs its tests on 5 first
 * (docs/multi-prize-design.md §3.6).
 */
export const JUDGE_OLDEST_PROTOCOL = 5;

export const JUDGE_LIMITS = {
  promptCharacters: 40,
  codeBytes: 256 * 1024,
  testsBytes: 256 * 1024,
  tests: 200,
  inputCharacters: 200,
  messageCharacters: 100,
  stateBytes: 64 * 1024,
  /** Deployed versions a draft keeps (§5 换回). */
  versions: 10,
  /** wake()'s others (docs/judge-wake-design.md §1), and one's message. */
  wakeOthers: 500,
  wakeMessageCharacters: 200,
  /** wake()s one 红包 runs. */
  wakes: 500,
  /** 微通知 a 判定器 may ask a newcomer to set aside. */
  notices: 20,
} as const;

const characters = (value: string) => Array.from(value).length;
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

const codeSchema = z
  .string()
  .refine((value) => value.trim() !== "", "请粘贴代码")
  .refine(
    (value) => bytes(value) <= JUDGE_LIMITS.codeBytes,
    `代码超过 ${JUDGE_LIMITS.codeBytes / 1024} KB`,
  );
const testsSchema = z
  .string()
  .refine(
    (value) => bytes(value) <= JUDGE_LIMITS.testsBytes,
    `测试超过 ${JUDGE_LIMITS.testsBytes / 1024} KB`,
  );

const fingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * 版本 and 换回 (docs/programmable-hongbao-design.md §5): each new code a
 * draft deploys is 第 n 版, numbered by the form in the order deployed; a
 * code pasted back keeps its number. Kept with the code, encrypted.
 */
export const judgeVersionsSchema = z
  .strictObject({
    /** The number the next new version takes. */
    next: z.number().int().min(1),
    /** The latest deployed versions, at most ten. */
    versions: z
      .array(
        z.strictObject({
          n: z.number().int().min(1),
          fingerprint: fingerprintSchema,
          /** When it was deployed. */
          at: z.iso.datetime(),
          /** The tests.json it last ran, so a draft opened again knows. */
          testsDigest: fingerprintSchema,
          /** Those tests all passed. */
          passed: z.boolean(),
          /** The protocol that run was on; absent: 1. */
          protocol: z.number().int().min(1).max(JUDGE_PROTOCOL).optional(),
          /** 联网 (§9): the addresses that run read from the code. */
          network: judgeNetworkSchema.optional(),
          /** 撤回 (judge-square §17): it opens no 红包. */
          withdrawn: z.literal(true).optional(),
        }),
      )
      .max(JUDGE_LIMITS.versions),
    /**
     * 换回: the latest version whose tests all passed, with its code, while
     * the code is another.
     */
    restore: z
      .strictObject({ n: z.number().int().min(1), code: codeSchema })
      .optional(),
  })
  .superRefine((value, context) => {
    const numbers = new Set(value.versions.map((version) => version.n));
    const fingerprints = new Set(
      value.versions.map((version) => version.fingerprint),
    );
    if (
      numbers.size !== value.versions.length ||
      fingerprints.size !== value.versions.length ||
      value.versions.some((version) => version.n >= value.next)
    )
      context.addIssue({
        code: "custom",
        path: ["versions"],
        message: "版本号不对",
      });
    if (
      value.restore &&
      !value.versions.some(
        (version) => version.n === value.restore?.n && version.passed,
      )
    )
      context.addIssue({
        code: "custom",
        path: ["restore"],
        message: "只能换回测试全过的版本",
      });
  });
export type JudgeVersions = z.infer<typeof judgeVersionsSchema>;

/** 判定器's name and line (docs/judge-square-design.md §1, §14.4). */
export const JUDGE_NAME_LIMITS = { name: 20, description: 60 } as const;
export const judgeNameSchema = z
  .string()
  .trim()
  .refine((value) => value !== "", "先给判定器起个名字")
  .refine(
    (value) => characters(value) <= JUDGE_NAME_LIMITS.name,
    `名字最多 ${JUDGE_NAME_LIMITS.name} 个字`,
  );
export const judgeDescriptionSchema = z
  .string()
  .trim()
  .refine(
    (value) => characters(value) <= JUDGE_NAME_LIMITS.description,
    `说明最多 ${JUDGE_NAME_LIMITS.description} 个字`,
  );

/**
 * 公告 and 过时 (docs/judge-square-design.md §20): its author's words to
 * those who send 红包 with it, and whether they still keep it up. Set on
 * the platform, not in the code: no deploy, no version.
 */
export const JUDGE_NOTICE_MAX = 200;
export const judgeNoticeSchema = z.strictObject({
  /** Empty: no 公告. */
  notice: z
    .string()
    .trim()
    .refine(
      (value) => characters(value) <= JUDGE_NOTICE_MAX,
      `公告最多 ${JUDGE_NOTICE_MAX} 个字`,
    ),
  outdated: z.boolean(),
});
export type JudgeNoticeInput = z.infer<typeof judgeNoticeSchema>;
/** A 公告 as shown: its words, and when they last changed. */
export type JudgeNotice = { text: string; at: string };

/** The params a sender filled (§3): checked against the version it opens with. */
const paramsSchema = z
  .record(z.string(), z.unknown())
  .refine(
    (value) => bytes(JSON.stringify(value)) <= 16 * 1024,
    "参数一共最多 16 KB",
  );

/** Step 3 of 发红包 (代码): the prompt, judge.js and tests.json as pasted. */
export const judgeInputSchema = z.strictObject({
  prompt: z
    .string()
    .trim()
    .refine(
      (value) => characters(value) <= JUDGE_LIMITS.promptCharacters,
      `领取时的提示最多 ${JUDGE_LIMITS.promptCharacters} 个字`,
    ),
  code: codeSchema,
  tests: testsSchema,
  /**
   * A draft's deployed versions: its 判定器's, back in its sender's own read
   * (a draft no longer keeps its own; sent back, they are not read).
   */
  versions: judgeVersionsSchema.optional(),
  /**
   * 判定器 (docs/judge-square-design.md §1): the one this code is deployed
   * into or picked from; its name and line as typed, saved onto it.
   */
  judgeId: z.uuid().optional(),
  name: judgeNameSchema.optional(),
  description: judgeDescriptionSchema.optional(),
  /** The params filled (§3); checked against its version at opening. */
  params: paramsSchema.optional(),
  /**
   * 密钥 typed (docs/judge-key-design.md §3): kept apart, encrypted, never
   * sent back; one left out stays as it was.
   */
  keys: z
    .record(z.string().max(32), z.string().max(500))
    .refine((value) => Object.keys(value).length <= 3, "密钥最多 3 项")
    .optional(),
  /**
   * Another's 判定器 picked from the 广场 (§15.3): the version used. Its
   * code and tests come from that version; the tests are never sent here,
   * nor read back.
   */
  version: z.number().int().positive().optional(),
  /**
   * 联网 (§7): the addresses its sender confirmed (这个判定器会联网), and
   * the site that pushes to it (docs/judge-hooks-design.md §3).
   */
  networkAck: z.array(z.string().max(200)).max(4).optional(),
});
export type JudgeInput = z.infer<typeof judgeInputSchema>;

/**
 * Another's 判定器 a draft uses (§15.4), as its sender's form shows it:
 * whose, whether it is still in the 广场 or taken down, a newer version
 * others use, and what the draft's version declares.
 */
export type JudgeSource = {
  author: JudgePerson;
  featured: boolean;
  bySiteOwner: boolean;
  /** 基于 @作者: whose it was copied from. */
  basedOn: string | null;
  listed: boolean;
  takenDown: boolean;
  newer: number | null;
  declarations: JudgeDeclarations | null;
  network: JudgeNetworkEntry[] | null;
};

/**
 * 部署 (§5): the code and tests to run, saved or not, into a 判定器
 * (docs/judge-square-design.md §1): one of the sender's, or a new one by
 * this name.
 */
export const judgeCheckInputSchema = z.strictObject({
  code: codeSchema,
  tests: testsSchema,
  judge: z
    .union([
      z.strictObject({ id: z.uuid() }),
      z.strictObject({
        name: judgeNameSchema,
        description: judgeDescriptionSchema.optional(),
        /** 复制一份来改 (§8): the 判定器 it was copied from. */
        basedOn: z.uuid().optional(),
        /** Made with these (§16.1); else 结束后公开 and not in the 广场. */
        codePublic: z.enum(["ended", "always"]).optional(),
        listing: z
          .strictObject({ listed: z.boolean(), featurable: z.boolean() })
          .optional(),
      }),
    ])
    .optional(),
});
export type JudgeCheckInput = z.infer<typeof judgeCheckInputSchema>;

/** What a claimant submits: one line, ends trimmed, 1–200 characters. */
export const judgeAnswerSchema = z
  .string()
  .trim()
  .refine((value) => !/[\r\n]/.test(value), "只能输入一行")
  .refine(
    (value) =>
      characters(value) >= 1 &&
      characters(value) <= JUDGE_LIMITS.inputCharacters,
    `请输入 1–${JUDGE_LIMITS.inputCharacters} 个字`,
  );

/** One test as the check ran it. */
export type JudgeTestOutcome = {
  name: string;
  passed: boolean;
  /** Why it did not pass: a differing field, or how the code failed. */
  problem?: string;
  /**
   * What the code answered and what was paid: `amount` paid, `asked` the
   * code's own number, `note` why they differ (null when they do not). No
   * `ok` when it stopped at a wake() (docs/judge-wake-design.md §8).
   */
  actual?: {
    ok?: boolean;
    amount?: number;
    asked?: number;
    note?: JudgeNote | null;
    message?: string;
    state?: unknown;
    /** Protocol 4: what everyone sees after it, its line in 动态, its end. */
    view?: unknown;
    announce?: string;
    end?: true;
    /**
     * A hook's (docs/judge-hooks-design.md §4): the person's part, by name
     * everyone else's, and what else it answered, as kit/judge.d.ts has it.
     */
    player?: unknown;
    people?: unknown;
    timer?: string;
    notices?: number;
    reveal?: unknown;
    refuse?: string;
    retryAfter?: number;
  };
  ms?: number;
};

/** 部署's result: the same rules as the kit's `npm run check`. */
export type JudgeCheck = {
  fingerprint: string;
  testsDigest: string;
  /** The protocol it ran on (JUDGE_PROTOCOL). */
  protocol: number;
  passed: boolean;
  /**
   * 联网 (§9): the addresses the code exports, as it will ask them; null
   * when it exports none.
   */
  network: JudgeNetworkEntry[] | null;
  /** What is wrong with them, or that 联网 is off: no pass. */
  networkProblems?: string[];
  /** 协议第三版: meta, params, hongbao and check, as declared. */
  declarations: JudgeDeclarations;
  /** What is wrong with them: no pass. */
  declarationProblems?: string[];
  /**
   * Said, though it passes: a text param that looks like a 密钥 in code
   * that goes online (docs/judge-key-design.md §0).
   */
  reminders?: string[];
  /** Found without running the code: imports, size. */
  problems: { line: number; message: string }[];
  /** tests.json itself: not JSON, or an entry the protocol does not have. */
  testsProblem?: string;
  /** The code would not load, or exports no judge. */
  loadProblem?: string;
  tests: JudgeTestOutcome[];
  /** Answers that differ between two runs: true randomness, no replay. */
  unstable: string[];
  slowestMs: number | null;
  checkedAt: string;
  /**
   * `deploy`: this sender's first run of this code, a new version made
   * into a 判定器; `rerun`: its tests again on a version deployed before,
   * which counts toward no limit shown.
   */
  kind: "deploy" | "rerun";
  /** New versions this sender may still deploy today (判定器设置). */
  deploysLeft: number;
  /**
   * The 判定器 it was deployed into (docs/judge-square-design.md §1): its
   * name, which version this code is, and its versions as a draft shows them.
   */
  judge?: {
    id: string;
    name: string;
    description: string;
    version: number;
    versions: JudgeVersions;
  };
};

/** One version of a sender's own 判定器 (docs/judge-square-design.md §1). */
export type MyJudgeVersion = {
  n: number;
  fingerprint: string;
  deployedAt: string;
  /** Its last run: when, on which protocol, of which tests, and how. */
  checkedAt: string;
  protocol: number;
  testsDigest: string;
  passed: boolean;
  network: JudgeNetworkEntry[] | null;
  declarations: JudgeDeclarations | null;
  /** 红包 opened with it. */
  opened: number;
  /** 撤回 (§17): when; it opens no 红包 after. */
  withdrawnAt: string | null;
};

/**
 * One's own 判定器 in the 广场 beside what others have (docs/judge-square-
 * design.md §17): `mine`, the newest version its author may open a 红包 with;
 * `others`, the one others use, null while there is none they may.
 */
export type OwnJudgeUse = {
  mine: number | null;
  others: number | null;
  /** `mine` is null for a 旧判定器's tests to run again on the new rules. */
  old?: true;
  /** No version of it opened a 红包 yet: the 广场 does not show it. */
  unseen?: true;
  /** 站长精选 is pinned (§23): others stay on it, whatever its author opens. */
  pinned?: true;
  /**
   * `mine` is written with hooks, and 判定器新写法 lets only the 站长 open
   * those (docs/judge-hooks-design.md §9): others stay where they are till
   * it is raised. With `mine` null, its author may not open it either.
   */
  held?: true;
};

/** A sender's own 判定器, as 我的判定器 lists it. */
export type MyJudge = {
  id: string;
  name: string;
  description: string;
  codePublic: "ended" | "always";
  createdAt: string;
  updatedAt: string;
  /**
   * The last version deployed; `old`, passed only on the old rules; `held`,
   * written with hooks its author may not open now (docs/judge-hooks-design.
   * md §9).
   */
  latest: {
    n: number;
    deployedAt: string;
    passed: boolean;
    old?: true;
    held?: true;
  } | null;
  /**
   * What its author opens a 红包 with: the newest version that passed and is
   * not withdrawn, on the current protocol, and as 判定器新写法 lets them,
   * while it has one.
   */
  usable: {
    n: number;
    declarations: JudgeDeclarations | null;
    network: JudgeNetworkEntry[] | null;
    /**
     * A 旧判定器 (docs/multi-prize-design.md §3.6): passed only on the old
     * rules; its tests run again on the new ones before it opens a 红包.
     */
    old?: true;
  } | null;
  /** 红包 opened with it, any version. */
  opened: number;
  /** 判定器广场 (docs/judge-square-design.md §8): in it now. */
  listed: boolean;
  /** 允许站长选入精选. */
  featurable: boolean;
  /** 站长撤下: when, and why. */
  takenDown: { at: string; reason: string } | null;
  /** The version 站长精选 has now, if it is in it (§9, §23). */
  featured: number | null;
  /** 站长精选 is pinned at that version, not on the newest (§23). */
  pinned?: true;
  /** 过时 and 公告 (§20), as its author set them. */
  outdated: boolean;
  notice: JudgeNotice | null;
  /**
   * In the 广场, beside what others have (§17); absent out of it, and in
   * the list when both use the same version.
   */
  uses?: OwnJudgeUse;
  /** Its numbers, as the 广场 shows them (§8). */
  stats: JudgeStats;
};

export type MyJudgeDetail = MyJudge & {
  versions: MyJudgeVersion[];
  /** The version others use in the 广场 (§15.3), if any. */
  publicN: number | null;
  /**
   * 在更新 (§17): publicN is a 旧判定器's, not usable, and others wait for
   * this newer version to open a 红包. Null while they may use publicN, and
   * where 站长精选 is pinned.
   */
  updating: number | null;
  /** The version 撤回 takes back (§17), if any. */
  withdrawable: number | null;
};

/**
 * A 判定器's numbers (§8 卡片): 红包 opened with it (not those the 站长
 * stopped), its judgments, and claims, worked out every few minutes.
 */
export type JudgeStats = { hongbao: number; judged: number; claimed: number };

/** Whoever made a 判定器, as the 广场 names them. */
export type JudgePerson = {
  username: string;
  displayName: string;
  avatarUrl: string | null;
};

/** A 判定器 as the 广场 lists it (§8 卡片, §15.4). */
export type SquareJudge = {
  id: string;
  name: string;
  description: string;
  author: JudgePerson;
  /** 复制一份来改 (§8): whose it was, and whether that one is in the 广场. */
  basedOn: (JudgePerson & { id: string; listed: boolean }) | null;
  /** In 站长精选 (§9). */
  featured: boolean;
  /** Made by the 站长: with basedOn, a 精选 改进后选入 (§9). */
  bySiteOwner: boolean;
  /**
   * The reader's own (§17): what keeps others off it (`old`, `updating`)
   * does not keep them. Absent when it is another's, or out of the 广场.
   */
  uses?: OwnJudgeUse;
  /** The version others use goes online (§7), or takes a backend's 事件. */
  network: boolean;
  /**
   * The 附带网页 the version others use carries (meta.page, docs/judge-
   * page-design.md §4): absent when none, or while its switch is off; under
   * the 地址参数 its sender fills (docs/judge-address-design.md §2).
   */
  page?: Meta["page"];
  /**
   * A 旧判定器 (docs/multi-prize-design.md §3.6): the version others use
   * passed only on the old rules (shares); not usable until its author
   * runs it again on the new ones.
   */
  old?: true;
  /**
   * 在更新 (§17): others may not use the version it has (`old`), and wait
   * for its author to open a 红包 with this newer one. Absent while they may
   * use the one it has, and where 站长精选 is pinned.
   */
  updating?: number;
  /** 过时 (§20): its author no longer keeps it up. */
  outdated?: true;
  /** 公告 (§20): its author's words to those who send 红包 with it. */
  notice?: JudgeNotice;
  stats: JudgeStats;
};

export type SquareJudgeList = {
  items: SquareJudge[];
  nextCursor: string | null;
};

/** One version of another's 判定器, as its page lists it (§8 版本). */
export type JudgePageVersion = {
  n: number;
  deployedAt: string;
  opened: number;
};

/**
 * 判定器页 for anyone it is open to (§8, §15.3): `version`, the one others
 * use, its code when public, and the versions that opened a 红包. To its
 * author `version`, `network` and `page` are of the newest that passed, what
 * 用它发红包 takes for them (§17.3).
 */
export type JudgePage = SquareJudge & {
  own: boolean;
  /** In the 广场 now. */
  listed: boolean;
  /** Code public all along (§2): what others see of it. */
  codePublic: "ended" | "always";
  version: {
    n: number;
    fingerprint: string;
    deployedAt: string;
    declarations: JudgeDeclarations | null;
    network: JudgeNetworkEntry[] | null;
    /** Only when its code is public. */
    code: string | null;
  } | null;
  versions: JudgePageVersion[];
  /** One's own, with no version others use yet. */
  onlyMine?: true;
  /** For the 站长 and its author only: taken down, when and why. */
  takenDown?: { at: string; reason: string };
};

/** 加入判定器广场 and 允许站长选入精选 (§8, §15.4). */
export const judgeListingSchema = z.strictObject({
  listed: z.boolean(),
  featurable: z.boolean(),
});
export type JudgeListingInput = z.infer<typeof judgeListingSchema>;

/** The 红包 a 判定器 is tried on (§3 check, §6 试一试), in 分. */
/**
 * The 红包 as filled in. From protocol 5 there are no shares: the code is
 * told the compatible count and 0.01 (docs/multi-prize-design.md §3.5),
 * whatever an older page sends.
 */
const triedHongbaoSchema = z.strictObject({
  title: z.string().max(100),
  total: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  count: z.number().int().min(1).max(1000).optional(),
  minEach: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  /**
   * A 三方积分红包 (docs/third-party-points-design.md §10): the code counts
   * its 最小单位 (step, in 分), as on a real claim.
   */
  points: z
    .strictObject({
      name: z.string().min(1).max(20),
      unit: z.string().min(1).max(20),
      step: z.number().int().positive().max(10_000_000_000),
      host: z.string().min(1).max(200),
    })
    .optional(),
  /**
   * When it opens and ends, for hongbao.openedAt and endsAt
   * (docs/judge-wake-design.md §7), as filled in rather than as counted, so
   * the same form asks the same: `opensAt` absent for 现在, the deadline a
   * time or so long after opening (ms). Absent from an older page: 7 days.
   */
  opensAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  deadline: z
    .union([
      z.strictObject({ at: z.number().int().positive() }),
      z.strictObject({ after: z.number().int().positive() }),
    ])
    .optional(),
});

/** check(params, hongbao) on a version (docs/judge-square-design.md §3). */
export const judgeParamsCheckSchema = z.strictObject({
  params: paramsSchema,
  hongbao: triedHongbaoSchema,
});
export type JudgeParamsCheckInput = z.infer<typeof judgeParamsCheckSchema>;
/** What it said, item by item; or that it failed (and why). */
export type JudgeParamsCheck =
  | { problems: ParamProblem[] }
  | { failure: string };

/**
 * 填表试算 (docs/judge-square-design.md §3.3): check() and explain() on the
 * params as a sender fills them — not their runs a day, at most so many a
 * minute.
 */
export const judgeParamsFillSchema = judgeParamsCheckSchema;
export type JudgeParamsFillInput = JudgeParamsCheckInput;
/** explain()'s lines: by param key, and a short summary. */
export type JudgeExplanation = {
  hints: Record<string, string>;
  warnings: Record<string, string>;
  summary: string[];
};
/**
 * What check() said (none when it has no check) and what explain() said
 * (null when it has none); or that one failed (and why).
 */
export type JudgeParamsFill =
  | { problems: ParamProblem[]; explanation: JudgeExplanation | null }
  | { failure: string };

/** 试一试 (§6): one judgment with these params, no money, no record. */
export const judgeTrySchema = z.strictObject({
  params: paramsSchema,
  hongbao: triedHongbaoSchema,
  input: judgeAnswerSchema,
});
export type JudgeTryInput = z.infer<typeof judgeTrySchema>;
export type JudgeTry =
  | { ok: true; amount: number; message?: string }
  /** `refused`: onUserJoin let them not take part, and why (新写法). */
  | { ok: false; refused?: true; message?: string }
  /**
   * Protocol 5 (docs/multi-prize-design.md §4.1): what it added for the
   * one trying (as moved, in 分) and whether it settled them.
   */
  | { judged: true; added: number; settled: boolean; message?: string }
  | { failure: "timeout" | "error"; detail: string };

/** 判定器页's settings (docs/judge-square-design.md §2, §14.4). */
export const updateJudgeSchema = z.strictObject({
  name: judgeNameSchema,
  description: judgeDescriptionSchema,
  /** Only ever from 结束后公开 to 一直公开. */
  codePublic: z.enum(["ended", "always"]),
});
export type UpdateJudgeInput = z.infer<typeof updateJudgeSchema>;

/** Why a claimant's share differs from what the code asked for. */
export type JudgeNote = "floor" | "cap" | "last";

/** A code-judged 红包's public side: the 代码 section of its page. */
export type PublicJudge = {
  protocol: number;
  prompt: string;
  /** Absent on a draft read by anyone but its sender: not fixed yet. */
  fingerprint?: string;
  /**
   * 联网 (§9): the addresses its code may ask, its 地址参数 filled in
   * (docs/judge-address-design.md §7); absent without network.
   */
  network?: string[];
  /**
   * The site whose 事件 it takes (docs/judge-hooks-design.md §3), an 地址参数
   * filled in; absent without one.
   */
  backend?: string;
  /** Those of them its sender filled in (地址参数), `backend` too. */
  networkFilled?: string[];
  /** Published at opening (null on a draft). */
  seedCommitment: string | null;
  /** How many times the code gave a verdict, paid or not (05 §3). */
  judged: number;
  /**
   * Protocol 5 (docs/multi-prize-design.md §4.1): 奖池还剩, the pool less
   * what was paid and everyone's pending; once opened.
   */
  unclaimed?: string;
  /** Protocol 5: it has ended and is settling everyone (结算中). */
  settling?: true;
  /**
   * Its code failed, so claims wait, and do not start again: five judgments
   * running, or (pausedByWake) one 到点执行 (docs/judge-wake-design.md §2.4).
   */
  paused?: true;
  pausedByWake?: true;
  /** 站长 stopped it. */
  stopped?: true;
  /** Once it is over: the code and the seed, to check the fingerprints. */
  code?: string;
  seed?: string;
  /**
   * Its 判定器 (docs/judge-square-design.md §10): name, version, whose.
   * Absent for one with none (sent before 判定器 and not read since).
   */
  judge?: {
    id: string;
    name: string;
    /** Its author's 一句说明: absent for none. */
    description?: string;
    version: number | null;
    author: { username: string; displayName: string };
    /** In the 广场 (its page opens to anyone): the name is a link. */
    listed: boolean;
    /** 站长精选 (§10): as chosen, or the 站长's copy of another's. */
    featured: boolean;
    bySiteOwner: boolean;
    basedOn: string | null;
    /** 过时 and 公告 (§20): its sender's page shows them to its sender. */
    outdated?: true;
    notice?: JudgeNotice;
  };
  /**
   * Its params from opening (§3): the ones everyone sees, as declared, of
   * the secret tables and lists the rows shown so far (partial), and once
   * it is over all of the secret ones too (marked).
   */
  params?: {
    param: ParamDeclaration;
    value: unknown;
    /**
     * A 结束后公开 table or list its code shows the first rows of so far
     * (reveal, docs/judge-wake-design.md §7.1): `value` is those, more may
     * follow.
     */
    partial?: true;
  }[];
  /** 保密参数 (§3): how many, their 封存值 from opening, the salt once over. */
  sealedParams?: { count: number; commitment: string; salt?: string };
  /**
   * 密钥 (docs/judge-key-design.md §4): that its sender filled them, and
   * where each goes; never what they are.
   */
  keys?: { label: string; to: string | null }[];
  /** Protocol 4: what everyone sees now, once its code wrote any. */
  view?: JudgeView;
  /** 动态 (protocol 4): how many lines in all, and the latest five. */
  announcements?: { total: number; latest: JudgeAnnouncement[] };
  /** Its code ended the 红包 (docs/judge-page-design.md §2 end). */
  endedByCode?: true;
  /**
   * 封票 (docs/judge-wake-design.md §5): until it ends not even its sender
   * sees what anyone submitted.
   */
  sealed?: true;
  /** When wake() runs next (§2), while one is waiting. */
  wakeAt?: string;
  /**
   * 微通知 a newcomer sets aside with their first submission (§4); absent
   * for none, while 微通知 or this kind is off, and once it is paused or
   * stopped.
   */
  notices?: number;
  /**
   * Written with hooks (docs/judge-hooks-design.md): it may tell someone
   * something, or offer them a reminder, with no `wakeAt` to come.
   */
  hooks?: true;
  /**
   * 参加 (docs/judge-hooks-design.md §2): its code exports onUserJoin, so
   * someone new takes part first, with nothing typed.
   */
  joins?: true;
  /** That is all of it: its code exports no onUserSubmit. */
  joinOnly?: true;
  /**
   * meta.pageOnly (§3): played in its 附带网页 alone. 开 opens that, and
   * nothing here asks for anything to be typed; without a page to open
   * (none, or stopped) as if it were not written.
   */
  pageOnly?: true;
};

/**
 * 参与名单 (docs/judge-wake-design.md §6): everyone judged, by when they
 * first were, for the 附带网页 (hb.people()). `id` is submission.user.id.
 */
export type JudgeRosterPerson = {
  id: number;
  name: string;
  avatar: string | null;
  /** Who sent the 红包, taking part in it. */
  sender?: true;
};
export type JudgePeoplePage = {
  items: JudgeRosterPerson[];
  /** For ?after=: where this page ends; the same given back when empty. */
  cursor: number;
  /** More after it now. */
  more: boolean;
};
export const JUDGE_PEOPLE_PAGE = 500;

/**
 * 409 JUDGE_NOTICES (docs/judge-wake-design.md §4), beside `error`: how
 * many 微通知 this 红包 asks them to set aside, how many of theirs may be
 * (7 days left or more, those already set aside for it among them), and
 * how many are missing.
 */
export type JudgeNoticesNeeded = {
  need: number;
  usable: number;
  missing: number;
};

/**
 * 公开数据 (docs/judge-page-design.md §2): what its code (or setup())
 * last wrote for everyone, guests too, and when. Neither part when it was
 * cleared. The later `at` is the newer: a read and a push each have one.
 */
export type JudgeView = { at: string; summary?: string; data?: Json };

/** One line in 动态: numbered from 0, who was judged, when, what it says. */
export type JudgeAnnouncement = {
  n: number;
  at: string;
  text: string;
  user: PublicUserProfile;
};

/** 动态 in full, newest first, twenty at a time. */
export type JudgeAnnouncementList = {
  items: JudgeAnnouncement[];
  total: number;
  nextCursor: string | null;
};

/**
 * 参与名单 · 挑战 (05 §7): one person the code has judged, public — how
 * many times and when last, never what they typed or what it said.
 */
export type JudgeChallenger = PublicUserProfile & {
  /** How many times the code judged them. */
  judged: number;
  /** Their latest judgment. */
  lastAt: string;
  /** One of those judgments was a share. */
  claimed: boolean;
};
/** The latest judged first, twenty at a time; `total`: how many people. */
export type JudgeChallengerList = {
  items: JudgeChallenger[];
  total: number;
  nextCursor: string | null;
};

/** 我的提交 (05 §3): one of the viewer's own judged submissions. */
export type MyJudgment = {
  /**
   * 第 N 次, from 1: theirs, or (by) the other person's, or (wake) which
   * 到点执行.
   */
  attempt: number;
  at: string;
  /**
   * 到点执行 (docs/judge-wake-design.md §3): no one's submission; message
   * is what it told them.
   */
  wake?: true;
  /** With `wake`, written with hooks: what it ran at. */
  hook?: JudgeRunHook;
  /**
   * A backend's doing: its onBackendEvent (`wake`), or what it submitted for
   * them (onBackendUserEvent). Its site.
   */
  host?: string;
  /**
   * 我的记录, protocol 5 (docs/multi-prize-design.md §4.1): someone else's
   * judgment that moved them (others), whose; message is what it told them.
   */
  by?: { name: string };
  /** What they typed, as the code got it; never on someone else's (by). */
  input?: string;
  /** 代码的回复, if it gave one. */
  message?: string;
  /** Paid: how much, as "0.30". */
  amount?: string;
  /** Paid, not what the code asked: 按上限发, 按每份至少发, 最后一份. */
  note?: JudgeNote;
  /**
   * Protocol 5 (docs/multi-prize-design.md §4.1): what it moved (signed),
   * their pending after, and whether it settled them.
   */
  moved?: { added: string; pending: string; settled: boolean };
  /**
   * 联网 (§9.4), once the 红包 is over: what each request of this judgment
   * got back — the site, the status and the body — never the request.
   */
  fetches?: JudgeFetchAnswer[];
};

/** One request's answer, as the person judged sees it once it is over. */
export type JudgeFetchAnswer = {
  host: string;
  status?: number;
  /** The body as UTF-8 text (64 KB at most). */
  response?: string;
  /** It failed: 超时, 连不上, 返回超过 64 KB. */
  error?: "timeout" | "unreachable" | "too-big";
};
export type MyJudgmentList = {
  /** Newest first, twenty at a time; their own and others' moves on them. */
  items: MyJudgment[];
  total: number;
  /** Their own judged submissions (第 N 次), of the total. */
  attempts: number;
  nextCursor: string | null;
};

/** A judgment the code failed (出错记录); nothing of it counted. */
export type CodeFailure = {
  at: string;
  kind: "threw" | "timeout" | "invalid" | "memory";
  detail: string;
  /** Whose submission it was; null for a run nobody submitted for (`hook`). */
  user: PublicUserProfile | null;
  hook?: JudgeRunHook;
  /** The site of the backend that pushed it, for them or for the 红包. */
  host?: string;
};
export type CodeFailureList = {
  /** The latest fifty, newest first. */
  items: CodeFailure[];
  failuresInRow: number;
  /** So many in a row pause claims. */
  failuresToPause: number;
  pausedAt: string | null;
};

/**
 * What a run nobody submitted for ran at, written with hooks (docs/judge-
 * hooks-design.md §1); a wake() has none.
 */
export type JudgeRunHook =
  | "onUserTimer"
  | "onHongbaoTimer"
  | "onHongbaoRaise"
  | "onHongbaoEnd"
  | "onBackendEvent";

/** 判定记录 (docs/judge-records-design.md): who, as the judgment saw them. */
export type JudgeRecordPerson = PublicUserProfile & {
  /** To open their whole record (§1.2). */
  id: string;
  /** 信任等级 when judged; null when not known. */
  level: number | null;
};

/**
 * One person besides the one judged whose amount a judgment moved, or
 * whom it settled (others[], docs/multi-prize-design.md §4.2).
 */
export type JudgeRecordOther = {
  name: string;
  /** As on the row itself; `amount` when settled with money. */
  moved: { added: string; pending: string; settled: boolean };
  amount?: string;
};

/**
 * One row of 判定记录 (§1.1): a judgment, a failure, and in one person's
 * whole record (§1.2) someone else's judgment that moved their amount.
 */
export type JudgeRecordRow =
  | {
      kind: "judged";
      at: string;
      user: JudgeRecordPerson;
      /** 第 N 次, from 1. */
      attempt: number;
      /** 参加 (onUserJoin): nothing typed, `input` is "". */
      join?: true;
      /** A backend submitted it for them (onBackendUserEvent): its site. */
      host?: string;
      /** Absent while its 红包 is 封票 and has not ended (judge-wake §5). */
      input?: string;
      claimed: boolean;
      /** Paid, as "0.50"; what the 判定器 gave when it was pulled in. */
      amount?: string;
      asked?: string;
      note?: JudgeNote;
      /**
       * Protocol 5 (docs/multi-prize-design.md §4.2): what it moved for the
       * one judged (signed) and their pending after (“+0.50 → 1.20”), and
       * whether it settled them.
       */
      moved?: { added: string; pending: string; settled: boolean };
      /** Protocol 5: whom else it moved or settled, in the code's order. */
      others?: JudgeRecordOther[];
      message?: string;
      /** Its line in 动态. */
      announce?: string;
      /** It ended the 红包. */
      ends?: true;
    }
  | {
      kind: "moved";
      at: string;
      /** Whose judgment it was, and which of theirs (第 N 次). */
      user: JudgeRecordPerson;
      attempt: number;
      moved: { added: string; pending: string; settled: boolean };
      amount?: string;
      /** What it told the one whose record this is. */
      message?: string;
    }
  | {
      /**
       * 到点执行 (docs/judge-wake-design.md §3): no one's submission. In
       * one person's record `moved`, `amount` and `message` are theirs and
       * `others` is absent.
       */
      kind: "wake";
      at: string;
      /**
       * Which, from 1, and when it was due. Written with hooks one that
       * failed has no number, but `id`.
       */
      n: number;
      id?: string;
      dueAt: string;
      hook?: JudgeRunHook;
      /** onBackendEvent: the site it came from. */
      host?: string;
      /** How many people's amount it moved, and how many it told by 微通知. */
      people: number;
      notified: number;
      /** The first ten it moved, in the code's order. */
      others?: JudgeRecordOther[];
      moved?: { added: string; pending: string; settled: boolean };
      amount?: string;
      message?: string;
      /**
       * 先公开几行 (§7.1), in the timeline: up to which row it showed of
       * each table or list it named, by the param's label.
       */
      reveal?: { label: string; rows: number }[];
      ends?: true;
      /**
       * It failed: nothing of it counted, and it paused the 红包 unless
       * `paused` is false (only with hooks).
       */
      failure?: CodeFailure["kind"];
      detail?: string;
      paused?: false;
    }
  | {
      kind: "failed";
      at: string;
      user: JudgeRecordPerson;
      /** A backend submitted it for them: its site. */
      host?: string;
      failure: CodeFailure["kind"];
      detail: string;
    };

/**
 * 时间线's 筛选: on the old rules shares and the rest (领到的, 没领到); from
 * protocol 5 what a judgment did to the one judged (加了金额, 扣了金额) and
 * those that settled anyone (结算).
 */
export type JudgeRecordFilter =
  | "all"
  | "claimed"
  | "unclaimed"
  | "added"
  | "deducted"
  | "settled"
  | "failed";

export type JudgeRecordList = {
  items: JudgeRecordRow[];
  nextCursor: string | null;
  /** One person's record: them, as 按人 has them; on its first page. */
  person?: JudgeRecordPeopleRow;
};

/** 判定记录 · 按人 (§1.2): one person, kept as they are judged. */
export type JudgeRecordPeopleRow = {
  /** `level`: their 信任等级 now. */
  user: JudgeRecordPerson;
  judged: number;
  /** Paid, as "0.50", if one judgment was a share. */
  amount?: string;
  /** Protocol 5 (§4.2): 待结算, as "1.20", while not settled. */
  pending?: string;
  /** Protocol 5: settled (with `amount`, or nothing: 结算 0). */
  settled?: true;
  lastAt: string;
};

export type JudgeRecordPeopleSort = "recent" | "most" | "claimed";

export type JudgeRecordPeople = {
  items: JudgeRecordPeopleRow[];
  nextCursor: string | null;
};

/** The numbers over it all (§1): 提交、提交的人、领到的人、出错. */
export type JudgeRecordFacts = {
  judged: number;
  people: number;
  claimedPeople: number;
  /** Paid in all but to the sender themselves (自领), as "1.20". */
  paid: string;
  /** The sender is one of claimedPeople, their share not in `paid`. */
  selfClaimed?: true;
  /** Protocol 5 (§4.2): everyone's pending together, as "1.20". */
  pending?: string;
  failed: number;
  /** 到点执行 that have run (docs/judge-wake-design.md §3). */
  wakes: number;
};

/**
 * 判定器设置 (redesign/07 §10, docs/programmable-hongbao-design.md §1, §5,
 * §7): 代码判定红包's switch, 每人每天最多开放几个, 每人每天部署几次 (new
 * versions only), each with another number for 🐟额 PLUS and the 站长, and
 * 每月判定器上限 (份).
 */
export const judgeSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  /** 代码判定联网 (§9.7): off, code that exports network neither deploys nor opens. */
  networkEnabled: z.boolean(),
  dailyOpenLimit: z.number().int().min(1).max(1000),
  dailyOpenLimitPlus: z.number().int().min(1).max(1000),
  dailyDeployLimit: z.number().int().min(1).max(1000),
  dailyDeployLimitPlus: z.number().int().min(1).max(1000),
  monthlyLimit: z.number().int().min(1).max(1_000_000),
  /**
   * 新写法 (docs/judge-hooks-design.md §9), who may use judge.js written
   * with hooks: 0 nobody, 1 the 站长, 2 the 站长 deploys them and everyone
   * opens 红包 with them, 3 everyone.
   */
  hooksLevel: z.number().int().min(0).max(3),
});
export type JudgeSettingsInput = z.infer<typeof judgeSettingsSchema>;

export const updateJudgeSettingsSchema = judgeSettingsSchema.extend({
  expectedVersion: z.number().int().positive(),
  /** A page from before it had one leaves it as it is. */
  hooksLevel: judgeSettingsSchema.shape.hooksLevel.optional(),
});
export type UpdateJudgeSettingsInput = z.infer<
  typeof updateJudgeSettingsSchema
>;

export type JudgeSettings = JudgeSettingsInput & {
  version: number;
  updatedAt: number;
};

/** One saved change, for “第 N 版 · 什么时候由谁修改”. */
export type JudgeSettingChange = {
  id: string;
  actorUserId: string;
  actorDisplayName: string;
  previousVersion: number;
  nextVersion: number;
  previous: JudgeSettingsInput;
  next: JudgeSettingsInput;
  createdAt: number;
};

/** 站长撤下 (§8, §15.4): a reason its author reads. */
export const judgeTakeDownSchema = z.strictObject({
  reason: z
    .string()
    .trim()
    .refine((value) => value !== "", "请写原因")
    .refine((value) => characters(value) <= 100, "原因最多 100 个字"),
});
export type JudgeTakeDownInput = z.infer<typeof judgeTakeDownSchema>;

/**
 * 停用后端 (docs/judge-hooks-design.md §3): a site a 判定器 listens to or
 * asks, by its address alone ("https://game.example.com").
 */
const backendOriginSchema = z
  .string()
  .trim()
  .max(300)
  .transform((value, context) => {
    let url: URL | null = null;
    try {
      url = new URL(value);
    } catch {}
    if (
      url?.protocol === "https:" &&
      url.port === "" &&
      url.username === "" &&
      url.password === ""
    )
      return url.origin;
    context.addIssue({
      code: "custom",
      message: "要写 https:// 开头的网址，比如 https://game.example.com",
    });
    return z.NEVER;
  });

export const JUDGE_BACKEND_REASON = 100;

/** By the 判定器's author, for their own only. */
export const judgeBackendStopSchema = z.strictObject({
  origin: backendOriginSchema,
});

/** By the 站长, for every 判定器; `hongbao`: the 红包 that use it too. */
export const adminJudgeBackendStopSchema = z.strictObject({
  origin: backendOriginSchema,
  reason: z
    .string()
    .trim()
    .refine((value) => value !== "", "请写原因")
    .refine(
      (value) => characters(value) <= JUDGE_BACKEND_REASON,
      `原因最多 ${JUDGE_BACKEND_REASON} 个字`,
    ),
  hongbao: z.boolean(),
});
export type AdminJudgeBackendStop = z.infer<typeof adminJudgeBackendStopSchema>;

/** A site a 判定器 of one's own uses, as its author sees and stops it. */
export type JudgeBackend = {
  origin: string;
  /** It pushes 事件 to them (`backend`), not only answers (`network`). */
  pushes: boolean;
  /** 还在进行的红包 of this 判定器 that use it. */
  hongbao: number;
  /**
   * None of its 公钥 is one it had before, in the last 7 days: when. Its own
   * doing, or its domain is somebody else's now.
   */
  keysReplacedAt?: number;
  /** 停用: by the 站长 (with why), or by its author, who may lift it. */
  stopped: { by: "site" | "author"; at: string; reason: string | null } | null;
};

/** 选入精选 (§9, §23): which 判定器; pinned at version `n`, else on its newest. */
export const judgeFeatureSchema = z.strictObject({
  judgeId: z.uuid(),
  n: z.number().int().positive().optional(),
});
export type JudgeFeatureInput = z.infer<typeof judgeFeatureSchema>;

/** 上移, 下移, 固定 at version `n` and 自动用最新版 on a 精选 row. */
export const judgeFeatureChangeSchema = z.union([
  z.strictObject({ move: z.enum(["up", "down"]) }),
  z.strictObject({ n: z.number().int().positive() }),
  z.strictObject({ follow: z.literal(true) }),
]);
export type JudgeFeatureChange = z.infer<typeof judgeFeatureChangeSchema>;

/** One 精选 row in 网站管理 (§15.4). */
export type AdminJudgeFeature = {
  judgeId: string;
  name: string;
  author: JudgePerson;
  bySiteOwner: boolean;
  basedOn: string | null;
  /** The version it has now: the one pinned, or the newest it follows. */
  n: number;
  pinned: boolean;
  /** Pinned: a newer version it would have by following. */
  newer: number | null;
  /**
   * Following: its author's newer version that passed and has not opened a
   * 红包 yet, which it moves on to once one opens.
   */
  waiting: number | null;
  /** The versions it may be pinned at, newest first. */
  versions: number[];
  /** Out of the 广场 (its author left it, or it was taken down): not shown. */
  listed: boolean;
};

/** One taken down (已撤下, §15.4). */
export type AdminTakenDownJudge = {
  judgeId: string;
  name: string;
  author: JudgePerson;
  reason: string;
  at: string;
};

export type AdminJudgeCuration = {
  features: AdminJudgeFeature[];
  takenDown: AdminTakenDownJudge[];
};

/**
 * 红包信息 (docs/judge-address-design.md §13.2): what a page's or a
 * service's own server reads at GET /api/hongbao/:id, anyone's to read.
 * Fields are only ever added; a draft says whose it is and its page, as
 * whoever has its link sees them, and no params: they may change.
 */
export type HongbaoInfo =
  | {
      id: string;
      status: "draft";
      sender: string;
      page: string | null;
      pageAt: string | null;
    }
  | {
      id: string;
      status: "active" | "ended";
      /** Its code failed (five judgments running, or a 到点执行): claims wait. */
      paused: boolean;
      /** Its sender's LINUX DO id. */
      sender: string;
      /** Its 判定器 and version; null for one with none. */
      judge: { id: string; version: number } | null;
      /** judge.js's fingerprint; null for one not 代码判定. */
      fingerprint: string | null;
      /**
       * Those everyone sees now; never a 密钥. 结束后公开 once over, but for
       * the rows its code shows already of a table or list, more of them
       * as it goes on (docs/judge-wake-design.md §7.1).
       */
      params: Record<string, unknown>;
      /**
       * Its money (§13.7, 2026-11-02): "LDC", or "🐟" for a 🐟额红包; the
       * whole pool, as "100.00"; and from protocol 5 奖池还剩 (the pool
       * less what was paid and everyone's 待结算), null before it.
       */
      /** "LDC", "🐟", or a 三方积分's unit (docs/third-party-points-design.md §10). */
      unit: string;
      /** 最小单位: "0.01" for LDC and 🐟; the amounts have its decimals. */
      step: string;
      /** A 三方积分红包's system; null for LDC and 🐟. */
      points: { name: string; unit: string; host: string } | null;
      pool: string;
      /**
       * How much of the pool 加注 put in since it opened (docs/
       * raise-design.md §10); null for a 模糊 one that does not say.
       */
      raised: string | null;
      /**
       * Its 加注 one by one, the last 20, oldest first: `n` counts from 1
       * and is never used twice; amount and units are null when 模糊. Null
       * for one that can never take any, so its pool stays as it opened —
       * the same from its opening on, whatever the site's switch says.
       */
      raises:
        | {
            n: number;
            username: string;
            amount: string | null;
            units: number | null;
            at: string;
          }[]
        | null;
      unclaimed: string | null;
      /**
       * pool, raised and unclaimed as whole numbers of 最小单位, as a judge
       * that declares meta.points counts them (分 for LDC and 🐟).
       */
      units: { pool: number; raised: number | null; unclaimed: number | null };
      /**
       * When it opened and when it ends (null: no deadline), ISO 8601 to the
       * millisecond: the judge's submission.hongbao.openedAt and endsAt,
       * parsed back.
       */
      openedAt: string;
      deadlineAt: string | null;
      /**
       * Its 附带网页 as its page shows it (2026-12-24), null for none, once
       * the 站长 stopped it and while the switch is off: a page's own
       * server tells by it whether a 红包 really carries it.
       */
      page: string | null;
      /**
       * When that address was put in (null: no page, or saved before this
       * was kept). Whoever has a 红包's link sees its page's address, opened
       * or not, and can put it in his own: of two with the same one, the
       * earlier is the one it was made for.
       */
      pageAt: string | null;
      /**
       * Its 领取范围 (2026-11-07), null for everyone: 信任等级 that may
       * claim and the people named, by their names now. Someone out of it is
       * refused before any judgment, so a game's own server turns them away
       * at the door (the page token's level and username), or the points
       * they win only fill the pool's ledger in its own books.
       */
      scope: { levels?: number[]; users?: { username: string }[] } | null;
    };
