// NotionTODO 同期サーバー（Cloudflare Workers ＋ D1）
//
//  ・POST /sync            … アプリ（NotionTODO1.html の「端末間同期」）が使う。合言葉は body.key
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
//  u=変更時刻（ms）が新しいものが勝つ。v=null は削除。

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
  if (!keyOk(env, String(body.key || ''))) return json({ error: 'unauthorized' }, 401);
  const now = Date.now();
  const push = body.push || {}, list = [];
  Object.keys(push).forEach(g => Object.keys(push[g] || {}).forEach(n => {
    const it = push[g][n]; if (!it || typeof it.u !== 'number') return;
    list.push({ g, n, u: it.u, v: it.v == null ? null : String(it.v) });
  }));
  if (list.length) await putItems(env, list, now);
  const rows = await getSince(env, Number(body.since) || 0);
  const groups = {};
  rows.forEach(r => { (groups[r.g] = groups[r.g] || {})[r.n] = { u: r.u, v: r.v }; });
  return json({ now, groups });
}

// ---------- AI用（MCP） ----------
const parse = v => { try { return v == null ? null : JSON.parse(v); } catch (e) { return v; } };
const inRange = (d, from, to) => (!from || d >= from) && (!to || d <= to);

const DATA_GUIDE = `NotionTODO（谷口さんの予定・タスク・勤怠アプリ）のデータです。
・タスク（やること）は Notion のデータベース「suiseiToDO」にあります。タスクを読む・足すときは Notion を使ってください。
・ここ（同期サーバー）にあるのは、iPhone のアプリの中にしかないデータです：
  勤怠（attendance）… 日付ごとの記録。sessions=[{in:"09:00",out:"18:00",loc:"川崎",locType:"office|home"}]、leave='none|full|am|pm'（有給：全休／午前休／午後休）、holiday=true（会社の休み＝所定労働日から除外）、manualWork="7:45"（実働の直接入力）。
    ルール：定時 7:45/日。休憩 12:00–13:00、17:30–17:45、21:45–22:00 は勤務時間から引く。有給の全休は 7:45、午前休 3:15、午後休 4:30 を勤務扱いで足す。土日祝と年末年始（12/30〜1/3）と holiday=true の日は所定労働日に含めない。締めは会社が20日締め、工数は月締め。
    出社先のいつもの場所は 川崎・中原・蒲田。
  日課 … m_habitHistory（{日課ID: {"YYYY-MM-DD": true}}＝その日に達成）、m_routinesDone、m_habitSkips（"日課ID|YYYY-MM-DD"＝その日はスキップ）。
  設定など … ls グループ（attendanceSettings、attMonthTarget、wxConfig など。値は文字列）。
・書き込むと、次にアプリを開いたとき（または数十秒以内）に iPhone に反映されます。`;

const TOOLS = [
  { name: 'describe_data', description: 'このデータベースに何が入っているか・勤怠のルールの説明を返す。最初に一度呼ぶとよい。', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_attendance', description: '勤怠の記録を日付の範囲で取得する（from/to は YYYY-MM-DD。省略可）。各日の sessions（出退勤の時刻と場所）、leave（有給）、holiday（会社の休み）などを返す。勤務時間の計算ルールは describe_data を参照。', inputSchema: { type: 'object', properties: { from: { type: 'string', description: '開始日 YYYY-MM-DD' }, to: { type: 'string', description: '終了日 YYYY-MM-DD' } } } },
  { name: 'set_attendance_day', description: '1日分の勤怠を書き換える（指定した項目だけ上書き。他はそのまま）。leave: none/full/am/pm（有給の全休・午前休・午後休）。company_holiday: true で会社の休み（有給を使わない休日）。sessions: [{in:"09:00",out:"18:00",loc:"川崎"}] で出退勤を丸ごと置き換え。manual_work: "7:45" で実働を直接入力（空文字で解除）。clear: true でその日の記録を削除。', inputSchema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, leave: { type: 'string', enum: ['none', 'full', 'am', 'pm'] }, company_holiday: { type: 'boolean' }, sessions: { type: 'array', items: { type: 'object', properties: { in: { type: 'string' }, out: { type: 'string' }, loc: { type: 'string' } } } }, manual_work: { type: 'string' }, clear: { type: 'boolean' } }, required: ['date'] } },
  { name: 'get_habits', description: '日課（習慣・掃除・美容）の達成記録（habitHistory）とスキップ（habitSkips）を日付の範囲で取得する。日課の名前は Notion の繰り返しタスクやアプリ側のIDで表されるため、IDのまま返す。', inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } } },
  { name: 'list_items', description: '保存されている項目の一覧（グループ g・名前 n・最終変更 u）。group で絞り込み可（att / ls / m_habitHistory など）。', inputSchema: { type: 'object', properties: { group: { type: 'string' }, limit: { type: 'number' } } } },
  { name: 'get_item', description: '1項目の中身を取得する（g と n を指定）。', inputSchema: { type: 'object', properties: { g: { type: 'string' }, n: { type: 'string' } }, required: ['g', 'n'] } },
  { name: 'set_item', description: '1項目を書き換える（上級者向け）。value は JSON で表せる値。ls グループは文字列を入れる。null で削除。', inputSchema: { type: 'object', properties: { g: { type: 'string' }, n: { type: 'string' }, value: {} }, required: ['g', 'n'] } },
];

async function callTool(env, name, a) {
  a = a || {};
  if (name === 'describe_data') return DATA_GUIDE;
  if (name === 'get_attendance') {
    const r = await env.DB.prepare("SELECT n, v, u FROM items WHERE g = 'att' AND v IS NOT NULL ORDER BY n").all();
    const days = (r.results || []).filter(x => inRange(x.n, a.from, a.to)).map(x => ({ date: x.n, record: parse(x.v) }));
    const st = await getOne(env, 'ls', 'attendanceSettings');
    return { days, settings: st && st.v ? parse(parse(st.v)) : null };
  }
  if (name === 'set_attendance_day') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a.date || ''))) throw new Error('date は YYYY-MM-DD で指定してください');
    if (a.clear) { await setOne(env, 'att', a.date, null); return { ok: true, date: a.date, record: null }; }
    const cur = await getOne(env, 'att', a.date);
    const rec = (cur && cur.v ? parse(cur.v) : null) || {};
    if (a.leave) { rec.leave = a.leave; if (a.leave !== 'none') rec.holiday = false; }
    if (typeof a.company_holiday === 'boolean') { rec.holiday = a.company_holiday; if (a.company_holiday) rec.leave = 'none'; }
    if (Array.isArray(a.sessions)) rec.sessions = a.sessions.map(s => ({ in: s.in || '', out: s.out || '', loc: s.loc || '', locType: /在宅|自宅|home/i.test(s.loc || '') ? 'home' : (s.loc ? 'office' : '') }));
    if (typeof a.manual_work === 'string') { if (a.manual_work) rec.manualWork = a.manual_work; else delete rec.manualWork; }
    await setOne(env, 'att', a.date, JSON.stringify(rec));
    return { ok: true, date: a.date, record: rec };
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
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/' || url.pathname === '/health') return json({ ok: true, name: 'notiontodo-sync', db: !!env.DB, key: !!env.SYNC_KEY });
    if (url.pathname === '/sync' && req.method === 'POST') return handleSync(req, env);
    const m = url.pathname.match(/^\/mcp\/([^/]+)\/?$/);
    if (m) {
      if (!keyOk(env, decodeURIComponent(m[1]))) return json({ error: 'unauthorized' }, 401);
      return handleMcp(req, env);
    }
    return json({ error: 'not found' }, 404);
  },
};
