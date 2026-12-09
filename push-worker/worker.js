/**
 * NotionTODO 通知サーバー（Cloudflare Worker） ─ KVの list() を使わない版
 * ---------------------------------------------------------------------------
 * Cloudflare 上の Worker「summer-cell-ec4c」のコードを GitHub に保存したもの。
 * アプリが予約した通知（POST /schedule）を保存し、毎分のCron（scheduled）で
 * 時刻になったものを Web Push で送ります。
 *
 * ■ 無料プランの上限に当たらない作り
 *   ・KVの list() は一切使いません（1日1,000回の上限の原因）
 *   ・毎分の確認は get() だけ（1日100,000回まで）。書き込みは予約の更新と送信のときだけ
 *
 * ■ 設定（Cloudflareダッシュボード）
 *   ・KV Namespace のバインディング  変数名: PUSH_KV
 *   ・シークレット（種類は「シークレット」）
 *        VAPID_PRIVATE_JWK : 秘密鍵（JWK形式の1行）
 *        VAPID_PUBLIC      : 公開鍵
 *        VAPID_SUBJECT     : mailto:あなたのメールアドレス
 *        PUSH_KEY          : 好きな合言葉（アプリにも同じものを入力）
 *   ・Cronトリガー：  * * * * *   （毎分）
 */

const DUE_WINDOW_MS = 30 * 60 * 1000;      // 時刻から30分以内のものだけ送る（古い通知を後から送らない）
const MAX_SEND_PER_TICK = 6;               // 1回のCronで送る最大件数（残りは次の分に送る）
const MAX_KV_OPS = 400;                    // 1回のCronで使うKV操作の上限（Cloudflareの公式上限は1,000回。KVは別枠で、外部への通信の上限50回には含まれない）
const MAX_ATTEMPTS = 4;                    // 送信に失敗したときの再試行の回数（超えたらあきらめる＝スパムにしない）
const MAX_JOBS_PER_CLIENT = 400;
const KEEP_SENT_MS = 3 * 24 * 3600 * 1000; // 送信済みの記録を残す期間
const HEARTBEAT_EVERY_MS = 10 * 60 * 1000; // 「Cronが動いている」記録を書く間隔（書き込み回数を節約）
const PRUNE_TEST_MS = 60 * 60 * 1000;      // テスト用の端末は1時間で片付ける
const PRUNE_IDLE_MS = 3 * 24 * 3600 * 1000;// 予約が空のまま3日たった端末は片付ける

// ---------- 共通 ----------
function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Push-Key, X-Auth',
    'Access-Control-Max-Age': '86400',
  };
}
function json(obj, status) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: Object.assign({ 'Content-Type': 'application/json' }, cors()) });
}
const enc = new TextEncoder();
function b64uToBytes(s) {
  s = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const raw = atob(s); const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
function bytesToB64u(bytes) {
  let s = ''; const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function concat(...arrs) {
  let n = 0; arrs.forEach(a => { n += a.length; });
  const out = new Uint8Array(n); let o = 0; arrs.forEach(a => { out.set(a, o); o += a.length; });
  return out;
}
async function getJSON(env, key) { const v = await env.PUSH_KV.get(key); if (!v) return null; try { return JSON.parse(v); } catch (e) { return null; } }
async function putJSON(env, key, val) { await env.PUSH_KV.put(key, JSON.stringify(val)); }

// ---------- Web Push 暗号化（RFC 8291 / RFC 8188 aes128gcm） ----------
// opts.asKeyPair / opts.salt は検証用（通常は指定しない）
async function encryptPayload(sub, plaintext, opts) {
  opts = opts || {};
  const uaPublic = b64uToBytes(sub.keys.p256dh);          // 65バイト（非圧縮）
  const authSecret = b64uToBytes(sub.keys.auth);          // 16バイト
  const asKeys = opts.asKeyPair || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asKeys.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asKeys.privateKey, 256));
  const salt = opts.salt || crypto.getRandomValues(new Uint8Array(16));

  const hkdf = async (saltBytes, ikmBytes, info, len) => {
    const k = await crypto.subtle.importKey('raw', ikmBytes, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: saltBytes, info: info }, k, len * 8));
  };
  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdh, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const data = typeof plaintext === 'string' ? enc.encode(plaintext) : plaintext;
  const padded = concat(data, new Uint8Array([2]));        // 最後のレコードの区切り(0x02)。パディングなし
  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, padded));

  const rs = new Uint8Array([0, 0, 0x10, 0]);              // レコードサイズ 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

