// 付款 · 商户 (redesign/07 §10): the merchants with payments still to go out
// and what each waits for. Read only: nothing here sends, stops or pays.
import {
  type AdminMerchantDetailResponse,
  type AdminMerchantList,
  type AdminMerchantListItem,
  formatAmount,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import { allowsRealSending, readPlatformControls } from "../runtime/controls";
import {
  LINE_STATES_SQL,
  type MerchantState,
  merchantStates,
} from "./merchant-stops";
import { paymentItems } from "./payments";
import { asInt } from "./query";

/** More merchants than this with open payments at once is an incident. */
const MERCHANTS_MAX = 200;
/** Whose 红包 the open payments are is read from this many at the front. */
const FRONT_MAX = 1_000;

type MerchantRow = {
  id: string;
  label: string;
  clientId: string;
  kind: "author" | "platform";
  mode: "simulation" | "real";
  authorId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  waiting: number;
  attention: number;
  oldestAt: number | null;
};

const IDENTITY = `m.id,m.label,m.client_id AS clientId,m.kind,m.mode,
  m.author_id AS authorId,u.username,u.display_name AS displayName,u.avatar_url AS avatarUrl`;

function itemFrom(
  row: MerchantRow,
  state: MerchantState | undefined,
): AdminMerchantListItem {
  return {
    id: row.id,
    label: row.label,
    clientId: row.clientId,
    kind: row.kind,
    mode: row.mode,
    author: {
      id: row.authorId,
      username: row.username,
      displayName: row.displayName,
      avatarUrl: row.avatarUrl,
    },
    open: asInt(row.waiting) + asInt(row.attention),
    attention: asInt(row.attention),
    oldestAt: row.oldestAt,
    stop: state?.stop ?? null,
  };
}

/**
 * Counts and the earliest time only, both from indexes that hold unfinished
 * payments alone: as many rows as there are of those, however many were ever
 * paid. The amounts are for one merchant at a time (merchantDetail).
 */
export async function listMerchants(
  env: ApiBindings,
): Promise<AdminMerchantList> {
  const now = Date.now();
  const [rows, controls] = await Promise.all([
    env.DB.prepare(
      `WITH open AS (
        SELECT merchant_id,COUNT(*) AS waiting,0 AS attention,MIN(created_at) AS oldest
          FROM payment_tasks INDEXED BY payment_tasks_merchant_active_order_idx
          WHERE status IN ${LINE_STATES_SQL} GROUP BY merchant_id
        UNION ALL
        SELECT merchant_id,0,COUNT(*),MIN(created_at)
          FROM payment_tasks INDEXED BY payment_tasks_admin_status_time_idx
          WHERE status='attention' GROUP BY merchant_id),
      each AS (SELECT merchant_id,SUM(waiting) AS waiting,SUM(attention) AS attention,
          MIN(oldest) AS oldestAt FROM open GROUP BY merchant_id
        ORDER BY oldestAt LIMIT ${MERCHANTS_MAX + 1})
      SELECT ${IDENTITY},each.waiting,each.attention,each.oldestAt
        FROM each JOIN merchants m ON m.id=each.merchant_id JOIN users u ON u.id=m.author_id
        ORDER BY each.oldestAt,m.id`,
    ).all<MerchantRow>(),
    readPlatformControls(env),
  ]);
  const kept = rows.results.slice(0, MERCHANTS_MAX);
  const states = await merchantStates(
    env,
    kept.map((row) => row.id),
    now,
  );
  const items = kept.map((row) => itemFrom(row, states.get(row.id)));
  return {
    items: [
      ...items.filter((item) => item.stop),
      ...items.filter((item) => !item.stop),
    ],
    more: rows.results.length > MERCHANTS_MAX,
    sending: allowsRealSending(env, controls),
    readAt: now,
  };
}

/** One merchant, waiting for something or not (a payment's 商户 leads here). */
export async function merchantDetail(
  env: ApiBindings,
  id: string,
): Promise<AdminMerchantDetailResponse> {
  // Its open payments, and nothing of the ones it has made.
  const open = `payment_tasks p INDEXED BY payment_tasks_merchant_open_client_idx
    WHERE p.merchant_id=? AND p.status NOT IN ('confirmed','failed')`;
  const [row, sums, activities, states, controls] = await Promise.all([
    env.DB.prepare(
      `SELECT ${IDENTITY} FROM merchants m JOIN users u ON u.id=m.author_id WHERE m.id=?`,
    )
      .bind(id)
      .first<MerchantRow>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS open,SUM(p.status='attention') AS attention,SUM(p.amount_minor) AS amount,
        COUNT(DISTINCT p.recipient_id) AS people,MIN(p.created_at) AS oldestAt FROM ${open}`,
    )
      .bind(id)
      .first<{
        open: number;
        attention: number | null;
        amount: number | null;
        people: number;
        oldestAt: number | null;
      }>(),
    env.DB.prepare(
      `SELECT a.id,a.title,COUNT(*) AS count FROM
        (SELECT p.claim_id FROM ${open} AND p.claim_id IS NOT NULL ORDER BY p.created_at LIMIT ${FRONT_MAX}) q
        JOIN claims c ON c.id=q.claim_id JOIN activities a ON a.id=c.activity_id
        WHERE a.deleted_at IS NULL GROUP BY a.id ORDER BY count DESC,a.id LIMIT 5`,
    )
      .bind(id)
      .all<{ id: string; title: string; count: number }>(),
    merchantStates(env, [id]),
    readPlatformControls(env),
  ]);
  if (!row)
    throw new ActivityError(404, "ADMIN_MERCHANT_NOT_FOUND", "未找到商户。");
  const state = states.get(id);
  const attention = asInt(sums?.attention ?? 0);
  const total = asInt(sums?.open ?? 0);
  const [front] = await paymentItems(
    env,
    state?.frontId ? [state.frontId] : [],
  );
  return {
    merchant: {
      ...itemFrom(
        {
          ...row,
          waiting: total - attention,
          attention,
          oldestAt: sums?.oldestAt ?? null,
        },
        state,
      ),
      openAmount: formatAmount(asInt(sums?.amount ?? 0)),
      people: asInt(sums?.people ?? 0),
      activities: activities.results,
      activitiesFrom: total > FRONT_MAX ? FRONT_MAX : null,
      front: front ?? null,
    },
    sending: allowsRealSending(env, controls),
  };
}
