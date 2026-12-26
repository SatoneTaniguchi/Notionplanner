// NotionTODO 同期サーバー（Cloudflare Workers ＋ D1）
//
//  ・POST /sync            … アプリ（NotionTODO1.html の「端末間同期」）が使う。
//                             本人確認は body.gtoken（その端末の Google の許可＝アクセストークン）。サーバーが Google に問い合わせ、
//                             持ち主（シークレット OWNER_EMAIL）の Google アカウントのときだけ通す。端末には合言葉を置かない（2026-12-09）。
//                             body.key（合言葉）でも通る（AI の接続・テスト用）
//  ・POST /mcp/<合言葉>     … Claude や ChatGPT などの AI がつなぐ窓口（MCP）。読む＋書く
//  ・GET  /                 … 動いているかの確認
//
//  合言葉は Worker のシークレット SYNC_KEY（GitHub のリポジトリシークレット SYNC_KEY から自動で入る）。
//  リポジトリは公開なので、合言葉やトークンをこのファイルに書かないこと。
//
//  データの形（アプリの localStorage をそのまま項目ごとに持つ）：
//   g='att'        n=日付 YYYY-MM-DD  v=その日の勤怠（JSON）
//   g='ls'         n=設定のキー名      v=localStorage の文字列を JSON.stringify したもの
//   g='m_<キー>'   n=項目名            v=その項目の値（JSON）  例：m_habitHistory / m_routinesDone / m_habitSkips
//   g='t'          n=タスクID          v=タスク1件（JSON）。項目名はアプリ・Notion と同じ（(A)done、(A)実行日 など）。2026-12-09 追加
//  u=変更時刻（ms）が新しいものが勝つ。v=null は削除。

import { gcalRun, gcalStatus, kvSet } from './gcal.js';
import { isRelayPath, handleRelay } from './relay.js';
import { backupTick, storeStatus } from './backup.js';
import { stickerSeedTick } from './stseed.js';
import { attWarnings, todayJst, WARN_NOTE } from './attwarn.js';
import { mzotHandle, mzotTick } from './mzot.js';
import { notionx, notionxImport, notionxStatus } from './notionx.js';
import { resourceMetadata, serverMetadata, unauthorized, register, authorize, authorizeComplete, token, checkBearer } from './oauth.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version',
};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS } });

function keyOk(env, key) {
  const k = env.SYNC_KEY || '';
  if (!k || !key || key.length !== k.length) return false;
  let d = 0; for (let i = 0; i < k.length; i++) d |= k.charCodeAt(i) ^ key.charCodeAt(i);
  return d === 0;
}

