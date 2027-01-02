# v2 のアプリ（Capacitor）

v2 を Android・iOS のアプリとして動かす土台。親の課題は #462。

## 作り

- 見た目の部品（Ionic の `IonApp` など）は使わない（持ち主の決定、2026-12-20）。アプリはウェブ版の画面をそのまま読み、ネイティブの機能は Capacitor の部品だけで足す。`IonApp` は画面全体を固定の枠に変えてウェブ版のスクロールと見た目まで変わり、Ionic の画面の行き来（`@ionic/react-router`）は react-router が要って全画面と SSR の作り直しになるため。画面の行き来は TanStack Router のまま。

- アプリは本番の Worker の画面（`https://character-chat.kouiso.workers.dev`）をそのまま読む。本番の画面はアプリに同梱しない（#462 の A 案）。
- アプリに同梱するのは、開いた時の最初の画面（`apps/v2/native-shell`）だけ。ここでログインの受け渡し（下）を済ませてから本番の画面へ進む。手順は `apps/v2/src/native/`。
- 設定は `apps/v2/capacitor.config.ts`。WebView の中で開くのは本番のホストだけ（`server.allowNavigation`）。Access のログイン画面や Google は外のブラウザで開く。
- ネイティブのプロジェクトは `apps/v2/android`（Android Studio）と `apps/v2/ios`（Xcode、Swift Package Manager）。Capacitor の生成物なので、フォーマッタの対象から外している。
- Android はクラウドのバックアップと端末間の移行の両方からアプリのデータを外している。ログイン後に Access の印を WebView の Cookie に置くので、その印を端末の外へ出さないため。`android:allowBackup="false"` だけでは Android 12 以降の端末間の移行が止まらないので、`res/xml/backup.xml`（`dataExtractionRules`）で両方を外す。Android の資源の名前はハイフンを使えないので、名前は 1 語にした。
- 署名鍵（`*.jks`・`*.keystore`）と `google-services.json` は `apps/v2/android/.gitignore` で無視している。リリース用の鍵をコミットしないため。
- Capacitor は 8 系。9 系は CLI に Node 24 が要り、リポジトリの Node 22 で動かないため。

## まだ動かないこと

- ログインの受け渡しは、実機でまだ確かめていない（このリポジトリの作業環境に Android SDK と Xcode が無い）。確かめることは下の「実機で確かめること」。
- Access がログアウトなどで期限より前に印を受け付けなくなると、本番の画面が Access のログイン画面へ移ろうとして外のブラウザが開き、アプリの画面はそのまま残る。アプリへ戻ると最初の画面に「ログインし直す」が出るので、そこから受け渡しをやり直せる（期限で切れる時は下の「ログインの期限」で自動で戻る）。
- 音声通話のネイティブの聞き取り・読み上げ（下の「音声通話」）は、実機でまだ確かめていない。

## ログインの受け渡し

アプリは認証を持たない。外のブラウザで Access を通り、その印（Access の JWT）をアプリへ渡してもらう。Worker 側は `apps/v2/src/server/native-handoff.ts`。

1. アプリが使い捨ての P-256 の鍵の組と、乱数の `state`（base64url で 22〜128 文字）を作る。
2. アプリが外のブラウザ（Android は Custom Tabs、iOS は SFSafariViewController。`@capacitor/browser`）で `/native/handoff?state=…&key=…` を開く。`key` は公開鍵の非圧縮形（65 バイト）の base64url。
3. Access を通ったブラウザに確認ページが出る。本人が「アプリにログインする」を押すと、Worker は `com.characterchat.app://handoff#state=…&epk=…&iv=…&ct=…` へ戻す。
4. アプリは `state` が自分の出したものか確かめてから、`epk`（Worker の使い捨て公開鍵）と自分の秘密鍵で ECDH し、HKDF-SHA256（salt は `state`、info は `character-chat native handoff v1`）で AES-256-GCM の鍵を作り、`ct` を開く（`iv` は 12 バイト、AAD は `state`）。中身が Access の JWT。
5. アプリは JWT を WebView の `CF_Authorization` Cookie（本番のホスト宛て）に置き、本番の画面へ進む。

アプリ側の手順は `apps/v2/src/native/launcher.ts`。