// ---------- VAPID（RFC 8292） ----------
// subject は mailto: か https: の形式でないとAppleに拒否される。未設定や貼り間違いでも壊れないよう、形式が不正なら代わりの値を使う
function safeSubject(v) {
  v = String(v || '').trim();
  if (/^mailto:[^\s@:]+@[^\s@:]+\.[A-Za-z]{2,}$/.test(v) || /^https:\/\/[^\s]+$/.test(v)) return v;
  return 'mailto:admin@example.com';
}
const jwtCache = new Map();   // audience -> { jwt, exp }
async function vapidAuthHeader(env, audience) {
  const nowSec = Math.floor(Date.now() / 1000);
  let c = jwtCache.get(audience);
  if (!c || c.exp - nowSec < 3600) {
    const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const exp = nowSec + 12 * 3600;
    const head = bytesToB64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const body = bytesToB64u(enc.encode(JSON.stringify({ aud: audience, exp: exp, sub: safeSubject(env.VAPID_SUBJECT) })));
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body)));
    c = { jwt: head + '.' + body + '.' + bytesToB64u(sig), exp: exp };
    jwtCache.set(audience, c);
  }
  return 'vapid t=' + c.jwt + ', k=' + env.VAPID_PUBLIC;
}

async function sendPush(env, sub, payloadObj) {
  const audience = new URL(sub.endpoint).origin;
  const body = await encryptPayload(sub, JSON.stringify(payloadObj));
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      'Authorization': await vapidAuthHeader(env, audience),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': '3600',
      'Urgency': 'high',
    },
    body: body,
  });
  return { ok: res.status >= 200 && res.status < 300, status: res.status };
}

