ALTER TABLE `v2_conversation` ADD `story_id` text REFERENCES v2_story(id) ON DELETE SET NULL;
