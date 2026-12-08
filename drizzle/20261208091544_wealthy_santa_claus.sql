CREATE TABLE `v2_conversation_foreshadow` (
	`conversation_id` text NOT NULL,
	`foreshadow_id` text NOT NULL,
	`unlocked_turn` integer NOT NULL,
	`unlocked_by` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`conversation_id`, `foreshadow_id`),
	FOREIGN KEY (`conversation_id`) REFERENCES `v2_conversation`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`foreshadow_id`) REFERENCES `v2_foreshadow`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "v2_conversation_foreshadow_by_check" CHECK("v2_conversation_foreshadow"."unlocked_by" in ('model','manual'))
);
--> statement-breakpoint
CREATE INDEX `idx_v2_conversation_foreshadow_foreshadow` ON `v2_conversation_foreshadow` (`foreshadow_id`);--> statement-breakpoint
CREATE TABLE `v2_foreshadow` (
	`id` text PRIMARY KEY NOT NULL,
	`story_id` text NOT NULL,
	`hint` text DEFAULT '' NOT NULL,
	`condition` text NOT NULL,
	`reveal` text NOT NULL,
	`ord` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`story_id`) REFERENCES `v2_story`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "v2_foreshadow_condition_len" CHECK(length("v2_foreshadow"."condition") <= 200),
	CONSTRAINT "v2_foreshadow_reveal_len" CHECK(length("v2_foreshadow"."reveal") <= 500)
);
--> statement-breakpoint
CREATE INDEX `idx_v2_foreshadow_story` ON `v2_foreshadow` (`story_id`,`ord`);