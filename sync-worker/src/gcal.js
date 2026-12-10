import { googleRefresh } from './relay.js';
// Google カレンダー ⇔ 同期サーバー（D1）のタスク（段階②・2026-12-09）
//
// それまで GAS（gas/Code.gs）が Notion ⇔ Google カレンダーでやっていたことを、同期サーバーが D1 のタスクとの間でやる。
// 書式は GAS と同じにして、すでにある予定をそのまま引き継ぐ：
//   タイトル「名前 [実行期間] #種類」、完了は先頭に「✅ 」＋色 5、対象は今日から60日先まで、専用カレンダー1つ。
// 1分ごと（Cron）に動く。オン（kv gc_on='1'）にするまでは何もしない（GAS と同時に動くと予定が二重になるため）。
//
// 無料枠の上限（1回の実行で外への通信50回まで・CPU 10ms）に収まるよう、1回に書き込む予定は少しずつ（WRITE_MAX）。
//
// しくみ：
//  ・D1 → Google：items（g='t'）を s（受け取った時刻）の順に読み、予定の中身の指紋が gmap.h と違えば作る／直す／消す。
//  ・Google → D1：前回から更新された予定（updatedMin）を読み、指紋が gmap.h と違えば（＝Google 側で人が直した）タスクを直す。
//    Google で新しく作られた予定はタスクにする（id は gc_<予定ID>）。Google で消された予定はタスクも消す。
//  ・最初の1回（gc_linked が無いとき）：60日分の予定を読み、GAS が付けた notionPageId やタスクの _gcEventId でひも付ける。

const TZ = 'Asia/Tokyo';
const RANGE_DAYS = 60;
const WRITE_MAX = 15;          // 1回の実行で Google に書き込む最大件数
const ROW_MAX = 200;           // 1回に見る D1 の行数
const DONE_COLOR = '5';
const DONE_MARK = '✅ ';
const DEFAULT_REFRESH_URL = 'https://little-sea-b29e.fituni19taniguchi.workers.dev/refresh';
const APP_ORIGIN = 'https://satonetaniguchi.github.io';

// ---------- 小さな道具 ----------
const pad2 = n => String(n).padStart(2, '0');
function jstNow() { return new Date(Date.now() + 9 * 3600000); }
function ymdOf(d) { return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()); }
function todayJst() { return ymdOf(jstNow()); }
function addDays(ds, n) { const d = new Date(ds + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return ymdOf(d); }
// 'YYYY-MM-DDTHH:MM'（日本時間）に分を足す
function addMin(dt, n) { const d = new Date(dt + ':00Z'); d.setUTCMinutes(d.getUTCMinutes() + n); return ymdOf(d) + 'T' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()); }
// Google の dateTime（オフセットつき）→ 日本時間の 'YYYY-MM-DDTHH:MM'
function toJst(dt) { const d = new Date(new Date(dt).getTime() + 9 * 3600000); return ymdOf(d) + 'T' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()); }
// 日本時間の 'YYYY-MM-DDTHH:MM' → UTC の ISO
function jstToIso(dt) { return new Date(new Date(dt + ':00Z').getTime() - 9 * 3600000).toISOString(); }
const parse = v => { try { return v == null ? null : JSON.parse(v); } catch (e) { return null; } };

async function kvGet(env, k) { const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?1').bind(k).first(); return r ? r.v : null; }
async function kvSet(env, k, v) {
  if (v == null) await env.DB.prepare('DELETE FROM kv WHERE k = ?1').bind(k).run();
  else await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, String(v)).run();
}
export { kvGet, kvSet };

