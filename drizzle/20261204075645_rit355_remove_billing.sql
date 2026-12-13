-- #355: 課金を完全に外す。通貨・プラン・特典・1日券・作者の収益・音声通話の無料枠の表を退ける。
-- 中身は疑似の通貨と利用秒数だけで、実際のお金の動きは無い。
-- 消さずに bak_20261213_ へ名前を変えるのは、本番 D1 に残る行を戻せる形で残すため。
-- 接頭辞を v2_ にしないのは、v2_ の表の一覧を固定する v2-schema.test.ts に数えさせないため。
ALTER TABLE `v2_creator_revenue` RENAME TO `bak_20261213_v2_creator_revenue`;--> statement-breakpoint
ALTER TABLE `v2_currency_balance` RENAME TO `bak_20261213_v2_currency_balance`;--> statement-breakpoint
ALTER TABLE `v2_currency_ledger` RENAME TO `bak_20261213_v2_currency_ledger`;--> statement-breakpoint
ALTER TABLE `v2_feature_pass` RENAME TO `bak_20261213_v2_feature_pass`;--> statement-breakpoint
ALTER TABLE `v2_login_bonus` RENAME TO `bak_20261213_v2_login_bonus`;--> statement-breakpoint
ALTER TABLE `v2_subscription` RENAME TO `bak_20261213_v2_subscription`;--> statement-breakpoint
ALTER TABLE `v2_voice_call_usage` RENAME TO `bak_20261213_v2_voice_call_usage`;
