// A 代码判定红包's code as kept (activity_code): judge.js, tests.json and
// the draft's deployed versions encrypted like 口令, the prompt and 每份至少
// beside them; from opening its sealed seed and the code's state
// (docs/programmable-hongbao-design.md).
import {
  amountToMinor,
  type JudgeHooks,
  type JudgeInput,
  type JudgeNetworkEntry,
  type JudgeVersions,
  type LdcMoney,
} from "@hb/contracts";
import { eq, getTableColumns } from "drizzle-orm";
import type { HookName } from "../../../../kit/judge";
import {
  resolveBackend,
  resolveHookNetwork,
  resolveNetwork,
} from "../../../../kit/runtime/index.mjs";
import { ActivityError } from "../activities/errors";
import { databaseNow } from "../activities/lifecycle";
import { createDb } from "../db/client";
import { activityCode } from "../db/schema";
import type { ApiBindings } from "../env";
import { decryptString, encryptString, sha256Hex } from "../security/crypto";
import { draftVersionsOf, ownJudge, renameStatement } from "./judges";
import { saveKeysStatement, versionDeclarations } from "./keys";
import { JUDGE_PROTOCOL } from "./sandbox";
import type { FetchRecord } from "./session";
import { borrowedVersion } from "./square";

/**
 * Its row without the code, the tests and the versions kept: those are
 * large (judge.js up to 256 KB, tests.json often more) and read where they
 * are used (judgeTexts), not with every claim and public read
 * (docs/programmable-hongbao-design.md §3, 热点).
 */
const {
  codeCiphertext: _code,
  testsCiphertext: _tests,
  versionsCiphertext: _versions,
  ...lightColumns
} = getTableColumns(activityCode);

export type JudgeRow = Omit<
  typeof activityCode.$inferSelect,
  "codeCiphertext" | "testsCiphertext" | "versionsCiphertext"
>;

/** What each encrypted part is bound to. */
export const judgeData = (
  activityId: string,
  part:
    | "code"
    | "tests"
    | "seed"
    | "state"
    | "versions"
    | "fetches"
    | "params"
    | "params-salt"
    | "setup"
    | "ledger"
    | "player"
    | "keys"
    | "event",
) => `judge:${activityId}:${part}`;

/** The fingerprint (judge.js) and the tests' digest: SHA-256 of the text. */
export const textDigest = sha256Hex;

export function findJudgeRow(
  env: ApiBindings,
  activityId: string,
): Promise<JudgeRow | undefined> {
  return createDb(env.DB)
    .select(lightColumns)
    .from(activityCode)
    .where(eq(activityCode.activityId, activityId))
    .get();
}

const codes = new Map<string, string>();

/**
 * An opened 红包's judge.js: read and decrypted once per isolate, as it
 * never changes once open.
 */
export async function codeOf(env: ApiBindings, row: JudgeRow) {
  const cached = codes.get(row.activityId);
  if (cached !== undefined) return cached;
  const code = await readCode(env, row.activityId);
  codes.set(row.activityId, code);
  return code;
}

/** judge.js as kept, decrypted: read on its own (a draft's may change). */
export async function readCode(env: ApiBindings, activityId: string) {
  const row = await env.DB.prepare(
    "SELECT code_ciphertext AS code FROM activity_code WHERE activity_id = ?",
  )
    .bind(activityId)
    .first<{ code: string }>();
  if (!row) throw new Error("JUDGE_ROW_MISSING");
  return decryptString(row.code, env, judgeData(activityId, "code"));
}

/** The params its sender filled (docs/judge-square-design.md §3), or none. */
export async function readParams(env: ApiBindings, row: JudgeRow) {
  if (row.paramsCiphertext === null) return undefined;
  return JSON.parse(
    await decryptString(
      row.paramsCiphertext,
      env,
      judgeData(row.activityId, "params"),
    ),
  ) as Record<string, unknown>;
}

/**
 * The code, the tests and the prompt as the sender pasted them; the
 * 判定器 they are in (docs/judge-square-design.md §1) with its name and
 * versions, and the params filled. One from before 判定器 still shows the
 * versions it kept (until it is moved over, judges.ts).
 */