// ---------- Google のログインで本人確認（アプリ用） ----------
//  Google カレンダーの「メインのカレンダー」の ID はそのアカウントのメールアドレス。
//  アプリはカレンダーの読み取り権限を持っているので、追加の許可なしで本人を確かめられる。
//  同じトークンを何度も Google に問い合わせないよう、確かめた結果を少しの間だけ覚えておく（この Worker のメモリ内）。
const _gCache = new Map();   // トークンの指紋 → { email, until }
async function sha256(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function owners(env) { return String(env.OWNER_EMAIL || '').toLowerCase().split(/[,\s]+/).filter(Boolean); }
// 戻り値：{ ok:true, email } ／ { ok:false, error:'owner_not_set'|'google_token'|'not_owner'|'google_error' }
async function googleAuth(env, gtoken) {
  const own = owners(env);
  if (!own.length) return { ok: false, error: 'owner_not_set' };
  if (!gtoken || typeof gtoken !== 'string' || gtoken.length > 4096) return { ok: false, error: 'google_token' };
  const fp = await sha256(gtoken), now = Date.now(), c = _gCache.get(fp);
  let email = c && c.until > now ? c.email : null;
  if (!email) {
    const r = await fetch((env.GOOGLE_API_BASE || 'https://www.googleapis.com') + '/calendar/v3/users/me/calendarList/primary?fields=id', { headers: { Authorization: 'Bearer ' + gtoken } });
    if (r.status === 401 || r.status === 403) return { ok: false, error: 'google_token' };
    if (!r.ok) return { ok: false, error: 'google_error' };
    const j = await r.json().catch(() => ({}));
    email = String(j.id || '').toLowerCase();
    if (!email) return { ok: false, error: 'google_error' };
    if (_gCache.size > 200) _gCache.clear();
    _gCache.set(fp, { email, until: now + 10 * 60 * 1000 });   // Google のトークン自体は1時間で切れる
  }
  return own.indexOf(email) >= 0 ? { ok: true, email } : { ok: false, error: 'not_owner' };
}

// ---------- 保存・取得 ----------
async function putItems(env, list, now) {
  // list: [{g,n,u,v}]  u が今より新しいときだけ書く
  const stmts = list.map(it => env.DB.prepare(
    `INSERT INTO items (g, n, u, s, v) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT(g, n) DO UPDATE SET u = excluded.u, s = excluded.s, v = excluded.v WHERE excluded.u > items.u`
  ).bind(it.g, it.n, it.u, now, it.v == null ? null : String(it.v)));
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
}
async function getSince(env, since) {
  const r = await env.DB.prepare('SELECT g, n, u, v FROM items WHERE s > ?1').bind(since || 0).all();
  return r.results || [];
}
// 分けて受け取る（タスクが多いと1回の返事が大きくなり、無料枠のCPU時間を超えるため）。
//  並びは (s, g, n)。cur={s,g,n} の続きから lim 件。
async function getSincePaged(env, since, cur, lim, g) {
  // 並びは (s, g, n)。cur={s,g,n} の続きから lim 件。g を指定したらそのグループだけ（シールのシートの取り直しなど）。
  // 2026-12-10：シールの絵（1件8KBほど）が入ったので、1回の返事は中身の合計がおよそ MAX_BYTES までにする
  //  （大きすぎると無料枠の CPU 時間を超えて同期ごと失敗するため）。入りきらない行は v を読まずに返し、呼んだ側で切る。
  const where = ['s > ?1'], args = [since || 0];
  if (cur) { where.push('(s > ?2 OR (s = ?2 AND (g > ?3 OR (g = ?3 AND n > ?4))))'); args.push(cur.s, String(cur.g), String(cur.n)); }
  if (g) { args.push(String(g)); where.push('g = ?' + args.length); }
  args.push(lim); const L = '?' + args.length;
  args.push(MAX_BYTES); const M = '?' + args.length;
  const r = await env.DB.prepare(
    `SELECT g, n, u, s, CASE WHEN COALESCE(b, 0) < ${M} THEN v END AS v, COALESCE(b, 0) AS b FROM (
       SELECT g, n, u, s, v, SUM(COALESCE(length(v), 0)) OVER (ORDER BY s, g, n ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS b FROM (
         SELECT g, n, u, s, v FROM items WHERE ${where.join(' AND ')} ORDER BY s, g, n LIMIT ${L}
       )
     ) ORDER BY s, g, n`
  ).bind(...args).all();
  const rows = r.results || [];
  const k = rows.findIndex(x => x.b >= MAX_BYTES);
  return { rows: k < 0 ? rows : rows.slice(0, Math.max(1, k)), cut: k >= 0 };
}
const MAX_BYTES = 300000;
async function getOne(env, g, n) {
  return await env.DB.prepare('SELECT g, n, u, s, v FROM items WHERE g = ?1 AND n = ?2').bind(g, n).first();
}
async function setOne(env, g, n, v) {
  const now = Date.now();
  await putItems(env, [{ g, n, u: now, v }], now);
  return now;
}

// ---------- アプリの同期 ----------
async function handleSync(req, env) {
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'bad json' }, 400); }
  if (!(body.key && keyOk(env, String(body.key)))) {
    const a = await googleAuth(env, body.gtoken);
    if (!a.ok) return json({ error: a.error }, a.error === 'google_error' ? 502 : 401);
  }
  const now = Date.now();
  const push = body.push || {}, list = [];
  Object.keys(push).forEach(g => Object.keys(push[g] || {}).forEach(n => {
    const it = push[g][n]; if (!it || typeof it.u !== 'number') return;
    list.push({ g, n, u: it.u, v: it.v == null ? null : String(it.v) });
  }));
  if (list.length) await putItems(env, list, now);
  const groups = {};
  if (body.lim) {
    // 新しいアプリ：分けて返す。more=true なら cur を付けてもう一度呼ぶ
    const lim = Math.min(Math.max(Number(body.lim) || 500, 50), 1000);
    const got = await getSincePaged(env, Number(body.since) || 0, body.cur || null, lim, typeof body.g === 'string' ? body.g : '');
    const rows = got.rows;
    rows.forEach(r => { (groups[r.g] = groups[r.g] || {})[r.n] = { u: r.u, v: r.v }; });
    const last = rows[rows.length - 1];
    const more = got.cut || rows.length >= lim;
    const out = { now, groups, more, cur: more && last ? { s: last.s, g: last.g, n: last.n } : null };
    if (!body.cur) out.store = await storeStatus(env);   // 保存容量とバックアップの状態（最初の1回だけ付ける）
    return json(out);
  }
  const rows = await getSince(env, Number(body.since) || 0);
  rows.forEach(r => { (groups[r.g] = groups[r.g] || {})[r.n] = { u: r.u, v: r.v }; });
  return json({ now, groups });
}

// ---------- Google カレンダーとの同期（段階②）：アプリからの設定 ----------
//  どれも Google のログインで本人確認（gtoken）。リフレッシュトークンは kv にだけ置き、アプリにも AI にも返さない。
async function handleGcal(req, env, path) {
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'bad json' }, 400); }
  const a = await googleAuth(env, body.gtoken);
  if (!a.ok) return json({ error: a.error }, a.error === 'google_error' ? 502 : 401);
  if (path === '/gauth') {
    const rt = String(body.refresh_token || '');
    if (!rt || rt.length > 2048) return json({ error: 'bad refresh_token' }, 400);
    await kvSet(env, 'g_refresh', rt); await kvSet(env, 'g_access', null); await kvSet(env, 'g_access_exp', null);
  } else if (path === '/gswitch') {
    if (body.on) { await kvSet(env, 'gc_on', '1'); await kvSet(env, 'gc_linked', null); }
    else await kvSet(env, 'gc_on', '0');
  } else if (path === '/grun') {
    const st = await gcalRun(env, false, true);   // 手動の「今すぐ」は日課の予定もすぐ
    return json(Object.assign(await gcalStatus(env), { run: st }));
  }
  return json(await gcalStatus(env));
}

// ---------- Notion の代わり（段階③）：アプリの notionApiCall の行き先 ----------
async function handleNotionx(req, env, path) {
  let body; try { body = await req.json(); } catch (e) { return json({ error: 'bad json' }, 400); }
  const a = await googleAuth(env, body.gtoken);
  if (!a.ok) return json({ error: a.error }, a.error === 'google_error' ? 502 : 401);
  if (path === '/nximport') return json(await notionxImport(env, body));
  if (path === '/nxstatus') return json(await notionxStatus(env));
  const r = await notionx(env, String(body.path || ''), body.method, body.body);
  return json(r.data, r.status);
}

// ---------- AI用（MCP） ----------
const parse = v => { try { return v == null ? null : JSON.parse(v); } catch (e) { return v; } };
const inRange = (d, from, to) => (!from || d >= from) && (!to || d <= to);

