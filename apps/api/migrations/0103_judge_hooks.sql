-- 新写法 (docs/judge-hooks-design.md, 2026-12-31): judge.js written with
-- hooks. A 红包 opened with one keeps what it exports (activity_code.hooks),
-- what is still to run or say (judge_timers), and its runs besides
-- submissions in judge_wakes and judge_wake_moves, which are made again with
-- room for them, as activity_announcements is for the 动态 of a run. What its
-- backend pushes is kept in judge_events. Nothing
-- already there changes: hooks is null for every 红包 so far, and the API
-- before this writes these tables as it did. hooks_level starts at 0, off.
CREATE TABLE `judge_notices_due` (
	`submission_row_id` text PRIMARY KEY NOT NULL,
	`activity_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`submission_row_id`) REFERENCES `code_judgments`(`submission_row_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "judge_notices_due_shape" CHECK(typeof("judge_notices_due"."created_at") = 'integer')
);
--> statement-breakpoint
CREATE INDEX `judge_notices_due_time_idx` ON `judge_notices_due` (`created_at`,`activity_id`);
--> statement-breakpoint
CREATE TABLE `judge_run_failures` (
	`id` text PRIMARY KEY NOT NULL,
	`activity_id` text NOT NULL,
	`hook` text NOT NULL,
	`event_id` text,
	`kind` text NOT NULL,
	`detail` text NOT NULL,
	`paused` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "judge_run_failures_shape" CHECK("judge_run_failures"."hook" IN ('onUserTimer','onHongbaoTimer','onHongbaoRaise','onHongbaoEnd','onBackendEvent')
        AND "judge_run_failures"."kind" IN ('threw','timeout','invalid','memory') AND length("judge_run_failures"."detail") <= 500
        AND "judge_run_failures"."paused" IN (0, 1) AND typeof("judge_run_failures"."created_at") = 'integer')
);
--> statement-breakpoint
CREATE INDEX `judge_run_failures_activity_time_idx` ON `judge_run_failures` (`activity_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE `judge_timers` (
	`activity_id` text NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`key` text NOT NULL,
	`due_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`tries` integer DEFAULT 0 NOT NULL,
	`title` text,
	`message` text,
	`enabled` integer DEFAULT true NOT NULL,
	PRIMARY KEY(`activity_id`, `user_id`, `kind`, `key`),
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "judge_timers_shape" CHECK("judge_timers"."kind" IN ('hongbao','raise','user','reminder') AND ("judge_timers"."kind" IN ('hongbao','raise')) = ("judge_timers"."user_id" = '')
        AND ("judge_timers"."kind" = 'hongbao') = ("judge_timers"."key" = '') AND length("judge_timers"."key") <= 32
        AND typeof("judge_timers"."due_at") = 'integer' AND "judge_timers"."due_at" % 60000 = 0 AND typeof("judge_timers"."created_at") = 'integer'
        AND typeof("judge_timers"."tries") = 'integer' AND "judge_timers"."tries" >= 0
        AND ("judge_timers"."kind" = 'reminder') = ("judge_timers"."title" IS NOT NULL) AND ("judge_timers"."title" IS NULL) = ("judge_timers"."message" IS NULL)
        AND ("judge_timers"."title" IS NULL OR (length("judge_timers"."title") BETWEEN 1 AND 20 AND length("judge_timers"."message") BETWEEN 1 AND 200))
        AND "judge_timers"."enabled" IN (0, 1) AND ("judge_timers"."enabled" = 1 OR "judge_timers"."kind" = 'reminder'))
);
--> statement-breakpoint
CREATE INDEX `judge_timers_next_idx` ON `judge_timers` (`activity_id`,`due_at`) WHERE "judge_timers"."enabled" = 1;
--> statement-breakpoint
CREATE INDEX `judge_timers_due_idx` ON `judge_timers` (`due_at`,`activity_id`) WHERE "judge_timers"."enabled" = 1;
--> statement-breakpoint
CREATE TABLE `judge_events` (
	`activity_id` text NOT NULL,
	`id` text NOT NULL,
	`seq` integer NOT NULL,
	`kind` text NOT NULL,
	`type` text,
	`origin` text NOT NULL,
	`key` text NOT NULL,
	`digest` text NOT NULL,
	`body_ciphertext` text,
	`items` integer NOT NULL,
	`results` text,
	`run_n` integer,
	`outcome` text,
	`detail` text,
	`arrived_at` integer NOT NULL,
	`finished_at` integer,
	PRIMARY KEY(`activity_id`, `id`),
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "judge_events_shape" CHECK(length("judge_events"."id") BETWEEN 1 AND 64 AND "judge_events"."id" NOT GLOB '*[^A-Za-z0-9._-]*'
        AND typeof("judge_events"."seq") = 'integer' AND "judge_events"."seq" >= 1
        AND "judge_events"."kind" IN ('users','hongbao') AND ("judge_events"."kind" = 'hongbao') = ("judge_events"."type" IS NOT NULL)
        AND typeof("judge_events"."items") = 'integer' AND "judge_events"."items" BETWEEN 1 AND 500
        AND ("judge_events"."kind" = 'users' OR ("judge_events"."items" = 1 AND "judge_events"."results" IS NULL))
        AND ("judge_events"."run_n" IS NULL OR ("judge_events"."kind" = 'hongbao' AND "judge_events"."outcome" IS NOT NULL AND "judge_events"."outcome" = 'done'))
        AND ("judge_events"."outcome" IS NULL OR "judge_events"."outcome" IN ('done','failed','ended','paused','stopped','key','full'))
        AND ("judge_events"."outcome" IS NULL) = ("judge_events"."finished_at" IS NULL)
        AND ("judge_events"."detail" IS NULL OR length("judge_events"."detail") <= 500)
        AND typeof("judge_events"."arrived_at") = 'integer' AND ("judge_events"."finished_at" IS NULL OR typeof("judge_events"."finished_at") = 'integer'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `judge_events_seq_unique` ON `judge_events` (`activity_id`,`seq`);
--> statement-breakpoint
CREATE UNIQUE INDEX `judge_events_waiting_unique` ON `judge_events` (`activity_id`) WHERE "judge_events"."finished_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `judge_events_items_idx` ON `judge_events` (`activity_id`) WHERE "judge_events"."kind" = 'users' AND "judge_events"."body_ciphertext" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `judge_events_finished_idx` ON `judge_events` (`finished_at`);
--> statement-breakpoint
CREATE TABLE `judge_backend_keys` (
	`origin` text PRIMARY KEY NOT NULL,
	`keys` text,
	`fetched_at` integer,
	`tried_at` integer NOT NULL,
	`failure` text,
	`replaced_at` integer,
	CONSTRAINT "judge_backend_keys_shape" CHECK(("judge_backend_keys"."keys" IS NULL) = ("judge_backend_keys"."fetched_at" IS NULL) AND ("judge_backend_keys"."keys" IS NULL OR json_valid("judge_backend_keys"."keys"))
        AND typeof("judge_backend_keys"."tried_at") = 'integer')
);
--> statement-breakpoint
CREATE TABLE `judge_backend_stops` (
	`id` text PRIMARY KEY NOT NULL,
	`origin` text NOT NULL,
	`judge_id` text DEFAULT '' NOT NULL,
	`reason` text,
	`stopped_at` integer NOT NULL,
	`stopped_by_user_id` text NOT NULL,
	`hongbao_stopped_at` integer,
	`hongbao_stopped_by_user_id` text,
	`lifted_at` integer,
	`lifted_by_user_id` text,
	FOREIGN KEY (`stopped_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`hongbao_stopped_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lifted_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "judge_backend_stops_shape" CHECK(("judge_backend_stops"."reason" IS NULL OR length("judge_backend_stops"."reason") BETWEEN 1 AND 400) AND typeof("judge_backend_stops"."stopped_at") = 'integer'
        AND ("judge_backend_stops"."hongbao_stopped_at" IS NULL OR ("judge_backend_stops"."judge_id" = '' AND typeof("judge_backend_stops"."hongbao_stopped_at") = 'integer'))
        AND ("judge_backend_stops"."hongbao_stopped_at" IS NULL) = ("judge_backend_stops"."hongbao_stopped_by_user_id" IS NULL)
        AND ("judge_backend_stops"."lifted_at" IS NULL OR typeof("judge_backend_stops"."lifted_at") = 'integer') AND ("judge_backend_stops"."lifted_at" IS NULL) = ("judge_backend_stops"."lifted_by_user_id" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `judge_backend_stops_active_unique` ON `judge_backend_stops` (`origin`,`judge_id`) WHERE "judge_backend_stops"."lifted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `judge_backend_stops_admin_idx` ON `judge_backend_stops` (`stopped_at`) WHERE "judge_backend_stops"."judge_id" = '';
--> statement-breakpoint
CREATE INDEX `judge_backend_stops_hongbao_idx` ON `judge_backend_stops` (`hongbao_stopped_at`) WHERE "judge_backend_stops"."hongbao_stopped_at" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `judge_backend_stops_lifted_idx` ON `judge_backend_stops` (`lifted_at`) WHERE "judge_backend_stops"."judge_id" = '' AND "judge_backend_stops"."lifted_at" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE `code_failures` ADD `hook` text;
--> statement-breakpoint
ALTER TABLE `code_failures` ADD `event_id` text;
--> statement-breakpoint
ALTER TABLE `activity_code` ADD `hooks` text;
--> statement-breakpoint
ALTER TABLE `activity_code` ADD `run_bytes` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `activity_code` ADD `settling_run` integer CHECK(`settling_run` IS NULL OR typeof(`settling_run`)='integer');
--> statement-breakpoint
ALTER TABLE `activity_code` ADD `end_first_at` integer CHECK(`end_first_at` IS NULL OR typeof(`end_first_at`)='integer');
--> statement-breakpoint
ALTER TABLE `activity_code` ADD `end_next_at` integer CHECK(`end_next_at` IS NULL OR typeof(`end_next_at`)='integer');
--> statement-breakpoint
ALTER TABLE `activity_code` ADD `end_ran_at` integer CHECK(`end_ran_at` IS NULL OR typeof(`end_ran_at`)='integer');
--> statement-breakpoint
CREATE INDEX `activity_code_settling_run_idx` ON `activity_code` (`activity_id`) WHERE "activity_code"."settling_run" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE `code_judgment_moves` ADD `notify` integer DEFAULT false NOT NULL CHECK(`notify` IN (0,1));
--> statement-breakpoint
ALTER TABLE `code_judgment_moves` ADD `last` integer DEFAULT false NOT NULL CHECK(`last` IN (0,1));
--> statement-breakpoint
ALTER TABLE `code_judgments` ADD `hook` text CHECK(`hook` IS NULL OR `hook` IN ('onUserJoin','onUserSubmit','onBackendUserEvent'));
--> statement-breakpoint
ALTER TABLE `code_judge_people` ADD `notice` text CHECK(`notice` IS NULL OR length(`notice`) BETWEEN 1 AND 36);
--> statement-breakpoint
ALTER TABLE `code_judge_people` ADD `told_last` integer DEFAULT false NOT NULL CHECK(`told_last` IN (0,1));
--> statement-breakpoint
ALTER TABLE `judge_checks` ADD `hooks` text;
--> statement-breakpoint
ALTER TABLE `judge_settings` ADD `hooks_level` integer DEFAULT 0 NOT NULL CHECK(typeof(`hooks_level`)='integer' AND `hooks_level` BETWEEN 0 AND 3);
--> statement-breakpoint
-- The runs and whom each moved, set down beside while their tables are made
-- again: neither is ever without what the other points to.
CREATE TABLE `__old_judge_wakes` AS SELECT `activity_id`,`n`,`due_at`,`created_at`,`tries`,`failure`,`failure_detail`,`ran_at`,`judged_before`,`title`,`state_ciphertext`,`view`,`wake_at`,`notices`,`reveal`,`ends`,`notified_at`,`fetches_ciphertext` FROM `judge_wakes`;
--> statement-breakpoint
CREATE TABLE `__old_judge_wake_moves` AS SELECT `activity_id`,`n`,`position`,`user_id`,`add_minor`,`before_minor`,`after_minor`,`message`,`notify`,`last`,`created_at` FROM `judge_wake_moves`;
--> statement-breakpoint
DROP TABLE `judge_wake_moves`;
--> statement-breakpoint
DROP TABLE `judge_wakes`;
--> statement-breakpoint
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
	`fetches_ciphertext` text,
	`hook` text,
	`event_id` text,
	`given_ciphertext` text,
	`ledger_ciphertext` text,
	`bytes` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`activity_id`, `n`),
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "judge_wakes_shape" CHECK(typeof("judge_wakes"."n") = 'integer' AND "judge_wakes"."n" >= 1
        AND typeof("judge_wakes"."due_at") = 'integer' AND typeof("judge_wakes"."created_at") = 'integer'
        AND (("judge_wakes"."hook" IS NULL AND "judge_wakes"."due_at" > "judge_wakes"."created_at" AND "judge_wakes"."event_id" IS NULL
            AND "judge_wakes"."given_ciphertext" IS NULL AND "judge_wakes"."ledger_ciphertext" IS NULL AND "judge_wakes"."bytes" = 0)
          OR ("judge_wakes"."hook" IS NOT NULL AND "judge_wakes"."hook" IN ('onUserTimer','onHongbaoTimer','onHongbaoRaise','onHongbaoEnd','onBackendEvent')
            AND typeof("judge_wakes"."ran_at") = 'integer' AND "judge_wakes"."created_at" = "judge_wakes"."ran_at" AND "judge_wakes"."ledger_ciphertext" IS NOT NULL
            AND typeof("judge_wakes"."bytes") = 'integer' AND "judge_wakes"."bytes" >= 1
            AND ("judge_wakes"."hook" = 'onBackendEvent') = ("judge_wakes"."event_id" IS NOT NULL)))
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
);
--> statement-breakpoint
INSERT INTO `judge_wakes`(`activity_id`,`n`,`due_at`,`created_at`,`tries`,`failure`,`failure_detail`,`ran_at`,`judged_before`,`title`,`state_ciphertext`,`view`,`wake_at`,`notices`,`reveal`,`ends`,`notified_at`,`fetches_ciphertext`) SELECT `activity_id`,`n`,`due_at`,`created_at`,`tries`,`failure`,`failure_detail`,`ran_at`,`judged_before`,`title`,`state_ciphertext`,`view`,`wake_at`,`notices`,`reveal`,`ends`,`notified_at`,`fetches_ciphertext` FROM `__old_judge_wakes`;
--> statement-breakpoint
CREATE UNIQUE INDEX `judge_wakes_waiting_unique` ON `judge_wakes` (`activity_id`) WHERE "judge_wakes"."ran_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `judge_wakes_due_idx` ON `judge_wakes` (`due_at`,`activity_id`) WHERE "judge_wakes"."ran_at" IS NULL AND "judge_wakes"."failure" IS NULL;
--> statement-breakpoint
CREATE INDEX `judge_wakes_untold_idx` ON `judge_wakes` (`ran_at`,`activity_id`) WHERE "judge_wakes"."ran_at" IS NOT NULL AND "judge_wakes"."notified_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `judge_wakes_ends_idx` ON `judge_wakes` (`activity_id`) WHERE "judge_wakes"."ends" = 1;
--> statement-breakpoint
CREATE TABLE `judge_wake_moves` (
	`activity_id` text NOT NULL,
	`n` integer NOT NULL,
	`position` integer NOT NULL,
	`user_id` text NOT NULL,
	`add_minor` integer NOT NULL,
	`before_minor` integer NOT NULL,
	`after_minor` integer NOT NULL,
	`settles` integer DEFAULT false NOT NULL,
	`message` text,
	`notify` integer DEFAULT false NOT NULL,
	`last` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`activity_id`, `n`, `position`),
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`activity_id`,`n`) REFERENCES `judge_wakes`(`activity_id`,`n`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "judge_wake_moves_shape" CHECK(typeof("judge_wake_moves"."position") = 'integer' AND "judge_wake_moves"."position" BETWEEN 0 AND 4999
        AND typeof("judge_wake_moves"."add_minor") = 'integer'
        AND typeof("judge_wake_moves"."before_minor") = 'integer' AND "judge_wake_moves"."before_minor" >= 0
        AND typeof("judge_wake_moves"."after_minor") = 'integer' AND "judge_wake_moves"."after_minor" >= 0
        AND ("judge_wake_moves"."message" IS NULL OR length("judge_wake_moves"."message") BETWEEN 1 AND 200)
        AND "judge_wake_moves"."notify" IN (0, 1) AND ("judge_wake_moves"."notify" = 0 OR "judge_wake_moves"."message" IS NOT NULL)
        AND "judge_wake_moves"."settles" IN (0, 1)
        AND typeof("judge_wake_moves"."created_at") = 'integer')
);
--> statement-breakpoint
INSERT INTO `judge_wake_moves`(`activity_id`,`n`,`position`,`user_id`,`add_minor`,`before_minor`,`after_minor`,`message`,`notify`,`last`,`created_at`) SELECT `activity_id`,`n`,`position`,`user_id`,`add_minor`,`before_minor`,`after_minor`,`message`,`notify`,`last`,`created_at` FROM `__old_judge_wake_moves`;
--> statement-breakpoint
CREATE UNIQUE INDEX `judge_wake_moves_person_unique` ON `judge_wake_moves` (`activity_id`,`user_id`,`n`);
--> statement-breakpoint
DROP TABLE `__old_judge_wake_moves`;
--> statement-breakpoint
DROP TABLE `__old_judge_wakes`;
--> statement-breakpoint
CREATE TABLE `__new_activity_announcements` (
	`activity_id` text NOT NULL,
	`n` integer NOT NULL,
	`user_id` text NOT NULL,
	`submission_row_id` text,
	`run_n` integer,
	`text` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`activity_id`, `n`),
	FOREIGN KEY (`activity_id`) REFERENCES `activities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`submission_row_id`) REFERENCES `code_judgments`(`submission_row_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`activity_id`,`run_n`) REFERENCES `judge_wakes`(`activity_id`,`n`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "activity_announcements_shape" CHECK(typeof("__new_activity_announcements"."n") = 'integer' AND "__new_activity_announcements"."n" >= 0
        AND ("__new_activity_announcements"."submission_row_id" IS NULL) <> ("__new_activity_announcements"."run_n" IS NULL)
        AND length("__new_activity_announcements"."text") BETWEEN 1 AND 100
        AND typeof("__new_activity_announcements"."created_at") = 'integer')
);
--> statement-breakpoint
INSERT INTO `__new_activity_announcements`(`activity_id`,`n`,`user_id`,`submission_row_id`,`text`,`created_at`) SELECT `activity_id`,`n`,`user_id`,`submission_row_id`,`text`,`created_at` FROM `activity_announcements`;
--> statement-breakpoint
DROP TABLE `activity_announcements`;
--> statement-breakpoint
ALTER TABLE `__new_activity_announcements` RENAME TO `activity_announcements`;
--> statement-breakpoint
CREATE UNIQUE INDEX `activity_announcements_judgment_unique` ON `activity_announcements` (`submission_row_id`);
--> statement-breakpoint
-- What it opened with is set as it opens and fixed from then, like its
-- network; what its runs weigh only grows, and only while it is open.
CREATE TRIGGER activity_code_hooks_insert_guard BEFORE INSERT ON activity_code
WHEN NEW.hooks IS NOT NULL OR NEW.run_bytes!=0 OR NEW.settling_run IS NOT NULL
BEGIN SELECT RAISE(ABORT,'invalid_activity_code'); END;
--> statement-breakpoint
-- Whom its last run settled are paid some at a time: until all are, nothing
-- else is judged nor runs (code_judgments_hook_guard, judge_wakes_insert_guard).
CREATE TRIGGER activity_code_settling_guard BEFORE UPDATE OF settling_run ON activity_code
WHEN NEW.settling_run IS NOT OLD.settling_run AND (
 (NEW.settling_run IS NOT NULL AND (OLD.settling_run IS NOT NULL OR NOT EXISTS(SELECT 1 FROM judge_wakes w
    WHERE w.activity_id=OLD.activity_id AND w.n=NEW.settling_run AND w.hook IS NOT NULL
      AND w.n=(SELECT MAX(n) FROM judge_wakes WHERE activity_id=OLD.activity_id))))
 OR (NEW.settling_run IS NULL AND EXISTS(SELECT 1 FROM judge_wake_moves m
    JOIN code_judge_people p ON p.activity_id=m.activity_id AND p.user_id=m.user_id
    WHERE m.activity_id=OLD.activity_id AND m.n=OLD.settling_run AND m.settles=1 AND p.settled_at IS NULL)))
BEGIN SELECT RAISE(ABORT,'invalid_activity_code'); END;
--> statement-breakpoint
CREATE TRIGGER activity_code_hooks_guard BEFORE UPDATE OF hooks, run_bytes ON activity_code
WHEN (NEW.hooks IS NOT NULL AND (NEW.protocol<5 OR NOT json_valid(NEW.hooks) OR json_type(NEW.hooks,'$.names') IS NOT 'array'))
 OR (NEW.hooks IS NOT OLD.hooks AND EXISTS(SELECT 1 FROM activities WHERE id=OLD.activity_id AND opened_at IS NOT NULL))
 OR typeof(NEW.run_bytes)!='integer' OR NEW.run_bytes<OLD.run_bytes
 OR (NEW.run_bytes IS NOT OLD.run_bytes AND (NEW.hooks IS NULL
   OR NOT EXISTS(SELECT 1 FROM activities WHERE id=OLD.activity_id AND opened_at IS NOT NULL)))
BEGIN SELECT RAISE(ABORT,'invalid_activity_code'); END;
--> statement-breakpoint
-- onHongbaoEnd runs once it is over, and is over once: until then nobody is
-- settled (judge/ending.ts), and what follows may still move their money.
CREATE TRIGGER activity_code_end_guard BEFORE UPDATE OF end_first_at, end_next_at, end_ran_at ON activity_code
WHEN (NEW.end_first_at IS NOT OLD.end_first_at OR NEW.end_next_at IS NOT OLD.end_next_at OR NEW.end_ran_at IS NOT OLD.end_ran_at)
 AND NOT EXISTS(SELECT 1 FROM activities a JOIN activity_code c ON c.activity_id=a.id
     WHERE a.id=OLD.activity_id AND a.end_reason IN ('expired','manual') AND c.end_ran_at IS NULL AND c.settled_at IS NULL
       AND c.paused_at IS NULL AND c.stopped_at IS NULL
       AND EXISTS(SELECT 1 FROM json_each(c.hooks,'$.names') WHERE value='onHongbaoEnd'))
BEGIN SELECT RAISE(ABORT,'invalid_activity_code'); END;
--> statement-breakpoint
CREATE TRIGGER judge_checks_hooks_insert_guard BEFORE INSERT ON judge_checks
WHEN NEW.hooks IS NOT NULL AND (NEW.protocol<5 OR NOT json_valid(NEW.hooks) OR json_type(NEW.hooks,'$.names') IS NOT 'array')
BEGIN SELECT RAISE(ABORT,'invalid_judge_check'); END;
--> statement-breakpoint
CREATE TRIGGER judge_checks_hooks_guard BEFORE UPDATE OF hooks ON judge_checks
WHEN NEW.hooks IS NOT OLD.hooks AND (OLD.hooks IS NOT NULL OR NEW.protocol<5 OR NOT json_valid(NEW.hooks)
  OR json_type(NEW.hooks,'$.names') IS NOT 'array')
BEGIN SELECT RAISE(ABORT,'immutable_judge_check'); END;
--> statement-breakpoint
-- A judgment by a hook in a 红包 that opened with one, by judge() elsewhere;
-- by onBackendUserEvent what its backend pushed, and nothing else; none while
-- whom a run settled wait to be paid.
CREATE TRIGGER code_judgments_hook_guard BEFORE INSERT ON code_judgments
WHEN (NEW.hook IS NULL) IS NOT (SELECT c.hooks IS NULL FROM activity_code c WHERE c.activity_id=NEW.activity_id)
 OR (NEW.hook IS 'onBackendUserEvent') IS NOT (SELECT substr(submission_id,1,6)='event:' FROM redemption_submissions WHERE id=NEW.submission_row_id)
 OR EXISTS(SELECT 1 FROM activity_code WHERE activity_id=NEW.activity_id AND settling_run IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'invalid_code_judgment'); END;
--> statement-breakpoint
-- As 0099 has it for wake(). A hook's run comes whole, as it ran: under what
-- judge_wakes_update_guard asks of a wake that runs, by a hook the 红包
-- opened with, and after the run before it, whoever that settled paid.
-- onHongbaoEnd's alone runs once it is over, before anyone is settled for it.
CREATE TRIGGER judge_wakes_insert_guard BEFORE INSERT ON judge_wakes
WHEN NEW.failure IS NOT NULL OR NEW.tries!=0
 OR NEW.n IS NOT (SELECT COALESCE(MAX(n)+1,1) FROM judge_wakes WHERE activity_id=NEW.activity_id)
 OR EXISTS(SELECT 1 FROM judge_wakes WHERE activity_id=NEW.activity_id AND ends=1)
 OR (NEW.hook IS NULL AND (NEW.ran_at IS NOT NULL
   OR NOT EXISTS(SELECT 1 FROM activities a JOIN activity_code c ON c.activity_id=a.id
     WHERE a.id=NEW.activity_id AND a.participation_mode='code' AND a.opened_at IS NOT NULL AND a.ended_at IS NULL
       AND NEW.due_at<a.deadline AND c.protocol>=5 AND c.hooks IS NULL AND c.paused_at IS NULL AND c.stopped_at IS NULL)))
 OR (NEW.hook IS NOT NULL AND (
   (NEW.view IS NOT NULL AND (NOT json_valid(NEW.view) OR length(CAST(NEW.view AS BLOB))>17408))
   OR NEW.judged_before IS NOT (SELECT COALESCE(MAX(sequence)+1,0) FROM code_judgments WHERE activity_id=NEW.activity_id)
   OR NEW.ran_at<COALESCE((SELECT judged_at FROM code_judgments WHERE activity_id=NEW.activity_id
     ORDER BY sequence DESC LIMIT 1),0)
   OR NEW.ran_at<COALESCE((SELECT created_at FROM activity_raises WHERE activity_id=NEW.activity_id
     ORDER BY seq DESC LIMIT 1),0)
   OR NEW.ran_at<COALESCE((SELECT ran_at FROM judge_wakes WHERE activity_id=NEW.activity_id
     ORDER BY n DESC LIMIT 1),0)
   OR NOT EXISTS(SELECT 1 FROM activities a JOIN activity_code c ON c.activity_id=a.id
     WHERE a.id=NEW.activity_id AND a.participation_mode='code' AND a.opened_at IS NOT NULL
       AND CASE WHEN NEW.hook='onHongbaoEnd'
         THEN a.end_reason IN ('expired','manual') AND NEW.ran_at>=a.ended_at AND c.end_ran_at IS NULL AND c.settled_at IS NULL
         ELSE a.ended_at IS NULL AND NEW.ran_at<a.deadline END
       AND c.paused_at IS NULL AND c.stopped_at IS NULL AND c.settling_run IS NULL
       AND (NEW.fetches_ciphertext IS NULL OR c.network IS NOT NULL)
       AND EXISTS(SELECT 1 FROM json_each(c.hooks,'$.names') WHERE value=NEW.hook))))
BEGIN SELECT RAISE(ABORT,'invalid_judge_wake'); END;
--> statement-breakpoint
-- As 0101 has it; what a hook's run has besides is fixed too.
CREATE TRIGGER judge_wakes_update_guard BEFORE UPDATE ON judge_wakes
WHEN NEW.activity_id IS NOT OLD.activity_id OR NEW.n IS NOT OLD.n OR NEW.due_at IS NOT OLD.due_at
 OR NEW.created_at IS NOT OLD.created_at OR NEW.tries<OLD.tries OR OLD.failure IS NOT NULL
 OR NEW.hook IS NOT OLD.hook OR NEW.event_id IS NOT OLD.event_id OR NEW.given_ciphertext IS NOT OLD.given_ciphertext
 OR NEW.ledger_ciphertext IS NOT OLD.ledger_ciphertext OR NEW.bytes IS NOT OLD.bytes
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
--> statement-breakpoint
CREATE TRIGGER judge_wakes_delete_guard BEFORE DELETE ON judge_wakes
WHEN OLD.ran_at IS NOT NULL OR OLD.failure IS NOT NULL
 OR EXISTS(SELECT 1 FROM activities WHERE id=OLD.activity_id AND ended_at IS NULL)
BEGIN SELECT RAISE(ABORT,'immutable_judge_wake'); END;
--> statement-breakpoint
-- As 0099 has it; and only a hook settles anyone. A run with nobody to tell
-- is noted as told from the start. onHongbaoEnd's comes after the end, for up
-- to 5000 people, all of whom are settled next.
CREATE TRIGGER judge_wake_moves_insert_guard BEFORE INSERT ON judge_wake_moves
WHEN NOT EXISTS(SELECT 1 FROM judge_wakes w JOIN activities a ON a.id=w.activity_id
   WHERE w.activity_id=NEW.activity_id AND w.n=NEW.n AND w.ran_at=NEW.created_at
     AND (w.notified_at IS NULL OR (w.hook IS NOT NULL AND NEW.notify=0))
     AND CASE WHEN w.hook='onHongbaoEnd' THEN NEW.settles=0
       ELSE a.ended_at IS NULL AND (NEW.settles=0 OR w.hook IS NOT NULL) AND NEW.position<500 END)
 OR EXISTS(SELECT 1 FROM judge_wakes WHERE activity_id=NEW.activity_id AND n>NEW.n)
 OR NEW.before_minor IS NOT (SELECT pending_minor FROM code_judge_people
   WHERE activity_id=NEW.activity_id AND user_id=NEW.user_id AND settled_at IS NULL)
BEGIN SELECT RAISE(ABORT,'invalid_judge_wake_move'); END;
--> statement-breakpoint
CREATE TRIGGER judge_wake_moves_update_guard BEFORE UPDATE ON judge_wake_moves
BEGIN SELECT RAISE(ABORT,'immutable_judge_wake_move'); END;
--> statement-breakpoint
CREATE TRIGGER judge_wake_moves_delete_guard BEFORE DELETE ON judge_wake_moves
BEGIN SELECT RAISE(ABORT,'immutable_judge_wake_move'); END;
--> statement-breakpoint
-- As 0054 has it; or with a hook's run just now, about someone who plays.
CREATE TRIGGER activity_announcements_insert_guard BEFORE INSERT ON activity_announcements
WHEN (NEW.submission_row_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM code_judgments j JOIN activity_code c ON c.activity_id=j.activity_id
   WHERE j.submission_row_id=NEW.submission_row_id AND j.activity_id=NEW.activity_id AND j.user_id=NEW.user_id
     AND c.protocol>=4))
 OR (NEW.run_n IS NOT NULL AND (NOT EXISTS(SELECT 1 FROM judge_wakes w
     WHERE w.activity_id=NEW.activity_id AND w.n=NEW.run_n AND w.hook IS NOT NULL AND w.ran_at=NEW.created_at)
   OR NOT EXISTS(SELECT 1 FROM code_judge_people WHERE activity_id=NEW.activity_id AND user_id=NEW.user_id)))
 OR NEW.n IS NOT (SELECT COALESCE(MAX(n)+1,0) FROM activity_announcements WHERE activity_id=NEW.activity_id)
BEGIN SELECT RAISE(ABORT,'invalid_activity_announcement'); END;
--> statement-breakpoint
CREATE TRIGGER activity_announcements_update_guard BEFORE UPDATE ON activity_announcements
BEGIN SELECT RAISE(ABORT,'immutable_activity_announcement'); END;
--> statement-breakpoint
CREATE TRIGGER activity_announcements_delete_guard BEFORE DELETE ON activity_announcements
BEGIN SELECT RAISE(ABORT,'immutable_activity_announcement'); END;
--> statement-breakpoint
-- As 0054 has it; but onHongbaoEnd moves their pending once it is over.
DROP TRIGGER code_judge_people_update_guard;
--> statement-breakpoint
CREATE TRIGGER code_judge_people_update_guard BEFORE UPDATE ON code_judge_people
WHEN NEW.activity_id IS NOT OLD.activity_id OR NEW.user_id IS NOT OLD.user_id
 OR (OLD.settled_at IS NOT NULL AND (NEW.settled_at IS NOT OLD.settled_at OR NEW.settled_minor IS NOT OLD.settled_minor
   OR NEW.claim_id IS NOT OLD.claim_id OR NEW.pending_minor IS NOT OLD.pending_minor
   OR NEW.own_state_ciphertext IS NOT OLD.own_state_ciphertext OR NEW.own_view_ciphertext IS NOT OLD.own_view_ciphertext))
 OR ((NEW.pending_minor IS NOT OLD.pending_minor OR NEW.settled_at IS NOT OLD.settled_at
     OR NEW.own_state_ciphertext IS NOT OLD.own_state_ciphertext OR NEW.own_view_ciphertext IS NOT OLD.own_view_ciphertext)
   AND NOT EXISTS(SELECT 1 FROM activity_code WHERE activity_id=OLD.activity_id AND protocol>=5))
 OR (NEW.settled_at IS NULL AND NEW.pending_minor IS NOT OLD.pending_minor
   AND EXISTS(SELECT 1 FROM activities WHERE id=OLD.activity_id AND ended_at IS NOT NULL)
   AND NOT EXISTS(SELECT 1 FROM activities a JOIN activity_code c ON c.activity_id=a.id
     WHERE a.id=OLD.activity_id AND a.end_reason IN ('expired','manual') AND c.end_ran_at IS NULL AND c.settled_at IS NULL
       AND c.paused_at IS NULL AND c.stopped_at IS NULL
       AND EXISTS(SELECT 1 FROM json_each(c.hooks,'$.names') WHERE value='onHongbaoEnd')))
 OR (OLD.settled_at IS NULL AND NEW.settled_at IS NOT NULL AND (NEW.settled_minor IS NOT OLD.pending_minor
   OR (NEW.claim_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM claims c
     JOIN reward_inventory r ON r.activity_id=c.activity_id AND r.id=c.inventory_id
     WHERE c.id=NEW.claim_id AND c.activity_id=OLD.activity_id AND c.user_id=OLD.user_id AND r.amount_minor=NEW.settled_minor))))
BEGIN SELECT RAISE(ABORT,'invalid_code_judge_person'); END;
--> statement-breakpoint
-- 时间表: only while the 红包 is open, before its deadline, and a person's
-- only while they play. 加注 wait as one, for a hook that is told of them.
CREATE TRIGGER judge_timers_insert_guard BEFORE INSERT ON judge_timers
WHEN NOT EXISTS(SELECT 1 FROM activities a JOIN activity_code c ON c.activity_id=a.id
   WHERE a.id=NEW.activity_id AND a.opened_at IS NOT NULL AND a.ended_at IS NULL AND NEW.due_at<a.deadline
     AND c.hooks IS NOT NULL AND c.paused_at IS NULL AND c.stopped_at IS NULL)
 OR (NEW.user_id!='' AND NOT EXISTS(SELECT 1 FROM code_judge_people
   WHERE activity_id=NEW.activity_id AND user_id=NEW.user_id AND settled_at IS NULL))
 OR (NEW.kind='raise' AND (NOT EXISTS(SELECT 1 FROM activity_code c, json_each(c.hooks,'$.names') h
     WHERE c.activity_id=NEW.activity_id AND h.value='onHongbaoRaise')
   OR EXISTS(SELECT 1 FROM judge_timers WHERE activity_id=NEW.activity_id AND kind='raise')))
BEGIN SELECT RAISE(ABORT,'invalid_judge_timer'); END;
--> statement-breakpoint
CREATE TRIGGER judge_timers_update_guard BEFORE UPDATE ON judge_timers
WHEN NEW.activity_id IS NOT OLD.activity_id OR NEW.user_id IS NOT OLD.user_id
 OR NEW.kind IS NOT OLD.kind OR NEW.key IS NOT OLD.key
 OR NOT EXISTS(SELECT 1 FROM activities WHERE id=NEW.activity_id AND ended_at IS NULL AND NEW.due_at<deadline)
BEGIN SELECT RAISE(ABORT,'invalid_judge_timer'); END;
--> statement-breakpoint
-- Settled, nothing more is to come for them; ended, for anyone.
CREATE TRIGGER code_judge_people_timers AFTER UPDATE OF settled_at ON code_judge_people
WHEN OLD.settled_at IS NULL AND NEW.settled_at IS NOT NULL
BEGIN DELETE FROM judge_timers WHERE activity_id=NEW.activity_id AND user_id=NEW.user_id; END;
--> statement-breakpoint
CREATE TRIGGER activities_ended_timers AFTER UPDATE OF ended_at ON activities
WHEN OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL AND NEW.participation_mode='code'
BEGIN DELETE FROM judge_timers WHERE activity_id=NEW.id; END;
--> statement-breakpoint
CREATE TRIGGER judge_run_failures_insert_guard BEFORE INSERT ON judge_run_failures
WHEN NOT EXISTS(SELECT 1 FROM activity_code WHERE activity_id=NEW.activity_id AND hooks IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'invalid_judge_run_failure'); END;
--> statement-breakpoint
CREATE TRIGGER judge_run_failures_immutable BEFORE UPDATE ON judge_run_failures
BEGIN SELECT RAISE(ABORT,'immutable_judge_run_failure'); END;
--> statement-breakpoint
CREATE TRIGGER judge_run_failures_no_delete BEFORE DELETE ON judge_run_failures
BEGIN SELECT RAISE(ABORT,'immutable_judge_run_failure'); END;
--> statement-breakpoint
-- 后端推送: only what the backend the 红包 opened with may push, while it is
-- open and takes submissions; numbered as it comes, one waiting at a time.
CREATE TRIGGER judge_events_insert_guard BEFORE INSERT ON judge_events
WHEN NEW.outcome IS NOT NULL OR NEW.results IS NOT NULL OR NEW.body_ciphertext IS NULL
 OR NEW.seq IS NOT (SELECT COALESCE(MAX(seq)+1,1) FROM judge_events WHERE activity_id=NEW.activity_id)
 OR NOT EXISTS(SELECT 1 FROM activities a JOIN activity_code c ON c.activity_id=a.id
   WHERE a.id=NEW.activity_id AND a.opened_at IS NOT NULL AND a.ended_at IS NULL AND NEW.arrived_at<a.deadline
     AND c.paused_at IS NULL AND c.stopped_at IS NULL AND json_extract(c.hooks,'$.backend')=NEW.origin
     AND EXISTS(SELECT 1 FROM json_each(c.hooks,'$.names') WHERE value=CASE NEW.kind WHEN 'users' THEN 'onBackendUserEvent' ELSE 'onBackendEvent' END))
BEGIN SELECT RAISE(ABORT,'invalid_judge_event'); END;
--> statement-breakpoint
-- What came stays as it came. Done, it stays done; one the end of its 红包
-- cut short may still turn out to have been done just then, or by onHongbaoEnd.
CREATE TRIGGER judge_events_update_guard BEFORE UPDATE ON judge_events
WHEN NEW.activity_id IS NOT OLD.activity_id OR NEW.id IS NOT OLD.id OR NEW.seq IS NOT OLD.seq
 OR NEW.kind IS NOT OLD.kind OR NEW.type IS NOT OLD.type OR NEW.origin IS NOT OLD.origin OR NEW.key IS NOT OLD.key
 OR NEW.digest IS NOT OLD.digest OR NEW.items IS NOT OLD.items OR NEW.arrived_at IS NOT OLD.arrived_at
 OR (NEW.body_ciphertext IS NOT NULL AND NEW.body_ciphertext IS NOT OLD.body_ciphertext)
 OR (NEW.body_ciphertext IS NULL AND NEW.outcome IS NULL)
 OR (NEW.results IS NOT NULL AND NOT json_valid(NEW.results)) OR (OLD.results IS NOT NULL AND NEW.results IS NULL)
 OR (OLD.outcome IS NOT NULL AND (NEW.finished_at IS NOT OLD.finished_at
   OR (NEW.outcome IS NOT OLD.outcome AND NOT (NEW.outcome IS 'done'
     AND (OLD.outcome='ended' OR (OLD.outcome='paused' AND OLD.kind='users'))))))
BEGIN SELECT RAISE(ABORT,'immutable_judge_event'); END;
--> statement-breakpoint
CREATE TRIGGER judge_events_delete_guard BEFORE DELETE ON judge_events
WHEN EXISTS(SELECT 1 FROM activities WHERE id=OLD.activity_id AND ended_at IS NULL)
BEGIN SELECT RAISE(ABORT,'immutable_judge_event'); END;
--> statement-breakpoint
-- Nothing pushed runs any more once its 红包 is over, or its code failed so
-- often that it takes no more submissions.
CREATE TRIGGER activities_ended_events AFTER UPDATE OF ended_at ON activities
WHEN OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL AND NEW.participation_mode='code'
BEGIN UPDATE judge_events SET outcome='ended', finished_at=NEW.ended_at WHERE activity_id=NEW.id AND finished_at IS NULL; END;
--> statement-breakpoint
CREATE TRIGGER activity_code_paused_events AFTER UPDATE OF paused_at ON activity_code
WHEN OLD.paused_at IS NULL AND NEW.paused_at IS NOT NULL
BEGIN UPDATE judge_events SET outcome='paused', finished_at=NEW.paused_at WHERE activity_id=NEW.activity_id AND finished_at IS NULL; END;
--> statement-breakpoint
CREATE TRIGGER judge_backend_stops_update_guard BEFORE UPDATE ON judge_backend_stops
WHEN NEW.id IS NOT OLD.id OR NEW.origin IS NOT OLD.origin OR NEW.judge_id IS NOT OLD.judge_id
 OR NEW.stopped_at IS NOT OLD.stopped_at OR NEW.stopped_by_user_id IS NOT OLD.stopped_by_user_id
 OR NEW.reason IS NOT OLD.reason OR OLD.lifted_at IS NOT NULL
 OR (OLD.hongbao_stopped_at IS NOT NULL AND (NEW.hongbao_stopped_at IS NOT OLD.hongbao_stopped_at
   OR NEW.hongbao_stopped_by_user_id IS NOT OLD.hongbao_stopped_by_user_id))
BEGIN SELECT RAISE(ABORT,'immutable_judge_backend_stop'); END;
--> statement-breakpoint
CREATE TRIGGER judge_backend_stops_no_delete BEFORE DELETE ON judge_backend_stops
BEGIN SELECT RAISE(ABORT,'immutable_judge_backend_stop'); END;
--> statement-breakpoint
-- As 0040 has it; but what a backend pushed for someone is no attempt of
-- theirs, and leaves no interval before their next.
DROP TRIGGER redemption_submissions_mode_insert_guard;
--> statement-breakpoint
CREATE TRIGGER redemption_submissions_mode_insert_guard BEFORE INSERT ON redemption_submissions
WHEN NEW.participation_mode NOT IN ('password','direct','code')
 OR NOT EXISTS(SELECT 1 FROM activities WHERE id=NEW.activity_id AND participation_mode=NEW.participation_mode)
 OR (NEW.participation_mode='direct' AND (NEW.purpose NOT IN ('claim','register') OR NEW.matched_password_id IS NOT NULL OR NEW.outcome IN ('incorrect','solved')))
 OR (NEW.participation_mode='direct' AND NEW.outcome='pending' AND NOT EXISTS(SELECT 1 FROM account_attempt_cooldowns c WHERE c.user_id=NEW.user_id AND c.attempt_id=NEW.id AND c.origin='activity'))
 OR (NEW.participation_mode='code' AND (NEW.purpose!='claim' OR NEW.matched_password_id IS NOT NULL OR NEW.outcome IN ('solved','registered','already_registered')))
 OR (NEW.participation_mode='code' AND NEW.outcome IN ('pending','incorrect') AND (NEW.validated_at IS NULL
   OR NOT CASE WHEN substr(NEW.submission_id,1,6)='event:' THEN EXISTS(SELECT 1 FROM judge_events e
       WHERE e.activity_id=NEW.activity_id AND e.kind='users' AND e.finished_at IS NULL
         AND substr(NEW.submission_id,1,length(e.activity_id)+length(e.id)+8)='event:'||e.activity_id||':'||e.id||':')
     ELSE EXISTS(SELECT 1 FROM account_attempt_cooldowns c WHERE c.user_id=NEW.user_id AND c.attempt_id=NEW.id AND c.origin='activity') END))
 OR (NEW.matched_password_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM activity_passwords WHERE id=NEW.matched_password_id AND activity_id=NEW.activity_id))
BEGIN SELECT RAISE(ABORT,'invalid_submission_participation'); END;
