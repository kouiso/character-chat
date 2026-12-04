-- #355: 課金を完全に外す。通貨・プラン・特典・1日券・作者の収益・音声通話の無料枠の表を落とす。
-- 中身は疑似の通貨と利用秒数だけで、実際のお金の動きは無い。
DROP TABLE `v2_creator_revenue`;--> statement-breakpoint
DROP TABLE `v2_currency_balance`;--> statement-breakpoint
DROP TABLE `v2_currency_ledger`;--> statement-breakpoint
DROP TABLE `v2_feature_pass`;--> statement-breakpoint
DROP TABLE `v2_login_bonus`;--> statement-breakpoint
DROP TABLE `v2_subscription`;--> statement-breakpoint
DROP TABLE `v2_voice_call_usage`;