export async function readJudgeInput(
  env: ApiBindings,
  row: JudgeRow,
): Promise<JudgeInput> {
  const texts = await env.DB.prepare(
    `SELECT code_ciphertext AS code, tests_ciphertext AS tests,
      versions_ciphertext AS versions FROM activity_code WHERE activity_id = ?`,
  )
    .bind(row.activityId)
    .first<{ code: string; tests: string; versions: string | null }>();
  if (!texts) throw new Error("JUDGE_ROW_MISSING");
  const [code, tests, versions, params, judge] = await Promise.all([
    decryptString(texts.code, env, judgeData(row.activityId, "code")),
    decryptString(texts.tests, env, judgeData(row.activityId, "tests")),
    row.judgeId !== null
      ? draftVersionsOf(env, row.judgeId)
      : texts.versions === null
        ? null
        : decryptString(
            texts.versions,
            env,
            judgeData(row.activityId, "versions"),
          ).then((text) => JSON.parse(text) as JudgeVersions),
    readParams(env, row),
    row.judgeId === null
      ? null
      : env.DB.prepare(
          `SELECT j.name, j.description, j.author_id = a.author_id AS own
            FROM judges j JOIN activities a ON a.id = ?2 WHERE j.id = ?1`,
        )
          .bind(row.judgeId, row.activityId)
          .first<{ name: string; description: string; own: number }>(),
  ]);
  // Another's (§15.3): its version, never its tests nor its other versions.
  if (judge && judge.own !== 1 && row.judgeId !== null)
    return {
      prompt: row.prompt,
      code,
      tests: "",
      judgeId: row.judgeId,
      name: judge.name,
      description: judge.description,
      ...(row.judgeVersion !== null ? { version: row.judgeVersion } : {}),
      ...(row.networkAck !== null
        ? { networkAck: JSON.parse(row.networkAck) as string[] }
        : {}),
      ...(params === undefined ? {} : { params }),
    };
  return {
    prompt: row.prompt,
    code,
    tests,
    ...(versions === null ? {} : { versions }),
    ...(row.judgeId !== null && judge
      ? {
          judgeId: row.judgeId,
          name: judge.name,
          description: judge.description,
        }
      : {}),
    ...(params === undefined ? {} : { params }),
  };
}

/**
 * 换回 (§5): the code kept to go back to is the very version it names. The
 * numbers are the form's; only this can be checked here.
 */
async function encryptVersions(
  env: ApiBindings,
  activityId: string,
  versions: JudgeVersions | undefined,
) {
  if (!versions) return null;
  const { restore } = versions;
  if (
    restore &&
    versions.versions.find((version) => version.n === restore.n)
      ?.fingerprint !== (await textDigest(restore.code))
  )
    throw new ActivityError(
      400,
      "INVALID_ACTIVITY",
      `换回的代码和第 ${restore.n} 版不一样`,
    );
  return encryptString(
    JSON.stringify(versions),
    env,
    judgeData(activityId, "versions"),
  );
}

/**
 * A draft's code, saved with the rest of it: written over each time, as its
 * 口令 are. Opening fixes it (activity_code_update_guard). It names its
 * 判定器 (docs/judge-square-design.md §1) — the sender's own, whose name
 * and line are saved onto it as typed — and the version its code is there;
 * a draft from a page before 判定器 still keeps its versions itself.
 */