// ---------- タスク ⇔ 予定の形 ----------
function titleOf(t) {
  let s = String(t.name || '').trim();
  if (!s) return '';
  if (t['(B)実行期間']) s += ' [' + t['(B)実行期間'] + ']';
  if (t['(B)種類']) s += ' #' + t['(B)種類'];
  return s;
}
// GAS の extractTagsFromGcTitle と同じ読み方
function parseTitle(raw) {
  let title = String(raw || '').trim(), kind = null, period = null;
  if (title.startsWith(DONE_MARK.trim())) title = title.slice(DONE_MARK.trim().length).trim();
  const h = title.match(/ #(\S+)/); if (h) { kind = h[1].trim(); title = title.replace(/ #\S+/, '').trim(); }
  const b = title.match(/ \[(.+?)\]/); if (b) { period = b[1].trim(); title = title.replace(/ \[.+?\]/, '').trim(); }
  return { title, kind, period };
}
// タスク → 予定（対象外なら null）
function eventFromTask(t, tid, range) {
  if (!t || typeof t !== 'object') return null;
  if (t._type === 'repeat' || t._type === 'repeat_ended') return null;
  const title = titleOf(t); if (!title) return null;
  const j = t['(A)実行日'] || {}; const st = String(j.start || '');
  if (!st) return null;
  const day = st.slice(0, 10);
  if (range && (day < range.from || day > range.to)) return null;
  const done = !!t['(A)done'];
  const ev = { summary: (done ? DONE_MARK : '') + title, colorId: done ? DONE_COLOR : '0' };
  if (st.length <= 10 || t._allDay) {
    let e = j.end && String(j.end).length >= 10 ? String(j.end).slice(0, 10) : day; if (e < day) e = day;
    ev.start = { date: day }; ev.end = { date: addDays(e, 1) };
  } else {
    const s = st.slice(0, 16);
    let e = j.end && String(j.end).length > 10 ? String(j.end).slice(0, 16) : '';
    if (!e || e <= s) { const est = Math.round((Number(t['(C)見込み/h']) || 0) * 60); e = addMin(s, est > 0 ? est : 60); }
    ev.start = { dateTime: s + ':00', timeZone: TZ }; ev.end = { dateTime: e + ':00', timeZone: TZ };
  }
  const priv = { taskId: tid }; if (t._notionId) priv.notionPageId = t._notionId;
  ev.extendedProperties = { private: priv };
  ev.reminders = { useDefault: false, overrides: [] };   // タスクの通知はアプリから出す（Google からは出さない）
  return ev;
}
// 予定の中身の指紋（タスク由来でも Google から読んだものでも同じ形にそろえてから）
function keyOf(x) { return x ? (x.date || (x.dateTime ? toJst(x.dateTime.length <= 19 ? jstToIso(x.dateTime.slice(0, 16)) : x.dateTime) : '')) : ''; }
function fingerprint(ev) {
  const done = String(ev.summary || '').startsWith(DONE_MARK.trim()) || String(ev.colorId || '') === DONE_COLOR;
  const p = parseTitle(ev.summary);
  return JSON.stringify([p.title, p.kind || '', p.period || '', done ? 1 : 0, keyOf(ev.start), keyOf(ev.end)]);
}
// Google の予定 → タスク（base を元に直す。base が無ければ新しく作る）
function taskFromEvent(ev, base, tid) {
  const t = base ? Object.assign({}, base) : { id: tid, _notionId: null, _type: 'time', '(B)実行期間': null, '(B)種類': null, '(C)見込み/h': 0, '(e)memo': '', '(e)URL': '', _repeatConfig: null, _source: null };
  const p = parseTitle(ev.summary);
  t.name = p.title;
  if (p.kind) t['(B)種類'] = p.kind;
  if (p.period) t['(B)実行期間'] = p.period;
  t['(A)done'] = String(ev.colorId || '') === DONE_COLOR || String(ev.summary || '').startsWith(DONE_MARK.trim());
  if (ev.start && ev.start.date) {
    let last = ev.end && ev.end.date ? addDays(ev.end.date, -1) : ev.start.date; if (last < ev.start.date) last = ev.start.date;
    t['(A)実行日'] = { start: ev.start.date, end: last > ev.start.date ? last : null }; t._allDay = true;
  } else if (ev.start && ev.start.dateTime) {
    const s = toJst(ev.start.dateTime), e = ev.end && ev.end.dateTime ? toJst(ev.end.dateTime) : addMin(s, 60);
    t['(A)実行日'] = { start: s, end: e }; t._allDay = false;
    const mins = Math.round((new Date(ev.end && ev.end.dateTime || 0) - new Date(ev.start.dateTime)) / 60000);
    if (mins > 0) t['(C)見込み/h'] = Math.round(mins / 60 * 100) / 100;
  }
  if (t._type !== 'repeat') t._type = 'time';
  t._gcEventId = ev.id;
  t._localLastEdited = new Date().toISOString();
  return t;
}

// ---------- Google とのやりとり ----------
function mkCtx(env) { return { env, calls: 0, writes: 0, log: [] }; }
async function accessToken(ctx) {
  const env = ctx.env;
  const exp = Number(await kvGet(env, 'g_access_exp') || 0);
  if (exp > Date.now() + 60000) { const a = await kvGet(env, 'g_access'); if (a) return a; }
  const rt = await kvGet(env, 'g_refresh'); if (!rt) throw new Error('no_refresh');
  ctx.calls++;
  // 2026-12-10：Google のトークン更新は同じ Worker の中（relay.js）で行う。GOOGLE_CLIENT_SECRET が未設定の間だけ、
  // 旧中継サーバー（little-sea）にサービスバインディング LITTLESEA 経由でお願いする（引っ越し中の保険）。
  let r, j;
  if (env.GOOGLE_CLIENT_SECRET && !env.GTOKEN_URL) {
    const x = await googleRefresh(env, rt); r = { ok: x.ok, status: x.status }; j = x.data || {};
  } else {
    const req = new Request(env.GTOKEN_URL || DEFAULT_REFRESH_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN }, body: JSON.stringify({ refresh_token: rt }) });
    r = (env.LITTLESEA && !env.GTOKEN_URL) ? await env.LITTLESEA.fetch(req) : await fetch(req);
    j = await r.json().catch(() => ({}));
  }
  if (!r.ok || !j.access_token) throw new Error('refresh_failed:' + (j.error || ('HTTP ' + r.status)) + (j.error_description ? ' ' + j.error_description : ''));
  await kvSet(env, 'g_access', j.access_token);
  await kvSet(env, 'g_access_exp', Date.now() + (Number(j.expires_in) || 3600) * 1000);
  return j.access_token;
}
async function gapi(ctx, tok, method, path, body) {
  ctx.calls++;
  const base = (ctx.env.GOOGLE_API_BASE || 'https://www.googleapis.com') + '/calendar/v3';
  const r = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 204) return { status: 204, data: null };
  const data = await r.json().catch(() => null);
  return { status: r.status, data };
}
const calPath = cal => '/calendars/' + encodeURIComponent(cal);

