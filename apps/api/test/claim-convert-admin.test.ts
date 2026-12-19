import { env } from "cloudflare:test";
import type {
  AdminAuditEntry,
  AdminCursorList,
  AdminPaymentDetailResponse,
  AdminPaymentListItem,
} from "@hb/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import { sessions } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { sha256Hex } from "../src/security/crypto";
import {
  converted,
  id,
  now,
  setUpSiteOwner,
  siteOwner,
} from "./claim-convert-fixtures";

// 网站管理's side of 发放失败转入🐟额 (docs/claim-convert-design.md §8.6).

const origin = "https://hb.example.com";
let cookie = "";

async function read<T>(path: string) {
  const response = await app.request(
    `${origin}/api/admin/${path}`,
    { headers: { Cookie: cookie } },
    {
      ...env,
      APP_ORIGIN: origin,
      ADMIN_LINUX_DO_IDS: siteOwner.externalId,
    } as ApiBindings,
  );
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

beforeAll(async () => {
  await setUpSiteOwner();
  const token = id();
  await createDb(env.DB)
    .insert(sessions)
    .values({
      tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
      userId: siteOwner.id,
      csrfToken: id(),
      createdAt: new Date(now),
      lastSeenAt: new Date(now),
      expiresAt: new Date(now + 3_600_000),
    });
  cookie = `hb_session=${token}`;
});

describe("转入🐟额 on 网站管理", () => {
  it("names the claimant on both payments, in the list, the detail and a search", async () => {
    const c = await converted();
    const { items } = await read<AdminCursorList<AdminPaymentListItem>>(
      `payments?q=${c.claimant.id}`,
    );
    expect(items.map((item) => item.id).sort()).toEqual(
      [c.payment.id, c.second.id].sort(),
    );
    for (const item of items)
      expect(item.currentRecipientUsername).toBe(c.claimant.username);
    // The LDC still goes to the 站长.
    const { payment } = await read<AdminPaymentDetailResponse>(
      `payments/${c.second.id}`,
    );
    expect(payment).toMatchObject({
      recipientId: siteOwner.externalId,
      currentRecipientUsername: c.claimant.username,
      conversion: { role: "payment", otherId: c.payment.id },
    });
  });

  it("tells both settings in 操作记录, and neither for a change from before them", async () => {
    const older = { topupEnabled: true, topupFeePercent: 12 };
    const change = (
      changeId: string,
      at: number,
      previous: object,
      next: object,
    ) =>
      env.DB.prepare(`INSERT INTO balance_setting_changes
        (id,actor_user_id,previous_version,next_version,previous,next,created_at)
        VALUES (?,?,?,?,?,?,?)`).bind(
        changeId,
        siteOwner.id,
        900 + at,
        901 + at,
        JSON.stringify(previous),
        JSON.stringify(next),
        now + at,
      );
    await env.DB.batch([
      change("convert-audit-old", 1, older, older),
      change(
        "convert-audit-new",
        2,
        { ...older, claimConvertEnabled: false, claimConvertFeePercent: 15 },
        { ...older, claimConvertEnabled: true, claimConvertFeePercent: 12 },
      ),
    ]);
    const { items } = await read<AdminCursorList<AdminAuditEntry>>(
      `audit?type=balance_settings&actor=${siteOwner.id}`,
    );
    expect(items[0]).toMatchObject({
      before: { claimConvertEnabled: false, claimConvertFeePercent: 15 },
      after: { claimConvertEnabled: true, claimConvertFeePercent: 12 },
    });
    expect(items[1]?.after).not.toHaveProperty("claimConvertEnabled");
    expect(items[1]?.after).not.toHaveProperty("claimConvertFeePercent");
  });
});
