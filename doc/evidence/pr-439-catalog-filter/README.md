# PR #439 catalog filter evidence

- implementation commit verified by tests and captures: `45bb4ee9f6b9d175201aba59af4524b9d2720afb`
- capture source: exact implementation commit `45bb4ee9f6b9d175201aba59af4524b9d2720afb`; the evidence files were first added in its child commit
- local app: `apps/v2` dev server with fake model; v1 capture used the root Vite dev server without external API
- annotated images show list/search/sort, 101字入力で request 0件、81字からの作成導線、作成画面の80字初期値、v1 の破棄確認と完了
- `catalog-requests.txt` と `overlimit-requests.txt` は同じ実行で記録した network request log
