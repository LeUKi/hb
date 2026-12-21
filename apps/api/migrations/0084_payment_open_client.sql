-- 商户的待发付款里有没有用别的 Client ID 的 (payments/identity.ts): before
-- this, every wake and every payment run walked all of a merchant's open
-- payments to find out, thousands of rows a time behind a long queue
-- (2026-12-21). This index answers it from the few that differ.
CREATE INDEX `payment_tasks_merchant_open_client_idx` ON `payment_tasks` (`merchant_id`,`client_id`) WHERE "payment_tasks"."status" NOT IN ('confirmed','failed');
