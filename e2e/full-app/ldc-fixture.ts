import { randomBytes, randomUUID } from "node:crypto";
import { type BrowserContext, expect, type Page } from "@playwright/test";
import type { Merchant, MerchantList } from "../../packages/contracts/src";

/**
 * On 网站设置's 平台应用 (?part=app): the platform app, made by this admin if
 * there is none yet.
 */
export async function ensurePlatformApp(admin: Page) {
  const app = admin.getByRole("region", { name: "平台应用" });
  await expect(app.getByLabel("Client ID")).toBeVisible();
  if (await admin.getByRole("button", { name: "新建平台应用" }).count()) {
    await admin
      .getByLabel("Client ID")
      .fill(`hb_full_app_merchant_${randomBytes(4).toString("hex")}`);
    await admin.getByLabel("密钥").fill("full-app-merchant-secret");
    await admin.getByRole("button", { name: "新建平台应用" }).click();
  }
  await expect(app.getByText("凭证通过")).toBeVisible({ timeout: 20_000 });
  return app;
}

/**
 * Local Web/API tests use the isolated harness's LDC HTTP substitute. The
 * Client ID is the shared author's: another sender brings their own, as
 * each belongs to one merchant.
 */
export async function fullAppMerchant(
  context: BrowserContext,
  csrfToken: string,
  origin = "http://127.0.0.1:4193",
  clientId = "hb_full_app_merchant",
) {
  const response = await context.request.get("/api/me/merchants");
  expect(response.status()).toBe(200);
  const list = (await response.json()) as MerchantList;
  let merchant = list.items.find((item) => item.id === list.currentMerchantId);
  if (!merchant) {
    const saved = await context.request.post("/api/me/merchants", {
      headers: {
        Origin: origin,
        "X-CSRF-Token": csrfToken,
      },
      data: {
        requestId: randomUUID(),
        label: "本地完整应用 LDC 样本商户",
        clientId,
        secret: "full-app-merchant-secret",
        mode: "real",
      },
    });
    expect(saved.status(), await saved.text()).toBe(200);
    merchant = ((await saved.json()) as { merchant: Merchant }).merchant;
  }
  // Another flow deliberately changes the shared author's merchant identity.
  // Restore only this isolated harness fixture through normal versioned APIs.
  if (merchant.clientId !== clientId) {
    const impactResponse = await context.request.get(
      `/api/me/merchants/${merchant.id}/change-impact`,
    );
    expect(impactResponse.status()).toBe(200);
    const impact = (await impactResponse.json()) as {
      confirmationToken: string;
    };
    const restored = await context.request.patch(
      `/api/me/merchants/${merchant.id}`,
      {
        headers: {
          Origin: origin,
          "X-CSRF-Token": csrfToken,
        },
        data: {
          requestId: randomUUID(),
          version: merchant.version,
          label: merchant.label,
          clientId,
          secret: "full-app-merchant-secret",
          confirmationToken: impact.confirmationToken,
        },
      },
    );
    expect(restored.status(), await restored.text()).toBe(200);
    merchant = ((await restored.json()) as { merchant: Merchant }).merchant;
  }
  const merchantId = merchant.id;
  await expect
    .poll(
      async () => {
        const read = await context.request.get(
          `/api/me/merchants/${merchantId}`,
        );
        expect(read.status()).toBe(200);
        merchant = ((await read.json()) as { merchant: Merchant }).merchant;
        return merchant.publicationEligibility.allowed;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return merchant;
}