const DATA_GUIDE = `NotionTODO（谷口さんの予定・タスク・勤怠アプリ）のデータです。
【最重要・データの置き場】2026-12-09 に Notion はやめました。アプリが見ているのは、このサーバーのデータベースだけです。
  タスク・プロジェクト・ごほうび・コイン・勤怠・日課は、必ずこのサーバーのツールで読み書きしてください。
  Notion（Notion の MCP・Notion の画面）に書いても、アプリには一生出ません（2026-12-23 に「Claude資格①〜⑤」を Notion に作ってしまい、アプリに出なかった事故があった）。
  Notion に残っているのは、移行前の古いコピーと、AI 同士の引き継ぎメモ・長い文章の置き場だけです。
  ・プロジェクトを作る → add_project（名前・期間・状態を渡すだけ）。直す・消すは update_notion_page。
  ・タスクを作る → add_task。ごほうび・コイン履歴などの行 → create_notion_page。
  ・プロジェクトの長い説明・学習記録の本文は Notion のページに書いてよいが、アプリに出す行（名前・期間・状態）は必ずこちらにも作る。
  ・書いたあとは query_notion_pages / list_tasks で、本当に入ったかを読み直して確かめる。
・タスク（やること・予定）もここにあります（g='t'）。list_tasks / add_task / update_task / complete_task / delete_task を使ってください。
  （Notion の「suiseiToDO」には写しません。Google カレンダーへはこのサーバーが直接つなぎます。）
  タスクの形：name（名前）、_type（'time'=日時あり／'later'=あとでやる／'repeat'=繰り返しのひな型）、'(A)done'（完了）、
  '(A)実行日'={start:"YYYY-MM-DDTHH:MM", end:"…"}（終日は start:"YYYY-MM-DD" と _allDay:true）、'(B)種類'（仕事・雑務・勉強・習慣 など）、
  '(C)見込み/h'（所要時間・時間単位、0.5=30分）、'(e)memo'。id が habit_ / rep_ で始まるものは繰り返しから自動で作られた1回分。
・ほかに、アプリの中にしかなかったデータもあります：
  勤怠（attendance）… 日付ごとの記録。sessions=[{in:"09:00",out:"18:00",loc:"川崎",locType:"office|home"}]、leave='none|full|am|pm'（有給：全休／午前休／午後休）、holiday=true（会社の休み＝所定労働日から除外）、manualWork="7:45"（実働の直接入力）。
    ルール：定時 7:45/日。休憩 12:00–13:00、17:30–17:45、21:45–22:00 は勤務時間から引く。有給の全休は 7:45、午前休 3:15、午後休 4:30 を勤務扱いで足す。土日祝と年末年始（12/30〜1/3）と holiday=true の日は所定労働日に含めない。締めは会社が20日締め、工数は月締め。
    出社先のいつもの場所は 川崎・中原・蒲田。
    ※勤怠を書いたら、返事の warnings（午前休なしで昼から開始・退勤の記録なし・中断のまま・22時以降の退勤・所定と3時間以上違う など）を必ずユーザーに伝え、会社の出勤カード（実働・出退勤）と照合してもらってください。get_attendance にも同じ warnings が付きます。
  日課 … m_habitHistory（{日課ID: {"YYYY-MM-DD": true}}＝その日に達成）、m_routinesDone、m_habitSkips（"日課ID|YYYY-MM-DD"＝その日はスキップ）。
  設定など … ls グループ（attendanceSettings、attMonthTarget、wxConfig など。値は文字列）。
・全部読みたいとき：list_groups で全グループと件数 → dump_group（g を指定）で中身ごと。Notion の代わりに持っているプロジェクト・ごほうび・コインの獲得履歴は list_notion_dbs → query_notion_pages。足す・直す・消すは create_notion_page / update_notion_page（ごほうびを足すなど）。
  （サーバーだけが使う秘密＝Google の許可・AI の鍵は、どのツールからも見えません）
・書き込むと、次にアプリを開いたとき（または数十秒以内）に iPhone に反映されます。`;

