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

- ログイン: 入口の Cloudflare Access（Google）は、アプリの中の画面ではログインできない（Google が WebView の中のログインを止める）。Access の画面は外のブラウザで開くが、そこでのログインはアプリへ戻らない。受け渡しは次の PR で足す（#462）。
- 音声通話: 聞き取りに使う Web Speech API がアプリの中の画面に無い。ネイティブの部品へ替える（#462 の段階 3）。

## 手元でアプリを作る

Mac で、リポジトリの直下から。

```sh
pnpm install
pnpm --filter @v2/app exec cap sync
pnpm --filter @v2/app exec cap open android   # Android Studio が開く
pnpm --filter @v2/app exec cap open ios       # Xcode が開く
```

ストアへの提出と、有料の開発者アカウントの作成はしない（持ち主が決める）。
