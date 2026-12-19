import {
  type ActivityProofData,
  amountToMinor,
  DRAND_QUICKNET,
  drandRoundMatches,
  drawPlanV2,
  drawSeed,
  drawSeedV3,
  formatAmount,
  type ProofRaise,
  queueAmountsV2,
  queueCommitment,
  queueSeed,
  raiseCommitment,
  raiseHash,
  replayQueue,
  rosterHash,
} from "@hb/contracts";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { readResponse } from "./activities";

// 开奖证明 (docs/draw-proof-design.md): the browser redoes a v2 红包's random
// parts with the same code the server ran, from the data anyone can read,
// and the round from two drand nodes (their answers must agree). Version 3
// is one somebody raised (加注, docs/raise-design.md §6).

export type DrawData = Extract<ActivityProofData, { kind: "draw" }>;
export type QueueData = Extract<ActivityProofData, { kind: "queue" }>;

/** Cloudflare's drand node, and drand's own. */
export const DRAND_NODES = [
  "https://drand.cloudflare.com",
  "https://api.drand.sh",
] as const;

export const drandRoundUrl = (round: number, node: string = DRAND_NODES[0]) =>
  `${node}/${DRAND_QUICKNET.chainHash}/public/${round}`;

export const proofKey = (id: string) => ["activity-proof", id] as const;

/** 🎲's own name: a 限时开奖's 开奖数据, a queue's 发放数据. */
export function useDrawDataName(id: string | null) {
  const { data } = useQuery({
    queryKey: proofKey(id ?? ""),
    queryFn: () => readProofData(id ?? ""),
    enabled: false,
  });
  return data?.kind === "queue" ? "发放数据" : "开奖数据";
}

export async function readProofData(id: string, signal?: AbortSignal) {
  return readResponse<ActivityProofData>(
    await api.api.activities[":id"].proof.$get(
      { param: { id } },
      { init: { signal, cache: "no-store" } },
    ),
  );
}

const same = (left: unknown, right: unknown) =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * A version this code can redo. Another is newer than the page (one left
 * open over a release): it says so rather than 对不上 (raise-design §6).
 */
export function knownVersion(data: DrawData | QueueData) {
  const version: number = data.version;
  return version === 2 || version === 3;
}

/** Somebody raised it: its 加注 are part of the sum. */
export const isRaised = (data: DrawData | QueueData) => data.version === 3;

/** Every 加注 in order, 第几笔. */
export const raisesOf = (data: DrawData | QueueData) =>
  [...(data.raises ?? [])].sort((left, right) => left.seq - right.seq);

type CountedRaise = ProofRaise & { amountMinor: number; shares: number };

/**
 * What its 加注 added in all, in 分 and 份; null while a 模糊 红包 runs, whose
 * numbers are not out yet.
 */
export function raisedTotals(data: DrawData | QueueData) {
  const raises = data.raises ?? [];
  const counted = raises.filter(
    (raise): raise is CountedRaise =>
      raise.amountMinor !== undefined && raise.shares !== undefined,
  );
  if (counted.length < raises.length) return null;
  return {
    amountMinor: counted.reduce((sum, raise) => sum + raise.amountMinor, 0),
    shares: counted.reduce((sum, raise) => sum + raise.shares, 0),
  };
}

/**
 * What a 限时开奖 draws: the money it opened with and its 加注; null while
 * their numbers are not out.
 */
export function drawnMoney(data: DrawData) {
  const { money } = data.activity;
  const raised = raisedTotals(data);
  if (!raised) return null;
  return {
    ...money,
    totalAmount: formatAmount(
      amountToMinor(money.totalAmount) + raised.amountMinor,
    ),
    count: money.count + raised.shares,
  };
}

/** Both nodes give this round exactly as it was used. */
export async function nodesAgree(data: DrawData) {
  const { round, randomness, signature } = data.drand;
  const answers = await Promise.all(
    DRAND_NODES.map(async (node) => {
      const response = await fetch(drandRoundUrl(round, node), {
        cache: "no-store",
      });
      if (!response.ok) throw new Error("drand round unavailable");
      return (await response.json()) as {
        round: number;
        randomness: string;
        signature: string;
      };
    }),
  );
  return answers.every(
    (answer) =>
      answer.round === round &&
      answer.randomness === randomness &&
      answer.signature === signature &&
      drandRoundMatches(answer),
  );
}

export function rosterMatches(data: DrawData) {
  return (
    data.roster.hash !== null &&
    rosterHash(
      data.roster.entries.map((entry) => ({
        ordinal: entry.ordinal,
        registrationId: entry.registrationId,
      })),
    ) === data.roster.hash
  );
}

