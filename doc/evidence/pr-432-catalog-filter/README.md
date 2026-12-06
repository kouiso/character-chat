# PR #432 catalog filter evidence

- implementation commit verified by tests: `e2a0862eee897c25731e90f1efeed8bb2050038b`
- capture source: same visible implementation before the clean recreation; the recreation changes only the UTF-16 80字 boundary and focus regression tests, not the rendered paths shown here
- local app: `apps/v2` dev server with fake model
- annotated images show list/search/sort, 101字入力で request 0件、81字からの作成導線、作成画面の80字初期値、v1 の破棄確認と完了
- `catalog-requests.txt` と `overlimit-requests.txt` は同じ実行で記録した network request log