- 外のブラウザにいる間に Android がアプリを畳んでも受け取れるよう、依頼（`state` と、取り出せん形の秘密鍵）を端末の IndexedDB に 10 分だけ置く。
- 自分の依頼と `state` が合わん戻りや、開けん戻りは捨てる。本物の戻りを待てるよう、依頼は消さない。
- 次に開いた時は、覚えておいた印の期限（JWT の `exp`）まで 1 分以上あれば受け渡しを飛ばす。印そのものは WebView の Cookie にしか置かない。
- 起動時は同じ戻りが起動 URL とイベントの両方から届き、Android でアプリが作り直された時は起動の処理と戻りの受け取りが同時に走る。手順は一つずつ順に処理し、同じ戻りは一度だけ受け取る。ログインの途中でアプリが作り直されても、新しい依頼で上書きせずに戻りを待つ。
- ログイン済みの起動でも必ずこの画面を通る。本番の画面へ移る途中は、起動の絵と同じ印だけを見せ、ログインの文やボタンは出さない（出すと、ログイン中なのにログイン画面が一瞬見える）。
- 本番の画面へ移れず最初の画面に残った時だけ「ログインし直す」を出す。Access が期限より前に印を受け付けなくなった時は、外のブラウザから戻った時に出す。通信が無い時などは、10 秒たっても残っていたら出す。
- iOS は Cookie を WKWebView へ写し終わる前に返るので、本番の画面へ移る前に少し待つ。
- Cookie は Capacitor の `CapacitorCookies` で置くので、`HttpOnly` が付かない。本番の画面の JavaScript から読める点は、Access 自身が置く Cookie より弱い。

独自 URL スキームは他のアプリも名乗れるので、印は暗号化して渡す。端末に入った別のアプリが自分でこの道を開けば印を取れてしまうので、本人が確認ページで押した時だけ渡し、他のサイトからの押下と埋め込みは断る。確認ページの押下は、Chrome が独自スキームへ移る時に求める「人の操作」も兼ねる。この残りの心配を無くすには検証済みのリンク（Android App Links・iOS Universal Links）が要るが、`/.well-known` を Access の外に出す設定が要るので、持ち主が決める。

## アプリの ID

ID は `com.characterchat.app`（2026-12-31 に `com.kouiso.characterchat` から変えた）。ログインの戻り先（`com.characterchat.app://handoff`）も同じ名前なので、Worker とアプリの両方が持っている。

前の ID のアプリから替える時は、この順で行う。

1. Firebase に `com.characterchat.app` の Android アプリを登録し（2027-01-01 に登録済み）、その番号を配布の `FAD_APP_ID` にする。署名鍵は今の物をそのまま使える。
2. 本番の Worker を更新する。更新する前は、新しいアプリのログインが戻ってこない。更新した後は、前のアプリのログインのやり直しが戻ってこない。
3. 新しいアプリを配る。端末には前のアプリと別の物として入るので、一度だけログインし直し、前のアプリは消す。マイクの許可などの端末の設定もやり直しになる。会話などのデータは本番の側に在るので残る。

## アイコンと起動の絵

印は「燈」の炎。元は `doc/design/ouse/handoff/project/Create Flow Explorations.dc.html` の 2f「APP ICON」で、ウェブの `favicon.svg` も同じ形。

| 所 | ファイル |
|---|---|
| iOS のアイコン | `apps/v2/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png` |
| Android のアイコン | 地は `res/drawable/ic_launcher_background.xml`、炎は `res/mipmap-*/ic_launcher_foreground.png`。Android 7 は `ic_launcher.png`・`ic_launcher_round.png` |
| Android の起動の絵 | `res/drawable/flame.xml`。Android 12 以降は `values/styles.xml` の `windowSplashScreen*`、それより前は `drawable/splash.xml` から出す |
| iOS の起動の絵 | `Assets.xcassets/Splash.imageset` |
| 同梱の最初の画面 | `apps/v2/native-shell/index.html` の `svg` |
| ホーム画面に足したウェブ版・通知 | `apps/v2/public` の `pwa-*.png`・`maskable-icon-*.png`・`apple-touch-icon-*.png`・`favicon.ico` |

起動の絵と最初の画面は、同じ地の色（`--color-ground-flat`）・同じ大きさ（炎の高さ 96）・画面の中央にそろえる。ずれると、起動の時に印が動いて見える。WebView の地の色は `capacitor.config.ts` の `backgroundColor`。

アイコンと起動の絵と最初の画面はアプリに同梱しているので、直したらアプリを作り直して配る。本番の Worker を更新しても変わらない。