// 対象のカレンダーを見つける：タスクに付いている予定ID（GAS が作ったもの）が入っているカレンダー
//  2026-12-09：_gcEventId は空文字 "" のタスクが多く、以前の検索では空のものばかり拾って見つけられなかった → 空を除く。
//  それでも見つからなければ、GAS が予定に書いた notionPageId で探す。
async function findCalendar(ctx, tok) {
  const env = ctx.env;
  const rows = (await env.DB.prepare(`SELECT v FROM items WHERE g = 't' AND v LIKE '%"_gcEventId":"%' AND v NOT LIKE '%"_gcEventId":""%' ORDER BY s DESC LIMIT 40`).all()).results || [];
  const ids = [];
  rows.forEach(r => { const t = parse(r.v); const id = t && String(t._gcEventId || '').trim(); if (id && ids.indexOf(id) < 0) ids.push(id); });
  const nrows = (await env.DB.prepare(`SELECT v FROM items WHERE g = 't' AND v LIKE '%"_notionId":"%' AND v NOT LIKE '%"_notionId":""%' AND v NOT LIKE '%"_notionId":null%' ORDER BY s DESC LIMIT 20`).all()).results || [];
  const nids = [];
  nrows.forEach(r => { const t = parse(r.v); if (t && t._notionId && nids.indexOf(t._notionId) < 0) nids.push(String(t._notionId)); });
  ctx.log.push('カレンダー探し：予定ID ' + ids.length + '件・NotionID ' + nids.length + '件');
  if (!ids.length && !nids.length) return null;
  const cl = await gapi(ctx, tok, 'GET', '/users/me/calendarList?minAccessRole=writer&fields=items(id,summary,primary)');
  const cals = (cl.data && cl.data.items) || [];
  // 1) 予定IDで
  for (const c of cals) {
    for (const id of ids.slice(0, 2)) {
      if (ctx.calls > 40) return null;
      const g = await gapi(ctx, tok, 'GET', calPath(c.id) + '/events/' + encodeURIComponent(id) + '?fields=id');
      if (g.status === 200) return c.id;
    }
  }
  // 2) GAS が予定に書いた notionPageId で（1回の問い合わせで複数のIDは探せないので、最近のタスク3件まで）
  for (const c of cals) {
    for (const nid of nids.slice(0, 3)) {
      if (ctx.calls > 45) return null;
      const g = await gapi(ctx, tok, 'GET', calPath(c.id) + '/events?maxResults=1&showDeleted=true&fields=items(id)&privateExtendedProperty=' + encodeURIComponent('notionPageId=' + nid));
      if (g.status === 200 && g.data && g.data.items && g.data.items.length) return c.id;
    }
  }
  return null;
}

