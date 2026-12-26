-- 小程序通知 and 公告 (docs/mini-app-design.md §11): the permits people give in
-- the 社区's mini app, one private message each, and the 站长's settings, off.
CREATE TABLE `mini_permits` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`token_ciphertext` text NOT NULL,
	`delivery_url` text NOT NULL,
	`template` text NOT NULL,
	`reserved_for` text NOT NULL,
	`state` text NOT NULL,
	`notice_id` text,
	`params` text,
	`last_code` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mini_permits_token_unique` ON `mini_permits` (`token_hash`);--> statement-breakpoint
CREATE INDEX `mini_permits_user_idx` ON `mini_permits` (`user_id`,`state`,`expires_at`);--> statement-breakpoint
CREATE INDEX `mini_permits_notice_idx` ON `mini_permits` (`notice_id`) WHERE "mini_permits"."notice_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `mini_permits_reserved_idx` ON `mini_permits` (`reserved_for`) WHERE "mini_permits"."state" = 'ready';--> statement-breakpoint
CREATE INDEX `mini_permits_held_idx` ON `mini_permits` (`updated_at`) WHERE "mini_permits"."state" = 'sending';--> statement-breakpoint
CREATE INDEX `mini_permits_expires_idx` ON `mini_permits` (`expires_at`);--> statement-breakpoint
CREATE TABLE `mini_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`notices_on` integer DEFAULT false NOT NULL,
	`kinds_off` text DEFAULT '[]' NOT NULL,
	`board` text DEFAULT '[]' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_by` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mini_settings_singleton" CHECK("mini_settings"."id" = 'global')
);
--> statement-breakpoint
ALTER TABLE `notifications` ADD `mini` text;--> statement-breakpoint
INSERT INTO mini_settings (id, version, updated_at)
VALUES ('global', 1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
