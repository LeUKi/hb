import type { ManagedActivity, Merchant } from "@hb/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import {
  ActivityRequestError,
  activityKeys,
  failureText,
  publicActivityQuery,
  readResponse,
  refused,
} from "./activities";
import { type SessionResponse, sessionIdentity, sessionQueryKey } from "./auth";

export type OpeningPhase = "idle" | "checking" | "opening";

/** Neither the opening nor the read after it was answered: it may be open. */
export class OpeningUnknown extends Error {
  constructor() {
    super("没有收到回答，可能已经开放了。请刷新看看，还没开放就再点一次。");
  }
}

function waitForCheck(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("操作已取消", "AbortError"));
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 2_000);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** A click may continue opening only while this account and page are still active. */
export function useActivityOpening(userId: string, csrfToken: string) {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<OpeningPhase>("idle");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function open(activity: ManagedActivity) {
    if (controller.current) throw new Error("红包正在开放，请稍候。");
    const operation = new AbortController();
    controller.current = operation;
    const { signal } = operation;
    const initialUser =
      queryClient.getQueryData<SessionResponse>(sessionQueryKey)?.user;
    const initialIdentity = sessionIdentity(initialUser ?? null);
    const sessionMatches = () =>
      queryClient.getQueryData<SessionResponse>(sessionQueryKey)?.user?.id ===
        userId &&
      sessionIdentity(
        queryClient.getQueryData<SessionResponse>(sessionQueryKey)?.user ??
          null,
      ) === initialIdentity;
    function assertActive() {
      if (signal.aborted || !sessionMatches()) {
        operation.abort();
        throw new DOMException("操作已取消", "AbortError");
      }
    }
    const options = {
      headers: { "X-CSRF-Token": csrfToken },
      init: { signal, cache: "no-store" as const },
    };
    const merchantId =
      activity.config.rewardType === "ldc" && activity.paymentMode === "real"
        ? activity.config.merchantId
        : null;
    const readMerchant = async () => {
      if (!merchantId) return null;
      assertActive();
      const result = await readResponse<{ merchant: Merchant }>(
        await api.api.me.merchants[":id"].$get(
          { param: { id: merchantId } },
          options,
        ),
      );
      assertActive();
      return result.merchant;
    };
    const readActivity = async () => {
      assertActive();
      const result = await readResponse<{ activity: ManagedActivity }>(
        await api.api.me.activities[":id"].$get(
          { param: { id: activity.id } },
          options,
        ),
      );
      assertActive();
      const current = result.activity;
      // Open is open, whatever moved it since: a 定时更新, its end, another
      // window. Its page says the rest.
      if (current.openedAt) return current;
      if (
        current.config.rewardType !== activity.config.rewardType ||
        (current.config.rewardType === "ldc" &&
          activity.config.rewardType === "ldc" &&
          current.config.merchantId !== activity.config.merchantId)
      )
        throw new Error(
          "这个红包刚在别处改过。草稿已保存，请刷新页面，看过再开放。",
        );
      if (current.version !== activity.version)
        throw new Error(
          "这个红包刚在别处改过。草稿已保存，请刷新页面，看过再开放。",
        );
      return current;
    };
    async function remember(opened: ManagedActivity) {
      assertActive();
      queryClient.setQueryData(activityKeys.detail(userId, activity.id), {
        activity: opened,
      });
      await queryClient.invalidateQueries({
        queryKey: activityKeys.mine(userId),
      });
      assertActive();
      await queryClient.invalidateQueries({
        queryKey: ["activity-public", activity.id],
      });
      // Its page comes next: read before, its first frame is the 红包 and
      // not a skeleton. Not waited for long.
      await Promise.race([
        queryClient.prefetchQuery(
          publicActivityQuery(queryClient, activity.id, userId),
        ),
        new Promise((resolve) => window.setTimeout(resolve, 1200)),
      ]);
      return opened;
    }
    try {
      assertActive();
      setPhase("opening");
      const merchant = await readMerchant();
      const credentialVersion = merchant?.credentialVersion;
      const deadline = Date.now() + 60_000;
      while (true) {
        assertActive();
        try {
          setPhase("opening");
          const result = await readResponse<{ activity: ManagedActivity }>(
            await api.api.me.activities[":id"].open.$post(
              {
                param: { id: activity.id },
                json: {
                  version: activity.version,
                  ...(merchantId && credentialVersion !== undefined
                    ? { merchantId, credentialVersion }
                    : {}),
                },
              },
              options,
            ),
          );
          return await remember(result.activity);
        } catch (error) {
          assertActive();
          if (
            !(error instanceof ActivityRequestError) ||
            error.code !== "MERCHANT_CREDENTIALS_CHECKING"
          ) {
            if (!refused(error)) {
              const current = await readActivity().catch((failure) => {
                assertActive();
                throw failureText(failure, "") === ""
                  ? new OpeningUnknown()
                  : failure;
              });
              if (current.openedAt) return await remember(current);
            }
            throw error;
          }
          setPhase("checking");
        }
        while (true) {
          if (Date.now() >= deadline)
            throw new Error("商户的密钥还没查完。草稿已保存，可以稍后再开放。");
          await waitForCheck(signal);
          assertActive();
          const current = await readActivity();
          if (current.openedAt) return await remember(current);
          const checked = await readMerchant();
          if (checked?.credentialVersion !== credentialVersion)
            throw new Error("商户的密钥刚换过，确认商户没问题后再开放一次。");
          if (checked?.credentialVerification.status === "checking") continue;
          if (checked?.credentialVerification.status !== "passed")
            throw new Error(
              checked?.credentialVerification.status === "rejected"
                ? "商户的 Client ID 或密钥没通过检查，换好才能开放。"
                : "暂时查不了商户的密钥。草稿已保存，请稍后再试。",
            );
          break;
        }
      }
    } catch (error) {
      if (
        sessionMatches() &&
        error instanceof ActivityRequestError &&
        error.status === 401
      )
        queryClient.setQueryData(sessionQueryKey, {
          user: null,
          csrfToken: null,
        });
      throw error;
    } finally {
      if (controller.current === operation) {
        controller.current = null;
        setPhase("idle");
      }
    }
  }
  return { open, phase, isPending: phase !== "idle" };
}
