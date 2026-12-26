-- 网站管理 (redesign/07 §10): what the 站长 does is written down, and read by
-- index.
-- - setting_changes: 私信通知, 社区小程序, 个人令牌, 三方积分's switch and the
--   platform app kept only their latest value until now.
-- - platform_control_changes: 暂停付款 from the page.
-- - balance_withdrawal_releases: a 转出 whose result is never found, ended by
--   the 站长, its 🐟 given back.
-- - balance_member_ends: a 🐟额 PLUS the 站长 took back.
-- The partial indexes hold only the 站长's own rows, the 转入 with a mark and
-- the payments with a Credit 订单号.
CREATE TABLE `balance_member_ends` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`invited_by_user_id` text,
	`invite_id` text,
	`since` integer NOT NULL,
	`actor_user_id` text NOT NULL,
	`reason` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`invited_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`invite_id`) REFERENCES `balance_invites`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "balance_member_ends_valid" CHECK(length(trim("balance_member_ends"."reason")) BETWEEN 1 AND 200 AND "balance_member_ends"."created_at" >= "balance_member_ends"."since")
);
--> statement-breakpoint
CREATE INDEX `balance_member_ends_user_idx` ON `balance_member_ends` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `balance_member_ends_time_idx` ON `balance_member_ends` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `balance_member_ends_invite_idx` ON `balance_member_ends` (`invite_id`);--> statement-breakpoint
CREATE TABLE `balance_withdrawal_releases` (
	`withdrawal_id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`lookup_attempt_id` text NOT NULL,
	`refusal` text NOT NULL,
	`actor_user_id` text NOT NULL,
	`reason` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`withdrawal_id`) REFERENCES `balance_withdrawals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `payment_tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lookup_attempt_id`) REFERENCES `payment_attempts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "balance_withdrawal_releases_valid" CHECK("balance_withdrawal_releases"."refusal" IN ('recipient','self_payment','configuration','validation','http') AND length(trim("balance_withdrawal_releases"."reason")) BETWEEN 1 AND 200)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `balance_withdrawal_releases_task_unique` ON `balance_withdrawal_releases` (`task_id`);--> statement-breakpoint
