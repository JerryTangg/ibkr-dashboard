CREATE TABLE `sync_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`active_slot` text,
	`status` text NOT NULL,
	`stage` text NOT NULL,
	`reference` text,
	`attempts` integer NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`lease_until` integer NOT NULL,
	`epoch` text NOT NULL,
	`from_date` text NOT NULL,
	`to_date` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`error_code` text,
	`error_message` text,
	`import_job_id` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_jobs_active_slot_unique` ON `sync_jobs` (`active_slot`);--> statement-breakpoint
ALTER TABLE `jobs` ADD `connection_epoch` text;