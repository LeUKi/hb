-- 到点执行, 微通知 and 封票 (docs/judge-wake-design.md, 2026-12-28): the
-- wakes of a protocol 5 红包 and whom each moved or spoke to, kept as its
-- judgments are. Nothing already there changes: no 红包 has a wake, is 封票
-- or asks for 微通知 until its 判定器 is deployed again with them.
CREATE TABLE `judge_wakes` (
	`activity_id` text NOT NULL,
	`n` integer NOT NULL,
	`due_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`tries` integer DEFAULT 0 NOT NULL,
	`failure` text,
	`failure_detail` text,
	`ran_at` integer,
	`judged_before` integer,
	`title` text,
	`state_ciphertext` text,
	`view` text,
	`wake_at` integer,
	`notices` integer,
	`reveal` text,
	`ends` integer DEFAULT false NOT NULL,
	`notified_at` integer,
	PRIMARY KEY(`activity_id`, `n`),
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "judge_wakes_shape" CHECK(typeof("judge_wakes"."n") = 'integer' AND "judge_wakes"."n" >= 1
        AND typeof("judge_wakes"."due_at") = 'integer' AND typeof("judge_wakes"."created_at") = 'integer' AND "judge_wakes"."due_at" > "judge_wakes"."created_at"
        AND typeof("judge_wakes"."tries") = 'integer' AND "judge_wakes"."tries" >= 0
        AND (("judge_wakes"."failure" IS NULL) = ("judge_wakes"."failure_detail" IS NULL))
        AND "judge_wakes"."ends" IN (0, 1)
        AND ("judge_wakes"."wake_at" IS NULL OR typeof("judge_wakes"."wake_at") = 'integer')
        AND ("judge_wakes"."notices" IS NULL OR (typeof("judge_wakes"."notices") = 'integer' AND "judge_wakes"."notices" BETWEEN 0 AND 20))
        AND (("judge_wakes"."ran_at" IS NULL AND "judge_wakes"."judged_before" IS NULL AND "judge_wakes"."title" IS NULL AND "judge_wakes"."state_ciphertext" IS NULL
            AND "judge_wakes"."view" IS NULL AND "judge_wakes"."wake_at" IS NULL AND "judge_wakes"."notices" IS NULL AND "judge_wakes"."reveal" IS NULL AND "judge_wakes"."ends" = 0 AND "judge_wakes"."notified_at" IS NULL)
          OR (typeof("judge_wakes"."ran_at") = 'integer' AND "judge_wakes"."ran_at" >= "judge_wakes"."due_at" AND "judge_wakes"."failure" IS NULL
            AND typeof("judge_wakes"."judged_before") = 'integer' AND "judge_wakes"."judged_before" >= 0 AND "judge_wakes"."title" IS NOT NULL
            AND ("judge_wakes"."notified_at" IS NULL OR typeof("judge_wakes"."notified_at") = 'integer'))))
);--> statement-breakpoint
CREATE UNIQUE INDEX `judge_wakes_waiting_unique` ON `judge_wakes` (`activity_id`) WHERE "judge_wakes"."ran_at" IS NULL;--> statement-breakpoint
CREATE INDEX `judge_wakes_due_idx` ON `judge_wakes` (`due_at`,`activity_id`) WHERE "judge_wakes"."ran_at" IS NULL AND "judge_wakes"."failure" IS NULL;--> statement-breakpoint
CREATE INDEX `judge_wakes_untold_idx` ON `judge_wakes` (`ran_at`,`activity_id`) WHERE "judge_wakes"."ran_at" IS NOT NULL AND "judge_wakes"."notified_at" IS NULL;--> statement-breakpoint
CREATE INDEX `judge_wakes_ends_idx` ON `judge_wakes` (`activity_id`) WHERE "judge_wakes"."ends" = 1;--> statement-breakpoint
CREATE TABLE `judge_wake_moves` (
	`activity_id` text NOT NULL,
	`n` integer NOT NULL,
	`position` integer NOT NULL,
	`user_id` text NOT NULL,
	`add_minor` integer NOT NULL,
	`before_minor` integer NOT NULL,
	`after_minor` integer NOT NULL,
	`message` text,
	`notify` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`activity_id`, `n`, `position`),
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`activity_id`,`n`) REFERENCES `judge_wakes`(`activity_id`,`n`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "judge_wake_moves_shape" CHECK(typeof("judge_wake_moves"."position") = 'integer' AND "judge_wake_moves"."position" BETWEEN 0 AND 499
        AND typeof("judge_wake_moves"."add_minor") = 'integer'
        AND typeof("judge_wake_moves"."before_minor") = 'integer' AND "judge_wake_moves"."before_minor" >= 0
        AND typeof("judge_wake_moves"."after_minor") = 'integer' AND "judge_wake_moves"."after_minor" >= 0
        AND ("judge_wake_moves"."message" IS NULL OR length("judge_wake_moves"."message") BETWEEN 1 AND 200)
        AND "judge_wake_moves"."notify" IN (0, 1) AND ("judge_wake_moves"."notify" = 0 OR "judge_wake_moves"."message" IS NOT NULL)
        AND typeof("judge_wake_moves"."created_at") = 'integer')
);--> statement-breakpoint
CREATE UNIQUE INDEX `judge_wake_moves_person_unique` ON `judge_wake_moves` (`activity_id`,`user_id`,`n`);--> statement-breakpoint
ALTER TABLE `activity_code` ADD `sealed` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `activity_code` ADD `notices` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `activity_code` ADD `params_shown` text;--> statement-breakpoint
CREATE INDEX `code_judgments_first_idx` ON `code_judgments` (`activity_id`,`sequence`,`user_id`) WHERE "code_judgments"."attempt" = 0;--> statement-breakpoint
-- One waits at a time, the next only once the last has run, and only while
-- its 红包 takes submissions.
CREATE TRIGGER judge_wakes_insert_guard BEFORE INSERT ON judge_wakes
WHEN NEW.ran_at IS NOT NULL OR NEW.failure IS NOT NULL OR NEW.tries!=0
 OR NEW.n IS NOT (SELECT COALESCE(MAX(n)+1,1) FROM judge_wakes WHERE activity_id=NEW.activity_id)
 OR EXISTS(SELECT 1 FROM judge_wakes WHERE activity_id=NEW.activity_id AND ends=1)
 OR NOT EXISTS(SELECT 1 FROM activities a JOIN activity_code c ON c.activity_id=a.id
   WHERE a.id=NEW.activity_id AND a.participation_mode='code' AND a.opened_at IS NOT NULL AND a.ended_at IS NULL
     AND NEW.due_at<a.deadline AND c.protocol>=5 AND c.paused_at IS NULL AND c.stopped_at IS NULL)
BEGIN SELECT RAISE(ABORT,'invalid_judge_wake'); END;--> statement-breakpoint
-- Run once, under what code_judgments_insert_guard asks, after every
-- judgment and 加注 before it; then only its 微通知 are noted, once.
CREATE TRIGGER judge_wakes_update_guard BEFORE UPDATE ON judge_wakes
WHEN NEW.activity_id IS NOT OLD.activity_id OR NEW.n IS NOT OLD.n OR NEW.due_at IS NOT OLD.due_at
 OR NEW.created_at IS NOT OLD.created_at OR NEW.tries<OLD.tries OR OLD.failure IS NOT NULL
 OR (OLD.ran_at IS NOT NULL AND (OLD.notified_at IS NOT NULL OR NEW.notified_at IS NULL
   OR NEW.ran_at IS NOT OLD.ran_at OR NEW.tries IS NOT OLD.tries OR NEW.failure IS NOT NULL
   OR NEW.judged_before IS NOT OLD.judged_before OR NEW.title IS NOT OLD.title
   OR NEW.state_ciphertext IS NOT OLD.state_ciphertext OR NEW.view IS NOT OLD.view
   OR NEW.wake_at IS NOT OLD.wake_at OR NEW.notices IS NOT OLD.notices OR NEW.reveal IS NOT OLD.reveal
   OR NEW.ends IS NOT OLD.ends))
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
BEGIN SELECT RAISE(ABORT,'immutable_judge_wake'); END;--> statement-breakpoint
-- One that waited as its 红包 ended leaves nothing behind.
CREATE TRIGGER judge_wakes_delete_guard BEFORE DELETE ON judge_wakes
WHEN OLD.ran_at IS NOT NULL OR OLD.failure IS NOT NULL
 OR EXISTS(SELECT 1 FROM activities WHERE id=OLD.activity_id AND ended_at IS NULL)
BEGIN SELECT RAISE(ABORT,'immutable_judge_wake'); END;--> statement-breakpoint
-- As code_judgment_moves_insert_guard: with the wake that ran just now, of
-- someone judged here and not settled, from what they have pending.
CREATE TRIGGER judge_wake_moves_insert_guard BEFORE INSERT ON judge_wake_moves
WHEN NOT EXISTS(SELECT 1 FROM judge_wakes w JOIN activities a ON a.id=w.activity_id
   WHERE w.activity_id=NEW.activity_id AND w.n=NEW.n AND w.ran_at=NEW.created_at
     AND w.notified_at IS NULL AND a.ended_at IS NULL)
 OR EXISTS(SELECT 1 FROM judge_wakes WHERE activity_id=NEW.activity_id AND n>NEW.n)
 OR NEW.before_minor IS NOT (SELECT pending_minor FROM code_judge_people
   WHERE activity_id=NEW.activity_id AND user_id=NEW.user_id AND settled_at IS NULL)
BEGIN SELECT RAISE(ABORT,'invalid_judge_wake_move'); END;--> statement-breakpoint
CREATE TRIGGER judge_wake_moves_update_guard BEFORE UPDATE ON judge_wake_moves
BEGIN SELECT RAISE(ABORT,'immutable_judge_wake_move'); END;--> statement-breakpoint
CREATE TRIGGER judge_wake_moves_delete_guard BEFORE DELETE ON judge_wake_moves
BEGIN SELECT RAISE(ABORT,'immutable_judge_wake_move'); END;--> statement-breakpoint
-- 封票 is fixed from opening; what a newcomer sets aside and what is shown of
-- the 结束后公开 params start with setup(), and nothing shown is taken back.
CREATE TRIGGER activity_code_sealed_guard BEFORE UPDATE OF sealed, notices, params_shown ON activity_code
WHEN NEW.sealed NOT IN (0,1) OR typeof(NEW.notices)!='integer' OR NEW.notices NOT BETWEEN 0 AND 20
 OR (NEW.sealed IS NOT OLD.sealed
   AND EXISTS(SELECT 1 FROM activities WHERE id=OLD.activity_id AND opened_at IS NOT NULL))
 OR ((NEW.notices IS NOT OLD.notices OR NEW.params_shown IS NOT OLD.params_shown)
   AND NOT EXISTS(SELECT 1 FROM activities WHERE id=OLD.activity_id AND opened_at IS NOT NULL))
 OR (NEW.params_shown IS NOT NULL AND NOT json_valid(NEW.params_shown))
 OR (OLD.params_shown IS NOT NULL AND NEW.params_shown IS NULL)
BEGIN SELECT RAISE(ABORT,'invalid_activity_code'); END;--> statement-breakpoint
-- As 0082 has it, plus: later than the last 到点执行 too.
DROP TRIGGER activity_raises_insert_guard;--> statement-breakpoint
CREATE TRIGGER activity_raises_insert_guard BEFORE INSERT ON activity_raises
WHEN NEW.secret IS NOT NULL OR NEW.revealed_at IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM activities a WHERE a.id=NEW.activity_id AND a.reward_type='ldc'
   AND a.funding='balance' AND a.deleted_at IS NULL
   AND a.opened_at IS NOT NULL AND a.ended_at IS NULL AND a.archived_at IS NULL
   AND a.deadline>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
   AND NEW.seq=a.raise_count+1 AND NEW.claimed_before=a.claimed_count AND NEW.total_before=a.total_count
   AND (a.allow_raise=1 OR a.author_id=NEW.user_id)
   AND CASE WHEN a.participation_mode='code' THEN
     a.draw_state IS NULL AND NEW.kind='amount' AND NEW.unit_minor IS NULL
       AND EXISTS(SELECT 1 FROM activity_code c
         JOIN judge_versions v ON v.judge_id=c.judge_id AND v.n=c.judge_version AND v.fingerprint=c.fingerprint
         WHERE c.activity_id=a.id AND c.protocol>=5 AND c.paused_at IS NULL AND c.stopped_at IS NULL
           AND json_extract(v.declarations,'$.meta.raise')=1)
       AND NEW.created_at>COALESCE((SELECT judged_at FROM code_judgments
         WHERE activity_id=a.id ORDER BY sequence DESC LIMIT 1),0)
       AND NEW.created_at>COALESCE((SELECT ran_at FROM judge_wakes
         WHERE activity_id=a.id AND ran_at IS NOT NULL ORDER BY n DESC LIMIT 1),0)
   ELSE a.total_count+NEW.share_count<=1000 AND CASE json_extract(a.config,'$.money.mode')
     WHEN 'timed_draw' THEN a.random_version=2 AND a.draw_state='waiting'
     ELSE a.draw_state IS NULL AND a.claimed_count<a.total_count
       AND (a.random_version=2 OR json_extract(a.config,'$.money.mode')='fixed'
         OR (json_extract(a.config,'$.money.mode')='custom' AND a.allocation='sequential')) END END)
 OR NOT EXISTS(SELECT 1 FROM balance_settings WHERE id='global' AND raise_enabled=1)
 OR (SELECT COUNT(*) FROM activity_raises WHERE activity_id=NEW.activity_id AND user_id=NEW.user_id)>=10
 OR NEW.created_at<=COALESCE((SELECT MAX(claimed_at) FROM claims WHERE activity_id=NEW.activity_id),0)
BEGIN SELECT RAISE(ABORT,'invalid_raise'); END;--> statement-breakpoint
-- 判定器的微通知 start off: the 站长 turns them on once they are out.
UPDATE mini_settings SET kinds_off=json_insert(kinds_off,'$[#]','judge')
WHERE NOT EXISTS(SELECT 1 FROM json_each(kinds_off) WHERE value='judge');