const TASK_TOOLS = [
  { name: 'list_tasks', description: 'タスク（予定・やること）を取得する。from/to（YYYY-MM-DD）で実行日の範囲を指定。later:true で「あとでやる」（日付なし）も含める。include_done:false で未完了だけ。繰り返しのひな型（_type=repeat）は templates:true のときだけ。', inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, later: { type: 'boolean' }, include_done: { type: 'boolean' }, templates: { type: 'boolean' }, query: { type: 'string', description: '名前に含む文字' } } } },
  { name: 'add_task', description: 'タスクを追加する。date（YYYY-MM-DD）が無ければ「あとでやる」に入る。start（HH:MM）を付けると時刻つき、無ければ終日。minutes で所要時間。kind は 仕事・雑務・勉強 など。', inputSchema: { type: 'object', properties: { name: { type: 'string' }, date: { type: 'string' }, start: { type: 'string' }, minutes: { type: 'number' }, kind: { type: 'string' }, memo: { type: 'string' } }, required: ['name'] } },
  { name: 'update_task', description: 'タスクを書き換える（指定した項目だけ）。id は list_tasks の id。date を空文字にすると「あとでやる」へ。', inputSchema: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, date: { type: 'string' }, start: { type: 'string' }, minutes: { type: 'number' }, kind: { type: 'string' }, memo: { type: 'string' } }, required: ['id'] } },
  { name: 'complete_task', description: 'タスクを完了にする（done:false で未完了に戻す）。', inputSchema: { type: 'object', properties: { id: { type: 'string' }, done: { type: 'boolean' } }, required: ['id'] } },
  { name: 'delete_task', description: 'タスクを削除する。', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
];
const pad2 = n => String(n).padStart(2, '0');
function hmAdd(ds, hm, min) {
  const [h, m] = String(hm).split(':').map(Number);
  const d = new Date(ds + 'T00:00:00Z'); d.setUTCMinutes((h || 0) * 60 + (m || 0) + Math.max(1, Math.round(min || 0)));
  return d.toISOString().slice(0, 10) + 'T' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
}
// date/start/minutes から (A)実行日 と _type を組み立てる
function applyWhen(t, a) {
  const mins = typeof a.minutes === 'number' ? a.minutes : Math.round((t['(C)見込み/h'] || 0) * 60);
  if (typeof a.minutes === 'number') t['(C)見込み/h'] = Math.round(a.minutes / 60 * 1000) / 1000;
  if (a.date === '') { t['(A)実行日'] = null; t._type = 'later'; delete t._allDay; return; }
  const ds = a.date || (t['(A)実行日'] && t['(A)実行日'].start ? String(t['(A)実行日'].start).slice(0, 10) : '');
  if (!ds) return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) throw new Error('date は YYYY-MM-DD で指定してください');
  const st = a.start !== undefined ? a.start : (t['(A)実行日'] && String(t['(A)実行日'].start || '').length > 10 ? String(t['(A)実行日'].start).slice(11, 16) : '');
  if (st) {
    if (!/^\d{1,2}:\d{2}$/.test(st)) throw new Error('start は HH:MM で指定してください');
    const s2 = pad2(st.split(':')[0]) + ':' + st.split(':')[1];
    t['(A)実行日'] = { start: ds + 'T' + s2, end: hmAdd(ds, s2, mins) }; t._allDay = false;
  } else { t['(A)実行日'] = { start: ds, end: null }; t._allDay = true; }
  if (t._type !== 'repeat') t._type = 'time';
}
function taskOut(n, t) {
  const j = t['(A)実行日'] || {};
  return { id: n, name: t.name, type: t._type, done: !!t['(A)done'], start: j.start || null, end: j.end || null, all_day: !!t._allDay,
    kind: t['(B)種類'] || null, minutes: Math.round((t['(C)見込み/h'] || 0) * 60), memo: t['(e)memo'] || '', repeat: t._repeatConfig || undefined };
}
async function getTask(env, id) {
  const x = await getOne(env, 't', String(id || ''));
  const t = x && x.v ? parse(x.v) : null;
  if (!t) throw new Error('そのIDのタスクはありません: ' + id);
  return t;
}
async function saveTask(env, id, t) { t._localLastEdited = new Date().toISOString(); await setOne(env, 't', id, JSON.stringify(t)); }

const TOOLS = [
  { name: 'describe_data', description: 'このデータベースに何が入っているか・勤怠のルールの説明を返す。最初に一度呼ぶとよい。', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_attendance', description: '勤怠の記録を日付の範囲で取得する（from/to は YYYY-MM-DD。省略可）。各日の sessions（出退勤の時刻と場所）、leave（有給）、holiday（会社の休み）などを返す。勤務時間の計算ルールは describe_data を参照。記録が会社の打刻とずれていそうな日は warnings（と note）で返るので、必ずユーザーに伝えること。', inputSchema: { type: 'object', properties: { from: { type: 'string', description: '開始日 YYYY-MM-DD' }, to: { type: 'string', description: '終了日 YYYY-MM-DD' } } } },
  { name: 'set_attendance_day', description: '1日分の勤怠を書き換える（指定した項目だけ上書き。他はそのまま）。leave: none/full/am/pm（有給の全休・午前休・午後休）。company_holiday: true で会社の休み（有給を使わない休日）。sessions: [{in:"09:00",out:"18:00",loc:"川崎"}] で出退勤を丸ごと置き換え。manual_work: "7:45" で実働を直接入力（空文字で解除）。clear: true でその日の記録を削除。書いた記録が会社の打刻とずれていそうなら返事に warnings が付くので、必ずユーザーに伝え、会社の出勤カードと照合してもらうこと。', inputSchema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, leave: { type: 'string', enum: ['none', 'full', 'am', 'pm'] }, company_holiday: { type: 'boolean' }, sessions: { type: 'array', items: { type: 'object', properties: { in: { type: 'string' }, out: { type: 'string' }, loc: { type: 'string' } } } }, manual_work: { type: 'string' }, clear: { type: 'boolean' } }, required: ['date'] } },
  { name: 'get_habits', description: '日課（習慣・掃除・美容）の達成記録（habitHistory）とスキップ（habitSkips）を日付の範囲で取得する。日課の名前は Notion の繰り返しタスクやアプリ側のIDで表されるため、IDのまま返す。', inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } } },
  { name: 'list_items', description: '保存されている項目の一覧（グループ g・名前 n・最終変更 u）。group で絞り込み可（att / ls / m_habitHistory など）。', inputSchema: { type: 'object', properties: { group: { type: 'string' }, limit: { type: 'number' } } } },
  { name: 'get_item', description: '1項目の中身を取得する（g と n を指定）。', inputSchema: { type: 'object', properties: { g: { type: 'string' }, n: { type: 'string' } }, required: ['g', 'n'] } },
  { name: 'set_item', description: '1項目を書き換える（上級者向け）。value は JSON で表せる値。ls グループは文字列を入れる。null で削除。', inputSchema: { type: 'object', properties: { g: { type: 'string' }, n: { type: 'string' }, value: {} }, required: ['g', 'n'] } },
  { name: 'list_groups', description: '保存されているデータの種類（グループ g）と件数の一覧。まずこれで全体を見渡せる（att＝勤怠、t＝タスク、ls＝設定、m_xxx＝日課・ごほうび・スタンプなどの項目ごとのデータ、sp＝シールの絵）。Notion の代わりに持っているプロジェクト・ごほうび・コイン履歴は list_notion_dbs / query_notion_pages。', inputSchema: { type: 'object', properties: {} } },
  { name: 'dump_group', description: 'あるグループ g の項目を、中身ごとまとめて取得する（件数 limit は既定200・最大1000、返す文字数が大きくなりすぎたら途中まで。続きは offset）。例：g=att（勤怠ぜんぶ）、g=ls（設定ぜんぶ）。', inputSchema: { type: 'object', properties: { g: { type: 'string' }, limit: { type: 'number' }, offset: { type: 'number' } }, required: ['g'] } },
  { name: 'list_notion_dbs', description: 'Notion の代わりにこのデータベースへ写してある Notion データベース（プロジェクト・ごほうび・コインの獲得履歴など）の一覧。id・名前・項目名・ページ数。', inputSchema: { type: 'object', properties: {} } },
  { name: 'create_notion_page', description: '【Notion の MCP ではなく、こちらに書くこと。Notion に書いてもアプリには出ない】list_notion_dbs の id のデータベース（ごほうび・プロジェクトなど）に1行足す。プロジェクトは add_project が簡単。props は {項目名: 値} のかんたんな形でよい（文字・数・true/false・選択肢の名前・日付 YYYY-MM-DD・複数選択は名前の配列）。項目名は list_notion_dbs の properties と同じ名前で。アプリには次の同期で出る。', inputSchema: { type: 'object', properties: { db: { type: 'string' }, props: { type: 'object' } }, required: ['db', 'props'] } },
  { name: 'add_project', description: '【プロジェクトはここで作る。Notion に作ってもアプリには出ない】アプリのプロジェクト画面に出るプロジェクトを1つ作る。name（名前）必須、start（開始日 YYYY-MM-DD）、end（終了日。無ければ省略）、status（未着手／進行中／完了。既定は未着手）。作ったあと query_notion_pages で入ったか確かめること。', inputSchema: { type: 'object', properties: { name: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, status: { type: 'string' } }, required: ['name'] } },
  { name: 'update_notion_page', description: 'query_notion_pages の id のページ（行）を書き換える。props は create_notion_page と同じ形で、指定した項目だけ上書き。archived:true で削除（ごほうびなら一覧から消える）、false で戻す。', inputSchema: { type: 'object', properties: { id: { type: 'string' }, props: { type: 'object' }, archived: { type: 'boolean' } }, required: ['id'] } },
  { name: 'query_notion_pages', description: 'list_notion_dbs の id を指定して、そのデータベースのページ（行）を取得する。各ページの項目は読みやすい値に直して返す（props）。include_archived:true で削除済みも。limit 既定100・最大500、続きは offset。', inputSchema: { type: 'object', properties: { db: { type: 'string' }, include_archived: { type: 'boolean' }, limit: { type: 'number' }, offset: { type: 'number' } }, required: ['db'] } },
].concat(TASK_TOOLS);

