CREATE TABLE `v2_r2_object_reservation` (
	`object_key` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER `v2_r2_object_reservation_block_deleted_conversation`
BEFORE INSERT ON `v2_r2_object_reservation`
WHEN EXISTS (SELECT 1 FROM `v2_conversation_tombstone` WHERE `id` = NEW.`conversation_id`)
BEGIN
	SELECT RAISE(ABORT, 'conversation is deleted');
END;
