-- 发红包 in the 社区's mini app (docs/mini-app-design.md §13): its switch, off.
ALTER TABLE `mini_settings` ADD `send_on` integer DEFAULT false NOT NULL;