// Notion の properties（型つき）を、読みやすい値に直す
function plainProp(p) {
  if (!p || typeof p !== 'object') return p;
  const t = p.type;
  const txt = a => (a || []).map(x => x.plain_text || (x.text && x.text.content) || '').join('');
  switch (t) {
    case 'title': return txt(p.title);
    case 'rich_text': return txt(p.rich_text);
    case 'number': return p.number;
    case 'checkbox': return !!p.checkbox;
    case 'select': return p.select ? p.select.name : null;
    case 'status': return p.status ? p.status.name : null;
    case 'multi_select': return (p.multi_select || []).map(x => x.name);
    case 'date': return p.date || null;
    case 'url': return p.url || null;
    case 'email': return p.email || null;
    case 'phone_number': return p.phone_number || null;
    case 'relation': return (p.relation || []).map(x => x.id);
    case 'formula': return p.formula ? (p.formula[p.formula.type] !== undefined ? p.formula[p.formula.type] : null) : null;
    case 'rollup': return p.rollup ? (p.rollup[p.rollup.type] !== undefined ? p.rollup[p.rollup.type] : null) : null;
    case 'created_time': return p.created_time || null;
    case 'last_edited_time': return p.last_edited_time || null;
    default: return p[t] !== undefined ? p[t] : null;
  }
}

