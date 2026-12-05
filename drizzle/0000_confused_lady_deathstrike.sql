CREATE TABLE `audit` (
	`id` text PRIMARY KEY NOT NULL,
	`action` text NOT NULL,
	`actor` text NOT NULL,
	`object_id` text,
	`at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`idempotency_key` text NOT NULL,
	`status` text NOT NULL,
	`stage` text NOT NULL,
	`source_hashes` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`error_code` text,
	`error_message` text,
	`snapshot_id` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `jobs_idempotency_key_unique` ON `jobs` (`idempotency_key`);--> statement-breakpoint
CREATE TABLE `snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`object_key` text NOT NULL,
	`as_of` text NOT NULL,
	`version` text NOT NULL,
	`created_at` text NOT NULL,
	`source_hashes` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sources` (
	`hash` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`size` integer NOT NULL,
	`object_key` text NOT NULL,
	`uploaded_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `app_state` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
