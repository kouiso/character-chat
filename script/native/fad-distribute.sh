#!/usr/bin/env bash
# v2 のアプリ（Android）を Firebase App Distribution（FAD）で持ち主の端末へ配る。native-deliver.yml（main に入った時の自動の配布はリポジトリ変数 NATIVE_DELIVER_ENABLED が true の時だけ）か、手元の Mac で動かす。
#
# 使い方（リポジトリの直下から）:
#   script/native/fad-distribute.sh          # ビルド・署名・アップロードまで
#   script/native/fad-distribute.sh <apk>    # できている APK をアップロードだけする
#
# 環境変数（値はコミットしない。1Password に置く）:
#   FAD_APP_ID                  Firebase の Android アプリの ID（1:<番号>:android:<英数字>）
#   FIREBASE_TOKEN か GOOGLE_APPLICATION_CREDENTIALS   firebase-tools の認証
#   ANDROID_KEYSTORE_FILE       配布用の署名鍵のパス（ビルドする時だけ）
#   ANDROID_KEYSTORE_PASSWORD   同上
#   ANDROID_KEY_PASSWORD        任意。鍵のパスワードがファイルの物と違う時だけ
#   FAD_TESTERS                 持ち主のアドレス。ほかの人は断る（CI では fad-owner.ts が Firebase から引く）
#   FAD_RELEASE_NOTES           任意。既定は今の commit の短い SHA
#   FAD_DRY_RUN=1               アップロードせず、firebase-tools へ渡す引数を出すだけ（テスト用）
set -euo pipefail
cd "$(dirname "$0")/../.."

# なぜ宛先をここで固定するか: このアプリは持ち主 1 人用。呼ぶ側の環境変数で宛先を変えられると、
# 打ち間違いで他人に届く（R2 Gallery で 2026-10-07 に別の人へ届いた事故がある）。
# 人を足す時は持ち主の言葉を受けてここと fad-distribute.test.ts を同じ PR で直す。
# リポジトリは公開なので、アドレスは書かず小文字にした物の sha256 で照らす。
ALLOWED_TESTER_SHA256="a0b21ea3a8b178b252e57ae5ddfdd978211fba7d4ff439b6b4dbbffb55c61be4"

# 署名鍵のファイルの中での、鍵の名前。秘密ではない。
ANDROID_KEY_ALIAS="characterchat"

# なぜ firebase-tools の版を固定するか: dlx で毎回最新を取ると、上流の変更で配布が急に壊れる。
FIREBASE_TOOLS_VERSION="15.39.0"

fail() {
  echo "fad-distribute: $*" >&2
  exit 1
}

# なぜグループを受け付けないか: グループの中身は Firebase の画面で誰でも足せ、ここから宛先を確かめられない。
[ -z "${FAD_GROUPS:-}" ] || fail "FAD_GROUPS は使えない。宛先は FAD_TESTERS で 1 人ずつ書く"

[ -n "${FAD_APP_ID:-}" ] || fail "FAD_APP_ID が無い"
[[ "$FAD_APP_ID" =~ ^1:[0-9]+:android:[0-9a-f]+$ ]] || fail "FAD_APP_ID が Android アプリの ID の形でない: $FAD_APP_ID"

if [ -z "${FIREBASE_TOKEN:-}" ] && [ -z "${GOOGLE_APPLICATION_CREDENTIALS:-}" ]; then
  fail "FIREBASE_TOKEN か GOOGLE_APPLICATION_CREDENTIALS が要る"
fi

testers=()
requested="${FAD_TESTERS:-}"
# なぜ改行を断るか: read は 1 行目しか読まないので、2 行目以降の宛先が照らされずに抜ける。
case "$requested" in
  *$'\n'* | *$'\r'*) fail "FAD_TESTERS に改行は使えない。宛先はカンマで区切る" ;;
esac
IFS=',' read -r -a raw_testers <<<"$requested"
# macOS 標準の bash 3.2 は set -u の下で空の配列を展開すると止まるので、この形で書く。
for raw in ${raw_testers[@]+"${raw_testers[@]}"}; do
  t="$(printf '%s' "$raw" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
  [ -n "$t" ] || continue
  [ "$(printf '%s' "$t" | openssl dgst -sha256 -r | cut -d' ' -f1)" = "$ALLOWED_TESTER_SHA256" ] || fail "許可していない宛先: $t"
  testers+=("$t")
done
[ "${#testers[@]}" -gt 0 ] || fail "宛先が空。FAD_TESTERS に持ち主のアドレスを入れる"

