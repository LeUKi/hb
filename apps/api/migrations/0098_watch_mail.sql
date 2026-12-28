-- 微通知 (docs/notification-design.md §3.1, 2026-12-28): 等的红包开放了 and
-- 红包广场有新红包 go by it alone. Those set before are still told by mail if
-- no 微通知 does, and so are those the version before this one writes while
-- this one goes out: both have the default. What is set from now on says 0.
ALTER TABLE `opening_watchers` ADD `mail` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `square_watchers` ADD `mail` integer DEFAULT true NOT NULL;