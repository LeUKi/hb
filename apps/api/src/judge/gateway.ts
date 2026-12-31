// 联网 (docs/programmable-hongbao-design.md §9.3, §9.7): a 联网 红包's
// sandbox goes out only through here. The rules are kit/runtime/network.mjs,
// held again outside the sandbox, where its code cannot reach: only the
// addresses the 红包 opened with, GET and POST, 16 KB out, 10 seconds, 64 KB
// back (新写法: 256 KB, and no longer than leaves its code time to answer),
// no redirect followed, nothing of this site's sent along. Before each
// request the 红包's Durable Object says whether a judgment is under way
// and how many it sent (session.ts); after it, it is given the record, kept
// with the judgment.
import { WorkerEntrypoint } from "cloudflare:workers";
import {
  HOOK_NETWORK,
  HOOK_REASONS,
  NETWORK_LIMITS,
  NETWORK_REASONS,
  requestProblem,
} from "../../../../kit/runtime/index.mjs";
import type { ApiBindings } from "../env";
import { backendStopped } from "./backend-stops";
import { outgoingHeaders } from "./outgoing";
import type { FetchRecord } from "./session";

/** Fixed by the 红包's 判定器 when it is made (sandbox.ts). */
export type GatewayProps = { activityId: string; network: string[] };

export const USER_AGENT = "hb.lafi.sh-judge (+https://hb.lafi.sh/help/code)";

/** Turned down: why, for the sandbox's fetch() to throw (prelude.mjs). */
const refuse = (reason: string) =>
  new Response(null, {
    status: 599,
    headers: { "x-hb-refused": encodeURIComponent(reason) },
  });

/** The answer's body, up to the limit; null past it. */
export async function readUpTo(
  { body: sent }: Pick<Response, "body">,
  limit: number,
) {
  const reader = sent?.getReader();
  if (!reader) return new Uint8Array(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    body.set(part, at);
    at += part.length;
  }
  return body;
}

/** What begin answers (NetworkSession). */
type Begun = {
  index?: number;
  ms?: number;
  hooks?: boolean;
  refused?: string;
};

/** Asks the 红包's Durable Object about its judgment's requests. */
async function session(
  env: ApiBindings,
  activityId: string,
  body:
    | { op: "begin" }
    | { op: "finish"; index: number; record: FetchRecord }
    | { op: "broken"; index: number },
) {
  const response = await env.ACTIVITY_DO.get(
    env.ACTIVITY_DO.idFromName(activityId),
  ).fetch(
    `https://activity.internal/internal/activities/${activityId}/judge-fetch`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  if (!response.ok) throw new Error("JUDGE_SESSION_FAILED");
  return response.json<Begun>();
}

/**
 * One request of a 联网 judgment. `send` is how it goes out (fetch, or a
 * test's own). Turned down, the answer carries why (x-hb-refused); the
 * gateway failing itself is said to the Durable Object, which then voids
 * the judgment (§9.3).
 */
export async function gatewayFetch(
  env: ApiBindings,
  props: GatewayProps,
  request: Request,
  send: typeof fetch = fetch,
): Promise<Response> {
  const method = request.method.toUpperCase();
  const body =
    method === "GET"
      ? new Uint8Array(0)
      : new Uint8Array(await request.arrayBuffer());
  const problem = requestProblem(
    {
      method,
      address: request.url,
      headers: [...request.headers.keys()],
      bodyBytes: body.length,
    },
    props.network,
  );
  if (problem) return refuse(problem);
  let begun: Begun;
  try {
    begun = await session(env, props.activityId, { op: "begin" });
  } catch {
    return refuse("本站的网关出错了");
  }
  if (begun.refused !== undefined || begun.index === undefined)
    return refuse(begun.refused ?? NETWORK_REASONS.ended);
  const { index, ms = NETWORK_LIMITS.requestMs, hooks = false } = begun;
  const reasons = hooks
    ? { ...NETWORK_REASONS, ...HOOK_REASONS }
    : NETWORK_REASONS;
  const limit = (hooks ? HOOK_NETWORK : NETWORK_LIMITS).responseBytes;
  try {
    const started = Date.now();
    const headers = new Headers(request.headers);
    headers.set("user-agent", USER_AGENT);
    headers.set("x-hb-hongbao", props.activityId);
    // 密钥 (docs/judge-key-design.md §1), each to its own address only, and
    // the site's token (docs/judge-address-design.md §12): never in the
    // record (it keeps no request headers).
    const [outgoing, stopped] = await Promise.all([
      outgoingHeaders(env, props.activityId, request.url),
      backendStopped(env, props.activityId, new URL(request.url).origin),
    ]);
    for (const [name, value] of outgoing) headers.set(name, value);
    const base: FetchRecord = {
      method: method as FetchRecord["method"],
      url: request.url,
      ...(body.length > 0 ? { body: new TextDecoder().decode(body) } : {}),
      ms: 0,
    };
    // 停用后端 (docs/judge-hooks-design.md §3): its code finds nobody there,
    // here as in a replay.
    if (stopped) {
      await session(env, props.activityId, {
        op: "finish",
        index,
        record: { ...base, error: "unreachable" },
      });
      return refuse(reasons.unreachable);
    }
    let response: Response;
    try {
      // No time left for one (`ms`): over before it goes.
      if (ms === 0) throw new DOMException("No time left", "TimeoutError");
      response = await send(request.url, {
        method,
        headers,
        ...(body.length > 0 ? { body } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(ms),
      });
    } catch (error) {
      const failed =
        (error as Error)?.name === "TimeoutError" ? "timeout" : "unreachable";
      await session(env, props.activityId, {
        op: "finish",
        index,
        record: { ...base, error: failed, ms: Date.now() - started },
      });
      return refuse(reasons[failed]);
    }
    let answer: Uint8Array | null;
    try {
      answer = await readUpTo(response, limit);
    } catch {
      await session(env, props.activityId, {
        op: "finish",
        index,
        record: { ...base, error: "timeout", ms: Date.now() - started },
      });
      return refuse(reasons.timeout);
    }
    if (answer === null) {
      await session(env, props.activityId, {
        op: "finish",
        index,
        record: { ...base, error: "too-big", ms: Date.now() - started },
      });
      return refuse(reasons.responseTooBig);
    }
    const contentType = response.headers.get("content-type");
    await session(env, props.activityId, {
      op: "finish",
      index,
      record: {
        ...base,
        status: response.status,
        ...(contentType ? { contentType } : {}),
        response: new TextDecoder().decode(answer),
        ms: Date.now() - started,
      },
    });
    const back = new Headers(response.headers);
    back.delete("set-cookie");
    return new Response(
      [101, 204, 205, 304].includes(response.status)
        ? null
        : (answer as Uint8Array<ArrayBuffer>),
      {
        status: response.status,
        statusText: response.statusText,
        headers: back,
      },
    );
  } catch (error) {
    // Ours, not the code's: the judgment it is in does not count.
    console.error("judge_gateway_failed", {
      activityId: props.activityId,
      error: String(error).slice(0, 200),
    });
    await session(env, props.activityId, { op: "broken", index }).catch(
      () => {},
    );
    return refuse("本站的网关出错了");
  }
}

/** The loopback the 判定器 goes out through (ctx.exports.JudgeGateway). */
export class JudgeGateway extends WorkerEntrypoint<ApiBindings, GatewayProps> {
  override fetch(request: Request) {
    return gatewayFetch(this.env, this.ctx.props, request);
  }
}
