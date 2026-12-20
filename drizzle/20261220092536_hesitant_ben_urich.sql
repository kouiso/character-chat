ALTER TABLE `v2_character_voice` ADD `voice_type` text;--> statement-breakpoint
ALTER TABLE `v2_character_voice` ADD `speed_step` integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE `v2_character_voice` ADD `pitch_step` integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE `v2_character_voice` ADD `intonation_step` integer DEFAULT 3 NOT NULL;