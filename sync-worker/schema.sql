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