CREATE INDEX `balance_withdrawal_releases_time_idx` ON `balance_withdrawal_releases` (`created_at`,`withdrawal_id`);--> statement-breakpoint
CREATE TABLE `platform_control_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_user_id` text NOT NULL,
	`reason` text NOT NULL,
	`previous_version` integer NOT NULL,
	`next_version` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "platform_control_changes_valid" CHECK(length(trim("platform_control_changes"."reason")) BETWEEN 1 AND 200 AND "platform_control_changes"."next_version" = "platform_control_changes"."previous_version" + 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `platform_control_changes_version_unique` ON `platform_control_changes` (`next_version`);--> statement-breakpoint
CREATE INDEX `platform_control_changes_time_idx` ON `platform_control_changes` (`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `setting_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`actor_user_id` text NOT NULL,
	`previous_version` integer NOT NULL,
	`next_version` integer NOT NULL,
	`previous` text NOT NULL,
	`next` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `setting_changes_kind_time_idx` ON `setting_changes` (`kind`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `activities_page_stopped_idx` ON `activities` (`page_stopped_at`,`id`) WHERE "activities"."page_stopped_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `activity_code_stopped_idx` ON `activity_code` (`stopped_at`,`activity_id`) WHERE "activity_code"."stopped_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `balance_topups_attention_idx` ON `balance_topups` (`created_at`,`id`) WHERE "balance_topups"."flag" IS NOT NULL OR ("balance_topups"."status" != 'credited' AND "balance_topups"."last_check_result" = 'credentials');--> statement-breakpoint
CREATE INDEX `balance_topups_confirmed_idx` ON `balance_topups` (`credited_at`,`id`) WHERE "balance_topups"."credited_by" = 'admin';--> statement-breakpoint
CREATE INDEX `payment_tasks_external_order_idx` ON `payment_tasks` (`external_order_id`) WHERE "payment_tasks"."external_order_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `personal_tokens_admin_stopped_idx` ON `personal_tokens` (`revoked_at`,`id`) WHERE "personal_tokens"."revoked_by_user_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `points_events_admin_time_idx` ON `points_events` (`at`,`id`) WHERE "points_events"."actor" = 'admin';--> statement-breakpoint
CREATE INDEX `tip_cards_admin_stopped_idx` ON `tip_cards` (`stopped_at`,`id`) WHERE "tip_cards"."stopped_by_admin_id" IS NOT NULL;--> statement-breakpoint
CREATE TRIGGER setting_changes_immutable BEFORE UPDATE ON setting_changes
BEGIN SELECT RAISE(ABORT, 'setting changes are append-only'); END;--> statement-breakpoint
CREATE TRIGGER setting_changes_permanent BEFORE DELETE ON setting_changes
BEGIN SELECT RAISE(ABORT, 'setting changes are append-only'); END;--> statement-breakpoint
-- Written in the batch that turns the switch off, before it, from the version
-- it was on at.
CREATE TRIGGER platform_control_changes_insert_valid BEFORE INSERT ON platform_control_changes
WHEN NOT EXISTS(SELECT 1 FROM platform_controls WHERE id='global' AND allow_real_send=1 AND version=NEW.previous_version)
BEGIN SELECT RAISE(ABORT, 'a pause is written down as it is made'); END;--> statement-breakpoint
CREATE TRIGGER platform_control_changes_immutable BEFORE UPDATE ON platform_control_changes
BEGIN SELECT RAISE(ABORT, 'control changes are kept'); END;--> statement-breakpoint
CREATE TRIGGER platform_control_changes_permanent BEFORE DELETE ON platform_control_changes
BEGIN SELECT RAISE(ABORT, 'control changes are kept'); END;--> statement-breakpoint
-- What must hold for a 转出 to be ended by hand, all of it asked again here:
-- sent for real with no answer, no sign of an order anywhere, its last send
-- refused (for good, or in unknown words for the fourth time and more), at
-- least an hour ago; a lookup in the last minute, after every send, found no
-- order; nothing under way; and its 🐟 still locked whole.
CREATE TRIGGER balance_withdrawal_releases_insert_valid BEFORE INSERT ON balance_withdrawal_releases
WHEN NOT EXISTS(SELECT 1 FROM payment_tasks p
  JOIN merchants m ON m.id=p.merchant_id
  JOIN balance_withdrawals w ON w.id=p.withdrawal_id
  JOIN balance_locks l ON l.withdrawal_id=w.id
  JOIN payment_attempts s ON s.id=(SELECT a.id FROM payment_attempts a WHERE a.task_id=p.id AND a.operation='send'
    ORDER BY a.started_at DESC,a.id DESC LIMIT 1)
  JOIN payment_attempts q ON q.id=(SELECT a.id FROM payment_attempts a WHERE a.task_id=p.id
    ORDER BY a.started_at DESC,a.id DESC LIMIT 1)
  WHERE p.id=NEW.task_id AND w.id=NEW.withdrawal_id AND q.id=NEW.lookup_attempt_id AND p.send_block_reason=NEW.refusal
    AND p.source='withdrawal' AND p.mode='real' AND p.status='reconciling' AND p.unknown_outcome=1
    AND p.recovery_policy IS 'withdrawal_same_order_v1'
    AND p.external_order_id IS NULL AND p.order_observed_at IS NULL AND p.order_evidence IS NULL
    AND p.send_acknowledged_at IS NULL AND p.confirmed_at IS NULL
    AND ((NEW.refusal IN ('recipient','self_payment','configuration','validation')
        AND s.outcome='rejected' AND s.reason=NEW.refusal AND s.no_order_evidence='protocol_rejection_v1')
      OR (NEW.refusal='http' AND s.outcome='unknown' AND s.reason='http' AND s.http_status=400
        AND (SELECT COUNT(*) FROM payment_attempts a WHERE a.task_id=p.id AND a.operation='send'
          AND a.outcome='unknown' AND a.reason='http' AND a.http_status=400)>=4))
    AND q.operation='query' AND q.outcome='unknown' AND q.reason='checking_not_found' AND q.http_status=404
    AND q.finished_at IS NOT NULL AND q.finished_at>=NEW.created_at-60000
    AND p.queried_send_count=p.attempt_count AND p.queried_recovery_version=p.recovery_version
    AND NOT EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=p.id AND a.finished_at IS NULL)
    AND (SELECT MAX(a.finished_at) FROM payment_attempts a WHERE a.task_id=p.id AND a.operation='send')<=NEW.created_at-3600000
    AND m.lease_token IS NULL
    AND w.status='sending' AND l.status='active' AND l.remaining_minor=l.amount_minor AND l.amount_minor=w.debit_minor)
BEGIN SELECT RAISE(ABORT, 'withdrawal cannot be released'); END;--> statement-breakpoint
CREATE TRIGGER balance_withdrawal_releases_immutable BEFORE UPDATE ON balance_withdrawal_releases
BEGIN SELECT RAISE(ABORT, 'releases are kept'); END;--> statement-breakpoint
CREATE TRIGGER balance_withdrawal_releases_permanent BEFORE DELETE ON balance_withdrawal_releases
BEGIN SELECT RAISE(ABORT, 'releases are kept'); END;--> statement-breakpoint
-- Every send writes its attempt before the request leaves: none does after.
CREATE TRIGGER payment_attempts_released_send BEFORE INSERT ON payment_attempts
WHEN NEW.operation='send' AND EXISTS(SELECT 1 FROM balance_withdrawal_releases r WHERE r.task_id=NEW.task_id)
BEGIN SELECT RAISE(ABORT, 'a released withdrawal is never sent'); END;--> statement-breakpoint
-- As in 0081, and a 转出 with its release written down.
DROP TRIGGER payment_tasks_real_evidence_sticky;--> statement-breakpoint
CREATE TRIGGER payment_tasks_real_evidence_sticky BEFORE UPDATE ON payment_tasks
WHEN OLD.mode='real' AND (
 (OLD.order_observed_at IS NOT NULL AND NEW.order_observed_at IS NULL)
 OR (OLD.order_evidence IS NOT NULL AND NEW.order_evidence IS NULL)
 OR (OLD.external_order_id IS NOT NULL AND OLD.external_order_id IS NOT NEW.external_order_id)
 OR (OLD.unknown_outcome=1 AND NEW.unknown_outcome=0 AND NEW.status!='confirmed' AND NOT (
   NEW.source='claim' AND NEW.status='attention' AND NEW.recovery_policy IS 'claim_same_order_v1'
   AND NEW.order_observed_at IS NULL AND NEW.external_order_id IS NULL AND NEW.send_acknowledged_at IS NULL
   AND (NEW.send_block_reason IS 'recipient'
     OR (NEW.conversion_id IS NOT NULL AND COALESCE(NEW.send_block_reason,'') IN ('self_payment','validation')))
   AND 'rejected:'||NEW.send_block_reason||':protocol_rejection_v1' IS (
     SELECT a.outcome||':'||a.reason||':'||a.no_order_evidence FROM payment_attempts a
     WHERE a.task_id=NEW.id AND a.operation='send' ORDER BY a.started_at DESC,a.id DESC LIMIT 1))
   AND NOT (NEW.source='withdrawal' AND NEW.status='failed' AND NEW.recovery_policy IS 'withdrawal_same_order_v1'
     AND NEW.order_observed_at IS NULL AND NEW.external_order_id IS NULL AND NEW.send_acknowledged_at IS NULL
     AND EXISTS(SELECT 1 FROM balance_withdrawal_releases r WHERE r.task_id=NEW.id AND r.refusal IS NEW.send_block_reason)))
 OR (OLD.status='confirmed' AND NEW.status!='confirmed')
 OR (OLD.status='failed' AND NEW.status!='failed')
 OR (OLD.confirmed_at IS NOT NULL AND OLD.confirmed_at IS NOT NEW.confirmed_at)
 OR (NEW.status='failed' AND OLD.status!='failed' AND (NEW.unknown_outcome!=0
   OR NEW.order_observed_at IS NOT NULL OR NEW.external_order_id IS NOT NULL OR NEW.send_acknowledged_at IS NOT NULL
   OR NOT (
     (NEW.source='withdrawal' AND COALESCE(NEW.send_block_reason,'') IN ('recipient','self_payment','configuration','validation'))
     OR (NEW.source='withdrawal' AND NEW.send_block_reason IS 'http'
       AND EXISTS(SELECT 1 FROM balance_withdrawal_releases r WHERE r.task_id=NEW.id AND r.refusal='http'))
     OR (NEW.source='claim' AND OLD.status='attention' AND NEW.recovery_policy IS 'claim_same_order_v1'
       AND NEW.send_block_reason IS 'recipient'
       AND EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=NEW.id AND a.operation='send'
         AND a.outcome='rejected' AND a.reason='recipient' AND a.no_order_evidence='protocol_rejection_v1')
       AND NOT EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=NEW.id AND a.finished_at IS NULL))
     OR (NEW.source='claim' AND NEW.send_block_reason IS 'funds' AND OLD.status='pending'
       AND OLD.first_send_at IS NULL
       AND NOT EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=NEW.id))
     OR (NEW.source='claim' AND NEW.send_block_reason IS 'funds' AND OLD.status='waiting' AND OLD.reason='funds'
       AND EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=NEW.id AND a.operation='send'
         AND a.reason='funds' AND a.no_order_evidence='protocol_rejection_v1')
       AND NOT EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=NEW.id AND a.finished_at IS NULL))
     OR (NEW.source='claim' AND NEW.send_block_reason IS 'quota' AND OLD.status='waiting' AND OLD.reason='quota'
       AND NEW.amount_minor>80000
       AND (SELECT COUNT(*) FROM payment_attempts a WHERE a.task_id=NEW.id AND a.operation='send'
         AND a.reason='quota' AND a.no_order_evidence='protocol_rejection_v1')>=2
       AND NOT EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=NEW.id AND a.finished_at IS NULL))
     OR (NEW.source='claim' AND NEW.conversion_id IS NOT NULL AND OLD.status='attention'
       AND NEW.recovery_policy IS 'claim_same_order_v1'
       AND COALESCE(NEW.send_block_reason,'') IN ('self_payment','validation')
       AND EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=NEW.id AND a.operation='send'
         AND a.outcome='rejected' AND a.reason=NEW.send_block_reason AND a.no_order_evidence='protocol_rejection_v1')
       AND NOT EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=NEW.id AND a.finished_at IS NULL))))))
