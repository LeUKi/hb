-- 退回 (docs/balance-design.md §16, 2026-12-27): a 转账 that sends back one
-- its sender had received, or part of it. Nothing already there changes.
ALTER TABLE `balance_transfers` ADD `return_of` text REFERENCES balance_transfers(id);--> statement-breakpoint
CREATE INDEX `balance_transfers_return_idx` ON `balance_transfers` (`return_of`) WHERE "balance_transfers"."return_of" IS NOT NULL;--> statement-breakpoint
-- As 0042 has it, plus the last condition: a 退回 goes from who received the
-- 转账 to who made it, 🐟额 to 🐟额 and never by a key, is not of a 退回
-- itself, and with those before it is at most what the 转账 was. That
-- return_of stays as written is balance_transfers_immutable's (0034): no
-- column of a 转账 changes.
DROP TRIGGER balance_transfers_insert_valid;--> statement-breakpoint
CREATE TRIGGER balance_transfers_insert_valid
BEFORE INSERT ON balance_transfers
WHEN NOT EXISTS (SELECT 1 FROM users u WHERE u.id=NEW.to_user_id AND u.provider='linux_do' AND u.active=1
    AND u.external_id=NEW.recipient_external_id AND u.username=NEW.recipient_username)
  OR (NEW.api_key_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM balance_api_keys k
    WHERE k.id=NEW.api_key_id AND k.user_id=NEW.from_user_id AND k.revoked_at IS NULL))
  OR (NEW.destination='credit' AND NOT EXISTS (SELECT 1 FROM balance_withdrawals w
    WHERE w.id=NEW.withdrawal_id AND w.user_id=NEW.from_user_id AND w.status='sending'
      AND w.recipient_id=NEW.recipient_external_id AND w.recipient_username=NEW.recipient_username
      AND w.debit_minor=NEW.amount_minor))
  OR (NEW.return_of IS NOT NULL AND (NEW.destination!='balance' OR NEW.api_key_id IS NOT NULL
    OR NOT EXISTS (SELECT 1 FROM balance_transfers o
      WHERE o.id=NEW.return_of AND o.destination='balance' AND o.return_of IS NULL
        AND o.to_user_id=NEW.from_user_id AND o.from_user_id=NEW.to_user_id
        AND COALESCE((SELECT SUM(r.amount_minor) FROM balance_transfers r WHERE r.return_of=o.id),0)
          +NEW.amount_minor<=o.amount_minor)))
BEGIN
  SELECT RAISE(ABORT, 'transfer is inconsistent');
END;