## 音声通話

アプリの中の画面（WebView）には Web Speech API の聞き取りが無く（Android の WebView には無く、iOS の WKWebView でも動かない）、Android の WebView には読み上げも無い。アプリの中ではネイティブの部品へ替える（#462 の段階 3）。

- 聞き取りは `@capacitor-community/speech-recognition`、読み上げは `@capacitor-community/text-to-speech`（どちらも Capacitor 8 の系統の 8 系）。
- 本番の画面の JavaScript が、アプリの中で動いていて部品が入っている時だけ部品を使う（`apps/v2/src/lib/native-platform.ts`）。部品の JavaScript は読み込まず、型だけを読んで `registerPlugin` で呼び口を作る。text-to-speech の入口は読んだだけで `window` に触り、Workers の SSR で全ページが 500 になるため（`native-plugin-import.test.ts` で固定）。ウェブ版と、部品の入っていない古いアプリは今までの Web Speech API のまま。古いアプリでは聞き取りが無いので、通話の画面は「ここでは通話を使えません」を出す。
- Capacitor は `server.allowNavigation` のホストの画面にも部品の呼び口を入れるので、同梱していない本番の画面からも部品を呼べる。
- 聞き取りの区切り方は端末で違う。Android は自分で区切り、確定の文が少し後から届く。iOS は止めるまで聞き続ける。なので途中の結果を受け、途中の文が 1.2 秒変わらなければこちらから止める。何も聞こえないまま 10 秒たったら一度区切って聞き直す。部品は聞き始めた後の失敗（Android の話し出す前の時間切れ、マイク使用中、通信切れ）を知らせずに止まるので、1 秒おきに聞き取りが続いているかを確かめ、止まっていたら区切って聞き直す。何も聞かずに 3 秒以内で止まる回が 3 回続いたら、聞き直し続けずに通話を止めて理由を出す。どちらの端末も確定の文は止まった知らせの後に届くので、止めた後は次の結果か 1.2 秒の早い方で返す。聞き取りの口は通話 1 本につき 1 つで、部品（端末に 1 つ）を取り合わない。手順は `apps/v2/src/lib/speech-input.ts`。
- 通話は全画面の通話の画面（板 Call の 15 状態、`apps/v2/src/component/call-screen.tsx`）で行う。会話の画面の電話のボタンで開き、URL に `?call=true` を積むので、戻る操作でも閉じる。押さずに開いた URL（再読み込み・共有・進む操作）では画面を重ねず、マイクも入れない。状態の移り方は `apps/v2/src/lib/call-machine.ts`、聞く・送る・話すの回し方は `apps/v2/src/hook/use-voice-call.ts`。
- マイクか音声認識の許可が無い時は、通話の画面が「マイクが止められています」を出し、「もう一度」でつなぎ直す（ウェブ版も同じ）。
- 消音は自分のマイクだけを止め、キャラの声は止めない。車やイヤホンのボタンは、届く端末では消音の切り替え（マイクの切り替え・一時停止）と終了（切る・停止）に使う。返事を 120 秒待っても届かなければ「返事が届きませんでした」にする。届くかは端末とブラウザによる。
- 許可の説明文は iOS の `Info.plist`（`NSMicrophoneUsageDescription`・`NSSpeechRecognitionUsageDescription`）。Android の `RECORD_AUDIO` と、聞き取り・読み上げの部品を探すための `queries` は、部品の `AndroidManifest.xml` から合わさる。
- 聞き取りは iOS・Android とも既定で端末の外（Apple・Google）へ音声を送って文字にする。ウェブ版の Chrome も同じ。

## ログインの期限

使っている間に Access の印の期限が来ると、本番の画面は Access のログイン画面へ移ろうとし、外のブラウザが開いてアプリの画面は止まったまま残る。そうなる前に同梱の最初の画面（Capacitor が画面へ入れる `WEBVIEW_SERVER_URL`。既定は Android が `https://localhost/`、iOS が `capacitor://localhost/`）へ戻す（`apps/v2/src/component/native-session-guard.tsx`）。最初の画面は期限切れを見ると、自分で受け渡しをやり直す。

