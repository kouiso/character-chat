CREATE TABLE `v2_anniversary` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`character_id` text NOT NULL,
	`name` text NOT NULL,
	`date` text NOT NULL,
	`kind` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `v2_anniversary_character_idx` ON `v2_anniversary` (`user_id`,`character_id`);--> statement-breakpoint
CREATE TABLE `v2_call_schedule` (
	`user_id` text NOT NULL,
	`character_id` text NOT NULL,
	`kind` text NOT NULL,
	`minute` integer NOT NULL,
	`days` integer DEFAULT 127 NOT NULL,
	`once` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`user_id`, `character_id`, `kind`)
);
--> statement-breakpoint
CREATE TABLE `v2_character_preference` (
	`user_id` text NOT NULL,
	`character_id` text NOT NULL,
	`image_mix` integer DEFAULT 1 NOT NULL,
	`image_frequency` text DEFAULT 'normal' NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `character_id`)
);
--> statement-breakpoint
CREATE TABLE `v2_diary` (
	`user_id` text NOT NULL,
	`character_id` text NOT NULL,
	`day` text NOT NULL,
	`body` text NOT NULL,
	`inner` text DEFAULT '' NOT NULL,
	`conversation_id` text,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `character_id`, `day`)
);
--> statement-breakpoint
CREATE TABLE `v2_learned_preference` (
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`source` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `key`)
);
--> statement-breakpoint
CREATE TABLE `v2_post_seen` (
	`user_id` text NOT NULL,
	`post_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `post_id`)
);
--> statement-breakpoint
CREATE TABLE `v2_post` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`character_id` text NOT NULL,
	`body` text NOT NULL,
	`image_key` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `v2_post_character_idx` ON `v2_post` (`character_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `v2_conversation` ADD `rewound_from` integer;--> statement-breakpoint
ALTER TABLE `v2_group` ADD `scene` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `v2_group` ADD `user_role` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `v2_group` ADD `lead` text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE `v2_group` ADD `reply_count` integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE `v2_group` ADD `show_inner` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `v2_user_settings` ADD `pinned_character_id` text;