CREATE TABLE `stock_kline_objects` (
	`object_key` text PRIMARY KEY NOT NULL,
	`hash` text NOT NULL,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL,
	`touched_at` integer NOT NULL,
	`write_until` integer NOT NULL,
	`delete_token` text,
	`delete_at` integer
);
--> statement-breakpoint
CREATE INDEX `stock_kline_object_retention` ON `stock_kline_objects` (`delete_token`,`touched_at`,`write_until`);--> statement-breakpoint
ALTER TABLE `stock_kline_tasks` ADD `completed_at` integer;--> statement-breakpoint
CREATE INDEX `stock_kline_task_retention` ON `stock_kline_tasks` (`complete`,`completed_at`);--> statement-breakpoint
CREATE INDEX `stock_kline_page_order` ON `stock_kline_pages` (`task_id`,`page`);