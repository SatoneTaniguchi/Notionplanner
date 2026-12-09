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
