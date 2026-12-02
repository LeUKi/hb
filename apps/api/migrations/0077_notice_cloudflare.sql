-- 私信通知's allowances (docs/notification-design.md §2.5). The 社区's
-- mailbox takes 50 mails in any 24 hours (Mailu, seen 2026-12-01: the 51st
-- got "450 4.2.1 … too many emails too fast"); past that a mail goes by
-- Cloudflare's 发信, at most so many a month; past that it fails. Each sent
-- row says which way it went, and both allowances are counted from those.
-- Every mail sent so far went by the 社区's mailbox ('local' ones went
-- nowhere): they are marked so, and the last 24 hours count at once.
ALTER TABLE `notice_settings` ADD `linux_do_daily_cap` integer DEFAULT 50 NOT NULL;--> statement-breakpoint
ALTER TABLE `notice_settings` ADD `cloudflare_monthly_cap` integer DEFAULT 3000 NOT NULL;--> statement-breakpoint
ALTER TABLE `notifications` ADD `channel` text;--> statement-breakpoint
CREATE INDEX `notifications_channel_sent_idx` ON `notifications` (`channel`,`sent_at`);--> statement-breakpoint
UPDATE `notifications` SET `channel`='linux_do' WHERE `status`='sent' AND `reason` IS NULL;
