-- 加注 (docs/raise-design.md §4): people add their own 🐟 to a 🐟额红包 that
-- has not ended, onto its unclaimed 份 or as new ones; a switch, off.
-- balance_entries takes two more kinds (raise, raise_lock), so SQLite
-- rebuilds it, every row as it was; activity_raises keeps each 加注 and is
-- only appended to. The 加注 being added is the row whose seq is the 红包's
-- raise_count + 1: the triggers let a lock, the 份 and the 红包's totals move
-- only with it, inside the batch that ends by moving raise_count on to it.
-- The order matters: the rename at the end of the rebuild reads every
-- trigger again, so the rebuild is first, then the columns and the table,
-- and the triggers last. activities_raise_guard reads balance_entries from
-- another table: a later rebuild of balance_entries drops it before.
PRAGMA defer_foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_balance_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`available_delta_minor` integer NOT NULL,
	`locked_delta_minor` integer DEFAULT 0 NOT NULL,
	`topup_id` text,
	`adjustment_id` text,
	`lock_id` text,
	`claim_id` text,
	`transfer_id` text,
	`raise_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`topup_id`) REFERENCES `balance_topups`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`adjustment_id`) REFERENCES `balance_adjustments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`claim_id`) REFERENCES `claims`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`transfer_id`) REFERENCES `balance_transfers`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "balance_entries_shape_valid" CHECK(("__new_balance_entries"."kind" = 'topup' AND "__new_balance_entries"."topup_id" IS NOT NULL AND "__new_balance_entries"."available_delta_minor" > 0 AND "__new_balance_entries"."locked_delta_minor" = 0 AND "__new_balance_entries"."claim_id" IS NULL AND "__new_balance_entries"."raise_id" IS NULL)
        OR ("__new_balance_entries"."kind" = 'adjustment' AND "__new_balance_entries"."adjustment_id" IS NOT NULL AND "__new_balance_entries"."available_delta_minor" != 0 AND "__new_balance_entries"."locked_delta_minor" = 0 AND "__new_balance_entries"."claim_id" IS NULL AND "__new_balance_entries"."raise_id" IS NULL)
        OR ("__new_balance_entries"."kind" = 'lock' AND "__new_balance_entries"."lock_id" IS NOT NULL AND "__new_balance_entries"."available_delta_minor" < 0 AND "__new_balance_entries"."locked_delta_minor" = -"__new_balance_entries"."available_delta_minor" AND "__new_balance_entries"."claim_id" IS NULL AND "__new_balance_entries"."raise_id" IS NULL)
        OR ("__new_balance_entries"."kind" = 'unlock' AND "__new_balance_entries"."lock_id" IS NOT NULL AND "__new_balance_entries"."available_delta_minor" > 0 AND "__new_balance_entries"."locked_delta_minor" = -"__new_balance_entries"."available_delta_minor" AND "__new_balance_entries"."claim_id" IS NULL AND "__new_balance_entries"."raise_id" IS NULL)
        OR ("__new_balance_entries"."kind" = 'deduct' AND "__new_balance_entries"."lock_id" IS NOT NULL AND "__new_balance_entries"."available_delta_minor" = 0 AND "__new_balance_entries"."locked_delta_minor" < 0 AND "__new_balance_entries"."raise_id" IS NULL)
        OR ("__new_balance_entries"."kind" = 'hongbao' AND "__new_balance_entries"."lock_id" IS NOT NULL AND "__new_balance_entries"."claim_id" IS NOT NULL AND "__new_balance_entries"."available_delta_minor" > 0 AND "__new_balance_entries"."locked_delta_minor" = 0 AND "__new_balance_entries"."raise_id" IS NULL)
        OR ("__new_balance_entries"."kind" = 'transfer_out' AND "__new_balance_entries"."transfer_id" IS NOT NULL AND "__new_balance_entries"."available_delta_minor" < 0 AND "__new_balance_entries"."locked_delta_minor" = 0 AND "__new_balance_entries"."claim_id" IS NULL AND "__new_balance_entries"."raise_id" IS NULL)
        OR ("__new_balance_entries"."kind" = 'transfer_in' AND "__new_balance_entries"."transfer_id" IS NOT NULL AND "__new_balance_entries"."available_delta_minor" > 0 AND "__new_balance_entries"."locked_delta_minor" = 0 AND "__new_balance_entries"."claim_id" IS NULL AND "__new_balance_entries"."raise_id" IS NULL)
        OR ("__new_balance_entries"."kind" = 'raise' AND "__new_balance_entries"."raise_id" IS NOT NULL AND "__new_balance_entries"."lock_id" IS NOT NULL AND "__new_balance_entries"."available_delta_minor" < 0 AND "__new_balance_entries"."locked_delta_minor" = 0 AND "__new_balance_entries"."claim_id" IS NULL)
        OR ("__new_balance_entries"."kind" = 'raise_lock' AND "__new_balance_entries"."raise_id" IS NOT NULL AND "__new_balance_entries"."lock_id" IS NOT NULL AND "__new_balance_entries"."available_delta_minor" = 0 AND "__new_balance_entries"."locked_delta_minor" > 0 AND "__new_balance_entries"."claim_id" IS NULL))
);
--> statement-breakpoint
INSERT INTO `__new_balance_entries`("id", "user_id", "kind", "available_delta_minor", "locked_delta_minor", "topup_id", "adjustment_id", "lock_id", "claim_id", "transfer_id", "raise_id", "created_at") SELECT "id", "user_id", "kind", "available_delta_minor", "locked_delta_minor", "topup_id", "adjustment_id", "lock_id", "claim_id", "transfer_id", NULL, "created_at" FROM `balance_entries`;--> statement-breakpoint
DROP TABLE `balance_entries`;--> statement-breakpoint
ALTER TABLE `__new_balance_entries` RENAME TO `balance_entries`;--> statement-breakpoint
CREATE UNIQUE INDEX `balance_entries_topup_unique` ON `balance_entries` (`topup_id`) WHERE "balance_entries"."kind" = 'topup';--> statement-breakpoint
CREATE UNIQUE INDEX `balance_entries_adjustment_unique` ON `balance_entries` (`adjustment_id`) WHERE "balance_entries"."kind" = 'adjustment';--> statement-breakpoint
CREATE UNIQUE INDEX `balance_entries_lock_unique` ON `balance_entries` (`lock_id`) WHERE "balance_entries"."kind" = 'lock';--> statement-breakpoint
CREATE UNIQUE INDEX `balance_entries_unlock_unique` ON `balance_entries` (`lock_id`) WHERE "balance_entries"."kind" = 'unlock';--> statement-breakpoint
CREATE UNIQUE INDEX `balance_entries_claim_deduct_unique` ON `balance_entries` (`claim_id`) WHERE "balance_entries"."kind" = 'deduct' AND "balance_entries"."claim_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `balance_entries_claim_hongbao_unique` ON `balance_entries` (`claim_id`) WHERE "balance_entries"."kind" = 'hongbao';--> statement-breakpoint
CREATE UNIQUE INDEX `balance_entries_transfer_out_unique` ON `balance_entries` (`transfer_id`) WHERE "balance_entries"."kind" = 'transfer_out';--> statement-breakpoint
CREATE UNIQUE INDEX `balance_entries_transfer_in_unique` ON `balance_entries` (`transfer_id`) WHERE "balance_entries"."kind" = 'transfer_in';--> statement-breakpoint
CREATE INDEX `balance_entries_user_time_idx` ON `balance_entries` (`user_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `balance_entries_hongbao_idx` ON `balance_entries` (`user_id`,`created_at`,`id`) WHERE "balance_entries"."kind" = 'hongbao';--> statement-breakpoint
ALTER TABLE `activities` ADD `allow_raise` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `activities` ADD `raise_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `activities` ADD `raise_people` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `activities` ADD `raised_minor` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `activities` ADD `raised_shares` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `activities` ADD `raise_unit_minor` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `balance_settings` ADD `raise_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `activity_random_proofs` ADD `raise_hash` text;--> statement-breakpoint
ALTER TABLE `activity_random_proofs` ADD `raise_count` integer;--> statement-breakpoint
CREATE TABLE `activity_raises` (
	`id` text PRIMARY KEY NOT NULL,
	`activity_id` text NOT NULL,
	`user_id` text NOT NULL,
	`seq` integer NOT NULL,
	`kind` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`share_count` integer NOT NULL,
	`unit_minor` integer,
	`claimed_before` integer NOT NULL,
	`total_before` integer NOT NULL,
	`amounts` text,
	`commitment` text,
	`secret_ciphertext` text,
	`secret` text,
	`revealed_at` integer,
	`request_id` text NOT NULL,
	`request_digest` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "activity_raises_valid" CHECK(typeof("activity_raises"."seq") = 'integer' AND "activity_raises"."seq" BETWEEN 1 AND 100
        AND typeof("activity_raises"."amount_minor") = 'integer' AND "activity_raises"."amount_minor" >= 100
        AND typeof("activity_raises"."share_count") = 'integer' AND "activity_raises"."claimed_before" >= 0 AND "activity_raises"."total_before" >= 1
        AND (("activity_raises"."kind" = 'amount' AND "activity_raises"."share_count" = 0 AND ("activity_raises"."unit_minor" IS NULL OR "activity_raises"."unit_minor" >= 1) AND "activity_raises"."amounts" IS NULL
            AND "activity_raises"."commitment" IS NULL AND "activity_raises"."secret_ciphertext" IS NULL AND "activity_raises"."secret" IS NULL AND "activity_raises"."revealed_at" IS NULL)
          OR ("activity_raises"."kind" = 'shares' AND "activity_raises"."share_count" BETWEEN 1 AND 1000 AND "activity_raises"."unit_minor" IS NULL
            AND (("activity_raises"."commitment" IS NULL AND "activity_raises"."secret_ciphertext" IS NULL AND "activity_raises"."secret" IS NULL AND "activity_raises"."revealed_at" IS NULL)
              OR ("activity_raises"."commitment" IS NOT NULL AND length("activity_raises"."commitment") = 64 AND "activity_raises"."secret_ciphertext" IS NOT NULL
                AND (("activity_raises"."secret" IS NULL AND "activity_raises"."revealed_at" IS NULL)
                  OR ("activity_raises"."secret" IS NOT NULL AND length("activity_raises"."secret") = 64 AND "activity_raises"."revealed_at" IS NOT NULL)))))))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `activity_raises_activity_seq_unique` ON `activity_raises` (`activity_id`,`seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `activity_raises_request_unique` ON `activity_raises` (`user_id`,`request_id`);--> statement-breakpoint
CREATE INDEX `activity_raises_activity_user_idx` ON `activity_raises` (`activity_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `activity_raises_user_time_idx` ON `activity_raises` (`user_id`,`created_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `balance_entries_raise_unique` ON `balance_entries` (`raise_id`) WHERE "balance_entries"."kind" = 'raise';--> statement-breakpoint
CREATE UNIQUE INDEX `balance_entries_raise_lock_unique` ON `balance_entries` (`raise_id`) WHERE "balance_entries"."kind" = 'raise_lock';--> statement-breakpoint
CREATE INDEX `balance_entries_raise_idx` ON `balance_entries` (`user_id`,`created_at`,`id`) WHERE "balance_entries"."kind" = 'raise';--> statement-breakpoint
-- The 🐟额 entries' triggers as they were (the rebuild drops them):
-- balance_entries_lock_guard as 0054 made it, the others as 0034 did.
CREATE TRIGGER balance_entries_no_replace
BEFORE INSERT ON balance_entries
WHEN EXISTS (SELECT 1 FROM balance_entries WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'balance entry exists');
END;
--> statement-breakpoint
CREATE TRIGGER balance_entries_available_guard
BEFORE INSERT ON balance_entries
WHEN NEW.kind != 'adjustment' AND NEW.available_delta_minor < 0
  AND COALESCE((SELECT available_minor FROM balance_accounts WHERE user_id = NEW.user_id), 0) + NEW.available_delta_minor < 0
BEGIN
  SELECT RAISE(ABORT, 'BALANCE_INSUFFICIENT');
END;
--> statement-breakpoint
CREATE TRIGGER balance_entries_apply
AFTER INSERT ON balance_entries
BEGIN
  INSERT OR IGNORE INTO balance_accounts (user_id, available_minor, locked_minor, updated_at)
  VALUES (NEW.user_id, 0, 0, NEW.created_at);
  UPDATE balance_accounts
  SET available_minor = available_minor + NEW.available_delta_minor,
    locked_minor = locked_minor + NEW.locked_delta_minor,
    updated_at = NEW.created_at
  WHERE user_id = NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER balance_entries_immutable
BEFORE UPDATE ON balance_entries
BEGIN
  SELECT RAISE(ABORT, 'balance entries are append-only');
END;
--> statement-breakpoint
CREATE TRIGGER balance_entries_permanent
BEFORE DELETE ON balance_entries
BEGIN
  SELECT RAISE(ABORT, 'balance entries are append-only');
END;
--> statement-breakpoint
CREATE TRIGGER balance_entries_lock_guard
BEFORE INSERT ON balance_entries
WHEN NEW.kind IN ('lock','unlock','deduct') AND NOT EXISTS (
  SELECT 1 FROM balance_locks l WHERE l.id=NEW.lock_id AND l.user_id=NEW.user_id AND l.status='active'
    AND ((NEW.kind='lock' AND l.remaining_minor=l.amount_minor AND NEW.locked_delta_minor=l.amount_minor)
      OR (NEW.kind='unlock' AND -NEW.locked_delta_minor=l.remaining_minor
        AND (l.purpose='withdrawal' OR EXISTS (SELECT 1 FROM activities a WHERE a.id=l.activity_id
          AND ((a.ended_at IS NOT NULL AND (a.draw_state IS NULL OR a.draw_state IN ('completed','empty'))
              AND NOT EXISTS(SELECT 1 FROM activity_code c WHERE c.activity_id=a.id AND c.protocol>=5 AND c.settled_at IS NULL))
            OR (a.opened_at IS NULL AND a.scheduled_open_at IS NULL)))))
      OR (NEW.kind='deduct' AND -NEW.locked_delta_minor<=l.remaining_minor
        AND ((l.purpose='withdrawal' AND NEW.claim_id IS NULL)
          OR (l.purpose='activity' AND EXISTS (SELECT 1 FROM claims c JOIN reward_inventory r ON r.activity_id=c.activity_id AND r.id=c.inventory_id
            WHERE c.id=NEW.claim_id AND c.activity_id=l.activity_id AND r.amount_minor=-NEW.locked_delta_minor))))))
BEGIN
  SELECT RAISE(ABORT, 'balance lock entry mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER balance_entries_lock_apply
AFTER INSERT ON balance_entries
WHEN NEW.kind IN ('unlock','deduct')
BEGIN
  UPDATE balance_locks
  SET remaining_minor = remaining_minor + NEW.locked_delta_minor,
    status = CASE WHEN NEW.kind='unlock' THEN 'released'
      WHEN remaining_minor + NEW.locked_delta_minor = 0 THEN 'spent' ELSE status END,
    updated_at = NEW.created_at
  WHERE id = NEW.lock_id;
END;
--> statement-breakpoint
CREATE TRIGGER balance_entries_hongbao_guard
BEFORE INSERT ON balance_entries
WHEN NEW.kind='hongbao' AND NOT EXISTS (
  SELECT 1 FROM balance_entries d JOIN balance_locks l ON l.id=d.lock_id JOIN claims c ON c.id=d.claim_id
  WHERE d.kind='deduct' AND d.claim_id=NEW.claim_id AND d.lock_id=NEW.lock_id
    AND -d.locked_delta_minor=NEW.available_delta_minor AND l.purpose='activity'
    AND c.user_id=NEW.user_id AND c.activity_id=l.activity_id)
BEGIN
  SELECT RAISE(ABORT, 'hongbao entry needs its deduct');
END;
--> statement-breakpoint
CREATE TRIGGER balance_entries_transfer_guard
BEFORE INSERT ON balance_entries
WHEN (NEW.kind NOT IN ('transfer_out','transfer_in') AND NEW.transfer_id IS NOT NULL)
  OR (NEW.kind IN ('transfer_out','transfer_in') AND NOT EXISTS (
    SELECT 1 FROM balance_transfers t WHERE t.id=NEW.transfer_id AND t.destination='balance'
      AND ((NEW.kind='transfer_out' AND t.from_user_id=NEW.user_id AND -NEW.available_delta_minor=t.amount_minor)
        OR (NEW.kind='transfer_in' AND t.to_user_id=NEW.user_id AND NEW.available_delta_minor=t.amount_minor
          AND EXISTS (SELECT 1 FROM balance_entries o WHERE o.transfer_id=t.id AND o.kind='transfer_out')))))
BEGIN
  SELECT RAISE(ABORT, 'transfer entry mismatch');
END;
--> statement-breakpoint
-- A 加注 is written as its 红包 stands: opened, running by the database's
-- clock, something left to give (a 限时开奖: still taking part), allowed by
-- its author or made by them, the switch on, the next in number, within 1000
-- 份 in all and ten for each person, and after every claim before it.
CREATE TRIGGER activity_raises_insert_guard BEFORE INSERT ON activity_raises
WHEN NEW.secret IS NOT NULL OR NEW.revealed_at IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM activities a WHERE a.id=NEW.activity_id AND a.reward_type='ldc'
   AND a.funding='balance' AND a.participation_mode!='code' AND a.deleted_at IS NULL
   AND a.opened_at IS NOT NULL AND a.ended_at IS NULL AND a.archived_at IS NULL
   AND a.deadline>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
   AND NEW.seq=a.raise_count+1 AND NEW.claimed_before=a.claimed_count AND NEW.total_before=a.total_count
   AND a.total_count+NEW.share_count<=1000
   AND (a.allow_raise=1 OR a.author_id=NEW.user_id)
   AND CASE json_extract(a.config,'$.money.mode')
     WHEN 'timed_draw' THEN a.random_version=2 AND a.draw_state='waiting'
     ELSE a.draw_state IS NULL AND a.claimed_count<a.total_count
       AND (a.random_version=2 OR json_extract(a.config,'$.money.mode')='fixed'
         OR (json_extract(a.config,'$.money.mode')='custom' AND a.allocation='sequential')) END)
 OR NOT EXISTS(SELECT 1 FROM balance_settings WHERE id='global' AND raise_enabled=1)
 OR (SELECT COUNT(*) FROM activity_raises WHERE activity_id=NEW.activity_id AND user_id=NEW.user_id)>=10
 OR NEW.created_at<=COALESCE((SELECT MAX(claimed_at) FROM claims WHERE activity_id=NEW.activity_id),0)
BEGIN SELECT RAISE(ABORT,'invalid_raise'); END;
--> statement-breakpoint
-- Only a batch's secret is written later, once, and only once the 红包 is
-- over, as a queue's own (activity_random_proofs_immutable).
CREATE TRIGGER activity_raises_immutable BEFORE UPDATE ON activity_raises
WHEN NEW.id IS NOT OLD.id OR NEW.activity_id IS NOT OLD.activity_id OR NEW.user_id IS NOT OLD.user_id
 OR NEW.seq IS NOT OLD.seq OR NEW.kind IS NOT OLD.kind OR NEW.amount_minor IS NOT OLD.amount_minor
 OR NEW.share_count IS NOT OLD.share_count OR NEW.unit_minor IS NOT OLD.unit_minor
 OR NEW.claimed_before IS NOT OLD.claimed_before OR NEW.total_before IS NOT OLD.total_before
 OR NEW.amounts IS NOT OLD.amounts OR NEW.commitment IS NOT OLD.commitment
 OR NEW.secret_ciphertext IS NOT OLD.secret_ciphertext OR NEW.request_id IS NOT OLD.request_id
 OR NEW.request_digest IS NOT OLD.request_digest OR NEW.created_at IS NOT OLD.created_at
 OR (OLD.secret IS NOT NULL AND (NEW.secret IS NOT OLD.secret OR NEW.revealed_at IS NOT OLD.revealed_at))
 OR (OLD.secret IS NULL AND NEW.secret IS NOT NULL AND NOT EXISTS(SELECT 1 FROM activities a
   WHERE a.id=OLD.activity_id AND (a.ended_at IS NOT NULL OR a.claimed_count>=a.total_count
     OR a.deadline<=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))))
BEGIN SELECT RAISE(ABORT,'immutable_raise'); END;
--> statement-breakpoint
CREATE TRIGGER activity_raises_no_delete BEFORE DELETE ON activity_raises
BEGIN SELECT RAISE(ABORT,'immutable_raise'); END;
--> statement-breakpoint
-- The two entries of the 加注 being added (raise_count + 1): out of its
-- maker's 可用, then into the 红包's own active lock, its author's, both for
-- exactly its amount.
CREATE TRIGGER balance_entries_raise_guard
BEFORE INSERT ON balance_entries
WHEN NEW.kind IN ('raise','raise_lock') AND NOT EXISTS (
  SELECT 1 FROM activity_raises r JOIN activities a ON a.id=r.activity_id JOIN balance_locks l ON l.id=NEW.lock_id
  WHERE r.id=NEW.raise_id AND r.seq=a.raise_count+1
    AND l.purpose='activity' AND l.activity_id=r.activity_id AND l.status='active'
    AND ((NEW.kind='raise' AND NEW.user_id=r.user_id AND -NEW.available_delta_minor=r.amount_minor)
      OR (NEW.kind='raise_lock' AND NEW.user_id=l.user_id AND NEW.locked_delta_minor=r.amount_minor
        AND EXISTS (SELECT 1 FROM balance_entries e WHERE e.raise_id=r.id AND e.kind='raise'))))
BEGIN
  SELECT RAISE(ABORT, 'raise entry mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER balance_entries_raise_apply
AFTER INSERT ON balance_entries
WHEN NEW.kind='raise_lock'
BEGIN
  UPDATE balance_locks
  SET amount_minor = amount_minor + NEW.locked_delta_minor,
    remaining_minor = remaining_minor + NEW.locked_delta_minor,
    updated_at = NEW.created_at
  WHERE id = NEW.lock_id;
END;
--> statement-breakpoint
-- A lock grows only by the 加注 being added; activities_raise_guard checks
-- its whole amount again as that 加注 takes effect.
CREATE TRIGGER balance_locks_raise_guard BEFORE UPDATE OF amount_minor ON balance_locks
WHEN NEW.amount_minor IS NOT OLD.amount_minor AND NOT EXISTS (
  SELECT 1 FROM activities a JOIN activity_raises r ON r.activity_id=a.id AND r.seq=a.raise_count+1
  WHERE a.id=OLD.activity_id AND r.amount_minor=NEW.amount_minor-OLD.amount_minor)
BEGIN SELECT RAISE(ABORT, 'balance_lock_raise_mismatch'); END;
--> statement-breakpoint
-- What a 红包's 加注 came to: nothing before it opens, then only ever one
-- step on with the next activity_raises row, which takes effect here: its
-- two entries are there and the lock holds what the opening locked and every
-- 加注 since. total_count is held only once there is a 加注.
CREATE TRIGGER activities_raise_guard
BEFORE UPDATE OF total_count, raise_count, raise_people, raised_minor, raised_shares, raise_unit_minor ON activities
WHEN CASE
  WHEN OLD.opened_at IS NULL THEN NEW.raise_count!=0 OR NEW.raise_people!=0 OR NEW.raised_minor!=0
    OR NEW.raised_shares!=0 OR NEW.raise_unit_minor!=0
  WHEN NEW.raise_count=OLD.raise_count THEN NEW.raise_people!=OLD.raise_people OR NEW.raised_minor!=OLD.raised_minor
    OR NEW.raised_shares!=OLD.raised_shares OR NEW.raise_unit_minor!=OLD.raise_unit_minor
    OR (NEW.total_count!=OLD.total_count AND (OLD.raise_count>0
      OR EXISTS(SELECT 1 FROM activity_raises WHERE activity_id=OLD.id AND seq=OLD.raise_count+1)))
  ELSE NOT EXISTS(
    SELECT 1 FROM activity_raises r JOIN balance_locks l ON l.activity_id=r.activity_id AND l.status='active'
    WHERE r.activity_id=OLD.id AND r.seq=OLD.raise_count+1
      AND NEW.raise_count=r.seq AND NEW.total_count=OLD.total_count+r.share_count
      AND NEW.raised_minor=OLD.raised_minor+r.amount_minor AND NEW.raised_shares=OLD.raised_shares+r.share_count
      AND NEW.raise_unit_minor=OLD.raise_unit_minor+COALESCE(r.unit_minor,0)
      AND NEW.raise_people=OLD.raise_people+(NOT EXISTS(SELECT 1 FROM activity_raises p
        WHERE p.activity_id=r.activity_id AND p.user_id=r.user_id AND p.seq<r.seq))
      AND EXISTS(SELECT 1 FROM balance_entries e WHERE e.raise_id=r.id AND e.kind='raise')
      AND EXISTS(SELECT 1 FROM balance_entries e WHERE e.raise_id=r.id AND e.kind='raise_lock')
      AND l.amount_minor=(SELECT e.locked_delta_minor FROM balance_entries e WHERE e.lock_id=l.id AND e.kind='lock')
        +(SELECT SUM(s.amount_minor) FROM activity_raises s WHERE s.activity_id=r.activity_id))
END
BEGIN SELECT RAISE(ABORT,'invalid_activity_raise'); END;
--> statement-breakpoint
-- A lock only winds down, except that a 红包's may grow, what it holds and
-- its whole amount by the same.
DROP TRIGGER balance_locks_immutable;
--> statement-breakpoint
CREATE TRIGGER balance_locks_immutable BEFORE UPDATE ON balance_locks
WHEN NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id OR NEW.purpose IS NOT OLD.purpose
  OR NEW.withdrawal_id IS NOT OLD.withdrawal_id OR NEW.activity_id IS NOT OLD.activity_id
  OR NEW.created_at IS NOT OLD.created_at OR OLD.status != 'active'
  OR NEW.amount_minor < OLD.amount_minor
  OR (NEW.amount_minor = OLD.amount_minor AND NEW.remaining_minor > OLD.remaining_minor)
  OR (NEW.amount_minor > OLD.amount_minor AND (OLD.purpose != 'activity' OR NEW.status != 'active'
    OR NEW.remaining_minor - OLD.remaining_minor != NEW.amount_minor - OLD.amount_minor))
BEGIN SELECT RAISE(ABORT, 'balance_lock_immutable'); END;
--> statement-breakpoint
-- An opened 红包's 份 stay as they were, a 🐟额红包's without a sealed queue
-- now too, but for the 加注 being added: an amount makes unclaimed 份
-- larger, new 份 come right after the last.
DROP TRIGGER reward_inventory_queue_update_guard;
--> statement-breakpoint
CREATE TRIGGER reward_inventory_queue_update_guard BEFORE UPDATE ON reward_inventory
WHEN EXISTS(SELECT 1 FROM activities a WHERE a.id=OLD.activity_id AND a.opened_at IS NOT NULL
  AND (a.random_version IS NOT NULL OR a.funding='balance') AND a.draw_state IS NULL AND a.participation_mode!='code'
  AND NOT (NEW.id IS OLD.id AND NEW.activity_id IS OLD.activity_id AND NEW.position IS OLD.position
    AND NEW.kind IS OLD.kind AND NEW.ciphertext IS OLD.ciphertext AND NEW.created_at IS OLD.created_at
    AND NEW.amount_minor>OLD.amount_minor
    AND EXISTS(SELECT 1 FROM activity_raises r WHERE r.activity_id=a.id AND r.seq=a.raise_count+1 AND r.kind='amount')
    AND NOT EXISTS(SELECT 1 FROM claims c WHERE c.activity_id=OLD.activity_id AND c.inventory_id=OLD.id)))
BEGIN SELECT RAISE(ABORT,'immutable_queue'); END;
--> statement-breakpoint
DROP TRIGGER reward_inventory_queue_insert_guard;--> statement-breakpoint
CREATE TRIGGER reward_inventory_queue_insert_guard BEFORE INSERT ON reward_inventory
WHEN EXISTS(SELECT 1 FROM activities a WHERE a.id=NEW.activity_id AND a.opened_at IS NOT NULL
  AND (a.random_version IS NOT NULL OR a.funding='balance') AND a.draw_state IS NULL AND a.participation_mode!='code'
  AND NOT EXISTS(SELECT 1 FROM activity_raises r WHERE r.activity_id=a.id AND r.seq=a.raise_count+1 AND r.kind='shares'
    AND NEW.position>=r.total_before AND NEW.position<r.total_before+r.share_count))
BEGIN SELECT RAISE(ABORT,'immutable_queue'); END;
--> statement-breakpoint
-- As 0019's, but the 加注 being added may bring more 中奖名额.
DROP TRIGGER activities_draw_config_immutable;
--> statement-breakpoint
CREATE TRIGGER activities_draw_config_immutable BEFORE UPDATE ON activities
WHEN OLD.opened_at IS NOT NULL AND json_extract(OLD.config,'$.money.mode')='timed_draw'
 AND (json_extract(NEW.config,'$.money') IS NOT json_extract(OLD.config,'$.money')
   OR NEW.merchant_id IS NOT OLD.merchant_id OR NEW.allocation IS NOT OLD.allocation
   OR (NEW.total_count IS NOT OLD.total_count AND NOT EXISTS(SELECT 1 FROM activity_raises
     WHERE activity_id=OLD.id AND seq=OLD.raise_count+1)) OR NEW.deadline IS NOT OLD.deadline)
BEGIN SELECT RAISE(ABORT,'immutable_draw_config'); END;
--> statement-breakpoint
-- As 0019's, and a raised 限时开奖 is drawn only by code that knows 加注:
-- older code would draw the pool it opened with.
DROP TRIGGER activity_draw_plans_insert_guard;
--> statement-breakpoint
CREATE TRIGGER activity_draw_plans_insert_guard BEFORE INSERT ON activity_draw_plans
WHEN EXISTS(SELECT 1 FROM activity_draw_plans WHERE activity_id=NEW.activity_id)
 OR NOT EXISTS(SELECT 1 FROM activities WHERE id=NEW.activity_id AND draw_state='settling'
   AND registered_count=NEW.participant_count AND draw_closed_at IS NOT NULL)
 OR NOT json_valid(NEW.payload)
 OR EXISTS(SELECT 1 FROM activities WHERE id=NEW.activity_id AND raise_count>0
   AND json_extract(NEW.payload,'$.policy') IS NOT 'timed_draw_v3')
BEGIN SELECT RAISE(ABORT,'invalid_draw_plan'); END;
--> statement-breakpoint
-- As 0037's, and a raised 限时开奖's proof names its 加注, all of them;
-- any other's names none.
DROP TRIGGER activity_random_proofs_insert_guard;
--> statement-breakpoint
CREATE TRIGGER activity_random_proofs_insert_guard BEFORE INSERT ON activity_random_proofs
WHEN NEW.randomness IS NOT NULL OR NEW.secret IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM activities a WHERE a.id=NEW.activity_id AND a.reward_type='ldc'
   AND a.deleted_at IS NULL AND a.opened_at IS NOT NULL AND a.random_version=NEW.version
   AND ((a.raise_count=0 AND NEW.raise_count IS NULL AND NEW.raise_hash IS NULL)
     OR (a.raise_count>0 AND NEW.kind='draw' AND NEW.raise_count=a.raise_count AND length(NEW.raise_hash)=64))
   AND ((NEW.kind='draw' AND a.draw_state='settling' AND a.draw_closed_at IS NOT NULL
       AND a.registered_count=NEW.roster_count
       AND NEW.round_at=(1692803367+(NEW.round-1)*3)*1000
       AND NEW.round_at>a.draw_closed_at AND NEW.round_at<=a.draw_closed_at+3000)
     OR (NEW.kind='queue' AND a.draw_state IS NULL AND a.claimed_count=0)))
BEGIN SELECT RAISE(ABORT,'invalid_random_proof'); END;
--> statement-breakpoint
DROP TRIGGER activity_random_proofs_immutable;--> statement-breakpoint
CREATE TRIGGER activity_random_proofs_immutable BEFORE UPDATE ON activity_random_proofs
WHEN NEW.activity_id IS NOT OLD.activity_id OR NEW.kind IS NOT OLD.kind OR NEW.version IS NOT OLD.version
 OR NEW.round IS NOT OLD.round OR NEW.round_at IS NOT OLD.round_at
 OR NEW.roster_hash IS NOT OLD.roster_hash OR NEW.roster_count IS NOT OLD.roster_count
 OR NEW.commitment IS NOT OLD.commitment OR NEW.secret_ciphertext IS NOT OLD.secret_ciphertext
 OR NEW.created_at IS NOT OLD.created_at
 OR NEW.raise_hash IS NOT OLD.raise_hash OR NEW.raise_count IS NOT OLD.raise_count
 OR (OLD.randomness IS NOT NULL AND (NEW.randomness IS NOT OLD.randomness OR NEW.signature IS NOT OLD.signature
   OR NEW.seed IS NOT OLD.seed OR NEW.fetched_at IS NOT OLD.fetched_at))
 OR (OLD.secret IS NOT NULL AND (NEW.secret IS NOT OLD.secret OR NEW.revealed_at IS NOT OLD.revealed_at))
 OR (OLD.secret IS NULL AND NEW.secret IS NOT NULL AND NOT EXISTS(SELECT 1 FROM activities a
   WHERE a.id=OLD.activity_id AND (a.ended_at IS NOT NULL OR a.claimed_count>=a.total_count
     OR a.deadline<=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))))
BEGIN SELECT RAISE(ABORT,'immutable_random_proof'); END;
--> statement-breakpoint
PRAGMA defer_foreign_keys=OFF;
