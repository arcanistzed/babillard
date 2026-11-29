CREATE TABLE `admin_alerts` (
	`key` text PRIMARY KEY NOT NULL,
	`sent_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `meetups` ADD `confirmed_at` integer;--> statement-breakpoint
CREATE INDEX `meetups_confirmed_idx` ON `meetups` (`confirmed_at`);--> statement-breakpoint
-- Meetups confirmed before this column existed: the chat was told about the confirmation at announced_at, which is close.
UPDATE `meetups` SET `confirmed_at` = coalesce(CASE WHEN `announced_state` = 'confirmed' THEN `announced_at` END, `created_at`) WHERE `state` IN ('confirmed', 'done');--> statement-breakpoint
-- Days already rolled up counted confirmed meetups on the day they started. Count them again on the day they were confirmed.
DELETE FROM `daily_metrics` WHERE `metric` = 'meetups_confirmed';--> statement-breakpoint
INSERT INTO `daily_metrics` (`day`, `metric`, `value`)
SELECT strftime('%Y-%m-%d', `confirmed_at` / 1000, 'unixepoch') AS `d`, 'meetups_confirmed', count(*) FROM `meetups`
WHERE `state` IN ('confirmed', 'done') AND `confirmed_at` IS NOT NULL
  AND strftime('%Y-%m-%d', `confirmed_at` / 1000, 'unixepoch') IN (SELECT `day` FROM `daily_metrics` WHERE `metric` = '_rolled')
GROUP BY `d`;
