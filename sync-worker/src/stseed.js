// 2026-12-10 シールのシート（ちいかわ・たまごっち）を同期サーバーに組み込む
//  リポジトリは公開なので、絵は暗号化したファイル（seed/*.bin、AES-GCM・gzip）で置く。
//  鍵は D1 の kv 'stseed_key'（16進）にだけ置く（リポジトリ・アプリには置かない）。
//  1分ごとの Cron で、まだ入れていないシートを1枚ずつ取り出して items（グループ sp・名前 <シートID>:<k>）に入れる。
//  各端末はいつもの端末間同期で受け取り、端末の IndexedDB に入れる（アプリの _stPackApply）。
import { kvGet, kvSet } from './gcal.js';

const SEED_URL = 'https://raw.githubusercontent.com/SatoneTaniguchi/Notionplanner/main/sync-worker/seed/';
const SEED_FILES = ['chiikawa6', 'tamagotchi6', 'tamagotchi2c', 'chiikawaclinic6', 'chiikawaclinicpink4', 'shizukuchan2', 'stitch6', 'purin1', 'kitty1', 'bakery1', 'cinna1', 'hapi1', 'tamagotchi3', 'tamagotchi4c','monsters1','chiikawamint1','kuromi1','kitty2','shin4'];   // 2026-12-26 スティッチのシート（AI切り抜き MobileSAM で輪郭を取り直した版。stitch1〜4 は置き換え）
   //   // 2026-12-11 しずくちゃんのシートを追加   // 2026-12-10 透明なフチを透けさせた版・たまごっちも台紙ごと

function hexBytes(h) { const a = new Uint8Array(h.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }

export async function stickerSeedTick(env) {
  const key = await kvGet(env, 'stseed_key'); if (!key || !/^[0-9a-f]{64}$/i.test(key)) return;
  let done = {}; try { done = JSON.parse((await kvGet(env, 'stseed_done')) || '{}') || {}; } catch (e) { done = {}; }
  // 2026-12-11 入れ終わった印はシートごとのキーにも置く（1つの JSON を読み書きすると、重なった実行どうしで印を消し合い、同じシートを何度も入れ直していた）
  for (const x of SEED_FILES) if (!done[x] && await kvGet(env, 'stseed_done_' + x)) done[x] = 1;
  const id = SEED_FILES.find(x => !done[x]); if (!id) return;
  const r = await fetch(SEED_URL + id + '.bin'); if (!r.ok) return;
  const buf = new Uint8Array(await r.arrayBuffer());
  const k = await crypto.subtle.importKey('raw', hexBytes(key), 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, k, buf.slice(12));
  const txt = await new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  const items = JSON.parse(txt);   // [[名前, 値の文字列], ...]
  const now = Date.now();
  const stmts = items.map(([n, v]) => env.DB.prepare(
    `INSERT INTO items (g, n, u, s, v) VALUES ('sp', ?1, ?2, ?2, ?3)
     ON CONFLICT(g, n) DO UPDATE SET u = excluded.u, s = excluded.s, v = excluded.v WHERE excluded.u > items.u`
  ).bind(String(n), now, String(v)));
  for (let i = 0; i < stmts.length; i += 20) await env.DB.batch(stmts.slice(i, i + 20));
  await kvSet(env, 'stseed_done_' + id, String(now));
  done[id] = now;
  await kvSet(env, 'stseed_done', JSON.stringify(done));
}
