// 回到刚才的红包 (docs/raise-design.md §3.2): going to 🐟额 to 转入 from the
// 加注 dialog leaves this tab's note of the 红包. Credit 站's cashier opens in
// the same tab and comes back, so it is still there once the 转入 is in. In a
// module of its own: signing out clears it (lib/auth.ts).

const KEPT = "hb.raise-return";

export type RaiseReturn = { id: string; title: string };

export function keepRaiseReturn(userId: string, activity: RaiseReturn) {
  try {
    sessionStorage.setItem(
      KEPT,
      JSON.stringify({ userId, id: activity.id, title: activity.title }),
    );
  } catch {
    // Not kept: the 转入 page has no way back, as before.
  }
}

/** The 红包 to go back to; another account's is cleared. */
export function peekRaiseReturn(userId: string): RaiseReturn | null {
  try {
    const read: unknown = JSON.parse(sessionStorage.getItem(KEPT) ?? "null");
    if (typeof read !== "object" || read === null) return null;
    const kept = read as Record<string, unknown>;
    if (
      kept.userId !== userId ||
      typeof kept.id !== "string" ||
      typeof kept.title !== "string"
    ) {
      forgetRaiseReturn();
      return null;
    }
    return { id: kept.id, title: kept.title };
  } catch {
    return null;
  }
}

/** Signed out, or (with `id`) that 红包 is open again. */
export function forgetRaiseReturn(id?: string) {
  try {
    if (id !== undefined) {
      const kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "null") as {
        id?: unknown;
      } | null;
      if (kept?.id !== id) return;
    }
    sessionStorage.removeItem(KEPT);
  } catch {
    // Nothing kept.
  }
}
