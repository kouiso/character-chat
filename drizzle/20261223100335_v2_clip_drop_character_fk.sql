PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_v2_clip` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`character_id` text NOT NULL,
	`source_generation_id` text,
	`task_id` text,
	`model` text NOT NULL,
	`prompt` text NOT NULL,
	`status` text NOT NULL,
	`failure_reason` text,
	`video_key` text,
	`play_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`finished_at` integer,
	CONSTRAINT "v2_clip_status_check" CHECK("__new_v2_clip"."status" in ('queued','processing','ok','failed'))
);
--> statement-breakpoint
INSERT INTO `__new_v2_clip`("id", "user_id", "character_id", "source_generation_id", "task_id", "model", "prompt", "status", "failure_reason", "video_key", "play_count", "created_at", "finished_at") SELECT "id", "user_id", "character_id", "source_generation_id", "task_id", "model", "prompt", "status", "failure_reason", "video_key", "play_count", "created_at", "finished_at" FROM `v2_clip`;--> statement-breakpoint
DROP TABLE `v2_clip`;--> statement-breakpoint
ALTER TABLE `__new_v2_clip` RENAME TO `v2_clip`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `v2_clip_character_idx` ON `v2_clip` (`character_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `v2_clip_user_idx` ON `v2_clip` (`user_id`,`created_at`);