export async function saveJudgeStatements(
  env: ApiBindings,
  activityId: string,
  authorId: string,
  judge: JudgeInput,
  money: Extract<LdcMoney, { mode: "code" }>,
  now: number,
) {
  // Another's (§15.3): its version's code and tests, whatever was sent.
  const borrowed = judge.judgeId
    ? await borrowedVersion(
        env,
        activityId,
        authorId,
        judge.judgeId,
        judge.version,
      )
    : null;
  if (judge.judgeId && !borrowed) await ownJudge(env, judge.judgeId, authorId);
  const code = borrowed?.code ?? judge.code;
  const tests = borrowed?.tests ?? judge.tests;
  const [
    fingerprint,
    testsDigest,
    codeCiphertext,
    testsCiphertext,
    versionsCiphertext,
    paramsCiphertext,
  ] = await Promise.all([
    textDigest(code),
    textDigest(tests),
    encryptString(code, env, judgeData(activityId, "code")),
    encryptString(tests, env, judgeData(activityId, "tests")),
    judge.judgeId ? null : encryptVersions(env, activityId, judge.versions),
    judge.params === undefined
      ? null
      : encryptString(
          JSON.stringify(judge.params),
          env,
          judgeData(activityId, "params"),
        ),
  ]);
  // 密钥 typed (judge-key §3): checked against the version's own.
  const keys = judge.keys
    ? await saveKeysStatement(
        env,
        activityId,
        await versionDeclarations(env, judge.judgeId ?? null, fingerprint),
        judge.keys,
        now,
      )
    : null;
  return [
    ...(judge.judgeId && !borrowed && judge.name !== undefined
      ? [
          renameStatement(
            env,
            judge.judgeId,
            authorId,
            judge.name,
            judge.description ?? "",
          ),
        ]
      : []),
    env.DB.prepare(`INSERT INTO activity_code
    (activity_id, protocol, prompt, fingerprint, code_ciphertext, tests_ciphertext, tests_digest, min_each_minor,
      versions_ciphertext, judge_id, judge_version, params_ciphertext, network_ack, created_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
      (SELECT n FROM judge_versions WHERE judge_id = ?10 AND fingerprint = ?4), ?11, ?13, ?12, ?12)
    ON CONFLICT(activity_id) DO UPDATE SET protocol = excluded.protocol, prompt = excluded.prompt,
      fingerprint = excluded.fingerprint, code_ciphertext = excluded.code_ciphertext,
      tests_ciphertext = excluded.tests_ciphertext, tests_digest = excluded.tests_digest,
      min_each_minor = excluded.min_each_minor, versions_ciphertext = excluded.versions_ciphertext,
      judge_id = excluded.judge_id, judge_version = excluded.judge_version,
      params_ciphertext = excluded.params_ciphertext, network_ack = excluded.network_ack,
      updated_at = excluded.updated_at`).bind(
      activityId,
      JUDGE_PROTOCOL,
      judge.prompt.trim(),
      fingerprint,
      codeCiphertext,
      testsCiphertext,
      testsDigest,
      // Protocol 5 has no 每份至少: 0.01 (a draft from before keeps its own).
      money.minEach ? amountToMinor(money.minEach) : 1,
      versionsCiphertext,
      judge.judgeId ?? null,
      paramsCiphertext,
      now,
      borrowed && judge.networkAck ? JSON.stringify(judge.networkAck) : null,
    ),
    // After the activity_code row its version is read from.
    ...(keys ? [keys] : []),
  ];
}

/** A draft that is no longer 代码判定 drops its code. */
export function dropJudgeStatement(env: ApiBindings, activityId: string) {
  return env.DB.prepare("DELETE FROM activity_code WHERE activity_id = ?").bind(
    activityId,
  );
}

/**
 * Whether a saved draft holds this code, these tests and this prompt, and
 * (from 判定器 on) the same params.
 */
export async function sameJudge(
  env: ApiBindings,
  row: JudgeRow,
  judge: JudgeInput,
) {
  // Another's (§15.3) is held by its version: its tests are never sent.
  const sameCode =
    judge.version !== undefined
      ? row.judgeId === judge.judgeId && row.judgeVersion === judge.version
      : row.fingerprint === (await textDigest(judge.code)) &&
        row.testsDigest === (await textDigest(judge.tests));
  return (
    row.prompt === judge.prompt.trim() &&
    sameCode &&
    sameJson((await readParams(env, row)) ?? null, judge.params ?? null)
  );
}

/** JSON alike whatever order its keys were written in. */
function sameJson(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameJson(value, right[index]))
    );
  if (
    left !== null &&
    right !== null &&
    typeof left === "object" &&
    typeof right === "object"
  ) {
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every(
        (key) =>
          Object.hasOwn(right, key) &&
          sameJson(
            (left as Record<string, unknown>)[key],
            (right as Record<string, unknown>)[key],
          ),
      )
    );
  }
  return left === right;
}

/** A 红包's secret seed (64 hex digits), made as it opens. */
export function newSeed() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * What a 红包 written with hooks opened with (activity_code.hooks, docs/
 * judge-hooks-design.md §2, §3): which it has, the backend that may push to
 * it, and what each may ask online, params filled in. Fixed from opening.
 */
export type OpenedHooks = {
  names: HookName[];
  backend: string | null;
  network: Partial<Record<HookName, string[]>> | null;
  /** meta.pageOnly: played in its 附带网页 alone. */
  pageOnly?: true;
};