async function callTool(env, name, a) {
  a = a || {};
  if (name === 'describe_data') return DATA_GUIDE;
  if (name === 'list_tasks') {
    const r = await env.DB.prepare("SELECT n, v FROM items WHERE g = 't' AND v IS NOT NULL").all();
    const q = a.query ? String(a.query) : '';
    const out = [];
    (r.results || []).forEach(x => {
      const t = parse(x.v); if (!t || typeof t !== 'object') return;
      if ((t._type === 'repeat' || t._type === 'repeat_ended') && !a.templates) return;
      if (a.include_done === false && t['(A)done']) return;
      if (q && String(t.name || '').indexOf(q) < 0) return;
      const d = t['(A)実行日'] && t['(A)実行日'].start ? String(t['(A)実行日'].start).slice(0, 10) : '';
      if (!d) { if (a.later || a.templates || (!a.from && !a.to)) out.push(taskOut(x.n, t)); return; }
      if (inRange(d, a.from, a.to)) out.push(taskOut(x.n, t));
    });
    out.sort((p, q2) => String(p.start || '9').localeCompare(String(q2.start || '9')));
    return out.slice(0, 500);
  }
  if (name === 'add_task') {
    if (!a.name) throw new Error('name を指定してください');
    const id = 'ai_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const t = { id, name: String(a.name), _notionId: null, _type: 'later', '(A)done': false, '(A)実行日': null, '(B)種類': a.kind || null,
      '(B)実行期間': null, '(C)見込み/h': 0, '(e)memo': a.memo || '', '(e)URL': '', _repeatConfig: null, _source: null };
    applyWhen(t, a);
    await saveTask(env, id, t);
    return { ok: true, task: taskOut(id, t) };
  }
  if (name === 'update_task') {
    const t = await getTask(env, a.id);
    if (typeof a.name === 'string' && a.name) t.name = a.name;
    if (typeof a.kind === 'string') t['(B)種類'] = a.kind || null;
    if (typeof a.memo === 'string') t['(e)memo'] = a.memo;
    if (a.date !== undefined || a.start !== undefined || typeof a.minutes === 'number') applyWhen(t, a);
    await saveTask(env, String(a.id), t);
    return { ok: true, task: taskOut(String(a.id), t) };
  }
  if (name === 'complete_task') {
    const t = await getTask(env, a.id);
    t['(A)done'] = a.done !== false;
    await saveTask(env, String(a.id), t);
    return { ok: true, task: taskOut(String(a.id), t) };
  }
  if (name === 'delete_task') {
    await getTask(env, a.id);
    await setOne(env, 't', String(a.id), null);
    return { ok: true, id: a.id };
  }
  if (name === 'get_attendance') {
    const r = await env.DB.prepare("SELECT n, v, u FROM items WHERE g = 'att' AND v IS NOT NULL ORDER BY n").all();
    const today = todayJst();
    const days = (r.results || []).filter(x => inRange(x.n, a.from, a.to)).map(x => {
      const record = parse(x.v), w = attWarnings(x.n, record, today);
      return w.length ? { date: x.n, record, warnings: w } : { date: x.n, record };
    });
    const st = await getOne(env, 'ls', 'attendanceSettings');
    const warnings = [];
    days.forEach(d => (d.warnings || []).forEach(w => warnings.push(w.message)));
    const out = { days, settings: st && st.v ? parse(parse(st.v)) : null };
    if (warnings.length) { out.warnings = warnings; out.note = WARN_NOTE; }   // 記録が会社の打刻とずれていそうな日（2026-12-22）
    return out;
  }
  if (name === 'set_attendance_day') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a.date || ''))) throw new Error('date は YYYY-MM-DD で指定してください');
    if (a.clear) { await setOne(env, 'att', a.date, null); return { ok: true, date: a.date, record: null }; }
    const cur = await getOne(env, 'att', a.date);
    const rec = (cur && cur.v ? parse(cur.v) : null) || {};
    if (a.leave) { rec.leave = a.leave; if (a.leave !== 'none') rec.holiday = false; }
    if (typeof a.company_holiday === 'boolean') { rec.holiday = a.company_holiday; if (a.company_holiday) rec.leave = 'none'; }
    if (Array.isArray(a.sessions)) rec.sessions = a.sessions.map(s => ({ in: s.in || '', out: s.out || '', loc: s.loc || '', locType: /在宅|自宅|home/i.test(s.loc || '') ? 'home' : (s.loc ? 'office' : '') }));
    if (typeof a.manual_work === 'string' || typeof a.manual_work === 'number') {   // アプリは「分の数」で持つので、"7:45" は分に直して入れる（2026-12-11。文字のまま入れたらアプリで0時間になっていた）
      const mw = String(a.manual_work).trim();
      if (!mw) delete rec.manualWork;
      else { const m = mw.match(/^(\d+):(\d+)$/); rec.manualWork = m ? (+m[2] >= 60 ? Math.round(parseFloat(m[1] + '.' + m[2]) * 60) : (+m[1]) * 60 + (+m[2])) : (isNaN(+mw) ? mw : +mw); }
    }
    await setOne(env, 'att', a.date, JSON.stringify(rec));
    const warnings = attWarnings(a.date, rec, todayJst()).map(w => w.message);   // 書いた記録が会社の打刻とずれていそうなら知らせる（2026-12-22）
    return warnings.length ? { ok: true, date: a.date, record: rec, warnings, note: WARN_NOTE } : { ok: true, date: a.date, record: rec };
  }
  if (name === 'get_habits') {
    const r = await env.DB.prepare("SELECT g, n, v FROM items WHERE g IN ('m_habitHistory','m_habitSkips') AND v IS NOT NULL").all();
    const history = {}, skips = [];
    (r.results || []).forEach(x => {
      const v = parse(x.v);
      if (x.g === 'm_habitHistory' && v && typeof v === 'object') {
        const days = Object.keys(v).filter(d => v[d] && inRange(d, a.from, a.to));
        if (days.length) history[x.n] = days.sort();
      } else if (x.g === 'm_habitSkips') {
        const d = String(x.n).split('|')[1] || '';
        if (inRange(d, a.from, a.to)) skips.push(x.n);
      }
    });
    return { history, skips };
  }
  if (name === 'list_groups') {
    const r = await env.DB.prepare('SELECT g, COUNT(*) AS n, MAX(u) AS u FROM items WHERE v IS NOT NULL GROUP BY g ORDER BY g').all();
    return r.results || [];
  }
  if (name === 'dump_group') {
    const lim = Math.min(Math.max(Number(a.limit) || 200, 1), 1000), off = Math.max(Number(a.offset) || 0, 0);
    const r = await env.DB.prepare('SELECT n, u, v FROM items WHERE g = ?1 AND v IS NOT NULL ORDER BY n LIMIT ?2 OFFSET ?3').bind(String(a.g), lim, off).all();
    const out = []; let size = 0, more = false;
    for (const x of (r.results || [])) {
      const len = (x.v || '').length;
      if (size + len > 600000 && out.length) { more = true; break; }
      size += len; out.push({ n: x.n, u: x.u, value: parse(x.v) });
    }
    return { g: a.g, offset: off, count: out.length, next_offset: (more || (r.results || []).length >= lim) ? off + out.length : null, items: out };
  }
  if (name === 'list_notion_dbs') {
    const d = await env.DB.prepare('SELECT id, data, ignored FROM ndbs').all();
    const c = await env.DB.prepare('SELECT db, archived, COUNT(*) AS n FROM npages GROUP BY db, archived').all();
    const cnt = {};
    (c.results || []).forEach(x => { cnt[x.db] = cnt[x.db] || { pages: 0, archived: 0 }; if (x.archived) cnt[x.db].archived += x.n; else cnt[x.db].pages += x.n; });
    return (d.results || []).map(x => {
      const dd = parse(x.data) || {};
      const title = (dd.title || []).map(t => t.plain_text || (t.text && t.text.content) || '').join('');
      return { id: x.id, title, ignored: !!x.ignored, properties: Object.keys(dd.properties || {}), pages: (cnt[x.id] || {}).pages || 0, archived: (cnt[x.id] || {}).archived || 0,
        note: x.ignored ? 'タスクのデータベース（ページは持たない。タスクは list_tasks）' : undefined };
    });
  }
  if (name === 'add_project') {
    if (!a.name) throw new Error('name（プロジェクト名）が要ります');
    const dbs = await env.DB.prepare('SELECT id, data, ignored FROM ndbs').all();
    const hit = (dbs.results || []).find(x => { if (x.ignored) return false; const pr = (parse(x.data) || {}).properties || {}; return pr['(A)期間'] && pr['(A)ステータス'] && pr['(b)タスク']; });
    if (!hit) throw new Error('プロジェクトのデータベースが見つかりません（list_notion_dbs を見てください）');
    const props = { '名前': String(a.name), '(A)ステータス': a.status || '未着手' };
    if (a.start) props['(A)期間'] = a.end ? { start: String(a.start), end: String(a.end) } : String(a.start);
    const r = await callTool(env, 'create_notion_page', { db: hit.id, props });
    return Object.assign({ db: hit.id, note: 'アプリのプロジェクト画面には次の同期で出ます。query_notion_pages で入ったか確かめてください。' }, r);
  }
  if (name === 'create_notion_page' || name === 'update_notion_page') {
    // かんたんな値 → Notion の形（データベースの項目の種類に合わせる）
    let dbid = a.db, page = null;
    if (name === 'update_notion_page') {
      const r = await env.DB.prepare('SELECT db FROM npages WHERE id = ?1').bind(String(a.id || '').replace(/-/g, '')).first();
      if (!r) throw new Error('そのページは見つかりません: ' + a.id);
      dbid = r.db;
    }
    const d = await env.DB.prepare('SELECT data, ignored FROM ndbs WHERE id = ?1').bind(String(dbid || '').replace(/-/g, '')).first();
    if (!d) throw new Error('そのデータベースは見つかりません: ' + dbid);
    if (d.ignored) throw new Error('タスクのデータベースには書けません（タスクは add_task / update_task）');
    const schema = (parse(d.data) || {}).properties || {};
    const props = {}, bad = [];
    Object.keys(a.props || {}).forEach(k => {
      const def = schema[k]; if (!def) { bad.push(k); return; }
      const v = a.props[k], t = def.type;
      const txt = x => [{ type: 'text', text: { content: String(x == null ? '' : x) }, plain_text: String(x == null ? '' : x) }];
      if (t === 'title' || t === 'rich_text') props[k] = { [t]: txt(v) };
      else if (t === 'number') props[k] = { number: v === '' || v == null ? null : Number(v) };
      else if (t === 'checkbox') props[k] = { checkbox: !!v };
      else if (t === 'select' || t === 'status') props[k] = { [t]: v ? { name: String(v) } : null };
      else if (t === 'multi_select') props[k] = { multi_select: (Array.isArray(v) ? v : String(v || '').split(',')).map(x => String(x).trim()).filter(Boolean).map(n => ({ name: n })) };
      else if (t === 'date') props[k] = { date: v ? (typeof v === 'object' ? v : { start: String(v) }) : null };
      else if (t === 'url' || t === 'email' || t === 'phone_number') props[k] = { [t]: v ? String(v) : null };
      else bad.push(k + '（' + t + ' は書けない種類）');
    });
    if (bad.length) throw new Error('書けない項目: ' + bad.join('、') + '。使える項目: ' + Object.keys(schema).join('、'));
    const body = { properties: props };
    if (name === 'create_notion_page') { body.parent = { database_id: dbid }; const r = await notionx(env, '/pages', 'POST', body); return { ok: r.status === 200, id: r.data && r.data.id }; }
    if (typeof a.archived === 'boolean') body.archived = a.archived;
    const r = await notionx(env, '/pages/' + a.id, 'PATCH', body);
    return { ok: r.status === 200, id: a.id };
  }
  if (name === 'query_notion_pages') {
    const lim = Math.min(Math.max(Number(a.limit) || 100, 1), 500), off = Math.max(Number(a.offset) || 0, 0);
    const db = String(a.db || '').replace(/-/g, '');
    const r = await env.DB.prepare('SELECT id, archived, created, edited, props FROM npages WHERE db = ?1' + (a.include_archived ? '' : ' AND archived = 0') + ' ORDER BY created LIMIT ?2 OFFSET ?3').bind(db, lim, off).all();
    const pages = (r.results || []).map(x => {
      const pr = parse(x.props) || {}; const props = {};
      Object.keys(pr).forEach(k => { props[k] = plainProp(pr[k]); });
      return { id: x.id, archived: !!x.archived, created: x.created, edited: x.edited, props };
    });
    return { db, offset: off, count: pages.length, next_offset: pages.length >= lim ? off + pages.length : null, pages };
  }
  if (name === 'list_items') {
    const lim = Math.min(Math.max(Number(a.limit) || 500, 1), 2000);
    const r = a.group
      ? await env.DB.prepare('SELECT g, n, u FROM items WHERE g = ?1 AND v IS NOT NULL ORDER BY n LIMIT ?2').bind(a.group, lim).all()
      : await env.DB.prepare('SELECT g, n, u FROM items WHERE v IS NOT NULL ORDER BY g, n LIMIT ?1').bind(lim).all();
    return r.results || [];
  }
  if (name === 'get_item') {
    const x = await getOne(env, a.g, a.n);
    return x ? { g: x.g, n: x.n, u: x.u, value: parse(x.v) } : null;
  }
  if (name === 'set_item') {
    const v = a.value === undefined || a.value === null ? null : JSON.stringify(a.value);
    await setOne(env, String(a.g), String(a.n), v);
    return { ok: true };
  }
  throw new Error('不明なツール: ' + name);
}

