import type { ApiBindings } from "../env";
import { activityObject } from "../runtime/objects";

/**
 * A 红包 something outside its own object has just ended: its lifecycle runs
 * there (a timed draw closes with no draw, unclaimed 份 go back), and every
 * page open on it reads it again.
 */
export async function refreshEnded(env: ApiBindings, activityId: string) {
  const object = activityObject(env, activityId);
  const path = `https://activity.internal/internal/activities/${encodeURIComponent(activityId)}`;
  try {
    await (
      await object.fetch(`${path}/refresh`, { method: "POST" })
    ).arrayBuffer();
    // The push a 三方积分 stop uses: everyone's page hears it ended.
    await (
      await object.fetch(`${path}/live/points`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userIds: [], ended: true }),
      })
    ).arrayBuffer();
  } catch {
    // The lifecycle sweep and the page's own reads catch up.
  }
}
