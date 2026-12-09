/**
 * NotionTODO 統合 Worker（1つで完結）＋ バックグラウンド通知
 * ================================================================
 * Cloudflare 上の Worker「little-sea-b29e」のコードを GitHub に保存したもの。
 * 秘密の値はコードに書かず、Cloudflare の Secret に置く：
 *   NOTION_TOKEN / GOOGLE_CLIENT_SECRET / VAPID_PRIVATE
 *
 * これ1本で：
 *   1) Notion API プロキシ        /v1/...
 *   2) Notion 設定の配布          GET /config
 *   3) Google OAuth コード交換    POST /exchange
 *   4) Google OAuth トークン更新  POST /refresh
 *   5) Web Push 通知              GET /key, POST /schedule, POST /cancel ＋ Cron送信
 *
 * 通知に必要な設定：KV Namespace をバインド名 JOBS で割り当て、Cron Triggers に「* * * * *」（毎分）
 */
const CONFIG = {
  // 🔒 秘密の値は空のまま。Cloudflare の Secret から読む
  NOTION_TOKEN: '',

  // ── Notion データベースID（秘密ではない） ──
  NOTION_DB_ID:         '83186a1d07eb4ad3b494a6e34f9d0560', // タスクDB
  NOTION_REWARD_DB_ID:  '37561552809a801f889aef66cfa5e500', // ごほうびDB
  NOTION_HISTORY_DB_ID: '37561552809a8059a12de93618bce6af', // 受け取り履歴DB
  NOTION_PROJECT_DB_ID: '1ecfb299692f45e28daffec0b47dd35c', // プロジェクトDB
  NOTION_AUTOSYNC:      '1',

  // ── Google ──
  GOOGLE_CLIENT_ID:     '1031364416309-d46itb2fvvusq63hvve87j8uks6ch2a9.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: '', // 🔒 Secret から読む
  ALLOWED_ORIGIN:       'https://satonetaniguchi.github.io',

  // ── Web Push (VAPID) ──
  VAPID_PUBLIC:  'BMtHBfXHEXaT9svJDps-Mt1A2ErKA53wwDFVujoPnsr8IlV185JkqAf8SGh7kaF0CSRKLGHu2L20NFX3-h0pl9c',
  VAPID_PRIVATE: '', // 🔒 Secret から読む
  VAPID_SUBJECT: 'mailto:admin@example.com',
};

const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

