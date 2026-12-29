ALTER TABLE `judge_wakes` ADD `fetches_ciphertext` text;--> statement-breakpoint
-- As 0099 has it: run once, then only its 微通知 are noted. What it asked of
-- the network is written as it runs, and is as fixed as the rest.
DROP TRIGGER judge_wakes_update_guard;--> statement-breakpoint
CREATE TRIGGER judge_wakes_update_guard BEFORE UPDATE ON judge_wakes
WHEN NEW.activity_id IS NOT OLD.activity_id OR NEW.n IS NOT OLD.n OR NEW.due_at IS NOT OLD.due_at
 OR NEW.created_at IS NOT OLD.created_at OR NEW.tries<OLD.tries OR OLD.failure IS NOT NULL
 OR (OLD.ran_at IS NOT NULL AND (OLD.notified_at IS NOT NULL OR NEW.notified_at IS NULL
   OR NEW.ran_at IS NOT OLD.ran_at OR NEW.tries IS NOT OLD.tries OR NEW.failure IS NOT NULL
   OR NEW.judged_before IS NOT OLD.judged_before OR NEW.title IS NOT OLD.title
   OR NEW.state_ciphertext IS NOT OLD.state_ciphertext OR NEW.view IS NOT OLD.view
   OR NEW.wake_at IS NOT OLD.wake_at OR NEW.notices IS NOT OLD.notices OR NEW.reveal IS NOT OLD.reveal
   OR NEW.ends IS NOT OLD.ends OR NEW.fetches_ciphertext IS NOT OLD.fetches_ciphertext))
 OR (NEW.ran_at IS NULL AND NEW.fetches_ciphertext IS NOT NULL)
 OR (OLD.ran_at IS NULL AND NEW.ran_at IS NOT NULL AND (
   (NEW.view IS NOT NULL AND (NOT json_valid(NEW.view) OR length(CAST(NEW.view AS BLOB))>17408))
   OR NEW.judged_before IS NOT (SELECT COALESCE(MAX(sequence)+1,0) FROM code_judgments WHERE activity_id=OLD.activity_id)
   OR NEW.ran_at<COALESCE((SELECT judged_at FROM code_judgments WHERE activity_id=OLD.activity_id
     ORDER BY sequence DESC LIMIT 1),0)
   OR NEW.ran_at<COALESCE((SELECT created_at FROM activity_raises WHERE activity_id=OLD.activity_id
     ORDER BY seq DESC LIMIT 1),0)
   OR NOT EXISTS(SELECT 1 FROM activities a JOIN activity_code c ON c.activity_id=a.id
     WHERE a.id=OLD.activity_id AND a.opened_at IS NOT NULL AND a.ended_at IS NULL
       AND NEW.ran_at<a.deadline AND c.paused_at IS NULL AND c.stopped_at IS NULL)))
BEGIN SELECT RAISE(ABORT,'immutable_judge_wake'); END;