/** 加注指纹: the records are those frozen as it closed (version 3). */
export function raisesMatch(data: DrawData) {
  const raises = data.raises ?? [];
  return (
    Boolean(data.raiseHash) &&
    raisedTotals(data) !== null &&
    raiseHash(
      raises.map(({ id, seq, kind, amountMinor = 0, shares = 0 }) => ({
        id,
        seq,
        kind,
        amountMinor,
        shares,
      })),
    ) === data.raiseHash
  );
}

function recomputedSeed(data: DrawData) {
  const { randomness, round } = data.drand;
  if (randomness === null || data.roster.hash === null) return null;
  const parts = {
    activityId: data.activity.id,
    rosterHash: data.roster.hash,
    round,
    randomness,
  };
  if (!isRaised(data)) return drawSeed(parts);
  return data.raiseHash
    ? drawSeedV3({ ...parts, raiseHash: data.raiseHash })
    : null;
}

export function seedMatches(data: DrawData) {
  return data.seed !== null && recomputedSeed(data) === data.seed;
}

/** The ordinals as drawn, the prize pool and each winner's prize. */
export function resultMatches(data: DrawData) {
  const seed = recomputedSeed(data);
  const money = drawnMoney(data);
  if (!seed || !money || !data.result) return false;
  const plan = drawPlanV2({
    seed,
    registered: data.roster.entries.length,
    money,
    step: data.activity.step ?? 1,
  });
  return (
    same(plan.picked, data.result.picked) &&
    same(plan.amounts, data.result.amounts) &&
    same(plan.winners, data.result.winners)
  );
}

export function commitmentMatches(data: QueueData) {
  return (
    data.secret !== null &&
    queueCommitment(data.activity.id, data.secret) === data.commitment
  );
}

/** The queue as it opened, from its 种子. */
function openedQueue(data: QueueData) {
  return data.secret
    ? queueAmountsV2({
        seed: queueSeed(data.activity.id, data.secret),
        money: data.activity.money,
        step: data.activity.step ?? 1,
      })
    : null;
}

/**
 * The queue is the one sealed at opening. Raised, its shares then are as
 * sealed until the first 加金额, and never less after it; what each 加注 did
 * is replayMatches'.
 */
export function queueMatches(data: QueueData) {
  const opened = openedQueue(data);
  if (!opened) return false;
  const shown = data.queue.map((item) => item.amountMinor);
  if (!isRaised(data)) return same(opened, shown);
  const first = raisesOf(data).find((raise) => raise.kind === "amount");
  const kept = first ? (first.claimedBefore ?? 0) : opened.length;
  return (
    shown.length >= opened.length &&
    opened.every((amount, position) =>
      position < kept
        ? shown[position] === amount
        : (shown[position] ?? 0) >= amount,
    )
  );
}

/** 加名额: each batch's 种子 is the one whose 封存值 came out with it. */
export function batchesMatch(data: QueueData) {
  const custom = data.activity.money.mode === "custom";
  return raisesOf(data)
    .filter((raise) => raise.kind === "shares")
    .every(
      ({ seq, secret, commitment, amounts }) =>
        secret !== undefined &&
        (!custom || amounts !== undefined) &&
        raiseCommitment({
          activityId: data.activity.id,
          seq,
          secret,
          amounts: custom ? amounts : null,
        }) === commitment,
    );
}

/**
 * The queue with every 加注 in turn is what was handed out (raise-design
 * §6.2), each of them after the claims it says came before.
 */
export function replayMatches(data: QueueData) {
  if (!data.secret) return false;
  const raises = raisesOf(data);
  const queue = replayQueue({
    activityId: data.activity.id,
    money: data.activity.money,
    secret: data.secret,
    raises,
  });
  return (
    queue !== null &&
    same(
      queue,
      data.queue.map((item) => item.amountMinor),
    ) &&
    raises.every(({ at, claimedBefore = 0 }) => {
      if (claimedBefore === 0) return true;
      const last = data.queue[claimedBefore - 1]?.claim;
      return last != null && at > Date.parse(last.claimedAt);
    })
  );
}

export const claimedCount = (data: QueueData) =>
  data.queue.filter((item) => item.claim).length;

/** Handed out in order: the first k shares went to the k who claimed. */
export function claimedInOrder(data: QueueData) {
  const taken = claimedCount(data);
  return data.queue.every(
    (item, index) => (item.claim !== null) === index < taken,
  );
}
