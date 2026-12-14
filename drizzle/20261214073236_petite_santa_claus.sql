CREATE TABLE `v2_conversation_tombstone` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER `v2_message_block_deleted_conversation`
BEFORE INSERT ON `v2_message`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `v2_summary_block_deleted_conversation`
BEFORE INSERT ON `v2_summary`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `v2_ledger_block_deleted_conversation`
BEFORE INSERT ON `v2_ledger`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `v2_generation_block_deleted_conversation`
BEFORE INSERT ON `v2_generation`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `v2_memory_block_deleted_conversation`
BEFORE INSERT ON `v2_memory`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `v2_memory_use_block_deleted_conversation`
BEFORE INSERT ON `v2_memory_use`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `v2_memory_job_block_deleted_conversation`
BEFORE INSERT ON `v2_memory_job`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `v2_foreshadow_unlock_block_deleted_conversation`
BEFORE INSERT ON `v2_foreshadow_unlock`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `v2_image_generation_block_deleted_conversation`
BEFORE INSERT ON `v2_image_generation`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `v2_video_generation_block_deleted_conversation`
BEFORE INSERT ON `v2_video_generation`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `v2_memory_tombstone_block_deleted_conversation`
BEFORE INSERT ON `v2_memory_tombstone`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `v2_message_mark_block_deleted_conversation`
BEFORE INSERT ON `v2_message_mark`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `v2_conversation_block_deleted_conversation`
BEFORE INSERT ON `v2_conversation`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `message_feedback_block_deleted_conversation`
BEFORE INSERT ON `message_feedback`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `conversation_scene_body_fluid_block_deleted_conversation`
BEFORE INSERT ON `conversation_scene_body_fluid`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `conversation_scene_state_block_deleted_conversation`
BEFORE INSERT ON `conversation_scene_state`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `scene_bookmark_block_deleted_conversation`
BEFORE INSERT ON `scene_bookmark`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `conversation_share_block_deleted_conversation`
BEFORE INSERT ON `conversation_share`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `message_block_deleted_conversation`
BEFORE INSERT ON `message`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
--> statement-breakpoint
CREATE TRIGGER `conversation_block_deleted_conversation`
BEFORE INSERT ON `conversation`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
