// 暂停付款 (redesign/07 §10, 概览): the 站长 stops every real payment from
// the page. It can only stop them. Letting them out again is a command in
// the project's folder (scripts/platform-controls.ts), so an open page, or
// a session someone else has got hold of, can never start money moving.
import type { AdminSendControl } from "@hb/contracts";
import type { ApiBindings } from "../env";
import {
  controlsOf,
  type PlatformControls,
  platformControlsStatement,
} from "../runtime/controls";

/** The pause, while nothing has changed the switch since: one row by index. */
export const PAUSE_SQL = `SELECT c.created_at AS at,c.reason,u.username,u.display_name AS displayName
  FROM platform_control_changes c JOIN users u ON u.id=c.actor_user_id
  WHERE c.next_version=(SELECT version FROM platform_controls WHERE id='global')`;

/** The switch as 概览 shows it; `pause` is PAUSE_SQL's row. */
export function sendControlOf(
  controls: PlatformControls,
  pause: Record<string, unknown> | null | undefined,
): AdminSendControl {
  const on = controls.allowRealSend;
  return {
    version: controls.version,
    on,
    pause:
      pause && !on
        ? {
            at: Number(pause.at),
            reason: String(pause.reason),
            by: {
              username: String(pause.username),
              displayName: String(pause.displayName),
            },
          }
        : null,
  };
}

/**
 * Turns allow_real_send off and writes down who and why, in one batch. No
 * version is asked for: a pause never loses to another change. Pressed
 * again it writes nothing. A send asks for the switch in the batch that
 * writes down its intent (payments/recovery.ts), so whichever batch comes
 * first decides, and one already on its way ends as it would have.
 */
export async function pauseRealPayments(
  env: ApiBindings,
  actorUserId: string,
  reason: string,
): Promise<AdminSendControl> {
  const now = Date.now();
  const [paused, , controls, pause] = await env.DB.batch<
    Record<string, unknown>
  >([
    env.DB.prepare(
      `INSERT INTO platform_control_changes (id,actor_user_id,reason,previous_version,next_version,created_at)
      SELECT ?,?,?,version,version+1,? FROM platform_controls WHERE id='global' AND allow_real_send=1`,
    ).bind(crypto.randomUUID(), actorUserId, reason, now),
    env.DB.prepare(
      `UPDATE platform_controls SET allow_real_send=0,version=version+1,updated_at=?
      WHERE id='global' AND allow_real_send=1`,
    ).bind(now),
    platformControlsStatement(env),
    env.DB.prepare(PAUSE_SQL),
  ]);
  const control = sendControlOf(
    controlsOf(controls?.results[0]),
    pause?.results[0],
  );
  if (paused?.meta.changes)
    console.warn(
      JSON.stringify({
        event: "real_payments_paused",
        version: control.version,
      }),
    );
  return control;
}
