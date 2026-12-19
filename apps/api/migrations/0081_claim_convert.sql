-- 发放失败转入🐟额 (docs/claim-convert-design.md §5): a share Credit finds no
-- account for is paid to the 站长's Credit account instead, and its claimant
-- gets 🐟. The refused payment stays, marked superseded_at; the one to the
-- 站长 is a second payment of the same claim, with conversion_id; each is a
-- row of claim_conversions. The site's switch and each 红包's are off.
-- No rows change and no table is rebuilt. Of a claim's payments only the one
-- not superseded is unique now; the plain index on claim_id is for the reads
-- that do not ask for superseded_at, which the partial one cannot serve.
-- Six triggers on payment_tasks are written again from their last versions
-- (0030, 0042, 0076, 0078) or new, and balance_entries_hongbao_guard from
-- 0080's: 0080 must be applied before this one.
CREATE TABLE `claim_conversions` (
	`id` text PRIMARY KEY NOT NULL,
	`claim_id` text NOT NULL,
	`activity_id` text NOT NULL,
	`user_id` text NOT NULL,
	`task_id` text NOT NULL,
	`via` text NOT NULL,
	`triggered_by` text NOT NULL,
	`merchant_id` text NOT NULL,
	`client_id` text NOT NULL,
	`business_no` text NOT NULL,
	`recipient_user_id` text NOT NULL,
	`recipient_id` text NOT NULL,
	`recipient_username` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`fee_percent` integer NOT NULL,
	`fee_minor` integer NOT NULL,
	`credit_minor` integer NOT NULL,
	`settings_version` integer NOT NULL,
	`status` text NOT NULL,
	`failure_reason` text,
	`created_at` integer NOT NULL,
	`credited_at` integer,
	`failed_at` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`claim_id`) REFERENCES `claims`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `payment_tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`merchant_id`) REFERENCES `merchants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recipient_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "claim_conversions_kind_valid" CHECK("claim_conversions"."via" IN ('payment','direct') AND "claim_conversions"."triggered_by" IN ('claimant','lapse','refused') AND "claim_conversions"."status" IN ('sending','done','failed')),
	CONSTRAINT "claim_conversions_money_valid" CHECK("claim_conversions"."amount_minor" > 0 AND "claim_conversions"."credit_minor" > 0 AND "claim_conversions"."fee_minor" >= 0 AND "claim_conversions"."amount_minor" = "claim_conversions"."credit_minor" + "claim_conversions"."fee_minor" AND "claim_conversions"."fee_percent" BETWEEN 0 AND 50),
	CONSTRAINT "claim_conversions_times_valid" CHECK(("claim_conversions"."status" = 'done') = ("claim_conversions"."credited_at" IS NOT NULL) AND ("claim_conversions"."status" = 'failed') = ("claim_conversions"."failed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `claim_conversions_claim_unique` ON `claim_conversions` (`claim_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `claim_conversions_task_unique` ON `claim_conversions` (`task_id`);--> statement-breakpoint
CREATE INDEX `claim_conversions_user_credited_idx` ON `claim_conversions` (`user_id`,`credited_at`,`id`) WHERE "claim_conversions"."status" = 'done';--> statement-breakpoint
CREATE INDEX `claim_conversions_status_time_idx` ON `claim_conversions` (`status`,`updated_at`);--> statement-breakpoint
ALTER TABLE `payment_tasks` ADD `conversion_id` text REFERENCES claim_conversions(id);--> statement-breakpoint
ALTER TABLE `payment_tasks` ADD `superseded_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `payment_tasks_claim_current_unique` ON `payment_tasks` (`claim_id`) WHERE "payment_tasks"."superseded_at" IS NULL;--> statement-breakpoint
CREATE INDEX `payment_tasks_claim_idx` ON `payment_tasks` (`claim_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `payment_tasks_conversion_unique` ON `payment_tasks` (`conversion_id`) WHERE "payment_tasks"."conversion_id" IS NOT NULL;--> statement-breakpoint
DROP INDEX `payment_tasks_claim_unique`;--> statement-breakpoint
ALTER TABLE `activities` ADD `convert_to_balance` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `balance_settings` ADD `claim_convert_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- Its CHECK is by hand: a percent out of range would fail every conversion.
ALTER TABLE `balance_settings` ADD `claim_convert_fee_percent` integer DEFAULT 15 NOT NULL CHECK(`claim_convert_fee_percent` BETWEEN 0 AND 50);--> statement-breakpoint
-- A conversion starts from a payment stopped at 找不到收款人 with nothing
-- sent, in a 红包 that takes it, to the 站长 as they are now; with no payment
-- of its own (direct) only when the 红包 is the 站长's.
CREATE TRIGGER claim_conversions_insert_valid BEFORE INSERT ON claim_conversions
WHEN NOT EXISTS (
  SELECT 1 FROM payment_tasks t JOIN claims c ON c.id=t.claim_id JOIN activities a ON a.id=c.activity_id
  WHERE t.id=NEW.task_id AND t.claim_id=NEW.claim_id AND t.source='claim'
    AND t.conversion_id IS NULL AND t.superseded_at IS NULL
    AND t.status='attention' AND t.send_block_reason='recipient' AND t.unknown_outcome=0
    AND t.external_order_id IS NULL AND t.order_observed_at IS NULL AND t.send_acknowledged_at IS NULL
    AND t.amount_minor=NEW.amount_minor AND t.merchant_id=NEW.merchant_id
    AND c.user_id=NEW.user_id AND c.activity_id=NEW.activity_id AND a.author_id!=c.user_id
    AND a.convert_to_balance=1 AND a.reward_type='ldc' AND a.funding='merchant' AND a.merchant_id=NEW.merchant_id
    AND ((NEW.via='payment' AND NEW.status='sending' AND a.author_id!=NEW.recipient_user_id)
      OR (NEW.via='direct' AND NEW.status='done' AND a.author_id=NEW.recipient_user_id)))
 OR EXISTS (SELECT 1 FROM payment_attempts p WHERE p.task_id=NEW.task_id AND p.finished_at IS NULL)
 OR NOT EXISTS (
  SELECT 1 FROM merchants m JOIN users u ON u.id=m.author_id
  WHERE m.kind='platform' AND m.usage_status='current' AND u.id=NEW.recipient_user_id
    AND u.username=NEW.recipient_username
    AND NEW.recipient_id IN (u.external_id,'simulation:'||u.external_id))
BEGIN SELECT RAISE(ABORT, 'claim conversion is invalid'); END;--> statement-breakpoint
-- It ends once, as its payment did.
CREATE TRIGGER claim_conversions_status_final BEFORE UPDATE ON claim_conversions
WHEN OLD.status!='sending'
 OR OLD.id IS NOT NEW.id OR OLD.claim_id IS NOT NEW.claim_id OR OLD.activity_id IS NOT NEW.activity_id
 OR OLD.user_id IS NOT NEW.user_id OR OLD.task_id IS NOT NEW.task_id OR OLD.via IS NOT NEW.via
 OR OLD.triggered_by IS NOT NEW.triggered_by OR OLD.merchant_id IS NOT NEW.merchant_id
 OR OLD.client_id IS NOT NEW.client_id OR OLD.business_no IS NOT NEW.business_no
 OR OLD.recipient_user_id IS NOT NEW.recipient_user_id OR OLD.recipient_id IS NOT NEW.recipient_id
 OR OLD.recipient_username IS NOT NEW.recipient_username OR OLD.amount_minor IS NOT NEW.amount_minor
 OR OLD.fee_percent IS NOT NEW.fee_percent OR OLD.fee_minor IS NOT NEW.fee_minor
 OR OLD.credit_minor IS NOT NEW.credit_minor OR OLD.settings_version IS NOT NEW.settings_version
 OR OLD.created_at IS NOT NEW.created_at
 OR (NEW.status='done' AND NOT EXISTS (SELECT 1 FROM payment_tasks t WHERE t.conversion_id=NEW.id AND t.status='confirmed'))
 OR (NEW.status='failed' AND NOT EXISTS (SELECT 1 FROM payment_tasks t WHERE t.conversion_id=NEW.id AND t.status='failed'))
BEGIN SELECT RAISE(ABORT, 'claim conversion is immutable'); END;--> statement-breakpoint
CREATE TRIGGER claim_conversions_permanent BEFORE DELETE ON claim_conversions
BEGIN SELECT RAISE(ABORT, 'claim conversions are permanent'); END;--> statement-breakpoint
-- As in 0030, and one payment for each conversion.
DROP TRIGGER payment_tasks_no_replace;--> statement-breakpoint
CREATE TRIGGER payment_tasks_no_replace BEFORE INSERT ON payment_tasks
WHEN EXISTS(SELECT 1 FROM payment_tasks WHERE id=NEW.id OR (client_id=NEW.client_id AND business_no=NEW.business_no)
 OR (NEW.conversion_id IS NULL AND claim_id=NEW.claim_id) OR conversion_id=NEW.conversion_id
 OR acceptance_id=NEW.acceptance_id OR withdrawal_id=NEW.withdrawal_id)
BEGIN SELECT RAISE(ABORT, 'payment task cannot be replaced'); END;--> statement-breakpoint
-- As in 0030, and conversion_id.
DROP TRIGGER payment_tasks_immutable_identity;--> statement-breakpoint
CREATE TRIGGER payment_tasks_immutable_identity BEFORE UPDATE ON payment_tasks
WHEN OLD.id IS NOT NEW.id OR OLD.claim_id IS NOT NEW.claim_id OR OLD.source IS NOT NEW.source OR OLD.acceptance_id IS NOT NEW.acceptance_id
 OR OLD.withdrawal_id IS NOT NEW.withdrawal_id OR OLD.conversion_id IS NOT NEW.conversion_id
 OR OLD.mode IS NOT NEW.mode OR OLD.merchant_id IS NOT NEW.merchant_id OR OLD.client_id IS NOT NEW.client_id
 OR OLD.business_no IS NOT NEW.business_no OR OLD.recipient_id IS NOT NEW.recipient_id
 OR OLD.recipient_username IS NOT NEW.recipient_username OR OLD.amount_minor IS NOT NEW.amount_minor
BEGIN SELECT RAISE(ABORT, 'payment task identity is immutable'); END;--> statement-breakpoint
-- As in 0042; a conversion's payment is written once the refused one is
-- superseded, as its conversion says.
DROP TRIGGER payment_tasks_insert_consistency;--> statement-breakpoint
CREATE TRIGGER payment_tasks_insert_consistency BEFORE INSERT ON payment_tasks
WHEN NOT EXISTS (SELECT 1 FROM merchants WHERE id=NEW.merchant_id AND client_id=NEW.client_id AND mode=NEW.mode)
OR (NEW.source='withdrawal' AND NEW.status!='pending')
OR (NEW.source='claim' AND NOT EXISTS (
 SELECT 1 FROM claims c JOIN activities a ON a.id=c.activity_id JOIN reward_inventory r ON r.activity_id=c.activity_id AND r.id=c.inventory_id
 WHERE c.id=NEW.claim_id AND a.reward_type='ldc' AND a.merchant_id=NEW.merchant_id AND a.payment_mode=NEW.mode AND r.amount_minor=NEW.amount_minor
))
OR (NEW.source='acceptance' AND NOT EXISTS (
 SELECT 1 FROM payment_acceptances a WHERE a.id=NEW.acceptance_id AND a.merchant_id=NEW.merchant_id
 AND a.client_id=NEW.client_id AND a.business_no=NEW.business_no AND a.recipient_id=NEW.recipient_id
 AND a.recipient_username=NEW.recipient_username AND a.amount_minor=NEW.amount_minor
))
OR (NEW.source='withdrawal' AND NOT EXISTS (
 SELECT 1 FROM balance_withdrawals w JOIN merchants m ON m.id=w.merchant_id
 WHERE w.id=NEW.withdrawal_id AND w.status='sending' AND m.kind='platform'
 AND w.merchant_id=NEW.merchant_id AND w.client_id=NEW.client_id AND w.business_no=NEW.business_no
 AND w.recipient_id=NEW.recipient_id AND w.recipient_username=NEW.recipient_username AND w.debit_minor=NEW.amount_minor
))
OR NEW.superseded_at IS NOT NULL
OR (NEW.conversion_id IS NOT NULL AND (NEW.source!='claim' OR NEW.status!='pending' OR NOT EXISTS (
  SELECT 1 FROM claim_conversions v JOIN payment_tasks o ON o.id=v.task_id
  WHERE v.id=NEW.conversion_id AND v.claim_id=NEW.claim_id AND v.via='payment' AND v.status='sending'
    AND o.superseded_at IS NOT NULL
    AND v.merchant_id=NEW.merchant_id AND v.client_id=NEW.client_id AND v.business_no=NEW.business_no
    AND v.recipient_id=NEW.recipient_id AND v.recipient_username=NEW.recipient_username
    AND v.amount_minor=NEW.amount_minor)))
BEGIN SELECT RAISE(ABORT, 'payment task is inconsistent'); END;--> statement-breakpoint
-- As in 0078; a conversion's payment goes to the 站长 its conversion names,
-- not to the claimant.
DROP TRIGGER payment_claim_policy_insert;--> statement-breakpoint
CREATE TRIGGER payment_claim_policy_insert BEFORE INSERT ON payment_tasks
WHEN (NEW.source='claim' AND NEW.mode='real' AND (
 NEW.recovery_policy IS NOT 'claim_same_order_v1' OR NEW.parameter_digest IS NULL
 OR length(NEW.parameter_digest)!=64 OR NEW.parameter_digest GLOB '*[^0-9a-f]*'
 OR NEW.first_send_at IS NOT NULL
 OR (NEW.conversion_id IS NULL AND NOT EXISTS(SELECT 1 FROM claims c JOIN users u ON u.id=c.user_id
    JOIN activities a ON a.id=c.activity_id
    JOIN reward_inventory r ON r.id=c.inventory_id AND r.activity_id=a.id
    WHERE c.id=NEW.claim_id AND u.external_id=NEW.recipient_id
      AND u.username=NEW.recipient_username AND a.opened_at IS NOT NULL
      AND a.author_id!=c.user_id AND a.merchant_id=NEW.merchant_id
      AND a.payment_mode='real' AND r.kind='ldc' AND r.amount_minor=NEW.amount_minor))
 OR (NEW.conversion_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM claim_conversions v JOIN claims c ON c.id=v.claim_id JOIN activities a ON a.id=c.activity_id
  WHERE v.id=NEW.conversion_id AND v.claim_id=NEW.claim_id AND v.via='payment' AND v.status='sending'
    AND a.opened_at IS NOT NULL AND a.payment_mode='real' AND a.merchant_id=NEW.merchant_id
    AND a.author_id!=c.user_id AND a.author_id!=v.recipient_user_id
    AND v.recipient_id=NEW.recipient_id AND v.recipient_username=NEW.recipient_username
    AND v.amount_minor=NEW.amount_minor))
)) OR (NEW.source='withdrawal' AND (
 NEW.recovery_policy IS NOT 'withdrawal_same_order_v1' OR NEW.parameter_digest IS NULL
 OR length(NEW.parameter_digest)!=64 OR NEW.parameter_digest GLOB '*[^0-9a-f]*'
 OR NEW.first_send_at IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM balance_withdrawals w
    JOIN users u ON u.id=COALESCE((SELECT t.to_user_id FROM balance_transfers t WHERE t.withdrawal_id=w.id),
      (SELECT v.user_id FROM credit_verifications v WHERE v.withdrawal_id=w.id AND w.debit_minor=1), w.user_id)
    JOIN merchants m ON m.id=w.merchant_id
    JOIN balance_locks l ON l.withdrawal_id=w.id AND l.status='active' AND l.remaining_minor=w.debit_minor
    WHERE w.id=NEW.withdrawal_id AND u.provider='linux_do' AND u.external_id=NEW.recipient_id
      AND m.kind='platform' AND m.author_id!=u.id)
)) OR ((NEW.mode!='real' OR NEW.source NOT IN ('claim','withdrawal')) AND (NEW.recovery_policy IS NOT NULL OR NEW.parameter_digest IS NOT NULL OR NEW.first_send_at IS NOT NULL))
BEGIN SELECT RAISE(ABORT, 'ordinary payment authorization mismatch'); END;--> statement-breakpoint
-- As in 0076; a conversion's payment also ends failed when Credit turns it
-- down as 不能转账给自己 or 金额不对, on record. And a claim's payment that
-- timed out, was sent again and turned down so (or as 找不到收款人) stops in
-- attention with nothing unknown: its last send was refused, on record.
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
     WHERE a.task_id=NEW.id AND a.operation='send' ORDER BY a.started_at DESC,a.id DESC LIMIT 1)))
 OR (OLD.status='confirmed' AND NEW.status!='confirmed')
 OR (OLD.status='failed' AND NEW.status!='failed')
 OR (OLD.confirmed_at IS NOT NULL AND OLD.confirmed_at IS NOT NEW.confirmed_at)
 OR (NEW.status='failed' AND OLD.status!='failed' AND (NEW.unknown_outcome!=0
   OR NEW.order_observed_at IS NOT NULL OR NEW.external_order_id IS NOT NULL OR NEW.send_acknowledged_at IS NOT NULL
   OR NOT (
     (NEW.source='withdrawal' AND COALESCE(NEW.send_block_reason,'') IN ('recipient','self_payment','configuration','validation'))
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
-- Set once, as the refused payment ends, with its conversion already written.
CREATE TRIGGER payment_tasks_superseded_guard BEFORE UPDATE OF superseded_at ON payment_tasks
WHEN OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL OR NEW.conversion_id IS NOT NULL
 OR NEW.source!='claim' OR NEW.status!='failed'
 OR NOT EXISTS (SELECT 1 FROM claim_conversions v WHERE v.task_id=NEW.id)
BEGIN SELECT RAISE(ABORT, 'payment task supersession is invalid'); END;--> statement-breakpoint
-- As in 0080, and the 🐟 of a conversion that is done (its lock_id).
DROP TRIGGER balance_entries_hongbao_guard;--> statement-breakpoint
CREATE TRIGGER balance_entries_hongbao_guard
BEFORE INSERT ON balance_entries
WHEN NEW.kind='hongbao' AND NOT EXISTS (
  SELECT 1 FROM balance_entries d JOIN balance_locks l ON l.id=d.lock_id JOIN claims c ON c.id=d.claim_id
  WHERE d.kind='deduct' AND d.claim_id=NEW.claim_id AND d.lock_id=NEW.lock_id
    AND -d.locked_delta_minor=NEW.available_delta_minor AND l.purpose='activity'
    AND c.user_id=NEW.user_id AND c.activity_id=l.activity_id)
  AND NOT EXISTS (
  SELECT 1 FROM claim_conversions v WHERE v.id=NEW.lock_id AND v.claim_id=NEW.claim_id AND v.user_id=NEW.user_id
    AND v.status='done' AND v.credit_minor=NEW.available_delta_minor AND v.credited_at=NEW.created_at)
BEGIN
  SELECT RAISE(ABORT, 'hongbao entry needs its deduct');
END;
