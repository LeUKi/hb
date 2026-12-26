-- A claimant's own payment that Credit refused as 不能转账给自己 or 金额不对
-- ends failed too, as a 转入🐟额's does since 0081 (docs/claim-convert-design.md
-- §5.2, the user 2026-12-27): nobody can put either right, and it stayed in
-- attention for ever. The evidence trigger is as in 0089, with its two
-- limits to conversion_id gone: where a payment whose last send was refused
-- so, on record, is no longer unclear, and where one stopped in attention by
-- such a refusal, with no order and nothing in flight, ends. No rows change
-- here: the payments job ends them (payments/resend.ts).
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
     OR COALESCE(NEW.send_block_reason,'') IN ('self_payment','validation'))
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
     OR (NEW.source='claim' AND OLD.status='attention'
       AND NEW.recovery_policy IS 'claim_same_order_v1'
       AND COALESCE(NEW.send_block_reason,'') IN ('self_payment','validation')
       AND EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=NEW.id AND a.operation='send'
         AND a.outcome='rejected' AND a.reason=NEW.send_block_reason AND a.no_order_evidence='protocol_rejection_v1')
       AND NOT EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=NEW.id AND a.finished_at IS NULL))))))
BEGIN SELECT RAISE(ABORT, 'observed real payment evidence cannot be cleared'); END;
