# NotionTODO 同期サーバー（Cloudflare Workers ＋ D1・無料枠）

アプリの「端末の中だけのデータ」（勤怠・日課の記録・設定など）を保存し、iPhone / iPad の間でそろえる。
あわせて **Claude や ChatGPT などの AI が読み書きできる窓口（MCP）** を持つ。

- `POST /sync` … アプリの「端末間同期」が使う（合言葉は本文の `key`）
- `POST /mcp/<合言葉>` … AI 用（MCP）。ツール：describe_data / get_attendance / set_attendance_day / get_habits / list_tasks / add_task / update_task / complete_task / delete_task / list_items / get_item / set_item
- `GET /` … 動作確認

タスク（やること）は Notion にあるので、ここには入れていない（AI からは Notion 連携で読む）。

## はじめの設定（1回だけ）
1. Cloudflare で API トークンを作る（テンプレート「Edit Cloudflare Workers」＋権限に「D1：編集」を追加）。
2. GitHub のこのリポジトリ → Settings → Secrets and variables → Actions に3つ登録：
   - `CLOUDFLARE_API_TOKEN`（1のトークン）
   - `CLOUDFLARE_ACCOUNT_ID`（Cloudflare のダッシュボード右側に出るアカウントID）
   - `SYNC_KEY`（自分で決めた合言葉。20文字以上のランダムな英数字）
3. Actions →「同期サーバーをデプロイ」→ Run workflow。成功すると `https://notiontodo-sync.<自分のサブドメイン>.workers.dev` ができる。
4. アプリ：Notion設定 →「端末間の自動同期」→ 詳細設定 に URL と合言葉を入れて保存（各端末で1回）。
5. AI：接続先（カスタムコネクタ）に `https://notiontodo-sync.<サブドメイン>.workers.dev/mcp/<合言葉>` を登録。

合言葉・トークンはこのリポジトリ（公開）に書かないこと。

## 無料枠
Workers：1日10万リクエスト、D1：1日10万行の書き込み・500万行の読み取り・5GB。個人利用では十分。
