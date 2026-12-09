-- NotionTODO の端末間同期＋AI用データベース（Cloudflare D1）
-- 1行＝アプリの1項目。g=グループ（att＝勤怠の日付ごと、ls＝設定などの丸ごと、m_xxx＝日課などの項目ごと）、n=名前
-- u=最後に変更した時刻（端末側の時計, ms）、s=サーバーが受け取った時刻（ms）、v=中身（JSON文字列。null は削除）
CREATE TABLE IF NOT EXISTS items (
  g TEXT NOT NULL,
  n TEXT NOT NULL,
  u INTEGER NOT NULL,
  s INTEGER NOT NULL,
  v TEXT,
  PRIMARY KEY (g, n)
);
CREATE INDEX IF NOT EXISTS items_s ON items (s);

-- 2026-12-09 Google カレンダーとの同期（段階②）
-- kv：サーバーだけが使う設定・秘密（Google の許可＝リフレッシュトークン、対象カレンダー、同期の状態）。アプリにも AI にも返さない
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
-- gmap：タスクID ⇔ Google の予定ID。h＝最後にそろえたときの中身の指紋（同じなら書き込まない＝行ったり来たりの防止）
CREATE TABLE IF NOT EXISTS gmap (tid TEXT PRIMARY KEY, eid TEXT NOT NULL, h TEXT);
CREATE INDEX IF NOT EXISTS gmap_eid ON gmap (eid);

-- 2026-12-09 Notion の代わり（段階③）：プロジェクト・ごほうび・コインの獲得履歴を Notion と同じ形で持つ
-- npages：ページ（id は Notion のページID からハイフンを取ったもの、db はデータベースID、props は Notion と同じ形の properties）
-- ndbs：データベースの項目の定義（Notion の GET /databases の答え）。ignored=1 はタスクのデータベース（ページは持たない）
CREATE TABLE IF NOT EXISTS npages (id TEXT PRIMARY KEY, db TEXT NOT NULL, archived INTEGER DEFAULT 0, created TEXT, edited TEXT, props TEXT);
CREATE INDEX IF NOT EXISTS npages_db ON npages (db, archived);
CREATE TABLE IF NOT EXISTS ndbs (id TEXT PRIMARY KEY, data TEXT, ignored INTEGER DEFAULT 0);

-- 2026-12-09 AI のサインイン方式（OAuth）：登録した AI・許可の途中・許可コード・鍵（鍵は指紋だけ）。exp＝期限（ms）
CREATE TABLE IF NOT EXISTS oauth (k TEXT PRIMARY KEY, v TEXT, exp INTEGER);
