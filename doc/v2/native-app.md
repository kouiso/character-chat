# v2 のアプリ（Capacitor）

v2 を Android・iOS のアプリとして動かす土台。親の課題は #462。

## 作り

- アプリは本番の Worker の画面（`https://character-chat.kouiso.workers.dev`）をそのまま読む。画面はアプリに同梱しない（#462 の A 案）。
- 設定は `apps/v2/capacitor.config.ts`。`webDir`（`apps/v2/native-shell`）は Capacitor が必須にする置き場で、普段は表示されない。
- ネイティブのプロジェクトは `apps/v2/android`（Android Studio）と `apps/v2/ios`（Xcode、Swift Package Manager）。Capacitor の生成物なので、フォーマッタの対象から外している。
- Android はクラウドのバックアップと端末間の移行の両方からアプリのデータを外している。ログイン後に Access の印を WebView の Cookie に置くので、その印を端末の外へ出さないため。`android:allowBackup="false"` だけでは Android 12 以降の端末間の移行が止まらないので、`res/xml/backup.xml`（`dataExtractionRules`）で両方を外す。Android の資源の名前はハイフンを使えないので、名前は 1 語にした。
- 署名鍵（`*.jks`・`*.keystore`）と `google-services.json` は `apps/v2/android/.gitignore` で無視している。リリース用の鍵をコミットしないため。
- Capacitor は 8 系。9 系は CLI に Node 24 が要り、リポジトリの Node 22 で動かないため。

## まだ動かないこと

- ログイン: 入口の Cloudflare Access（Google）は、アプリの中の画面ではログインできない（Google が WebView の中のログインを止める）。Worker 側の受け渡し口（下の「ログインの受け渡し」）はあるが、アプリ側の受け取りはまだ無い（#462 の段階 2）。
- 音声通話: 聞き取りに使う Web Speech API がアプリの中の画面に無い。ネイティブの部品へ替える（#462 の段階 3）。

## ログインの受け渡し

アプリは認証を持たない。外のブラウザで Access を通り、その印（Access の JWT）をアプリへ渡してもらう。Worker 側は `apps/v2/src/server/native-handoff.ts`。

1. アプリが使い捨ての P-256 の鍵の組と、乱数の `state`（base64url で 22〜128 文字）を作る。
2. アプリが外のブラウザ（Android は Custom Tabs、iOS は `ASWebAuthenticationSession`）で `/native/handoff?state=…&key=…` を開く。`key` は公開鍵の非圧縮形（65 バイト）の base64url。
3. Access を通ったブラウザに確認ページが出る。本人が「アプリにログインする」を押すと、Worker は `com.kouiso.characterchat://handoff#state=…&epk=…&iv=…&ct=…` へ戻す。
4. アプリは `state` が自分の出したものか確かめてから、`epk`（Worker の使い捨て公開鍵）と自分の秘密鍵で ECDH し、HKDF-SHA256（salt は `state`、info は `character-chat native handoff v1`）で AES-256-GCM の鍵を作り、`ct` を開く（`iv` は 12 バイト、AAD は `state`）。中身が Access の JWT。
5. アプリは JWT を WebView の `CF_Authorization` Cookie（本番のホスト宛て）に置いて画面を読み直す。

独自 URL スキームは他のアプリも名乗れるので、印は暗号化して渡す。端末に入った別のアプリが自分でこの道を開けば印を取れてしまうので、本人が確認ページで押した時だけ渡し、他のサイトからの押下と埋め込みは断る。確認ページの押下は、Chrome が独自スキームへ移る時に求める「人の操作」も兼ねる。この残りの心配を無くすには検証済みのリンク（Android App Links・iOS Universal Links）が要るが、`/.well-known` を Access の外に出す設定が要るので、持ち主が決める。

## 手元でアプリを作る

Mac で、リポジトリの直下から。

```sh
pnpm install
pnpm --filter @v2/app exec cap sync
pnpm --filter @v2/app exec cap open android   # Android Studio が開く
pnpm --filter @v2/app exec cap open ios       # Xcode が開く
```

ストアへの提出と、有料の開発者アカウントの作成はしない（持ち主が決める）。

## 持ち主の端末へ配る（Firebase App Distribution）

Android だけを、Firebase App Distribution（FAD）で持ち主 1 人に配る。ステージングと本番には分けない（アプリは本番の Worker の画面を読むだけなので、分ける物が無い）。

| 所 | 中身 |
|---|---|
| Firebase | プロジェクト 1 つに Android アプリ（`com.kouiso.characterchat`）を 1 つ登録する |
| 宛先 | `script/native/fad-distribute.sh` の `ALLOWED_TESTERS` だけ（持ち主 1 人）。グループは使わない。人を足す時は持ち主の言葉を受けて、スクリプトとテスト（`fad-distribute.test.ts`）を同じ PR で直す |
| 署名 | 配布専用の鍵 1 つ。毎回同じ鍵で署名しないと、端末で上書き更新できない。鍵とパスワードは 1Password に置き、リポジトリには入れない |
| 版の番号 | `versionCode` はスクリプトが秒単位の時刻を渡す。配るたびに増える |
| CI | 使わない。手元の Mac から配る |

iOS は配らない。FAD で iPhone に配るには有料の Apple 開発者アカウントが要り、その作成は持ち主が決める（#462）。

手元の Mac で、リポジトリの直下から:

```sh
pnpm install
# FAD_APP_ID・FIREBASE_TOKEN（か GOOGLE_APPLICATION_CREDENTIALS）・ANDROID_KEYSTORE_FILE・
# ANDROID_KEYSTORE_PASSWORD・ANDROID_KEY_ALIAS・ANDROID_KEY_PASSWORD を 1Password から環境へ入れる
script/native/fad-distribute.sh
```

`cap sync`・署名付きの release ビルド・アップロードまで 1 本で通る。できている APK を送るだけなら、引数に APK のパスを渡す。この時スクリプトは版の番号を変えないので、端末に入っている版より `versionCode` が大きい APK だけを渡す（Android Studio で作った APK は 1 のままで、上書き更新できない）。持ち主には Firebase からメールが届き、App Tester アプリかメールのリンクから入れる。
