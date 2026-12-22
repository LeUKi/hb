-- 发放份数额度 (docs/send-quota-design.md): each week's free 份 for the
-- classic 红包, 额度包 on top, a switch, off. What a week or an 额度包 has
-- left is counted from the uses, never kept twice; the triggers hold both as
-- a use is written, and share what comes back among its 额度包.
CREATE TABLE `share_quota_pack_uses` (
	`use_id` text NOT NULL,
	`pack_id` text NOT NULL,
	`seq` integer NOT NULL,
	`units` integer NOT NULL,
	`returned` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`use_id`, `seq`),
	FOREIGN KEY (`use_id`) REFERENCES `share_quota_uses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pack_id`) REFERENCES `share_quota_packs`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "share_quota_pack_uses_valid" CHECK("share_quota_pack_uses"."seq" >= 0 AND typeof("share_quota_pack_uses"."units") = 'integer' AND "share_quota_pack_uses"."units" >= 1
        AND typeof("share_quota_pack_uses"."returned") = 'integer' AND "share_quota_pack_uses"."returned" BETWEEN 0 AND "share_quota_pack_uses"."units")
);
--> statement-breakpoint
CREATE INDEX `share_quota_pack_uses_pack_idx` ON `share_quota_pack_uses` (`pack_id`,`units`,`returned`);--> statement-breakpoint
CREATE TABLE `share_quota_packs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`transfer_id` text NOT NULL,
	`shares` integer NOT NULL,
	`amount_minor` integer NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`transfer_id`) REFERENCES `balance_transfers`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "share_quota_packs_valid" CHECK(typeof("share_quota_packs"."shares") = 'integer' AND "share_quota_packs"."shares" >= 1
        AND typeof("share_quota_packs"."amount_minor") = 'integer' AND "share_quota_packs"."amount_minor" >= 1
        AND "share_quota_packs"."expires_at" > "share_quota_packs"."created_at")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `share_quota_packs_transfer_unique` ON `share_quota_packs` (`transfer_id`);--> statement-breakpoint
CREATE INDEX `share_quota_packs_user_idx` ON `share_quota_packs` (`user_id`,`expires_at`);--> statement-breakpoint
CREATE TABLE `share_quota_setting_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_user_id` text NOT NULL,
	`previous_version` integer NOT NULL,
	`next_version` integer NOT NULL,
	`previous` text NOT NULL,
	`next` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `share_quota_setting_changes_version_unique` ON `share_quota_setting_changes` (`next_version`);--> statement-breakpoint
CREATE INDEX `share_quota_setting_changes_time_idx` ON `share_quota_setting_changes` (`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `share_quota_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`weekly_shares` integer DEFAULT 3000 NOT NULL,
	`weekly_shares_plus` integer DEFAULT 3800 NOT NULL,
	`small_shares` integer DEFAULT 100 NOT NULL,
	`small_minor` integer DEFAULT 1000 NOT NULL,
	`large_shares` integer DEFAULT 1000 NOT NULL,
	`large_minor` integer DEFAULT 9000 NOT NULL,
	`pack_days` integer DEFAULT 14 NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by_user_id` text,
	CONSTRAINT "share_quota_settings_singleton" CHECK("share_quota_settings"."id" = 'global'),
	CONSTRAINT "share_quota_settings_valid" CHECK(typeof("share_quota_settings"."version") = 'integer' AND "share_quota_settings"."version" >= 1 AND "share_quota_settings"."enabled" IN (0, 1)
        AND typeof("share_quota_settings"."weekly_shares") = 'integer' AND "share_quota_settings"."weekly_shares" BETWEEN 1 AND 1000000
        AND typeof("share_quota_settings"."weekly_shares_plus") = 'integer' AND "share_quota_settings"."weekly_shares_plus" BETWEEN 1 AND 1000000
        AND typeof("share_quota_settings"."small_shares") = 'integer' AND "share_quota_settings"."small_shares" BETWEEN 1 AND 1000000
        AND typeof("share_quota_settings"."large_shares") = 'integer' AND "share_quota_settings"."large_shares" BETWEEN 1 AND 1000000
        AND typeof("share_quota_settings"."small_minor") = 'integer' AND "share_quota_settings"."small_minor" >= 1
        AND typeof("share_quota_settings"."large_minor") = 'integer' AND "share_quota_settings"."large_minor" >= 1
        AND typeof("share_quota_settings"."pack_days") = 'integer' AND "share_quota_settings"."pack_days" BETWEEN 1 AND 365)
);
--> statement-breakpoint
CREATE TABLE `share_quota_uses` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`activity_id` text NOT NULL,
	`raise_id` text,
	`week_at` integer NOT NULL,
	`opens_at` integer NOT NULL,
	`first_position` integer NOT NULL,
	`shares` integer NOT NULL,
	`rate_ms` integer NOT NULL,
	`units` integer NOT NULL,
	`pack_units` integer NOT NULL,
	`returned_units` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`released_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`raise_id`) REFERENCES `activity_raises`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "share_quota_uses_valid" CHECK(typeof("share_quota_uses"."shares") = 'integer' AND "share_quota_uses"."shares" >= 1 AND "share_quota_uses"."first_position" >= 0
        AND typeof("share_quota_uses"."rate_ms") = 'integer' AND "share_quota_uses"."rate_ms" >= 259200000
        AND typeof("share_quota_uses"."units") = 'integer' AND "share_quota_uses"."units" >= "share_quota_uses"."shares"
        AND typeof("share_quota_uses"."pack_units") = 'integer' AND "share_quota_uses"."pack_units" BETWEEN 0 AND "share_quota_uses"."units"
        AND typeof("share_quota_uses"."returned_units") = 'integer' AND "share_quota_uses"."returned_units" BETWEEN 0 AND "share_quota_uses"."units")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `share_quota_uses_activity_unique` ON `share_quota_uses` (`activity_id`) WHERE "share_quota_uses"."raise_id" IS NULL AND "share_quota_uses"."released_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `share_quota_uses_raise_unique` ON `share_quota_uses` (`raise_id`) WHERE "share_quota_uses"."raise_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `share_quota_uses_activity_idx` ON `share_quota_uses` (`activity_id`);--> statement-breakpoint
CREATE INDEX `share_quota_uses_week_idx` ON `share_quota_uses` (`user_id`,`week_at`,`units`,`pack_units`,`returned_units`);--> statement-breakpoint
INSERT INTO share_quota_settings (id, version, updated_at)
VALUES ('global', 1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
--> statement-breakpoint
-- The free part of a use fits in what its week has left (🐟额 PLUS has more);
-- one all from 额度包 asks nothing of the week.
CREATE TRIGGER share_quota_uses_guard BEFORE INSERT ON share_quota_uses
WHEN NEW.returned_units != 0 OR NEW.released_at IS NOT NULL
 OR (NEW.units > NEW.pack_units
   AND COALESCE((SELECT SUM(units - MAX(pack_units, returned_units)) FROM share_quota_uses
       WHERE user_id = NEW.user_id AND week_at = NEW.week_at), 0) + NEW.units - NEW.pack_units
     > (SELECT CASE WHEN EXISTS(SELECT 1 FROM balance_members WHERE user_id = NEW.user_id)
         THEN weekly_shares_plus ELSE weekly_shares END FROM share_quota_settings WHERE id = 'global'))
BEGIN SELECT RAISE(ABORT, 'SHARE_QUOTA_INSUFFICIENT'); END;
--> statement-breakpoint
-- An 额度包 of the same person, good as the 红包 opens, with that many left.
CREATE TRIGGER share_quota_pack_uses_guard BEFORE INSERT ON share_quota_pack_uses
WHEN NEW.returned != 0 OR NOT EXISTS (
  SELECT 1 FROM share_quota_uses u JOIN share_quota_packs p ON p.id = NEW.pack_id
  WHERE u.id = NEW.use_id AND p.user_id = u.user_id AND p.expires_at > u.opens_at
    AND COALESCE((SELECT SUM(x.units - x.returned) FROM share_quota_pack_uses x WHERE x.pack_id = p.id), 0) + NEW.units <= p.shares)
BEGIN SELECT RAISE(ABORT, 'SHARE_QUOTA_INSUFFICIENT'); END;
--> statement-breakpoint
-- A use settles once; nothing else of it changes.
CREATE TRIGGER share_quota_uses_immutable BEFORE UPDATE ON share_quota_uses
WHEN OLD.released_at IS NOT NULL OR NEW.released_at IS NULL
 OR NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id OR NEW.activity_id IS NOT OLD.activity_id
 OR NEW.raise_id IS NOT OLD.raise_id OR NEW.week_at IS NOT OLD.week_at OR NEW.opens_at IS NOT OLD.opens_at
 OR NEW.first_position IS NOT OLD.first_position OR NEW.shares IS NOT OLD.shares OR NEW.rate_ms IS NOT OLD.rate_ms
 OR NEW.units IS NOT OLD.units OR NEW.pack_units IS NOT OLD.pack_units OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT, 'share quota uses settle once'); END;
--> statement-breakpoint
-- What comes back goes to its 额度包 first, the last to expire before the
-- others; the rest is the week's (share_quota_uses_guard counts it so).
CREATE TRIGGER share_quota_uses_return AFTER UPDATE OF returned_units ON share_quota_uses
WHEN NEW.pack_units > 0 AND NEW.returned_units > 0
BEGIN
  UPDATE share_quota_pack_uses SET returned = MIN(units, MAX(0, NEW.returned_units
    - COALESCE((SELECT SUM(l.units) FROM share_quota_pack_uses l WHERE l.use_id = NEW.id AND l.seq > share_quota_pack_uses.seq), 0)))
  WHERE use_id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER share_quota_uses_permanent BEFORE DELETE ON share_quota_uses
BEGIN SELECT RAISE(ABORT, 'share quota is append-only'); END;
--> statement-breakpoint
CREATE TRIGGER share_quota_pack_uses_permanent BEFORE DELETE ON share_quota_pack_uses
BEGIN SELECT RAISE(ABORT, 'share quota is append-only'); END;
--> statement-breakpoint
CREATE TRIGGER share_quota_packs_immutable BEFORE UPDATE ON share_quota_packs
BEGIN SELECT RAISE(ABORT, 'share quota packs are append-only'); END;
--> statement-breakpoint
CREATE TRIGGER share_quota_packs_permanent BEFORE DELETE ON share_quota_packs
BEGIN SELECT RAISE(ABORT, 'share quota packs are append-only'); END;
