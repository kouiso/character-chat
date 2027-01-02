# D1 Time Travel で戻す手順

`adult-ai-db` の migration が壊れた時だけ使う。Time Travel の restore は現在の D1 をその場で上書きする破壊操作なので、export を取る前に restore しない。

## 1. 戻す前に今のデータを export する

bookmark 以後に入った会話は restore で消える。消えるデータを後から確認できるよう、まず現在の状態を SQL 出力として残す。

```sh
mkdir -p .work/backups/d1-time-travel
stamp=$(date -u +%Y%m%dT%H%M%SZ)
pnpm exec wrangler d1 export adult-ai-db --remote --output=".work/backups/d1-time-travel/${stamp}.sql"
```

出力ファイルが 0 バイトでないことと、SQL が入っていることを確認する。

```sh
ls -lh ".work/backups/d1-time-travel/${stamp}.sql"
grep -m1 -E 'CREATE TABLE|INSERT INTO' ".work/backups/d1-time-travel/${stamp}.sql"
```

export は実行中に他の D1 リクエストを止めることがある。virtual table を含む場合は export できない制限があるので、失敗したら restore へ進まず、Cloudflare 側の制限と migration 内容を確認する。

## 2. bookmark を確認する

migration workflow の `Record D1 Time Travel bookmark` のログに、apply 前の bookmark が出る。`task deploy`（`task deploy:migrations`）で当てた時は、適用の直前にターミナルへ bookmark が出るので控えておく。bookmark が無い run では restore の根拠を作れないので、戻す判断をしない。

## 3. bookmark で戻す

export の確認が終わった後だけ実行する。

```sh
pnpm exec wrangler d1 time-travel restore adult-ai-db --bookmark=<apply前のbookmark>
```

## 4. restore で消えた会話の扱い

restore 後に bookmark 以後の会話は DB から消える。export した SQL をそのまま再投入すると、schema migration や restore の意味を壊すのでしない。

1. まず restore 後の schema がアプリの期待どおりか確認する。
2. 消えた会話は export した SQL から対象 table だけを読み、必要な行を人が特定する。
3. 再投入が必要な行だけを、現在の schema に合う INSERT へ組み直して入れる。
4. 会話の欠損が許容できない場合は restore 自体を選ばず、修復 migration を前へ進める。

## 参考

- Cloudflare D1 Time Travel: https://developers.cloudflare.com/d1/reference/time-travel/
- Cloudflare D1 import/export: https://developers.cloudflare.com/d1/best-practices/import-export-data/
