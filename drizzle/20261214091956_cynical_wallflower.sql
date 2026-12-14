CREATE TABLE `v2_memory_vector_cleanup` (
	`memory_id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`content_hash` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `v2_memory_vector_cleanup_conv_idx` ON `v2_memory_vector_cleanup` (`conversation_id`);