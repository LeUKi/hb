-- 精选跟着最新版 (docs/judge-square-design.md §23, 2026-12-30): a 精选
-- keeps to its author's newest version that opened a 红包, worked out as it
-- is read; `n` is the one it started from, used while none newer has. Those
-- there already follow from now on. Pinned, it stays at `n`. Only a column
-- added: the API before this reads `n` as it did.
ALTER TABLE `judge_features` ADD `pinned` integer DEFAULT false NOT NULL;
--> statement-breakpoint
DROP TRIGGER judge_features_insert_guard;
--> statement-breakpoint
CREATE TRIGGER judge_features_insert_guard BEFORE INSERT ON judge_features
WHEN typeof(NEW.position)!='integer' OR NEW.position<0 OR typeof(NEW.created_at)!='integer'
 OR NEW.updated_at!=NEW.created_at OR NEW.pinned NOT IN (0,1)
 OR NOT EXISTS(SELECT 1 FROM judge_versions v JOIN judges j ON j.id=v.judge_id
   WHERE v.judge_id=NEW.judge_id AND v.n=NEW.n AND v.passed=1 AND v.protocol>=3 AND v.withdrawn_at IS NULL
     AND (j.featurable=1 OR j.author_id=NEW.created_by))
BEGIN SELECT RAISE(ABORT,'invalid_judge_feature'); END;
--> statement-breakpoint
DROP TRIGGER judge_features_update_guard;
--> statement-breakpoint
CREATE TRIGGER judge_features_update_guard BEFORE UPDATE ON judge_features
WHEN NEW.judge_id IS NOT OLD.judge_id OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
 OR typeof(NEW.position)!='integer' OR NEW.position<0 OR NEW.updated_at<OLD.updated_at OR NEW.pinned NOT IN (0,1)
 OR (NEW.n IS NOT OLD.n AND NOT EXISTS(SELECT 1 FROM judge_versions v
   WHERE v.judge_id=NEW.judge_id AND v.n=NEW.n AND v.passed=1 AND v.protocol>=3 AND v.withdrawn_at IS NULL))
BEGIN SELECT RAISE(ABORT,'invalid_judge_feature'); END;
--> statement-breakpoint
-- 选入 on the newest by itself has no 版 to write down (n is null). `pin`
-- fixes it at one and `follow` lets it go on by itself again; `version`
-- moved it on by hand until now, and an API rolled back still writes it.
DROP TRIGGER judge_square_changes_insert_guard;
--> statement-breakpoint
CREATE TRIGGER judge_square_changes_insert_guard BEFORE INSERT ON judge_square_changes
WHEN NEW.action NOT IN ('take_down','restore','feature','unfeature','move','version','pin','follow')
 OR (NEW.action='take_down' AND (NEW.reason IS NULL OR length(NEW.reason) NOT BETWEEN 1 AND 100))
 OR (NEW.action!='take_down' AND NEW.reason IS NOT NULL)
 OR (NEW.action IN ('version','pin') AND NEW.n IS NULL)
 OR typeof(NEW.created_at)!='integer'
BEGIN SELECT RAISE(ABORT,'invalid_judge_square_change'); END;