async function listEvents(ctx, tok, cal, params) {
  const out = []; let pageToken = null, guard = 0;
  do {
    const q = new URLSearchParams(Object.assign({ singleEvents: 'true', showDeleted: 'true', maxResults: '250', fields: 'items(id,status,summary,start,end,updated,colorId,recurringEventId,extendedProperties/private),nextPageToken' }, params));
    if (pageToken) q.set('pageToken', pageToken);
    const r = await gapi(ctx, tok, 'GET', calPath(cal) + '/events?' + q.toString());
    if (r.status !== 200) throw new Error('list_failed:' + r.status);
    (r.data.items || []).forEach(x => out.push(x));
    pageToken = r.data.nextPageToken;
  } while (pageToken && ++guard < 8);
  return out;
}

// ---------- D1 ----------
async function getTask(env, tid) { const r = await env.DB.prepare("SELECT v, u FROM items WHERE g = 't' AND n = ?1").bind(tid).first(); return r ? { t: parse(r.v), u: r.u, raw: r.v } : null; }
// u：変更時刻。Google 側の変更を入れるときは今。予定IDを書き足すだけのときは元の u＋1（その間に端末で直された分を上書きしないため）
async function putTask(env, tid, t, u) {
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO items (g, n, u, s, v) VALUES ('t', ?1, ?2, ?3, ?4)
    ON CONFLICT(g, n) DO UPDATE SET u = excluded.u, s = excluded.s, v = excluded.v WHERE excluded.u > items.u`)
    .bind(tid, u || now, now, t == null ? null : JSON.stringify(t)).run();
}
async function mapByTid(env, tid) { return await env.DB.prepare('SELECT tid, eid, h FROM gmap WHERE tid = ?1').bind(tid).first(); }
async function mapByEid(env, eid) { return await env.DB.prepare('SELECT tid, eid, h FROM gmap WHERE eid = ?1').bind(eid).first(); }
async function mapSet(env, tid, eid, h) { await env.DB.prepare('INSERT INTO gmap (tid, eid, h) VALUES (?1, ?2, ?3) ON CONFLICT(tid) DO UPDATE SET eid = excluded.eid, h = excluded.h').bind(tid, eid, h).run(); }
async function mapDel(env, tid) { await env.DB.prepare('DELETE FROM gmap WHERE tid = ?1').bind(tid).run(); }

// ---------- 最初のひも付け ----------
async function linkOnce(ctx, tok, cal, range) {
  const env = ctx.env;
  const evs = await listEvents(ctx, tok, cal, { timeMin: jstToIso(range.from + 'T00:00'), timeMax: jstToIso(addDays(range.to, 1) + 'T00:00') });
  const rows = (await env.DB.prepare("SELECT n, v FROM items WHERE g = 't' AND v IS NOT NULL").all()).results || [];
  const byNotion = {}, byEid = {}, have = {};
  rows.forEach(r => {
    have[r.n] = 1;
    if (r.v.indexOf('_notionId') < 0 && r.v.indexOf('_gcEventId') < 0) return;
    const t = parse(r.v); if (!t) return;
    if (t._notionId) byNotion[t._notionId] = r.n;
    if (t._gcEventId) byEid[String(t._gcEventId)] = r.n;
  });
  const stmts = []; let linked = 0;
  evs.forEach(ev => {
    if (ev.status === 'cancelled') return;
    const pv = (ev.extendedProperties && ev.extendedProperties.private) || {};
    let tid = (pv.taskId && have[pv.taskId]) ? pv.taskId : (byEid[ev.id] || (pv.notionPageId && byNotion[pv.notionPageId]) || null);
    if (!tid) return;
    stmts.push(env.DB.prepare('INSERT INTO gmap (tid, eid, h) VALUES (?1, ?2, ?3) ON CONFLICT(tid) DO UPDATE SET eid = excluded.eid, h = excluded.h').bind(tid, ev.id, fingerprint(ev)));
    linked++;
  });
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  ctx.log.push('ひも付け ' + linked + '件／予定 ' + evs.length + '件');
  return linked;
}

// ---------- D1 → Google ----------
async function pushToGoogle(ctx, tok, cal, range) {
  const env = ctx.env;
  const cur = Number(await kvGet(env, 'gc_push_s') || 0);
  const rows = (await env.DB.prepare("SELECT n, v, s FROM items WHERE g = 't' AND s > ?1 ORDER BY s LIMIT ?2").bind(cur, ROW_MAX).all()).results || [];
  let last = cur, done = 0;
  for (const r of rows) {
    if (ctx.writes >= WRITE_MAX || ctx.calls > 40) break;
    const tid = r.n, t = parse(r.v), gm = await mapByTid(env, tid);
    if (r.v == null) {
      if (gm) {
        const d = await gapi(ctx, tok, 'DELETE', calPath(cal) + '/events/' + encodeURIComponent(gm.eid)); ctx.writes++;
        if (d.status < 300 || d.status === 404 || d.status === 410) { await mapDel(env, tid); done++; }
        else break;
      }
      last = r.s; continue;
    }
    const ev = eventFromTask(t, tid, range);
    if (!ev) {
      // 2026-12-10：日付を外して「あとでやる」に戻したタスク・ひな型になったタスク・60日より先へ動かしたタスクは、Google に残った予定を消す
      //  （以前は何もせず、カレンダーに古い予定が残って二重に見えた）。過去へ流れたもの（期間の前）は記録として残す
      const st = String(((t && t['(A)実行日']) || {}).start || '');
      const gone = !t || t._type === 'repeat' || t._type === 'repeat_ended' || !st || st.slice(0, 10) > range.to;
      if (gm && gone) {
        const d = await gapi(ctx, tok, 'DELETE', calPath(cal) + '/events/' + encodeURIComponent(gm.eid)); ctx.writes++;
        if (d.status < 300 || d.status === 404 || d.status === 410) { await mapDel(env, tid); done++; }
        else break;
      }
      last = r.s; continue;
    }
    const h = fingerprint(ev);
    if (gm && gm.h === h) { last = r.s; continue; }              // 中身が同じ（自分が書いたものの戻りなど）
    let eid = (gm && gm.eid) || (t._gcEventId ? String(t._gcEventId) : null);
    let res = null;
    if (eid) {
      res = await gapi(ctx, tok, 'PATCH', calPath(cal) + '/events/' + encodeURIComponent(eid), ev); ctx.writes++;
      if (res.status === 404 || res.status === 410 || (res.data && res.data.status === 'cancelled')) eid = null;
      else if (res.status >= 300) break;
    }
    if (!eid) {
      // 二重登録の防止：同じ日に同じ名前の予定があれば、それにひも付ける（GAS の findGcEventByTitleAndDate と同じ考え）
      const day = String(t['(A)実行日'].start).slice(0, 10), title = titleOf(t);
      const found = await listEvents(ctx, tok, cal, { timeMin: jstToIso(day + 'T00:00'), timeMax: jstToIso(addDays(day, 1) + 'T00:00'), q: String(t.name || '').trim(), showDeleted: 'false' });
      const same = found.find(x => x.status !== 'cancelled' && parseTitle(x.summary).title === parseTitle(title).title && !(x.extendedProperties && x.extendedProperties.private && x.extendedProperties.private.taskId && x.extendedProperties.private.taskId !== tid));
      if (same) { res = await gapi(ctx, tok, 'PATCH', calPath(cal) + '/events/' + encodeURIComponent(same.id), ev); }
      else { res = await gapi(ctx, tok, 'POST', calPath(cal) + '/events', ev); }
      ctx.writes++;
      if (res.status >= 300 || !res.data || !res.data.id) break;
      eid = res.data.id;
    }
    await mapSet(env, tid, eid, h);
    if (t._gcEventId !== eid) {                                   // タスクにも予定IDを入れておく（アプリの「タスク由来の予定」判定に使う）
      const now = await getTask(env, tid);
      if (now && now.t) { now.t._gcEventId = eid; await putTask(env, tid, now.t, now.u + 1); }
    }
    done++; last = r.s;
  }
  if (last > cur) await kvSet(env, 'gc_push_s', last);
  return done;
}

// ---------- Google → D1 ----------
async function pullFromGoogle(ctx, tok, cal, range) {
  const env = ctx.env;
  const since = Number(await kvGet(env, 'gc_pull_at') || 0) || (Date.now() - 10 * 60000);
  const startedAt = Date.now();
  const evs = await listEvents(ctx, tok, cal, { updatedMin: new Date(since - 120000).toISOString(), timeMin: jstToIso(range.from + 'T00:00'), timeMax: jstToIso(addDays(range.to, 1) + 'T00:00') });
  let changed = 0;
  for (const ev of evs) {
    const pv = (ev.extendedProperties && ev.extendedProperties.private) || {};
    let gm = await mapByEid(env, ev.id);
    let tid = gm ? gm.tid : null;
    if (!tid && pv.taskId) { const x = await getTask(env, pv.taskId); if (x && x.t) tid = pv.taskId; }
    if (!tid && pv.notionPageId) {
      const x = await env.DB.prepare("SELECT n FROM items WHERE g = 't' AND v LIKE ?1 LIMIT 1").bind('%"_notionId":"' + pv.notionPageId + '"%').first();
      if (x) tid = x.n;
    }
    if (ev.status === 'cancelled') {
      if (tid) {
        const cur = await getTask(env, tid);
        // 2026-12-10：サーバーが自分で消した予定（タスクの日付を外した・60日より先へ動かした）の戻りでは、タスクは消さない
        const cst = cur && cur.t ? String((cur.t['(A)実行日'] || {}).start || '') : '';
        const offCal = !cst || cst.slice(0, 10) > range.to;
        if (cur && cur.t && cur.t._type !== 'repeat' && cur.t._type !== 'repeat_ended' && !offCal) { await putTask(env, tid, null); changed++; }
        await mapDel(env, tid);
      }
      continue;
    }
    if (!ev.summary || !String(ev.summary).trim()) continue;
    const h = fingerprint(ev);
    if (gm && gm.h === h) continue;                               // 自分（サーバー）が書いたものの戻り
    if (tid) {
      const cur = await getTask(env, tid);
      if (!cur || !cur.t) { await mapDel(env, tid); tid = null; }
      else {
        const evUpd = new Date(ev.updated || 0).getTime();
        if (cur.u > evUpd + 30000) { await mapSet(env, tid, ev.id, gm ? gm.h : ''); continue; }   // タスクの方が新しい → こちらから Google を直す
        const nt = taskFromEvent(ev, cur.t, tid);
        await putTask(env, tid, nt);
        const e2 = eventFromTask(nt, tid, null);
        await mapSet(env, tid, ev.id, e2 ? fingerprint(e2) : h);
        changed++;
        continue;
      }
    }
    // Google で新しく作られた予定 → タスクにする
    const ntid = 'gc_' + String(ev.id).replace(/[^A-Za-z0-9_]/g, '').slice(0, 60);
    const nt = taskFromEvent(ev, null, ntid);
    await putTask(env, ntid, nt);
    await mapSet(env, ntid, ev.id, h);
    if (!pv.taskId) {                                             // 予定にもタスクIDを書いておく
      await gapi(ctx, tok, 'PATCH', calPath(cal) + '/events/' + encodeURIComponent(ev.id), { extendedProperties: { private: Object.assign({}, pv, { taskId: ntid }) } });
      ctx.writes++;
    }
    changed++;
    if (ctx.calls > 40) break;
  }
  await kvSet(env, 'gc_pull_at', startedAt);
  return changed;
}

// ---------- 1分ごとの本体 ----------
export async function gcalRun(env, force) {
  if (!force && (await kvGet(env, 'gc_on')) !== '1') return { skipped: 'off' };
  const ctx = mkCtx(env);
  const st = { at: Date.now(), ok: false };
  try {
    const tok = await accessToken(ctx);
    let cal = await kvGet(env, 'g_cal');
    if (!cal) { cal = await findCalendar(ctx, tok); if (!cal) throw new Error('calendar_not_found'); await kvSet(env, 'g_cal', cal); }
    const from = todayJst(), range = { from, to: addDays(from, RANGE_DAYS) };
    if ((await kvGet(env, 'gc_linked')) !== '1') {
      await linkOnce(ctx, tok, cal, range);
      await kvSet(env, 'gc_linked', '1'); await kvSet(env, 'gc_push_s', 0); await kvSet(env, 'gc_pull_at', Date.now());
    }
    st.pulled = await pullFromGoogle(ctx, tok, cal, range);
    st.pushed = await pushToGoogle(ctx, tok, cal, range);
    st.ok = true;
  } catch (e) {
    st.error = String(e && e.message || e);
    if (/invalid_grant/.test(st.error)) { await kvSet(env, 'g_refresh', null); }
  }
  st.calls = ctx.calls; if (ctx.log.length) st.log = ctx.log;
  await kvSet(env, 'gc_status', JSON.stringify(st));
  return st;
}

export async function gcalStatus(env) {
  const [on, cal, linked, rt, s] = await Promise.all(['gc_on', 'g_cal', 'gc_linked', 'g_refresh', 'gc_status'].map(k => kvGet(env, k)));
  return { on: on === '1', calendar: !!cal, linked: linked === '1', authorized: !!rt, last: parse(s) };
}
