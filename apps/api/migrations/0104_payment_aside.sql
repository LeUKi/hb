-- 让到一边 (docs/payout-line-design.md §6, 2026-12-31): a payment whose
-- result stays unknown, and of which Credit says it has no order, no longer
-- holds up the ones behind it. Null for every payment there is; the API
-- before this one goes on as it did.
ALTER TABLE `payment_tasks` ADD `set_aside_at` integer;--> statement-breakpoint
CREATE INDEX `payment_tasks_merchant_aside_idx` ON `payment_tasks` (`merchant_id`,`created_at`,`id`) WHERE "payment_tasks"."set_aside_at" IS NOT NULL AND "payment_tasks"."status" IN ('pending','waiting','reconciling','sending');--> statement-breakpoint
-- As in 0089, but the platform app may be at another payment meanwhile: only
-- a request about this one stands in the way, and that is an attempt of it
-- not finished yet (written with the lease, and finished with it).
DROP TRIGGER balance_withdrawal_releases_insert_valid;--> statement-breakpoint
CREATE TRIGGER balance_withdrawal_releases_insert_valid BEFORE INSERT ON balance_withdrawal_releases
WHEN NOT EXISTS(SELECT 1 FROM payment_tasks p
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
    AND w.status='sending' AND l.status='active' AND l.remaining_minor=l.amount_minor AND l.amount_minor=w.debit_minor)
BEGIN SELECT RAISE(ABORT, 'withdrawal cannot be released'); END;
