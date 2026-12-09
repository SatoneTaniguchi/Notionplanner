// 中継機能（旧 little-sea-b29e から引っ越し・2026-12-10）
//  ・GET  /config      … Notion 連携の設定の配布（データベースIDなど。秘密ではない）
//  ・POST /exchange    … Google ログインの認可コード → トークン
//  ・POST /refresh     … Google のトークン更新
//  ・/v1/…             … Notion API の中継（Notion に戻すときだけ使う。NOTION_TOKEN があるときだけ動く）
// 秘密の値（GOOGLE_CLIENT_SECRET / NOTION_TOKEN）は Worker のシークレットから読む。このファイルには書かない。
// まだ引っ越していないもの（通知・繰り返しテンプレートの保存）は旧サーバーのまま。

const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const DEFAULTS = {
  GOOGLE_CLIENT_ID: '1031364416309-d46itb2fvvusq63hvve87j8uks6ch2a9.apps.googleusercontent.com',
  ALLOWED_ORIGIN: 'https://satonetaniguchi.github.io',
  NOTION_DB_ID: '83186a1d07eb4ad3b494a6e34f9d0560',
  NOTION_REWARD_DB_ID: '37561552809a801f889aef66cfa5e500',
  NOTION_HISTORY_DB_ID: '37561552809a8059a12de93618bce6af',
  NOTION_PROJECT_DB_ID: '1ecfb299692f45e28daffec0b47dd35c',
  NOTION_AUTOSYNC: '1',
};
const cfg = (env, k) => env[k] || DEFAULTS[k] || '';

export function isRelayPath(pathname) {
  return pathname === '/config' || pathname === '/exchange' || pathname === '/refresh' || pathname.startsWith('/v1/');
}

// Google のトークン更新（サーバー内部からも使う）。戻り値：{ ok, status, data }
export async function googleRefresh(env, refreshToken) {
  const secret = env.GOOGLE_CLIENT_SECRET;
  if (!secret) return { ok: false, status: 500, data: { error: 'google_client_secret_not_set' } };
  const body = new URLSearchParams({ client_id: cfg(env, 'GOOGLE_CLIENT_ID'), client_secret: secret, refresh_token: refreshToken, grant_type: 'refresh_token' });
  const r = await fetch(GOOGLE_TOKEN_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
}

export async function handleRelay(req, env, url) {
  const allow = cfg(env, 'ALLOWED_ORIGIN');
  const cors = {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization,Content-Type,Notion-Version,X-Auth',
    'Access-Control-Max-Age': '86400',
  };
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
  const origin = req.headers.get('Origin');
  if (allow && origin && origin !== allow) return json({ error: 'forbidden_origin' }, 403);
  const path = url.pathname;
  try {
    if (path === '/config' && req.method === 'GET') {
      return json({
        tokenManaged: !!env.NOTION_TOKEN,
        dbId: cfg(env, 'NOTION_DB_ID'), rewardDbId: cfg(env, 'NOTION_REWARD_DB_ID'),
        historyDbId: cfg(env, 'NOTION_HISTORY_DB_ID'), projectDbId: cfg(env, 'NOTION_PROJECT_DB_ID'),
        autoSync: cfg(env, 'NOTION_AUTOSYNC') === '1' || cfg(env, 'NOTION_AUTOSYNC') === 'true',
      });
    }
    if (path === '/exchange' && req.method === 'POST') {
      const { code } = await req.json().catch(() => ({}));
      if (!code) return json({ error: 'missing_code' }, 400);
      if (!env.GOOGLE_CLIENT_SECRET) return json({ error: 'google_client_secret_not_set' }, 500);
      const body = new URLSearchParams({ code, client_id: cfg(env, 'GOOGLE_CLIENT_ID'), client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: 'postmessage', grant_type: 'authorization_code' });
      const r = await fetch(GOOGLE_TOKEN_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
      return json(await r.json().catch(() => ({})), r.status);
    }
    if (path === '/refresh' && req.method === 'POST') {
      const { refresh_token } = await req.json().catch(() => ({}));
      if (!refresh_token) return json({ error: 'missing_refresh_token' }, 400);
      const r = await googleRefresh(env, refresh_token);
      return json(r.data, r.status);
    }
    if (path.startsWith('/v1/')) {
      if (!env.NOTION_TOKEN) return json({ error: 'notion_token_not_set' }, 500);
      const headers = new Headers(req.headers);
      headers.set('Authorization', 'Bearer ' + env.NOTION_TOKEN);
      if (!headers.get('Notion-Version')) headers.set('Notion-Version', '2022-06-28');
      const res = await fetch('https://api.notion.com' + path + url.search, { method: req.method, headers, body: (req.method !== 'GET' && req.method !== 'HEAD') ? req.body : undefined });
      const out = new Response(res.body, res);
      out.headers.set('Access-Control-Allow-Origin', allow);
      return out;
    }
    return json({ error: 'not_found' }, 404);
  } catch (e) {
    return json({ error: 'relay_exception', detail: String(e) }, 500);
  }
}