// ---------- 予約の保存（POST /schedule） ----------
// 端末(client)ごとに別のキー c:<client> に保存。複数の予約が同時に来ても、お互いを上書きしない。
async function ensureIndexed(env, client) {
  for (let i = 0; i < 6; i++) {
    if (i === 0) await new Promise(r => setTimeout(r, Math.floor(Math.random() * 300)));
    const idx = (await getJSON(env, 'idx')) || [];
    if (idx.indexOf(client) >= 0) return;
    idx.push(client);
    try { await putJSON(env, 'idx', idx); } catch (e) { /* 同時に書かれた：少し待ってやり直す */ }
    await new Promise(r => setTimeout(r, 1100 + Math.floor(Math.random() * 200)));   // 同じ鍵への書き込みは1秒に1回まで。少し待ってから、消えていないか再確認する
  }
}
async function handleSchedule(request, env) {
  if (!env.PUSH_KV) return json({ ok: false, error: 'PUSH_KV binding missing' }, 500);
  if (env.PUSH_KEY && request.headers.get('X-Push-Key') !== env.PUSH_KEY) return json({ ok: false, error: 'unauthorized' }, 401);
  let b; try { b = await request.json(); } catch (e) { return json({ ok: false, error: 'bad json' }, 400); }
  const client = String(b.client || '');
  if (!/^[A-Za-z0-9_.:\-]{1,120}$/.test(client)) return json({ ok: false, error: 'bad client' }, 400);
  if (!b.sub || !b.sub.endpoint || !b.sub.keys || !b.sub.keys.p256dh || !b.sub.keys.auth) return json({ ok: false, error: 'bad subscription' }, 400);
  const now = Date.now();
  let jobs = Array.isArray(b.jobs) ? b.jobs : [];
  jobs = jobs.filter(j => j && typeof j.when === 'number' && j.when > now - DUE_WINDOW_MS)
    .slice(0, MAX_JOBS_PER_CLIENT)
    .map(j => ({ id: String(j.id || ''), when: j.when, tag: String(j.tag || j.id || ''), url: String(j.url || ''), title: String(j.title || '').slice(0, 200), body: String(j.body || '').slice(0, 600) }));
  if (b.replace === false) {
    const cur = (await getJSON(env, 'c:' + client)) || { jobs: [] };
    const ids = {}; jobs.forEach(j => { ids[j.id] = 1; });
    jobs = cur.jobs.filter(j => !ids[j.id]).concat(jobs);
  }
  const newSub = { endpoint: b.sub.endpoint, keys: { p256dh: b.sub.keys.p256dh, auth: b.sub.keys.auth } };
  const prev = await getJSON(env, 'c:' + client);
  // アプリは「過ぎた通知」を予約から外して送り直す。時刻の直後に送り直されると、まだ送っていない通知が消えてしまうので、
  // 前回の予約のうち「時刻を過ぎて30分以内・まだ送っていない」ものは残す（同じ購読のときだけ）
  if (prev && prev.sub && prev.sub.endpoint === newSub.endpoint && Array.isArray(prev.jobs)) {
    const have = {}; jobs.forEach(j => { have[j.id + '|' + j.when] = 1; });
    const s0 = await getJSON(env, 's:' + client);
    const pending = prev.jobs.filter(j => j.when <= now && j.when >= now - DUE_WINDOW_MS && !have[j.id + '|' + j.when] && !(s0 && s0.m && s0.m[j.id + '|' + j.when]));
    if (pending.length) jobs = jobs.concat(pending).sort((a, b) => a.when - b.when).slice(0, MAX_JOBS_PER_CLIENT);
  }
  // 前回と全く同じ内容（購読・予約）なら、書き込まない。KVの書き込みは1日1,000回までなので、無駄に使わない
  const sameAsPrev = prev && JSON.stringify(prev.sub) === JSON.stringify(newSub) && JSON.stringify(prev.jobs) === JSON.stringify(jobs);
  if (!sameAsPrev) {
    try { await putJSON(env, 'c:' + client, { sub: newSub, jobs: jobs, t: now }); } catch (e) { return json({ ok: false, error: 'kv_write_failed: ' + String((e && e.message) || e).slice(0, 120) }, 503); }
    // 「この端末の一番近い予約時刻」だけを入れた小さい鍵。毎分の確認では、まずこれだけを読んで、時刻になっていない端末は本体を読まずに済ませる
    const upcoming = jobs.map(j => j.when).filter(w => w >= now - DUE_WINDOW_MS);
    try { await putJSON(env, 'n:' + client, { next: upcoming.length ? Math.min.apply(null, upcoming) : null, t: now }); } catch (e) { return json({ ok: false, error: 'kv_write_failed: ' + String((e && e.message) || e).slice(0, 120) }, 503); }
  }
  await ensureIndexed(env, client);
  return json({ ok: true, count: jobs.length, unchanged: !!sameAsPrev });
}

