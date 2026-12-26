// 发放份数额度 as its owner reads it, and 额度包 (docs/send-quota-design.md
// §4, §5): bought with 🐟额, paid to the 站长 as a 转账 of its own, all in
// one write.
import {
  type BuySharePackInput,
  formatCount,
  formatFullAmount,
  SCHEDULE_MAX_LEAD_MS,
  type ShareQuota,
  sharePackChoice,
  startOfBeijingWeek,
  WEEK_MS,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import { readAccount } from "../balance/ledger";
import { readPlatformAppRow } from "../balance/platform-app";
import { balanceAccessFor } from "../balance/settings";
import { transferAccess } from "../balance/transfers";
import type { ApiBindings } from "../env";
import { sha256Hex } from "../security/crypto";
import { readShareQuotaSettings } from "./settings";
import { WEEKLY_HELD } from "./shares";

const DAY_MS = 86_400_000;

export async function shareQuotaOf(
  env: ApiBindings,
  userId: string,
  isAdmin: boolean,
): Promise<ShareQuota> {
  const settings = await readShareQuotaSettings(env);
  if (!settings.enabled) return { limited: false };
  const now = Date.now();
  const first = startOfBeijingWeek(now);
  const [access, entry, platform, account, weeks, packs] = await Promise.all([
    transferAccess(env, userId),
    balanceAccessFor(env, userId, isAdmin),
    readPlatformAppRow(env),
    readAccount(env, userId),
    env.DB.prepare(`SELECT week_at AS at,SUM(${WEEKLY_HELD}) AS used FROM share_quota_uses
      WHERE user_id=? AND week_at>=? GROUP BY week_at`)
      .bind(userId, first)
      .all<{ at: number; used: number }>(),
    env.DB.prepare(`SELECT p.id,p.shares,p.expires_at AS expiresAt,
        p.shares-COALESCE((SELECT SUM(x.units-x.returned) FROM share_quota_pack_uses x WHERE x.pack_id=p.id),0) AS left_
      FROM share_quota_packs p WHERE p.user_id=? AND p.expires_at>? ORDER BY p.expires_at,p.id`)
      .bind(userId, now)
      .all<{ id: string; shares: number; expiresAt: number; left_: number }>(),
  ]);
  if (access.owner) return { limited: false };
  const used = new Map(weeks.results.map((week) => [week.at, week.used]));
  const reached = Math.floor(
    (startOfBeijingWeek(now + SCHEDULE_MAX_LEAD_MS) - first) / WEEK_MS,
  );
  return {
    limited: true,
    weekly: access.member ? settings.weeklySharesPlus : settings.weeklyShares,
    weeks: Array.from({ length: reached + 1 }, (_, index) => {
      const at = first + index * WEEK_MS;
      return { at: new Date(at).toISOString(), used: used.get(at) ?? 0 };
    }),
    packs: packs.results.flatMap((pack) =>
      pack.left_ > 0
        ? [
            {
              id: pack.id,
              shares: pack.shares,
              left: pack.left_,
              expiresAt: new Date(pack.expiresAt).toISOString(),
            },
          ]
        : [],
    ),
    offers: platform
      ? {
          smallShares: settings.smallShares,
          smallMinor: settings.smallMinor,
          largeShares: settings.largeShares,
          largeMinor: settings.largeMinor,
          days: settings.packDays,
        }
      : null,
    availableMinor: entry.entry ? account.availableMinor : null,
  };
}

function findPurchase(env: ApiBindings, userId: string, requestId: string) {
  return env.DB.prepare(
    "SELECT request_digest AS digest FROM balance_transfers WHERE from_user_id=? AND request_id=?",
  )
    .bind(userId, requestId)
    .first<{ digest: string }>();
}

/** One 额度包, sent again under the same number being the same purchase. */
export async function buySharePack(
  env: ApiBindings,
  userId: string,
  input: BuySharePackInput,
) {
  const digest = await sha256Hex(
    `share-pack:${JSON.stringify([input.small, input.large, input.shares, input.amountMinor, input.days])}`,
  );
  const written = async () => {
    const previous = await findPurchase(env, userId, input.requestId);
    if (previous && previous.digest !== digest)
      throw new ActivityError(
        409,
        "REQUEST_REUSED",
        "这次购买的内容变了，请重新选择。没有扣款。",
      );
    return previous !== null;
  };
  if (await written()) return;
  const [settings, platform, access, account] = await Promise.all([
    readShareQuotaSettings(env),
    readPlatformAppRow(env),
    transferAccess(env, userId),
    readAccount(env, userId),
  ]);
  if (!settings.enabled || !platform || access.owner || !access.active)
    throw new ActivityError(
      409,
      "SHARE_PACK_UNAVAILABLE",
      "现在不用买额度包。没有扣款。",
    );
  const choice = sharePackChoice(
    { ...settings, days: settings.packDays },
    input.small,
    input.large,
  );
  if (
    choice.amountMinor !== input.amountMinor ||
    choice.shares !== input.shares ||
    settings.packDays !== input.days
  )
    throw new ActivityError(
      409,
      "SHARE_PACK_CHANGED",
      "额度包刚刚变了，请看一下新的份数、价格和有效期再付。没有扣款。",
    );
  const short = (availableMinor: number) =>
    new ActivityError(
      409,
      "BALANCE_INSUFFICIENT",
      `🐟额可用只有 ${formatFullAmount(Math.max(0, availableMinor))} 🐟，不够付。没有扣款。`,
    );
  if (account.availableMinor < choice.amountMinor)
    throw short(account.availableMinor);
  const transferId = crypto.randomUUID();
  const now = Date.now();
  try {
    await env.DB.batch([
      env.DB.prepare(`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM share_quota_settings WHERE id='global' AND version=?1 AND enabled=1)
        AND EXISTS(SELECT 1 FROM merchants WHERE kind='platform' AND usage_status='current' AND author_id=?2)
        AND EXISTS(SELECT 1 FROM users WHERE id=?3 AND active=1) THEN '{}' ELSE '' END) AS share_pack_guard`).bind(
        settings.version,
        platform.author_id,
        userId,
      ),
      env.DB.prepare(`INSERT INTO balance_transfers (id,from_user_id,to_user_id,destination,amount_minor,
          request_id,request_digest,remark,recipient_external_id,recipient_username,created_at)
        SELECT ?,?,u.id,'balance',?,?,?,?,u.external_id,u.username,? FROM users u WHERE u.id=?`).bind(
        transferId,
        userId,
        choice.amountMinor,
        input.requestId,
        digest,
        `发红包的额度包 ${formatCount(choice.shares)} 份`,
        now,
        platform.author_id,
      ),
      // 可用 must cover it (balance_entries_available_guard).
      env.DB.prepare(`INSERT INTO balance_entries (id,user_id,kind,available_delta_minor,locked_delta_minor,transfer_id,created_at)
        VALUES (?,?,'transfer_out',?,0,?,?)`).bind(
        crypto.randomUUID(),
        userId,
        -choice.amountMinor,
        transferId,
        now,
      ),
      env.DB.prepare(`INSERT INTO balance_entries (id,user_id,kind,available_delta_minor,locked_delta_minor,transfer_id,created_at)
        VALUES (?,?,'transfer_in',?,0,?,?)`).bind(
        crypto.randomUUID(),
        platform.author_id,
        choice.amountMinor,
        transferId,
        now,
      ),
      env.DB.prepare(`INSERT INTO share_quota_packs (id,user_id,transfer_id,shares,amount_minor,created_at,expires_at)
        VALUES (?,?,?,?,?,?,?)`).bind(
        crypto.randomUUID(),
        userId,
        transferId,
        choice.shares,
        choice.amountMinor,
        now,
        now + settings.packDays * DAY_MS,
      ),
    ]);
  } catch (error) {
    // Sent twice at once: the one that got in.
    if (await written()) return;
    if (String(error).includes("BALANCE_INSUFFICIENT"))
      throw short((await readAccount(env, userId)).availableMinor);
    if (String(error).includes("malformed JSON"))
      throw new ActivityError(
        409,
        "SHARE_PACK_CHANGED",
        "额度包刚刚变了，请重新打开再买。没有扣款。",
      );
    throw error;
  }
  console.info(
    JSON.stringify({
      event: "share_pack_bought",
      transferId,
      shares: choice.shares,
    }),
  );
}