release_notes="${FAD_RELEASE_NOTES:-$(git rev-parse --short HEAD)}"

if [ "$#" -ge 1 ]; then
  apk="$1"
  [ -f "$apk" ] || fail "APK が無い: $apk"
else
  for v in ANDROID_KEYSTORE_FILE ANDROID_KEYSTORE_PASSWORD; do
    [ -n "${!v:-}" ] || fail "$v が無い"
  done
  export ANDROID_KEY_PASSWORD="${ANDROID_KEY_PASSWORD:-$ANDROID_KEYSTORE_PASSWORD}"
  [ -f "$ANDROID_KEYSTORE_FILE" ] || fail "署名鍵が無い: $ANDROID_KEYSTORE_FILE"

  # 最初の画面（native-shell/dist）を作ってから cap sync する（apps/v2 の cap:sync と同じ）。
  pnpm --filter @v2/app run cap:sync android

  # なぜ versionCode を秒単位の時刻にするか: 前の版より大きくないと端末で上書き更新できない。
  # 時刻なら採番の置き場が要らず、ビルドに数分かかるので配るたびに増える。2036 年まで Android の上限に収まる。
  version_code="$(date +%s)"

  (
    cd apps/v2/android
    ORG_GRADLE_PROJECT_versionCode="$version_code" ./gradlew --no-daemon assembleRelease
  )
  unsigned="apps/v2/android/app/build/outputs/apk/release/app-release-unsigned.apk"
  [ -f "$unsigned" ] || fail "ビルドの後に APK が無い: $unsigned"

  # なぜ Gradle でなく apksigner で署名するか: Gradle へ渡すとパスワードがコマンドの引数に載り ps で見える。
  # apksigner は環境変数からパスワードを読める。Capacitor の生成物の build.gradle に署名の設定を書かずにも済む。
  # Gradle と同じ順で SDK を選ぶ: local.properties の sdk.dir が先、無ければ環境変数、無ければ Mac の既定の置き場。
  sdk=""
  if [ -f apps/v2/android/local.properties ]; then
    # Android Studio は空白やコロンを \ で逃がして書くので、Properties と同じく \ を外して読む。
    sdk_dir="$(sed -n 's/^sdk\.dir=//p' apps/v2/android/local.properties | sed 's/\\\(.\)/\1/g')"
    # 相対の sdk.dir は Gradle と同じく Android のプロジェクト（apps/v2/android）から辿る。
    case "$sdk_dir" in
      "") ;;
      /*) sdk="$sdk_dir" ;;
      *) sdk="$PWD/apps/v2/android/$sdk_dir" ;;
    esac
    [ -z "$sdk" ] || [ -d "$sdk" ] || sdk=""
  fi
  [ -n "$sdk" ] || sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
  # macOS の sort には -V が無い版があるので、版の番号を数で並べる。build-tools が無い時は下の fail で理由を出す。
  build_tools="$({ ls "$sdk/build-tools" 2>/dev/null || true; } | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)"
  apksigner="$sdk/build-tools/$build_tools/apksigner"
  [ -n "$build_tools" ] && [ -x "$apksigner" ] || fail "apksigner が無い（Android SDK の build-tools を入れる）: $sdk"

  apk="apps/v2/android/app/build/outputs/apk/release/app-release.apk"
  "$apksigner" sign \
    --ks "$ANDROID_KEYSTORE_FILE" \
    --ks-pass env:ANDROID_KEYSTORE_PASSWORD \
    --ks-key-alias "$ANDROID_KEY_ALIAS" \
    --key-pass env:ANDROID_KEY_PASSWORD \
    --out "$apk" "$unsigned"
  "$apksigner" verify "$apk" || fail "署名の確かめに落ちた: $apk"
  echo "versionCode: $version_code"
fi

echo "APK sha256: $(shasum -a 256 "$apk" | cut -d' ' -f1)"

# 認証は firebase-tools が FIREBASE_TOKEN・GOOGLE_APPLICATION_CREDENTIALS を自分で読む。引数には載せない。
args=(
  appdistribution:distribute "$apk"
  --app "$FAD_APP_ID"
  --testers "$(IFS=,; printf '%s' "${testers[*]}")"
  --release-notes "$release_notes"
)

if [ "${FAD_DRY_RUN:-}" = "1" ]; then
  printf 'dry-run: firebase-tools@%s' "$FIREBASE_TOOLS_VERSION"
  printf ' %q' "${args[@]}"
  printf '\n'
  exit 0
fi

pnpm dlx "firebase-tools@$FIREBASE_TOOLS_VERSION" "${args[@]}"
