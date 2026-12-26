-- 我参与的 with the 代码判定红包 one has played and has no claim of
-- (docs/multi-prize-design.md §4.1): found by who played, by when they began.
-- Settled with a prize, or passed before protocol 5, they are listed by their
-- claim and leave it.
CREATE INDEX `code_judge_people_user_idx` ON `code_judge_people` (`user_id`,`first_at`,`activity_id`) WHERE "code_judge_people"."claimed" = 0;
