DROP INDEX `stock_kline_view_session`;--> statement-breakpoint
CREATE UNIQUE INDEX `stock_kline_view_session` ON `stock_kline_views` (`session_hash`,`client_id`);--> statement-breakpoint
ALTER TABLE `stock_kline_series` ADD `write_tag` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `stock_kline_tasks` ADD `basis` text;