BEGIN SELECT RAISE(ABORT, 'observed real payment evidence cannot be cleared'); END;--> statement-breakpoint
CREATE TRIGGER balance_member_ends_insert_valid BEFORE INSERT ON balance_member_ends
WHEN NOT EXISTS(SELECT 1 FROM balance_members m WHERE m.user_id=NEW.user_id AND m.created_at=NEW.since
  AND m.invite_id IS NEW.invite_id AND m.invited_by_user_id IS NEW.invited_by_user_id)
BEGIN SELECT RAISE(ABORT, 'only a membership there is can end'); END;--> statement-breakpoint
CREATE TRIGGER balance_member_ends_immutable BEFORE UPDATE ON balance_member_ends
BEGIN SELECT RAISE(ABORT, 'ends are kept'); END;--> statement-breakpoint
CREATE TRIGGER balance_member_ends_permanent BEFORE DELETE ON balance_member_ends
BEGIN SELECT RAISE(ABORT, 'ends are kept'); END;--> statement-breakpoint
-- As in 0031, and one whose end is written down.
DROP TRIGGER balance_members_permanent;--> statement-breakpoint
CREATE TRIGGER balance_members_permanent
BEFORE DELETE ON balance_members
WHEN NOT EXISTS (SELECT 1 FROM balance_member_ends e
  WHERE e.user_id = OLD.user_id AND e.since = OLD.created_at AND e.invite_id IS OLD.invite_id)
