// The sender's full records (JudgeRecords in judge.d.ts) back into what
// each judgment was given: the claims so far, the pool left and the state
// all follow from the judgments before it (from protocol 4, the first
// state from setup()'s), stepped on as the site did (scenario.mjs). From
// protocol 5 each person's pending and own state follow too, moved by each
// recorded answer as the site moved them (ledger.mjs).
import {
  advance,
  advanceLedger,
  nextSubmission,
  raiseScenario,
  startScenario,
  unitFieldsOf,
} from "./scenario.mjs";
import { LEDGER_PROTOCOL, readVerdict } from "./verdict.mjs";

/**
 * What a judgment's requests got (协议第 9 节), as a test writes its answers
 * (`fetch`): so a replay answers them as the site's gateway did.
 */
export function answersOf(judgment) {
  return (judgment.fetches ?? []).map((asked) =>
    asked.error
      ? { url: asked.url, method: asked.method, error: asked.error }
      : {
          url: asked.url,
          method: asked.method,
          status: asked.status,
          headers: asked.contentType
            ? { "content-type": asked.contentType }
            : {},
          text: asked.response ?? "",
        },
  );
}

/**
 * hongbao.unit, step and points as the site gave the code (protocol 5):
 * from the records, where the site writes them (🐟 and 三方积分 too, whose
 * amounts the records give in 最小单位); LDC's for a file from before it
 * did, or before protocol 5 (sweep 2026-11-21).
 */
export function unitsOfRecords(records) {
  const { hongbao } = records;
  if (records.protocol < LEDGER_PROTOCOL || typeof hongbao.unit !== "string")
    return unitFieldsOf(null);
  return {
    unit: hongbao.unit,
    step: hongbao.step,
    points: hongbao.points ?? null,
  };
}

/** Each judgment's submission, in order. */
export function submissionsOf(records) {
  const { hongbao } = records;
  const ledgered = records.protocol >= LEDGER_PROTOCOL;
  const scenario = startScenario({
    hongbao: {
      total: hongbao.total,
      ...(!ledgered ? { count: hongbao.count, minEach: hongbao.minEach } : {}),
      openedAt: hongbao.openedAt,
      endsAt: hongbao.endsAt,
      ...(ledgered ? { units: unitsOfRecords(records) } : {}),
    },
    hongbaoId: hongbao.id,
    secret: hongbao.seed,
    // 协议第三版: what the sender filled, the same for every judgment.
    ...(records.protocol >= 3 ? { params: records.params ?? {} } : {}),
    ...(records.setup && "state" in records.setup
      ? { state: records.setup.state ?? null }
      : {}),
    protocol: records.protocol,
  });
  // 加注 (protocol 5): each in the pool from the first judgment at its time
  // or after, as the site's times have it (raise-service.ts, batch.ts).
  const raises = [...(records.raises ?? [])];
  return records.judgments.map((judgment) => {
    while (raises.length > 0 && raises[0].at <= judgment.at)
      raiseScenario(scenario, raises.shift().amount);
    const submission = nextSubmission(scenario, {
      input: judgment.input,
      now: judgment.at,
      user: judgment.user,
      title: judgment.title,
      // 链接参数: the records file calls it link.
      param: judgment.link,
    });
    if (records.protocol >= LEDGER_PROTOCOL) {
      // The site kept only answers it took: read as it read them.
      const reading = readVerdict(
        judgment.verdict,
        submission.share,
        records.protocol,
      );
      if (!("error" in reading))
        advanceLedger(scenario, submission, reading, judgment.at);
      return submission;
    }
    // A share judged but never claimed (the 红包 ended first) is no claim.
    const claimed =
      judgment.claimedAt !== undefined && judgment.paid !== undefined;
    const { verdict } = judgment;
    advance(scenario, submission, {
      state:
        "state" in verdict
          ? { keep: false, value: verdict.state ?? null }
          : { keep: true },
      view:
        "view" in verdict
          ? { keep: false, value: verdict.view ?? null }
          : { keep: true },
      end: verdict.end === true,
      ...(claimed ? { paid: judgment.paid, at: judgment.claimedAt } : {}),
    });
    return submission;
  });
}
