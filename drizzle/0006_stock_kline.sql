CREATE TABLE `stock_kline_blocks` (
	`id` text PRIMARY KEY NOT NULL,
	`series_id` text NOT NULL,
	`generation` integer NOT NULL,
	`block_id` text NOT NULL,
	`object_key` text NOT NULL,
	`hash` text NOT NULL,
	`start` text NOT NULL,
	`end` text NOT NULL,
	`count` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `stock_kline_block_range` ON `stock_kline_blocks` (`series_id`,`generation`,`start`);--> statement-breakpoint
CREATE TABLE `stock_kline_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`series_id` text NOT NULL,
	`cursor` integer NOT NULL,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `stock_kline_change_cursor` ON `stock_kline_changes` (`series_id`,`cursor`);--> statement-breakpoint
CREATE TABLE `stock_kline_pages` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`page` integer NOT NULL,
	`object_key` text NOT NULL,
	`hash` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `stock_kline_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`series_id` text NOT NULL,
	`epoch` text NOT NULL,
	`batch` integer NOT NULL,
	`hash` text NOT NULL,
	`cursor` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `stock_kline_receipt_batch` ON `stock_kline_receipts` (`series_id`,`epoch`,`batch`);--> statement-breakpoint
CREATE TABLE `stock_kline_series` (
	`id` text PRIMARY KEY NOT NULL,
	`listing_id` text NOT NULL,
	`interval` text NOT NULL,
	`generation` integer DEFAULT 1 NOT NULL,
	`cursor` integer DEFAULT 0 NOT NULL,
	`head` text NOT NULL,
	`lease_owner` text,
	`epoch` text,
	`lease_until` integer DEFAULT 0 NOT NULL,
	`last_batch` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `stock_kline_lease` ON `stock_kline_series` (`lease_until`);--> statement-breakpoint
CREATE TABLE `stock_kline_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`series_id` text NOT NULL,
	`request_key` text NOT NULL,
	`kind` text NOT NULL,
	`before` text,
	`from_at` text,
	`through_at` text,
	`page` integer DEFAULT 0 NOT NULL,
	`complete` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stock_kline_tasks_request_key_unique` ON `stock_kline_tasks` (`request_key`);--> statement-breakpoint
CREATE INDEX `stock_kline_task_series` ON `stock_kline_tasks` (`series_id`,`complete`);--> statement-breakpoint
CREATE TABLE `stock_kline_views` (
	`id` text PRIMARY KEY NOT NULL,
	`session_hash` text NOT NULL,
	`client_id` text NOT NULL,
	`series_id` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `stock_kline_view_session` ON `stock_kline_views` (`session_hash`,`client_id`);--> statement-breakpoint
CREATE INDEX `stock_kline_view_expiry` ON `stock_kline_views` (`expires_at`,`series_id`);