-- 转入对所有人开放 (docs/topup-open-design.md §4): a switch, off. While it
-- is on, anyone signed in may 转入, not only those with 🐟额 PLUS.
-- One new column: no table rebuilt, no trigger touched, no rows change.
ALTER TABLE `balance_settings` ADD `topup_open_enabled` integer DEFAULT false NOT NULL;
