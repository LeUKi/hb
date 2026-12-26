// 操作记录 of the settings that share one table (redesign/07 §10, 0089):
// each save writes what the settings were and what they became, in the batch
// that saves them, so there is never one without the other.
import type { ApiBindings } from "../env";
import type { BindValue } from "./query";

/** The one-row tables whose changes are kept here; the kind is its name. */
type KeptSettings =
  | "notice_settings"
  | "mini_settings"
  | "personal_token_settings"
  | "points_settings";

/** The change itself, for a batch that has its own way to save. */
export const settingChangeColumns =
  "id,kind,actor_user_id,previous_version,next_version,previous,next,created_at";

/**
 * Saves the row and writes the change down, both or neither. False when
 * someone saved since `expectedVersion`. Saved as they were: no new version
 * and nothing written.
 */
export async function saveKeptSettings(
  env: ApiBindings,
  change: {
    table: KeptSettings;
    actorUserId: string;
    /** The version `previous` was read at, and the one the page saw. */
    version: number;
    expectedVersion: number;
    /** Both by the same function, so their keys come in one order. */
    previous: Record<string, unknown>;
    next: Record<string, unknown>;
    /** The table's own columns ("enabled=?") and what they bind. */
    set: string;
    values: BindValue[];
  },
): Promise<boolean> {
  const { table, actorUserId, version, expectedVersion, set, values } = change;
  if (version !== expectedVersion) return false;
  const previous = JSON.stringify(change.previous);
  const next = JSON.stringify(change.next);
  if (previous === next) return true;
  const now = Date.now();
  const [, saved] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO setting_changes (${settingChangeColumns})
      SELECT ?,'${table}',?,version,version+1,?,?,? FROM ${table} WHERE id='global' AND version=?`,
    ).bind(
      crypto.randomUUID(),
      actorUserId,
      previous,
      next,
      now,
      expectedVersion,
    ),
    env.DB.prepare(
      `UPDATE ${table} SET ${set},version=version+1,updated_by=?,updated_at=?
      WHERE id='global' AND version=?`,
    ).bind(...values, actorUserId, now, expectedVersion),
  ]);
  return Boolean(saved?.meta.changes);
}