BEGIN
  SELECT RAISE(ABORT, 'members are kept for good');
END;--> statement-breakpoint
-- As in 0035. A place someone's end left in a 通用链接 stays taken, and who
-- had one ended comes back only by a personal invitation made since.
DROP TRIGGER balance_members_insert_valid;--> statement-breakpoint
CREATE TRIGGER balance_members_insert_valid
BEFORE INSERT ON balance_members
WHEN (NEW.invite_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM balance_invites i WHERE i.id = NEW.invite_id AND i.inviter_user_id IS NEW.invited_by_user_id
    AND (i.accepted_user_id = NEW.user_id
      OR (i.invitee_username IS NULL AND i.stopped_at IS NULL
        AND (i.expires_at IS NULL OR NEW.created_at < i.expires_at)
        AND NEW.user_id <> i.inviter_user_id
        AND (SELECT COUNT(*) FROM balance_members m WHERE m.invite_id = i.id)
          + (SELECT COUNT(*) FROM balance_member_ends e WHERE e.invite_id = i.id) < i.use_count))))
  OR (EXISTS (SELECT 1 FROM balance_member_ends e WHERE e.user_id = NEW.user_id)
    AND NOT EXISTS (SELECT 1 FROM balance_invites i WHERE i.id = NEW.invite_id
      AND i.invitee_username IS NOT NULL AND i.accepted_user_id = NEW.user_id
      AND i.created_at > (SELECT MAX(e.created_at) FROM balance_member_ends e WHERE e.user_id = NEW.user_id)))
BEGIN
  SELECT RAISE(ABORT, 'member needs the invite they accepted');
END;