- 本番の画面は、最初の画面が置いた `CF_Authorization` の Cookie を読み、印の期限（`exp`）を見る。最初の画面と同じく、残り 1 分を切ったら切れたとみなす（`SESSION_EXPIRY_MARGIN_MS`）。
- 見るのは、開いた時、開いている間の 15 秒ごと（余白の 1 分より短く）、畳んでから戻った時。
- 最初の画面は Cookie を印の期限の 7 日後まで残す。期限ちょうどで消すと、期限を過ぎて戻った時に本番の画面が印を読めず、戻せないため。期限切れの印は Access が自分で断る。
- 印が読めない時（Access が自分で置いた Cookie など）は判断せず、何もしない。

## 戻る操作と端の安全領域

- Android の戻る操作は、画面の履歴を戻れる時は戻し、最初の画面ではアプリを畳む（`apps/v2/src/component/native-back-button.tsx`）。Capacitor の既定は「戻れる時だけ戻す」で、最初の画面では何も起きずアプリを閉じられないため。最初の画面（`native-shell`）は本番の画面へ移る時に履歴を置き換えるので、戻る操作で戻ってこない。
- 端の安全領域（ノッチ・ジェスチャーの帯）は、デザインの板の `--safe-top`・`--safe-bottom`（`env(safe-area-inset-*)`）で今も避けている。Capacitor 8 の Android は既定（`SystemBars` の `insetsHandling: "css"`）で、古い WebView（Chromium 140 より前）では WebView を枠の内側へ置き、新しい WebView では `viewport-fit=cover` に従って正しい値を `env()` に入れるので、足す設定は無い。

## 手元でアプリを作る

Mac で、リポジトリの直下から。

```sh
pnpm install
pnpm --filter @v2/app cap:sync   # 最初の画面（native-shell/dist）を作ってから cap sync する
pnpm --filter @v2/app exec cap open android   # Android Studio が開く
pnpm --filter @v2/app exec cap open ios       # Xcode が開く
```

ストアへの提出と、有料の開発者アカウントの作成はしない（持ち主が決める）。

## 実機で確かめること

- Android の Custom Tabs と iOS の SFSafariViewController で、確認ページの押下（フォームの POST の後、`com.characterchat.app://handoff` への 303）でアプリへ戻ること。
- Access が POST にも `Cf-Access-Jwt-Assertion` を付けること（付かなければ押下が 403 になる）。
- ログイン済みで開くと、起動の絵から本番の画面へ、ログインの文やボタンを挟まずに移ること（Android は 12 以降とそれより前の両方）。
- 受け取った印を Cookie に置いた後、本番の画面が Access のログインを挟まずに開くこと（iOS は待ち時間が足りているか）。
- 外のブラウザにいる間にアプリを畳んでから戻っても（Android の開発者向けオプション「アクティビティを保持しない」で試せる）、ログインが通ること。
- 電話のボタンを押すと通話の画面が開き、初回にマイク（iOS は音声認識も）の許可を求め、断ると「マイクが止められています」が出ること。Android の戻る操作で通話の画面が閉じ、マイクが止まること。
- 消音・消音中の切り替え、車やイヤホンを外した時の「車やイヤホンが外れました」、機内モードでの「オフラインです」が板どおりに出ること。
- 聞き取り→返事→読み上げの往復を 10 回続けて回せ、途中で音が止まらないこと。iOS は聞き取りの後の読み上げが小さくならず、受話口でなくスピーカーから出ること。
- 黙っていても 10 秒ごとに聞き直し、通話が止まらないこと。
- 印の期限が来た時（開いたまま・畳んで戻った時の両方）、外のブラウザが勝手に開かず、最初の画面からログインをやり直す流れになること。
- Android の戻る操作で、会話の画面から一覧へ戻り、最初の画面ではアプリが畳まれること。上と下の端で、文字やボタンがノッチや帯に隠れないこと。

## 持ち主の端末へ配る（Firebase App Distribution）

Android だけを、Firebase App Distribution（FAD）で持ち主 1 人に配る。ステージングと本番には分けない（アプリは本番の Worker の画面を読むだけなので、分ける物が無い）。

