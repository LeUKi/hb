-- 验证 LINUX DO Credit 账户 (docs/ldc-verify-design.md): someone never
-- paid here may have 0.01 LDC sent to their own Credit account, a 转出 from
-- the 站长's 🐟额 through the payment queue as any 转出 goes; each try is a
-- row here, its result its 转出's. Its switch, off. And an index to ask
-- whether someone was ever paid here, which read all of payment_tasks.
-- New table, column and indexes, and one trigger let it pay that person: no rows change.
CREATE TABLE `credit_verifications` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`withdrawal_id` text NOT NULL,
	`request_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`withdrawal_id`) REFERENCES `balance_withdrawals`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `credit_verifications_withdrawal_unique` ON `credit_verifications` (`withdrawal_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `credit_verifications_request_unique` ON `credit_verifications` (`user_id`,`request_id`);--> statement-breakpoint
CREATE INDEX `credit_verifications_user_time_idx` ON `credit_verifications` (`user_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `balance_settings` ADD `credit_verify_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `payment_tasks_recipient_status_idx` ON `payment_tasks` (`recipient_id`,`status`);--> statement-breakpoint
-- A 转出's payment goes to its owner, a 转账's recipient, or now the person
-- a 验证 of 0.01 is for (its row is written before the payment): as it was
-- in 0042 otherwise.
DROP TRIGGER payment_claim_policy_insert;--> statement-breakpoint
CREATE TRIGGER payment_claim_policy_insert BEFORE INSERT ON payment_tasks
WHEN (NEW.source='claim' AND NEW.mode='real' AND (
 NEW.recovery_policy IS NOT 'claim_same_order_v1' OR NEW.parameter_digest IS NULL
 OR length(NEW.parameter_digest)!=64 OR NEW.parameter_digest GLOB '*[^0-9a-f]*'
 OR NEW.first_send_at IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM claims c JOIN users u ON u.id=c.user_id
    JOIN activities a ON a.id=c.activity_id
    JOIN reward_inventory r ON r.id=c.inventory_id AND r.activity_id=a.id
    WHERE c.id=NEW.claim_id AND u.external_id=NEW.recipient_id
      AND u.username=NEW.recipient_username AND a.opened_at IS NOT NULL
      AND a.author_id!=c.user_id AND a.merchant_id=NEW.merchant_id
      AND a.payment_mode='real' AND r.kind='ldc' AND r.amount_minor=NEW.amount_minor)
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
BEGIN SELECT RAISE(ABORT, 'ordinary payment authorization mismatch'); END;
