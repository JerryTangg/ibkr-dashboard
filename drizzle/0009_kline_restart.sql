ALTER TABLE `stock_kline_receipts` ADD `result` text;--> statement-breakpoint
ALTER TABLE `stock_kline_tasks` ADD `restarts` integer DEFAULT 0 NOT NULL;