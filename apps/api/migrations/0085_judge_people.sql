-- 昵称和头像 (docs/judge-protocol-additions.md §1): what a protocol 5
-- judgment's submission.user.name and .avatar were, so a replay gives the
-- code the same. Plain, as username is: the 参与名单 shows them anyway.
ALTER TABLE `code_judgments` ADD `display_name` text;--> statement-breakpoint
ALTER TABLE `code_judgments` ADD `avatar_url` text;