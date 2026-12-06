CREATE TABLE `v2_foreshadow` (
	`id` text PRIMARY KEY NOT NULL,
	`story_id` text NOT NULL,
	`hint` text NOT NULL,
	`condition` text NOT NULL,
	`reveal` text NOT NULL,
	`ord` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`story_id`) REFERENCES `v2_story`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_v2_foreshadow_story` ON `v2_foreshadow` (`story_id`,`ord`);--> statement-breakpoint
CREATE TABLE `v2_foreshadow_unlock` (
	`conversation_id` text NOT NULL,
	`foreshadow_id` text NOT NULL,
	`unlocked_turn` integer NOT NULL,
	`unlocked_by` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`conversation_id`, `foreshadow_id`),
	FOREIGN KEY (`conversation_id`) REFERENCES `v2_conversation`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`foreshadow_id`) REFERENCES `v2_foreshadow`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "v2_foreshadow_unlock_by_check" CHECK("v2_foreshadow_unlock"."unlocked_by" in ('model','manual'))
);
--> statement-breakpoint
CREATE INDEX `idx_v2_foreshadow_unlock_foreshadow` ON `v2_foreshadow_unlock` (`foreshadow_id`);