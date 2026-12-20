-- 加注 on 代码判定 (docs/raise-design.md §10): only where its 判定器's version
-- declares meta.raise, and only money: the pool grows, and so does its
-- total_count, which from protocol 5 is the pool in 分. Two triggers of 0080
-- again, every other kind as it was. Nothing written changes.
--
-- As 0080's, and a 代码判定 one: opened on protocol 5 or later, its code
-- neither paused nor stopped, its 判定器 declaring it, after every judgment
-- before it.
DROP TRIGGER activity_raises_insert_guard;
--> statement-breakpoint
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
   ELSE a.total_count+NEW.share_count<=1000 AND CASE json_extract(a.config,'$.money.mode')
     WHEN 'timed_draw' THEN a.random_version=2 AND a.draw_state='waiting'
     ELSE a.draw_state IS NULL AND a.claimed_count<a.total_count
       AND (a.random_version=2 OR json_extract(a.config,'$.money.mode')='fixed'
         OR (json_extract(a.config,'$.money.mode')='custom' AND a.allocation='sequential')) END END)
 OR NOT EXISTS(SELECT 1 FROM balance_settings WHERE id='global' AND raise_enabled=1)
 OR (SELECT COUNT(*) FROM activity_raises WHERE activity_id=NEW.activity_id AND user_id=NEW.user_id)>=10
 OR NEW.created_at<=COALESCE((SELECT MAX(claimed_at) FROM claims WHERE activity_id=NEW.activity_id),0)
BEGIN SELECT RAISE(ABORT,'invalid_raise'); END;
--> statement-breakpoint
-- As 0080's, but a 代码判定 one's total_count grows by the money, not by 份.
DROP TRIGGER activities_raise_guard;
--> statement-breakpoint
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
      AND NEW.raise_count=r.seq
      AND NEW.total_count=OLD.total_count+CASE WHEN OLD.participation_mode='code' THEN r.amount_minor ELSE r.share_count END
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
