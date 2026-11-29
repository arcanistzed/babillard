CREATE TABLE `cohort_moves` (
	`user_id` text PRIMARY KEY NOT NULL,
	`from_city_ids` text NOT NULL,
	`after_topic_id` text DEFAULT '' NOT NULL,
	`started_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `cohort_moves_updated_idx` ON `cohort_moves` (`updated_at`);--> statement-breakpoint
CREATE TABLE `daily_activity` (
	`day` text NOT NULL,
	`user_id` text NOT NULL,
	`platform` text DEFAULT '' NOT NULL,
	`app_version` text DEFAULT '' NOT NULL,
	PRIMARY KEY(`day`, `user_id`)
);
--> statement-breakpoint
CREATE INDEX `daily_activity_user_idx` ON `daily_activity` (`user_id`,`day`);--> statement-breakpoint
CREATE TABLE `daily_counters` (
	`day` text NOT NULL,
	`metric` text NOT NULL,
	`value` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `metric`)
);
--> statement-breakpoint
CREATE TABLE `daily_metrics` (
	`day` text NOT NULL,
	`metric` text NOT NULL,
	`value` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `metric`)
);
--> statement-breakpoint
CREATE TABLE `push_tickets` (
	`id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `push_tickets_created_idx` ON `push_tickets` (`created_at`);--> statement-breakpoint
CREATE TABLE `server_errors` (
	`id` text PRIMARY KEY NOT NULL,
	`method` text NOT NULL,
	`route` text NOT NULL,
	`message` text NOT NULL,
	`stack` text DEFAULT '' NOT NULL,
	`fingerprint` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `server_errors_created_idx` ON `server_errors` (`created_at`);--> statement-breakpoint
CREATE INDEX `server_errors_fingerprint_idx` ON `server_errors` (`fingerprint`,`created_at`);--> statement-breakpoint
ALTER TABLE `client_errors` ADD `os_version` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `client_errors` ADD `device_model` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `client_errors` ADD `route` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `client_errors` ADD `update_id` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `client_errors` ADD `runtime_version` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `client_errors` ADD `fingerprint` text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX `client_errors_fingerprint_idx` ON `client_errors` (`fingerprint`,`created_at`);--> statement-breakpoint
ALTER TABLE `magic_links` ADD `ip_hash` text;--> statement-breakpoint
ALTER TABLE `magic_links` ADD `verifier_hash` text;--> statement-breakpoint
CREATE INDEX `magic_links_ip_idx` ON `magic_links` (`ip_hash`,`created_at`);--> statement-breakpoint
ALTER TABLE `push_tokens` ADD `session_id` text;--> statement-breakpoint
CREATE INDEX `push_tokens_session_idx` ON `push_tokens` (`session_id`);--> statement-breakpoint
CREATE INDEX `blocks_created_idx` ON `blocks` (`created_at`);--> statement-breakpoint
CREATE INDEX `conversations_topic_idx` ON `conversations` (`topic_id`,`kind`);--> statement-breakpoint
CREATE INDEX `conversations_created_idx` ON `conversations` (`kind`,`created_at`);--> statement-breakpoint
CREATE INDEX `matches_expiry_idx` ON `matches` (`state`,`expires_at`);--> statement-breakpoint
CREATE INDEX `matches_user_b_idx` ON `matches` (`user_b`);--> statement-breakpoint
CREATE INDEX `matches_created_idx` ON `matches` (`created_at`);--> statement-breakpoint
CREATE INDEX `meetups_next_idx` ON `meetups` (`next_meetup_id`);--> statement-breakpoint
CREATE INDEX `meetups_created_idx` ON `meetups` (`created_at`);--> statement-breakpoint
CREATE INDEX `meetups_starts_idx` ON `meetups` (`starts_at`);--> statement-breakpoint
CREATE INDEX `people_swipes_to_idx` ON `people_swipes` (`to_user`);--> statement-breakpoint
CREATE INDEX `people_swipes_created_idx` ON `people_swipes` (`created_at`);--> statement-breakpoint
CREATE INDEX `reports_created_idx` ON `reports` (`created_at`);--> statement-breakpoint
CREATE INDEX `topic_swipes_created_idx` ON `topic_swipes` (`created_at`);--> statement-breakpoint
CREATE INDEX `users_created_idx` ON `users` (`created_at`);--> statement-breakpoint
CREATE INDEX `users_onboarded_idx` ON `users` (`onboarded_at`);--> statement-breakpoint
-- Accounts from before sign-up set last_active_at, so the inactivity sweeps can compare the column directly.
UPDATE `users` SET `last_active_at` = `created_at` WHERE `last_active_at` IS NULL;
