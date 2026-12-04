---
description: 既存キャラのサブ画像を Novita 直で生成し、R2 と D1 に保存する
---

# /add-char-photo <char_id> [count] [theme]

既存キャラのサブ画像（別ポーズ・別衣装・別シーン）を生成して R2 と D1 に保存する。生成条件は skill `image-prompt-ssot` の「生成の固定条件」に従う。

1. D1 から `avatar` と `image_meta` を取る。`avatar` が NULL なら止める（img2img の下敷きが無い）。
   `pnpm exec wrangler d1 execute adult-ai-db --remote --command "SELECT id, name, avatar, image_meta FROM character WHERE id = '<char_id>'"`
2. 枚数と概算コストを提示してから生成する。`NOVITA_API_KEY` は `.dev.vars`。ブラウザ User-Agent を付ける（無いと Cloudflare 1010 で弾かれる）。1 枚目だけ先に生成して確認してから残りを生成する。
3. 提示前に、全画像を R2 の `review/<char_id>/` へ置き（キーに round と seed を入れて上書きを避ける）、実在を確認してから D1 `image_review` に `verdict='pending'` で INSERT する。
4. 重複を `python3 scripts/avatar-pipeline/dedupe-check.py` で確認する。体位・シチュの重複は不可。
5. 採用が決まった画像だけ R2 `sub/<char_id>/` へ置き、`character_sub_image` に次の `ord` で INSERT し、`image_review` の `verdict` を更新する。