| 所 | 中身 |
|---|---|
| Firebase | プロジェクト `character-chat-kouiso`（課金なしの Spark）。`com.characterchat.app` の Android アプリは 2027-01-01 に登録済みで、`FAD_APP_ID` は `1:641462547947:android:786278f1f6d4ac87bdd5ae`。このアプリへの配布はまだ 1 件も無い（2027-01-02 に確認）。`1:641462547947:android:aeafcabaf55128a3bdd5ae` は前の ID（`com.kouiso.characterchat`）の物なので使わない。前の `google-services.json` が手元に残るとアプリの識別子と合わずビルドが止まるので、新しい物へ替える。旧アプリの削除は持ち主の確認後に行う |
| 認証 | CI は鍵なしで入る（GitHub が job ごとに出す短い身分証を、Google Cloud のプロジェクト `equus-anatomy` の `workloadIdentityPools/github` が確かめる。サービスアカウントは `app-delivery@equus-anatomy.iam.gserviceaccount.com`。持ち主の公開リポジトリで共用し、入れるのは `main` の job だけ）。手で配る時はサービスアカウント `fad-uploader@character-chat-kouiso.iam.gserviceaccount.com`（役割は App Distribution の管理者だけ）の鍵を `GOOGLE_APPLICATION_CREDENTIALS` で渡す。鍵は 1Password の「character-chat FAD uploader service account key」 |
| 宛先 | 持ち主 1 人だけ。リポジトリは公開なのでアドレスは書かず、`script/native/fad-distribute.sh` がハッシュ（`ALLOWED_TESTER_SHA256`）で照らす。CI では `fad-owner.ts` が Firebase のテスターの中から持ち主を選ぶ。グループは使わない。人を足す時は持ち主の言葉を受けて、スクリプトとテスト（`fad-distribute.test.ts`）を同じ PR で直す |
| 署名 | 配布専用の鍵 1 つ。毎回同じ鍵で署名しないと、端末で上書き更新できない。鍵とパスワードは 1Password に置き、リポジトリには入れない（項目「character-chat Android FAD signing key」と、鍵のファイル「character-chat Android FAD signing keystore file」。alias は `characterchat`） |
| 版の番号 | `versionCode` はスクリプトが秒単位の時刻を渡す。配るたびに増える |
| CI | リポジトリ変数 `NATIVE_DELIVER_ENABLED` が `true` の時、APK に入る物か `pnpm-lock.yaml` が変わって `main` に入ると、`.github/workflows/native-deliver.yml` が配る。手で流す時は変数を見ない。画面だけの変更は本番の Worker の更新で届くので、配り直さない |

iOS は配らない。FAD で iPhone に配るには有料の Apple 開発者アカウントが要り、その作成は持ち主が決める（#462）。

識別子を変えると Android では別アプリ扱いになり、旧アプリの上書き更新にはならない。配布先は持ち主 1 人だけなので影響は限られるが、旧アプリは端末から手で消す必要がある。作りかけのキャラの下書きは端末にだけ在り、旧アプリと一緒に消えるので、消す前に保存する。Android の署名鍵はアプリの識別子に紐づかないので同じ鍵を使える。iOS は配っていないが、bundle ID を変えたため既存の provisioning profile は使えず、実機へ出す時は新しい profile が要る。独自 URL スキームも変わるため、切り替え前に発行した古いログイン受け渡しの URL は新しいアプリへ届かない。Play Store と App Store には出していないので、ストア側に消す識別子は無い。移行の記録と退行防止のため、旧識別子の文字列はこのファイルと `apps/v2/src/native/app-identifier.test.ts` にだけ残る。どちらも配布・署名・アプリ本体の設定には使わない。

CI に要る登録（リポジトリの Settings の Secrets and variables）。`FAD_APP_ID` は秘密ではないので、ワークフローに直接書いてある:

| 種類 | 名前 | 中身 |
|---|---|---|
| secret | `ANDROID_KEYSTORE_BASE64` | 配布用の署名鍵のファイルを base64 にした物 |
| secret | `ANDROID_KEYSTORE_PASSWORD` | 署名鍵のパスワード |
| variable | `NATIVE_DELIVER_ENABLED` | `true` で自動の配布が有効。無いか、ほかの値なら `main` に入っても配らない |

1Password と GitHub に入れる Mac なら、値を画面に出さずに次の 2 行で登録できる:

```sh
base64 < "$ANDROID_KEYSTORE_FILE" | gh secret set ANDROID_KEYSTORE_BASE64 --repo kouiso/character-chat
op read "op://<保管庫>/character-chat Android FAD signing key/<パスワードの欄>" | gh secret set ANDROID_KEYSTORE_PASSWORD --repo kouiso/character-chat
```

### 自動の配布を有効にする

この workflow が `main` に入った後、次の順で行う。

