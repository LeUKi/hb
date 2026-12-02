// Cloudflare's 发信 (docs/notification-design.md §2.5): where a notice goes
// once the 社区's mailbox has used its allowance. The send_email binding,
// from an address on lafi.sh (onboarded to Email Service); the same plain
// text and one-line HTML as over SMTP. The 社区's 隐私邮箱 takes mail from
// any sender and makes it a 私信 from the 站长 all the same (the user,
// 2026-12-02; its MX is Cloudflare's Email Routing too).

import type { ApiBindings } from "../env";
import type { FallbackOutcome, Mail } from "./smtp";

export type CloudflareMailer = {
  binding: SendEmail;
  from: string;
  fromName: string;
};

export function cloudflareMailerOf(env: ApiBindings): CloudflareMailer | null {
  const from = env.NOTICE_EMAIL_FROM?.trim();
  if (!env.NOTICE_EMAIL || !from) return null;
  return { binding: env.NOTICE_EMAIL, from, fromName: "红包站" };
}

/**
 * Its refusals that no later try changes for this mail. Anything else (its
 * rate limit, a sending domain not ready yet, its own trouble) is tried
 * again later; its daily quota stops it for the run.
 */
const FOR_GOOD = new Set([
  "E_RECIPIENT_SUPPRESSED",
  "E_RECIPIENT_NOT_ALLOWED",
  "E_VALIDATION_ERROR",
  "E_CONTENT_TOO_LARGE",
  "E_TOO_MANY_RECIPIENTS",
]);
export const CLOUDFLARE_DAY_FULL = "E_DAILY_LIMIT_EXCEEDED";

export type CloudflareOutcome =
  | FallbackOutcome
  /** Its daily quota is used up: no more by this way in the run. */
  | { ok: false; dayFull: true; reason: string };

export async function sendByCloudflare(
  mailer: CloudflareMailer,
  mail: Mail,
): Promise<CloudflareOutcome> {
  try {
    await mailer.binding.send({
      from: { email: mailer.from, name: mailer.fromName },
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      ...(mail.html === undefined ? {} : { html: mail.html }),
    });
    return { ok: true, at: Date.now() };
  } catch (error) {
    const code =
      typeof error === "object" && error && "code" in error
        ? String(error.code)
        : "";
    const reason = `cloudflare ${code || "error"}: ${
      error instanceof Error ? error.message : String(error)
    }`.slice(0, 200);
    if (code === CLOUDFLARE_DAY_FULL)
      return { ok: false, dayFull: true, reason };
    return {
      ok: false,
      permanent: FOR_GOOD.has(code) || code.startsWith("E_HEADER"),
      reason,
    };
  }
}