// ---------- 毎分のCron：時刻になった通知を送る ----------
// 設計の要点
//  ・送る「前」に送信済みの印を書く。印を書けなかったら送らない（書き込み失敗で同じ通知が毎分届くのを防ぐ）
//  ・失敗したら印を外して次の分に再試行。ただし MAX_ATTEMPTS 回まで（永遠に再試行してスパムにしない）
//  ・使い終わった端末（テスト用など）は片付ける（毎分の読み取りが増え続けないように）
//  ・KV操作は1回400回まで（公式上限1,000回の内側）。Appleへの送信は1回6件まで（CPU時間10msの内側・外部通信の上限50回の内側）
async function tick(env) {
  if (!env.PUSH_KV) return { sent: 0, error: 'PUSH_KV missing' };
  const now = Date.now();
  const tickId = Math.random().toString(36).slice(2, 10);
  let ops = 0, budget = MAX_SEND_PER_TICK, sent = 0, failed = 0;
  const get = async (k) => { ops++; return getJSON(env, k); };
  const put = async (k, v) => { ops++; return putJSON(env, k, v); };

  // 「Cronが動いている」印（10分に1回だけ書く）
  try {
    const hb = await get('hb');
    if (!hb || now - hb.t >= HEARTBEAT_EVERY_MS) await put('hb', { t: now });
  } catch (e) { /* 書けなくても送信は続ける */ }

  let idx = (await get('idx')) || [];
  // ① 全端末の「次の予約時刻」を軽く確認（小さい鍵だけを読む）。時刻になっていない端末は、本体を読まずに済ませる
  const cand = [];       // 時刻になった端末
  const keep = [];
  for (const client of idx) {
    if (ops >= MAX_KV_OPS - 6) { keep.push(client); continue; }
    const nx = await get('n:' + client);
    if (nx && nx.next !== null && nx.next > now + 1000 && !/-test2?-/.test(client)) { keep.push(client); continue; }   // まだ先：本体は読まない
    cand.push({ client: client, next: nx && nx.next !== null ? nx.next : -1 });
  }
  // ② 待たせている時間が長い端末から処理する（後ろの端末が永遠に回ってこないことがない）
  cand.sort((a, b) => a.next - b.next);
  for (const { client } of cand) {
    if (ops >= MAX_KV_OPS) { keep.push(client); continue; }
    const c = await get('c:' + client);
    if (!c || !c.sub || !Array.isArray(c.jobs)) continue;               // 中身が無い端末は索引から外す
    const hasFuture = c.jobs.some(j => j.when > now);
    const isTest = /-test2?-/.test(client);
    if ((isTest && now - (c.t || 0) > PRUNE_TEST_MS && !hasFuture) || (!hasFuture && c.jobs.length === 0 && now - (c.t || 0) > PRUNE_IDLE_MS)) continue;   // 片付ける
    keep.push(client);

    const due = c.jobs.filter(j => j.when <= now && j.when >= now - DUE_WINDOW_MS).sort((a, b) => a.when - b.when);
    if (!due.length || budget <= 0 || ops >= MAX_KV_OPS) continue;
    let s = (await get('s:' + client)) || { m: {}, f: {}, dead: null };
    if (s.dead && s.dead === c.sub.endpoint) continue;

    // ① 送る分を、まとめて1回の書き込みで「送信済み」と印をつける（同じ鍵への書き込みは1秒に1回までなので、1件ずつ書かない）
    const todo = [];
    for (const j of due) {
      if (todo.length >= budget) break;
      const mk = j.id + '|' + j.when;
      if (s.m[mk]) continue;                                            // 送信済み（または他の処理が確保済み）
      if ((s.f[mk] || 0) >= MAX_ATTEMPTS) continue;                     // 何度も失敗した：あきらめる
      todo.push({ j: j, mk: mk });
    }
    if (!todo.length) continue;
    todo.forEach(x => { s.m[x.mk] = { t: now, k: tickId }; });
    try { await put('s:' + client, s); } catch (e) { failed++; continue; }   // 印を書けなければ送らない（次の分にやり直す。他の端末の処理は続ける）
    const wroteAt = Date.now();
    // ② 書いた印が自分のものか確認（同時に動いた別の処理と重複しないように）
    const chk = await get('s:' + client);
    const mine = todo.filter(x => !(chk && chk.m && chk.m[x.mk] && chk.m[x.mk].k !== tickId));
    if (chk && chk.m) s = chk;
    // ③ 送る
    let dead = false; const failedKeys = [];
    for (const x of mine) {
      if (ops >= MAX_KV_OPS - 3) { failedKeys.push({ mk: x.mk, soft: true }); continue; }
      const j = x.j;
      let r;
      try { r = await sendPush(env, c.sub, { title: j.title, body: j.body, url: j.url, tag: j.tag }); } catch (e) { r = { ok: false, status: 0 }; }
      ops++; budget--;
      if (r.ok) { sent++; continue; }
      failed++;
      if (r.status === 404 || r.status === 410) { dead = true; break; }   // 購読が無効：この購読への送信を止める
      failedKeys.push({ mk: x.mk, status: r.status });
    }
    // ④ 失敗があったときだけ、もう一度書く（最後の書き込みから1.1秒空けて）
    if (dead || failedKeys.length) {
      const wait = 1150 - (Date.now() - wroteAt);
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      if (dead) s.dead = c.sub.endpoint;
      failedKeys.forEach(f => {
        if (f.soft) { delete s.m[f.mk]; return; }     // 回数を使わず、次の分に回す
        delete s.m[f.mk]; s.f[f.mk] = (s.f[f.mk] || 0) + 1;
        if (s.f[f.mk] >= MAX_ATTEMPTS) s.m[f.mk] = { t: now, gaveUp: f.status };
      });
      try { await put('s:' + client, s); } catch (e) {}
      if (dead) continue;
    }
    // 古い記録の整理
    let dirty = false;
    Object.keys(s.m).forEach(k => { if (now - ((s.m[k] && s.m[k].t) || 0) > KEEP_SENT_MS) { delete s.m[k]; dirty = true; } });
    Object.keys(s.f).forEach(k => { const w = Number(k.split('|')[1]) || 0; if (now - w > KEEP_SENT_MS) { delete s.f[k]; dirty = true; } });
    if (dirty && ops < MAX_KV_OPS) { try { await new Promise(r => setTimeout(r, 1150)); await put('s:' + client, s); } catch (e) {} }
  }
  // 片付けた端末があれば索引を書き直す（索引が変わったときだけ）
  if (keep.length !== idx.length && ops < MAX_KV_OPS) {
    try { const cur = (await get('idx')) || []; const add = cur.filter(x => keep.indexOf(x) < 0 && idx.indexOf(x) < 0); await put('idx', keep.concat(add)); } catch (e) {}   // 読み取り後に新しく加わった端末は残す
  }
  return { sent: sent, failed: failed, ops: ops };
}