1. 上の表の secret 2 つを登録する。
2. 本番の Worker のバージョンを確かめる（`apps/v2` で `pnpm exec wrangler deployments list --name character-chat`）。
3. 手で 1 回配って、通るのを見る: `gh workflow run native-deliver.yml --ref main --repo kouiso/character-chat`
4. 自動の配布を有効にする: `gh variable set NATIVE_DELIVER_ENABLED --body true --repo kouiso/character-chat`

### 本番の Worker を先に更新する時

ログインの受け渡し（`apps/v2/src/lib/native-handoff-protocol.ts`・`apps/v2/src/server/native-handoff.ts`）やアプリの ID のように、Worker とアプリの両方が持つ取り決めを変える PR は、本番の Worker を更新してからアプリを配る。変数が `true` だとこの workflow は `main` に入るとすぐ配り、Worker のバージョンを確かめないので、次の順で行う。

1. マージの前に、自動の配布を止める: `gh variable set NATIVE_DELIVER_ENABLED --body false --repo kouiso/character-chat`
2. PR をマージする。
3. 手元の `main` を最新にして、本番の Worker を更新する: `cd apps/v2` の後に `pnpm run deploy`
4. 新しいバージョンが出たことを確かめる: `pnpm exec wrangler deployments list --name character-chat`
5. 手で配る: `gh workflow run native-deliver.yml --ref main --repo kouiso/character-chat`
6. 通ったら、自動の配布を戻す: `gh variable set NATIVE_DELIVER_ENABLED --body true --repo kouiso/character-chat`（まだ有効にしていなかった時は飛ばして、上の「自動の配布を有効にする」に従う）

止めている間に `main` へ入った変更は自動では配られないが、手順 5 で最新の `main` がまとめて配られる。

手で配る時は、手元の Mac でリポジトリの直下から:

```sh
pnpm install
# FAD_APP_ID・FIREBASE_TOKEN（か GOOGLE_APPLICATION_CREDENTIALS）・ANDROID_KEYSTORE_FILE・
# ANDROID_KEYSTORE_PASSWORD を 1Password から環境へ入れ、FAD_TESTERS に自分のアドレスを入れる
script/native/fad-distribute.sh
```

つまずいた所（2026-12-13 の最初のビルドで確かめた）:

- Gradle は JDK 21 が要る。17 では `21は無効なソース・リリースです` で落ちる。Android Studio に付いてくる JDK を `JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"` で渡せば通る。
- firebase-tools に期限の切れたログイン（`firebase login`）が残っていると、`GOOGLE_APPLICATION_CREDENTIALS` より先にそちらを使い、401 で落ちる。`XDG_CONFIG_HOME` を空のフォルダにして動かすと、サービスアカウントの鍵だけで通る。
- テスターの一覧 API はプロジェクトの直下に置く形（`projects/<番号>/testers`。プロジェクトの全アプリのテスターが返る）だけが応える。アプリの下に置く形（`apps/<id>/testers`）は 404 を返す。このプロジェクトでは、コンソールで「始める」を押さずに配布が通った（2026-12-15 の最初の配布で確かめた）。ただし初期設定の状態は確かめていない。Firebase の案内では、配布の前にアプリの App Distribution で「始める」を押す必要があり、未有効のアプリは 404 を返す。作り直した時は、先にこの操作を確かめる。

`cap sync`・署名付きの release ビルド・アップロードまで 1 本で通る。できている APK を送るだけなら、引数に APK のパスを渡す。この時スクリプトは版の番号を変えないので、端末に入っている版より `versionCode` が大きい APK だけを渡す（Android Studio で作った APK は 1 のままで、上書き更新できない）。持ち主には Firebase からメールが届き、App Tester アプリかメールのリンクから入れる。

### 悪い版を届けた時の戻し方

原因の PR を `main` で revert する。版の番号（`versionCode`）は `script/native/fad-distribute.sh` がビルドのたびに時刻（`date +%s`）で振るので、前のコードが新しい番号で配られ、端末で上書き更新できる。前にビルドした APK を引数で送り直すと番号が古いままなので、戻す時もビルドからやり直す。

- 変数が `true` で、revert が workflow の `paths` に当たる時は、`main` に入ると自動で配られる。
- 当たらない時や、変数が `true` でない時は、手で配る: `gh workflow run native-deliver.yml --ref main --repo kouiso/character-chat`
- Worker とアプリの両方が持つ取り決めを変えた PR を revert する時は、「本番の Worker を先に更新する時」の順に従う。