async function handleMcp(req, env) {
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: CORS });
  let msg; try { msg = await req.json(); } catch (e) { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  const one = async (m) => {
    if (!m || m.id === undefined || m.id === null) return null;   // 通知には返事しない
    const ok = result => ({ jsonrpc: '2.0', id: m.id, result });
    try {
      switch (m.method) {
        case 'initialize':
          return ok({ protocolVersion: (m.params && m.params.protocolVersion) || '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'notiontodo', version: '1.0.0' }, instructions: DATA_GUIDE });
        case 'ping': return ok({});
        case 'tools/list': return ok({ tools: TOOLS });
        case 'tools/call': {
          const out = await callTool(env, m.params && m.params.name, m.params && m.params.arguments);
          return ok({ content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 1) }] });
        }
        default: return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } };
      }
    } catch (e) {
      if (m.method === 'tools/call') return ok({ content: [{ type: 'text', text: 'エラー: ' + (e && e.message || e) }], isError: true });
      return { jsonrpc: '2.0', id: m.id, error: { code: -32603, message: String(e && e.message || e) } };
    }
  };
  if (Array.isArray(msg)) {
    const outs = (await Promise.all(msg.map(one))).filter(Boolean);
    return outs.length ? json(outs) : new Response(null, { status: 202, headers: CORS });
  }
  const out = await one(msg);
  return out ? json(out) : new Response(null, { status: 202, headers: CORS });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (isRelayPath(url.pathname)) {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': 'https://satonetaniguchi.github.io', 'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Authorization,Content-Type,Notion-Version,X-Auth', 'Access-Control-Max-Age': '86400' } });
      return handleRelay(req, env, url);
    }
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/' || url.pathname === '/health') return json({ ok: true, name: 'notiontodo-sync', db: !!env.DB, key: !!env.SYNC_KEY, owner: owners(env).length > 0 });
    if (url.pathname === '/sync' && req.method === 'POST') return handleSync(req, env);
    if (/^\/(gauth|gstatus|gswitch|grun)$/.test(url.pathname) && req.method === 'POST') return handleGcal(req, env, url.pathname);
    if (/^\/(nx|nximport|nxstatus)$/.test(url.pathname) && req.method === 'POST') return handleNotionx(req, env, url.pathname);
    if (url.pathname === '/mzot' && req.method === 'POST') {   // 集中タイマーの実績（2026-12-15・src/mzot.js）
      let body; try { body = await req.json(); } catch (e) { return json({ error: 'bad json' }, 400); }
      const a = await googleAuth(env, body.gtoken);
      if (!a.ok) return json({ error: a.error }, a.error === 'google_error' ? 502 : 401);
      const r = await mzotHandle(env, body);
      return json(r.data, r.status);
    }
    // ---- AI のサインイン方式（OAuth）。合言葉なしの /mcp はこちら（2026-12-09） ----
    const origin = url.origin;
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(resourceMetadata(origin));
    if (url.pathname === '/.well-known/oauth-authorization-server' || url.pathname === '/.well-known/openid-configuration') return json(serverMetadata(origin));
    if (url.pathname === '/register' && req.method === 'POST') return register(req, env);
    if (url.pathname === '/authorize' && req.method === 'GET') return authorize(req, env, origin);
    if (url.pathname === '/authorize/complete' && req.method === 'POST') return authorizeComplete(req, env, googleAuth);
    if (url.pathname === '/token' && req.method === 'POST') return token(req, env);
    if (url.pathname === '/mcp' || url.pathname === '/mcp/') {
      const who = await checkBearer(req, env);
      if (!who) return unauthorized(origin);
      if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: CORS });
      return handleMcp(req, env);
    }
    const m = url.pathname.match(/^\/mcp\/([^/]+)\/?$/);
    if (m) {
      if (!keyOk(env, decodeURIComponent(m[1]))) return json({ error: 'unauthorized' }, 401);
      return handleMcp(req, env);
    }
    return json({ error: 'not found' }, 404);
  },
  // 1分ごと（wrangler.toml の crons）。オンにするまでは何もしない
  async scheduled(event, env, ctx) {
    ctx.waitUntil(gcalRun(env, false).catch(() => {}));
    ctx.waitUntil(backupTick(env).catch(() => {}));   // 毎日の自動バックアップ（2026-12-10）
    ctx.waitUntil(stickerSeedTick(env).catch(() => {}));
    ctx.waitUntil(mzotTick(env).catch(() => {}));   // 集中タイマーの「続けた分」を1分ごとに記録（2026-12-15）   // シールのシートを組み込む（2026-12-10・入れ終わったら何もしない）
  },
};