// ---------- 診断（アプリの「通知サーバーを診断」が使う） ----------
async function selfCheck(env) {
  const out = { kv: !!env.PUSH_KV, pushKey: !!env.PUSH_KEY, vapidPublic: null, vapidPrivate: false, vapidPair: false, subject: null, lastTick: null };
  out.subject = safeSubject(env.VAPID_SUBJECT) === String(env.VAPID_SUBJECT || '').trim() ? 'ok' : 'invalid';
  try { out.vapidPublic = String(env.VAPID_PUBLIC || ''); } catch (e) {}
  try {
    const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
    out.vapidPrivate = !!(jwk && jwk.d && jwk.x && jwk.y);
    // 秘密鍵と公開鍵が対になっているか（秘密鍵のx,yから作った公開鍵と、VAPID_PUBLIC が同じか）
    const raw = concat(new Uint8Array([4]), b64uToBytes(jwk.x), b64uToBytes(jwk.y));
    out.vapidPair = bytesToB64u(raw) === String(env.VAPID_PUBLIC || '').trim();
    await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);   // 署名に使える鍵か
  } catch (e) { out.vapidPrivate = false; }
  if (env.PUSH_KV) { try { const hb = await getJSON(env, 'hb'); out.lastTick = hb ? hb.t : null; } catch (e) { out.kv = false; } }
  return out;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors() });
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '');
    if (path.endsWith('/schedule') && request.method === 'POST') return handleSchedule(request, env);
    if (path.endsWith('/status') && request.method === 'GET') {
      if (env.PUSH_KEY && request.headers.get('X-Push-Key') !== env.PUSH_KEY) return json({ ok: false, error: 'unauthorized' }, 401);
      const chk = await selfCheck(env);
      const clientName = url.searchParams.get('client') || '';
      let mine = null;
      if (env.PUSH_KV && clientName) { const c = await getJSON(env, 'c:' + clientName); mine = c ? { jobs: (c.jobs || []).length, next: (c.jobs || []).filter(j => j.when > Date.now()).reduce((a, j) => a === null || j.when < a ? j.when : a, null), t: c.t } : null; }
      return json({ ok: true, now: Date.now(), check: chk, mine: mine });
    }
    // 本番と同じ送り方（暗号化・VAPID署名）で、いますぐ1件送る。Appleが受け付けたか（201）を返す
    if (path.endsWith('/selftest') && request.method === 'POST') {
      if (env.PUSH_KEY && request.headers.get('X-Push-Key') !== env.PUSH_KEY) return json({ ok: false, error: 'unauthorized' }, 401);
      let b; try { b = await request.json(); } catch (e) { return json({ ok: false, error: 'bad json' }, 400); }
      if (!b.sub || !b.sub.endpoint || !b.sub.keys) return json({ ok: false, error: 'bad subscription' }, 400);
      try {
        const r = await sendPush(env, b.sub, { title: '✅ 通知サーバーのテスト', body: 'これが届けば、サーバーからiPhoneへの送信は正常です', url: String(b.url || ''), tag: 'selftest' });
        return json({ ok: true, pushStatus: r.status, accepted: r.ok });
      } catch (e) { return json({ ok: false, error: String((e && e.message) || e) }, 500); }
    }
    return new Response('notiontodo-push: OK', { headers: cors() });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env));
  },
};
