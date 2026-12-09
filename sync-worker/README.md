# NotionTODO 同期サーバー（Cloudflare Workers ＋ D1・無料枠）

アプリの「端末の中だけのデータ」（勤怠・日課の記録・設定など）を保存し、iPhone / iPad の間でそろえる。
あわせて **Claude や ChatGPT などの AI が読み書きできる窓口（MCP）** を持つ。

- `POST /sync` … アプリの「端末間同期」が使う。本人確認は本文の `gtoken`（その端末の Google のアクセストークン）。サーバーが Google に問い合わせ、`OWNER_EMAIL` のアカウントのときだけ通す。**端末には合言葉を置かない**（本文の `key` でも通るが、AI・テスト用）
- `POST /gauth`・`/gstatus`・`/gswitch`・`/grun` … Google カレンダーとの同期（段階②）の許可の受け渡し・状態・オン/オフ・今すぐ実行。本人確認は `gtoken`
- `POST /nx`・`/nximport`・`/nxstatus` … Notion の代わり（段階③）。アプリの notionApiCall の行き先。Notion API と同じ形で答える（`src/notionx.js`）。本人確認は `gtoken`
- Cron（1分ごと）… Google カレンダー ⇔ タスクの同期（`src/gcal.js`。オンのときだけ）
- `POST /mcp` … AI 用（MCP）のサインイン方式。AI に URL `https://notiontodo-sync.<サブドメイン>.workers.dev/mcp` を登録すると、Google でログインして許可する画面（GitHub Pages の `mcp-auth.html`）が開く。`/.well-known/oauth-protected-resource`・`/.well-known/oauth-authorization-server`・`/register`・`/authorize`・`/token`（`src/oauth.js`）
- `POST /mcp/<合言葉>` … AI 用（MCP）。ツール：describe_data / get_attendance / set_attendance_day / get_habits / list_tasks / add_task / update_task / complete_task / delete_task / list_items / get_item / set_item
- `GET /` … 動作確認

タスク（やること）は Notion にあるので、ここには入れていない（AI からは Notion 連携で読む）。

## はじめの設定（1回だけ）
1. Cloudflare で API トークンを作る（テンプレート「Edit Cloudflare Workers」＋権限に「D1：編集」を追加）。
2. GitHub のこのリポジトリ → Settings → Secrets and variables → Actions に3つ登録：
   - `CLOUDFLARE_API_TOKEN`（1のトークン）
   - `CLOUDFLARE_ACCOUNT_ID`（Cloudflare のダッシュボード右側に出るアカウントID）
   - `SYNC_KEY`（自分で決めた合言葉。20文字以上のランダムな英数字。AI の接続にだけ使う）
   - `OWNER_EMAIL`（持ち主の Google アカウントのメールアドレス。アプリはこのアカウントで Google カレンダーに接続した端末だけ同期できる）
3. Actions →「同期サーバーをデプロイ」→ Run workflow。成功すると `https://notiontodo-sync.<自分のサブドメイン>.workers.dev` ができる。
4. アプリ：設定は不要。Google カレンダーに接続していれば、いつもの同期サーバー（`DEFAULT_SYNC_URL`）に自動でつながる。
5. AI：接続先（カスタムコネクタ）に `https://notiontodo-sync.<サブドメイン>.workers.dev/mcp/<合言葉>` を登録。

合言葉・トークンはこのリポジトリ（公開）に書かないこと。

## 無料枠
Workers：1日10万リクエスト、D1：1日10万行の書き込み・500万行の読み取り・5GB。個人利用では十分。