// ============================================================================
//  Web Push (RFC 8291, aes128gcm) — http_ece で復号できることを検証済み
// ============================================================================
const subtle = globalThis.crypto.subtle;
function b64uEnc(buf){ const b=new Uint8Array(buf); let s=''; for(let i=0;i<b.length;i++) s+=String.fromCharCode(b[i]); return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
function b64uDec(str){ str=String(str).replace(/-/g,'+').replace(/_/g,'/'); while(str.length%4) str+='='; const s=atob(str); const b=new Uint8Array(s.length); for(let i=0;i<s.length;i++) b[i]=s.charCodeAt(i); return b; }
function concat(...arrs){ let len=0; for(const a of arrs) len+=a.length; const out=new Uint8Array(len); let o=0; for(const a of arrs){ out.set(a,o); o+=a.length; } return out; }
const enc = (s)=>new TextEncoder().encode(s);
async function hmac(k,d){ const key=await subtle.importKey('raw',k,{name:'HMAC',hash:'SHA-256'},false,['sign']); return new Uint8Array(await subtle.sign('HMAC',key,d)); }
async function hkdf(salt,ikm,info,len){ const prk=await hmac(salt,ikm); const t=await hmac(prk,concat(info,new Uint8Array([1]))); return t.slice(0,len); }
async function encryptPayload(p256dhB64u, authB64u, plaintext){
  const uaPub=b64uDec(p256dhB64u), authSecret=b64uDec(authB64u), data=enc(plaintext);
  const kp=await subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
  const serverPubRaw=new Uint8Array(await subtle.exportKey('raw',kp.publicKey));
  const uaKey=await subtle.importKey('raw',uaPub,{name:'ECDH',namedCurve:'P-256'},false,[]);
  const ecdh=new Uint8Array(await subtle.deriveBits({name:'ECDH',public:uaKey},kp.privateKey,256));
  const prkKey=await hmac(authSecret,ecdh);
  const keyInfo=concat(enc('WebPush: info\0'),uaPub,serverPubRaw);
  const ikm=(await hmac(prkKey,concat(keyInfo,new Uint8Array([1])))).slice(0,32);
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const cek=await hkdf(salt,ikm,enc('Content-Encoding: aes128gcm\0'),16);
  const nonce=await hkdf(salt,ikm,enc('Content-Encoding: nonce\0'),12);
  const record=concat(data,new Uint8Array([2]));
  const aesKey=await subtle.importKey('raw',cek,{name:'AES-GCM'},false,['encrypt']);
  const ct=new Uint8Array(await subtle.encrypt({name:'AES-GCM',iv:nonce,tagLength:128},aesKey,record));
  const rs=4096; const header=new Uint8Array(16+4+1+serverPubRaw.length);
  header.set(salt,0);
  header[16]=(rs>>>24)&0xff; header[17]=(rs>>>16)&0xff; header[18]=(rs>>>8)&0xff; header[19]=rs&0xff;
  header[20]=serverPubRaw.length; header.set(serverPubRaw,21);
  return concat(header,ct);
}
async function vapidAuth(endpoint, pub, priv, subject){
  const aud=new URL(endpoint).origin;
  const h=b64uEnc(enc(JSON.stringify({typ:'JWT',alg:'ES256'})));
  const p=b64uEnc(enc(JSON.stringify({aud,exp:Math.floor(Date.now()/1000)+12*3600,sub:subject||'mailto:admin@example.com'})));
  const signingInput=h+'.'+p;
  const pb=b64uDec(pub);
  const jwk={kty:'EC',crv:'P-256',x:b64uEnc(pb.slice(1,33)),y:b64uEnc(pb.slice(33,65)),d:String(priv).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''),ext:true};
  const key=await subtle.importKey('jwk',jwk,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  const sig=new Uint8Array(await subtle.sign({name:'ECDSA',hash:'SHA-256'},key,enc(signingInput)));
  return 'vapid t='+signingInput+'.'+b64uEnc(sig)+', k='+pub.replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
async function sendPush(sub, payloadStr, vapid){
  const body=await encryptPayload(sub.keys.p256dh, sub.keys.auth, payloadStr);
  const auth=await vapidAuth(sub.endpoint, vapid.publicKey, vapid.privateKey, vapid.subject);
  return fetch(sub.endpoint,{method:'POST',headers:{'Authorization':auth,'Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream','TTL':'600','Urgency':'high'},body});
}
async function delByPrefix(env, prefix){
  let cursor;
  do { const r=await env.JOBS.list({prefix,cursor}); for(const k of r.keys) await env.JOBS.delete(k.name); cursor=r.list_complete?undefined:r.cursor; } while(cursor);
}

export default {
  async fetch(request, env) {
    const C = {
      NOTION_TOKEN:         env.NOTION_TOKEN         || CONFIG.NOTION_TOKEN,
      NOTION_DB_ID:         env.NOTION_DB_ID         || CONFIG.NOTION_DB_ID,
      NOTION_REWARD_DB_ID:  env.NOTION_REWARD_DB_ID  || CONFIG.NOTION_REWARD_DB_ID,
      NOTION_HISTORY_DB_ID: env.NOTION_HISTORY_DB_ID || CONFIG.NOTION_HISTORY_DB_ID,
      NOTION_PROJECT_DB_ID: env.NOTION_PROJECT_DB_ID || CONFIG.NOTION_PROJECT_DB_ID,
      NOTION_AUTOSYNC:      env.NOTION_AUTOSYNC      || CONFIG.NOTION_AUTOSYNC,
      GOOGLE_CLIENT_ID:     env.GOOGLE_CLIENT_ID     || CONFIG.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET || CONFIG.GOOGLE_CLIENT_SECRET,
      ALLOWED_ORIGIN:       env.ALLOWED_ORIGIN       || CONFIG.ALLOWED_ORIGIN,
      VAPID_PUBLIC:         env.VAPID_PUBLIC         || CONFIG.VAPID_PUBLIC,
      VAPID_PRIVATE:        env.VAPID_PRIVATE        || CONFIG.VAPID_PRIVATE,
      VAPID_SUBJECT:        env.VAPID_SUBJECT        || CONFIG.VAPID_SUBJECT,
    };

    const url = new URL(request.url);
    const path = url.pathname;
    const allowOrigin = C.ALLOWED_ORIGIN || '*';

    const cors = {
      'Access-Control-Allow-Origin': allowOrigin,
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization,Content-Type,Notion-Version,X-Auth',
      'Access-Control-Max-Age': '86400',
    };

    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });

    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    const reqOrigin = request.headers.get('Origin');
    if (C.ALLOWED_ORIGIN && reqOrigin && reqOrigin !== C.ALLOWED_ORIGIN) {
      return json({ error: 'forbidden_origin' }, 403);
    }

    try {
      // ── 5) Web Push: 公開鍵 ──
      if (path === '/key' && request.method === 'GET') {
        return new Response(C.VAPID_PUBLIC || '', { headers: { ...cors, 'Content-Type': 'text/plain' } });
      }

      // ── 診断用: 今すぐ1通テスト送信（?client=KVのclient名）──
      if (path === '/test' && request.method === 'GET') {
        if (!env.JOBS) return json({ ok: false, error: 'kv_not_bound' });
        const client = url.searchParams.get('client') || '';
        if (!client) return json({ ok: false, error: 'no client (?client=... を付けてください)' });
        const sub = await env.JOBS.get(`sub:${client}`, 'json');
        if (!sub) return json({ ok: false, error: 'no_sub_for_client', hint: 'client名がKVのsub:と一致しているか確認' });
        try {
          const res = await sendPush(sub, JSON.stringify({ title: 'テスト通知', body: '届いたら成功です 🎉', tag: 'test' }), { publicKey: C.VAPID_PUBLIC, privateKey: C.VAPID_PRIVATE, subject: C.VAPID_SUBJECT });
          const t = await res.text().catch(() => '');
          return json({ ok: res.status >= 200 && res.status < 300, pushStatus: res.status, pushBody: t.slice(0, 300) });
        } catch (e) {
          return json({ ok: false, error: String(e) });
        }
      }

      // ── 5) Web Push: 予約 / 取消 ──
      if ((path === '/schedule' || path === '/cancel') && request.method === 'POST') {
        if (!env.JOBS) return json({ ok: false, error: 'kv_not_bound' }, 500);
        const body = await request.json().catch(() => ({}));
        const client = (body.client || '').toString().slice(0, 128);
        if (!client) return json({ ok: false, error: 'no client' }, 400);

        if (path === '/cancel') {
          if (body.id) await env.JOBS.delete(`job:${client}:${body.id}`);
          else await delByPrefix(env, `job:${client}:`);
          return json({ ok: true });
        }
        if (body.sub) await env.JOBS.put(`sub:${client}`, JSON.stringify(body.sub));
        if (body.replace) await delByPrefix(env, `job:${client}:`);
        const list = Array.isArray(body.jobs) ? body.jobs : ((body.when != null) ? [body] : []);
        for (const j of list) {
          if (j && j.when != null) {
            await env.JOBS.put(`job:${client}:${j.id || 'default'}`, JSON.stringify({ when: j.when, title: j.title || '通知', body: j.body || '', tag: j.tag || (j.id || 'default') }));
          }
        }
        return json({ ok: true, count: list.length });
      }

      // ── 1) Notion 設定の配布 ──
      if (path === '/config' && request.method === 'GET') {
        return json({
          tokenManaged: !!C.NOTION_TOKEN,
          dbId:        C.NOTION_DB_ID         || '',
          rewardDbId:  C.NOTION_REWARD_DB_ID  || '',
          historyDbId: C.NOTION_HISTORY_DB_ID || '',
          projectDbId: C.NOTION_PROJECT_DB_ID || '',
          autoSync:    C.NOTION_AUTOSYNC === '1' || C.NOTION_AUTOSYNC === 'true',
        });
      }
      // ── 6) 繰り返しテンプレートの保存/配布（端末間同期）──
      if (path === '/state/templates') {
        if (!env.JOBS) return json({ error: 'kv_not_bound' }, 500);
        const KEY = 'state:repeat-templates';
        if (request.method === 'GET') {
          const v = await env.JOBS.get(KEY);
          return new Response(v || '{"templates":[],"updatedAt":0}',
            { headers: { ...cors, 'Content-Type': 'application/json' } });
        }
        if (request.method === 'POST') {
          const body = await request.text();     // {updatedAt, templates:[...]}
          await env.JOBS.put(KEY, body);
          return json({ ok: true });
        }
        return json({ error: 'method_not_allowed' }, 405);
      }

      // ── 3) Google OAuth: 認可コード → トークン ──
      if (path === '/exchange' && request.method === 'POST') {
        const { code } = await request.json();
        if (!code) return json({ error: 'missing_code' }, 400);
        const body = new URLSearchParams({ code, client_id: C.GOOGLE_CLIENT_ID, client_secret: C.GOOGLE_CLIENT_SECRET, redirect_uri: 'postmessage', grant_type: 'authorization_code' });
        const r = await fetch(GOOGLE_TOKEN_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
        return json(await r.json(), r.status);
      }

      // ── 4) Google OAuth: リフレッシュ ──
      if (path === '/refresh' && request.method === 'POST') {
        const { refresh_token } = await request.json();
        if (!refresh_token) return json({ error: 'missing_refresh_token' }, 400);
        const body = new URLSearchParams({ client_id: C.GOOGLE_CLIENT_ID, client_secret: C.GOOGLE_CLIENT_SECRET, refresh_token, grant_type: 'refresh_token' });
        const r = await fetch(GOOGLE_TOKEN_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
        return json(await r.json(), r.status);
      }

      // ── 2) Notion API プロキシ（従来挙動）──
      const notionUrl = 'https://api.notion.com' + path + url.search;
      const headers = new Headers(request.headers);
      if (C.NOTION_TOKEN) headers.set('Authorization', 'Bearer ' + C.NOTION_TOKEN);
      if (!headers.get('Notion-Version')) headers.set('Notion-Version', '2022-06-28');
      const res = await fetch(notionUrl, { method: request.method, headers, body: (request.method !== 'GET' && request.method !== 'HEAD') ? request.body : undefined });
      const newRes = new Response(res.body, res);
      newRes.headers.set('Access-Control-Allow-Origin', allowOrigin);
      return newRes;
    } catch (e) {
      return json({ error: 'worker_exception', detail: String(e) }, 500);
    }
  },

  // ── Cron（毎分）: 期限が来た通知を送って削除 ──
  async scheduled(event, env, ctx) {
    if (!env.JOBS) return;
    const vapid = {
      publicKey:  env.VAPID_PUBLIC  || CONFIG.VAPID_PUBLIC,
      privateKey: env.VAPID_PRIVATE || CONFIG.VAPID_PRIVATE,
      subject:    env.VAPID_SUBJECT || CONFIG.VAPID_SUBJECT,
    };
    const now = Date.now();
    let cursor;
    do {
      const r = await env.JOBS.list({ prefix: 'job:', cursor });
      for (const k of r.keys) {
        const job = await env.JOBS.get(k.name, 'json');
        if (!job) { await env.JOBS.delete(k.name); continue; }
        if (job.when <= now) {
          const client = k.name.split(':')[1];
          const sub = await env.JOBS.get(`sub:${client}`, 'json');
          if (sub) {
            try {
              const res = await sendPush(sub, JSON.stringify({ title: job.title, body: job.body, tag: job.tag }), vapid);
              if (res.status === 404 || res.status === 410) await env.JOBS.delete(`sub:${client}`);
            } catch (e) {}
          }
          await env.JOBS.delete(k.name);
        }
      }
      cursor = r.list_complete ? undefined : r.cursor;
    } while (cursor);
  },
};