/** What an opening takes of the run its code opens with. */
export type OpeningExports = {
  /** Every address it may ask, or null without 联网. */
  network: string[] | null;
  /** Null when it is written with judge(). */
  hooks: OpenedHooks | null;
};

/** A 红包's addresses (activity_code.network), or null without network. */
export const networkOf = (row: Pick<JudgeRow, "network">) =>
  row.network === null ? null : (JSON.parse(row.network) as string[]);

export const hooksOf = (row: Pick<JudgeRow, "hooks">) =>
  row.hooks === null ? null : (JSON.parse(row.hooks) as OpenedHooks);

/**
 * What the code exports, as the run of this code and these tests on
 * `protocol` that passed found it (§9.2) — its 判定器 author's run, for
 * another's (judge-square §15.3) — each 地址参数 filled in from its params
 * (docs/judge-address-design.md §7). Read before the opening's batch: that
 * run does not change, and the batch's write guard holds the code it was
 * read for.
 */
export async function openingExports(
  env: ApiBindings,
  activityId: string,
  protocol: number,
  params: Record<string, unknown>,
): Promise<OpeningExports> {
  const run =
    await env.DB.prepare(`SELECT k.network, k.hooks FROM activity_code c
      JOIN activities a ON a.id = c.activity_id
      JOIN judge_checks k ON k.user_id = COALESCE((SELECT author_id FROM judges WHERE id = c.judge_id), a.author_id)
        AND k.protocol = ?2 AND k.fingerprint = c.fingerprint AND k.tests_digest = c.tests_digest AND k.passed = 1
    WHERE c.activity_id = ?1 ORDER BY k.created_at DESC LIMIT 1`)
      .bind(activityId, protocol)
      .first<{ network: string | null; hooks: string | null }>();
  const list = run?.network
    ? (JSON.parse(run.network) as JudgeNetworkEntry[])
    : null;
  const network = list ? resolveNetwork(list, params) : null;
  if (!run?.hooks) return { network, hooks: null };
  const { names, backend, only, pageOnly } = JSON.parse(
    run.hooks,
  ) as JudgeHooks;
  return {
    network,
    hooks: {
      names,
      backend: resolveBackend(backend, params),
      network: resolveHookNetwork(list, only, names, params),
      ...(pageOnly ? { pageOnly } : {}),
    },
  };
}

/**
 * Opening: the secret seed, sealed; its 封存值 is public from now on. The
 * 红包 takes the protocol it opens on (opening.ts codeOpeningRun) and what
 * its code exports (openingExports).
 */
export async function sealSeedStatement(
  env: ApiBindings,
  activityId: string,
  secret: string,
  commitment: string,
  protocol: number,
  { network, hooks }: OpeningExports,
  /** 封票 (docs/judge-wake-design.md §5): fixed from here on. */
  sealed = false,
) {
  return env.DB.prepare(`UPDATE activity_code SET seed_commitment = ?1, seed_ciphertext = ?2,
      protocol = ?4, network = ?5, sealed = ?6, hooks = ?7, updated_at = ${databaseNow}
    WHERE activity_id = ?3 AND seed_commitment IS NULL`).bind(
    commitment,
    await encryptString(secret, env, judgeData(activityId, "seed")),
    activityId,
    protocol,
    network ? JSON.stringify(network) : null,
    Number(sealed),
    hooks ? JSON.stringify(hooks) : null,
  );
}

/**
 * The requests and answers of a judgment, or of a 定时更新 (its `rowId` is
 * wakeFetches's), as the gateway kept them (联网, §9.4).
 */
export async function fetchesOf(
  env: ApiBindings,
  activityId: string,
  rowId: string,
  ciphertext: string | null,
): Promise<FetchRecord[]> {
  if (ciphertext === null) return [];
  return JSON.parse(
    await decryptString(
      ciphertext,
      env,
      `${judgeData(activityId, "fetches")}:${rowId}`,
    ),
  ) as FetchRecord[];
}

export async function readSeed(env: ApiBindings, row: JudgeRow) {
  if (!row.seedCiphertext) throw new Error("The code's seed is not sealed");
  return decryptString(
    row.seedCiphertext,
    env,
    judgeData(row.activityId, "seed"),
  );
}
