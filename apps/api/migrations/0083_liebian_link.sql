-- 链接参数 (docs/liebian-design.md §1): what a protocol 5 judgment was sent
-- with (submission.link, the ?p= of the 红包 page), and the one the code
-- wrote for each person (player.link, others[].link), which their 分享
-- carries. 1–64 of A–Z a–z 0–9 - _, plain: it goes on links anyway.
ALTER TABLE `code_judge_people` ADD `link` text CHECK(`link` IS NULL OR (length(`link`) BETWEEN 1 AND 64 AND `link` NOT GLOB '*[^A-Za-z0-9_-]*'));--> statement-breakpoint
ALTER TABLE `code_judgments` ADD `link` text CHECK(`link` IS NULL OR (length(`link`) BETWEEN 1 AND 64 AND `link` NOT GLOB '*[^A-Za-z0-9_-]*'));
