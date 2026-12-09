# Cloudflare Worker 一覧（どのコードがどこにあるか）

| Worker（Cloudflare上の名前） | 役割 | コードの場所 | 自動デプロイ |
|---|---|---|---|
| notiontodo-sync | 同期サーバー（D1・MCP） | このリポジトリ `sync-worker/` | あり（push で反映） |
| little-sea-b29e | Notion中継・Google認証・通知 | このリポジトリ `relay-worker/` | まだ無し |
| summer-cell-ec4c | 通知サーバー（KV・list不使用版） | このリポジトリ `push-worker/` | まだ無し |
| dry-shadow-b5c5 | 家計簿のNotion中継・Gemini解析 | リポジトリ money の `worker.js` | まだ無し |
| shiori-api | しおりの保存・Gemini分類 | リポジトリ shiori の `worker/worker.js` | まだ無し |
| sparkling-bonus-2283 | VITAのNotion中継 | リポジトリ beauty の `worker/worker.js` | まだ無し |
| divine-voice-245a | LIFELOGのNotion中継 | リポジトリ LIFELOG の `worker/worker.js` | まだ無し |
| late-field-a7ff | 中身は VITA の `sw.js`（Workerではない）。不要なら削除 | なし | なし |

- 秘密の値（Notion のトークン、Google のシークレット、VAPID 秘密鍵など）はコードに書かず、Cloudflare の Secret に置く。
- 2026-12-10：Cloudflare 上のコードを秘密の値を除いて保存した。デプロイはまだ今までの手作業のまま。

## まとめ作業の進み具合（NotionTODO 用の Worker を notiontodo-sync に集約）
- 1段階目（コード追加済み・まだ切り替えていない）：Google ログイン・トークン更新・設定配布・Notion中継
- 2段階目：通知（`push-worker/`）と繰り返しテンプレートの保存を D1 へ
- 3段階目：アプリの接続先を切り替え、little-sea・summer-cell を削除
