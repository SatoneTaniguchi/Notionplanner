// AI（Muse・Claude・ChatGPT など）を「サインイン方式」でつなぐための OAuth（2026-12-09）
//
// 合言葉をアドレスに入れる方式（/mcp/<合言葉>）は、合言葉の管理が面倒・AI の会社に合言葉が残る、という理由で、
// MCP の標準のサインイン方式（OAuth 2.1 ＋ PKCE ＋ 動的クライアント登録）を足した。/mcp（合言葉なし）はこちらで入る。
//
// 流れ：
//  1. AI が /mcp を呼ぶ → 401 と「サインインの案内（/.well-known/oauth-protected-resource）」を返す
//  2. AI が /register で自分を登録 → /authorize へ。ここは GitHub Pages の mcp-auth.html（アプリと同じ場所）へ回す
//     （Google のログインは、アプリと同じ Google の登録〈JavaScript の場所が github.io〉で行うため。サーバーに Google の秘密の鍵を置かなくて済む）
//  3. mcp-auth.html で Google にログイン → /authorize/complete に Google の許可を送る → 持ち主のアカウントなら、許可コードを付けて AI に戻す
//  4. AI が /token で許可コードを「AI用の鍵（アクセストークン・1時間）」と「更新用の鍵（90日）」に替える。鍵は D1 に指紋（SHA-256）だけ保存
//
// 表 oauth：k＝種類:値（client:… / req:… / code:… / at:<指紋> / rt:<指紋>）、v＝中身（JSON）、exp＝期限（ms）

const AUTH_PAGE = 'https://satonetaniguchi.github.io/Notionplanner/mcp-auth.html';
const AT_TTL = 60 * 60 * 1000, RT_TTL = 90 * 24 * 60 * 60 * 1000, CODE_TTL = 5 * 60 * 1000, REQ_TTL = 15 * 60 * 1000;

const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rand = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
async function sha(s) { return b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))); }

async function put(env, k, v, ttl) {
  await env.DB.prepare('INSERT INTO oauth (k, v, exp) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp')
    .bind(k, JSON.stringify(v), Date.now() + ttl).run();
}
async function get(env, k) {
  const r = await env.DB.prepare('SELECT v, exp FROM oauth WHERE k = ?1').bind(k).first();
  if (!r || r.exp < Date.now()) return null;
  try { return JSON.parse(r.v); } catch (e) { return null; }
}
async function del(env, k) { await env.DB.prepare('DELETE FROM oauth WHERE k = ?1').bind(k).run(); }
async function sweep(env) { if (Math.random() < 0.05) await env.DB.prepare('DELETE FROM oauth WHERE exp < ?1').bind(Date.now()).run(); }

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version' };
const j = (o, s = 200, h = {}) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS, ...h } });
const oerr = (error, desc, s = 400) => j({ error, error_description: desc }, s);

export function resourceMetadata(origin) {
  return { resource: origin + '/mcp', authorization_servers: [origin], bearer_methods_supported: ['header'], scopes_supported: ['notiontodo'], resource_name: 'NotionTODO' };
}
export function serverMetadata(origin) {
  return {
    issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token', registration_endpoint: origin + '/register',
    response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['notiontodo'],
  };
}
export function unauthorized(origin) {
  return new Response(JSON.stringify({ error: 'unauthorized', error_description: 'サインインが必要です' }), {
    status: 401, headers: { 'Content-Type': 'application/json', ...CORS, 'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` },
  });
}

async function readForm(req) {
  const ct = req.headers.get('Content-Type') || '';
  if (ct.includes('application/json')) { try { return await req.json(); } catch (e) { return {}; } }
  const t = await req.text(); const o = {}; new URLSearchParams(t).forEach((v, k) => { o[k] = v; }); return o;
}

// 動的クライアント登録（RFC 7591）
export async function register(req, env) {
  let b = {}; try { b = await req.json(); } catch (e) {}
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.filter(u => /^https:\/\//.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(u)) : [];
  if (!uris.length) return oerr('invalid_redirect_uri', 'redirect_uris が必要です');
  const id = 'c_' + rand(16);
  const client = { client_id: id, redirect_uris: uris, client_name: String(b.client_name || 'AI').slice(0, 80), token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], client_id_issued_at: Math.floor(Date.now() / 1000) };
  await put(env, 'client:' + id, client, 3650 * 24 * 60 * 60 * 1000);
  return j(client, 201);
}

// 許可の入口：AI から来た依頼を覚えて、Google のログイン画面（GitHub Pages）へ回す
export async function authorize(req, env, origin) {
  const u = new URL(req.url), p = u.searchParams;
  const client = await get(env, 'client:' + (p.get('client_id') || ''));
  const ru = p.get('redirect_uri') || '';
  if (!client) return new Response('このAIは登録されていません（client_id が違います）', { status: 400 });
  if (client.redirect_uris.indexOf(ru) < 0) return new Response('戻り先（redirect_uri）が登録と違います', { status: 400 });
  if (p.get('response_type') !== 'code') return redirectErr(ru, p.get('state'), 'unsupported_response_type');
  if (!p.get('code_challenge') || (p.get('code_challenge_method') || 'plain') !== 'S256') return redirectErr(ru, p.get('state'), 'invalid_request', 'PKCE (S256) が必要です');
  const id = 'r_' + rand(16);
  await put(env, 'req:' + id, { client_id: client.client_id, client_name: client.client_name, redirect_uri: ru, state: p.get('state') || '', challenge: p.get('code_challenge'), scope: p.get('scope') || 'notiontodo' }, REQ_TTL);
  await sweep(env);
  return Response.redirect(AUTH_PAGE + '?req=' + encodeURIComponent(id) + '&srv=' + encodeURIComponent(origin) + '&name=' + encodeURIComponent(client.client_name), 302);
}
function redirectErr(ru, state, error, desc) {
  const u = new URL(ru); u.searchParams.set('error', error); if (desc) u.searchParams.set('error_description', desc); if (state) u.searchParams.set('state', state);
  return Response.redirect(u.toString(), 302);
}

// mcp-auth.html から：Google の許可を確かめて、許可コードを付けた戻り先を返す
export async function authorizeComplete(req, env, googleAuth) {
  let b = {}; try { b = await req.json(); } catch (e) {}
  const r = await get(env, 'req:' + String(b.req || ''));
  if (!r) return j({ error: 'expired', message: '時間が切れました。AI の画面からもう一度つなぎ直してください' }, 400);
  if (b.deny) { await del(env, 'req:' + b.req); const u = new URL(r.redirect_uri); u.searchParams.set('error', 'access_denied'); if (r.state) u.searchParams.set('state', r.state); return j({ redirect: u.toString() }); }
  const a = await googleAuth(env, b.gtoken);
  if (!a.ok) return j({ error: a.error, message: a.error === 'not_owner' ? 'このGoogleアカウントでは許可できません（持ち主のアカウントでログインしてください）' : 'Googleのログインを確かめられませんでした' }, 401);
  const code = rand(32);
  await put(env, 'code:' + await sha(code), { ...r, email: a.email }, CODE_TTL);
  await del(env, 'req:' + b.req);
  const u = new URL(r.redirect_uri); u.searchParams.set('code', code); if (r.state) u.searchParams.set('state', r.state);
  return j({ redirect: u.toString(), client_name: r.client_name });
}

async function issue(env, base) {
  const at = rand(32), rt = rand(32);
  await put(env, 'at:' + await sha(at), base, AT_TTL);
  await put(env, 'rt:' + await sha(rt), base, RT_TTL);
  return j({ access_token: at, token_type: 'Bearer', expires_in: AT_TTL / 1000, refresh_token: rt, scope: base.scope || 'notiontodo' });
}
// トークンの窓口
export async function token(req, env) {
  const b = await readForm(req);
  if (b.grant_type === 'authorization_code') {
    const k = 'code:' + await sha(String(b.code || '')); const c = await get(env, k);
    if (!c) return oerr('invalid_grant', '許可コードが無効か、期限切れです');
    await del(env, k);
    if (b.client_id && b.client_id !== c.client_id) return oerr('invalid_grant', 'client_id が違います');
    if (b.redirect_uri && b.redirect_uri !== c.redirect_uri) return oerr('invalid_grant', 'redirect_uri が違います');
    if (!b.code_verifier || await sha(String(b.code_verifier)) !== c.challenge) return oerr('invalid_grant', 'PKCE の確認に失敗しました');
    return issue(env, { client_id: c.client_id, email: c.email, scope: c.scope });
  }
  if (b.grant_type === 'refresh_token') {
    const k = 'rt:' + await sha(String(b.refresh_token || '')); const c = await get(env, k);
    if (!c) return oerr('invalid_grant', '更新用の鍵が無効か、期限切れです');
    if (b.client_id && b.client_id !== c.client_id) return oerr('invalid_grant', 'client_id が違います');
    await del(env, k);   // 使い回し防止（毎回新しくする）
    return issue(env, c);
  }
  return oerr('unsupported_grant_type', '対応していない grant_type です');
}

// /mcp の鍵を確かめる
export async function checkBearer(req, env) {
  const h = req.headers.get('Authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i); if (!m) return null;
  return await get(env, 'at:' + await sha(m[1].trim()));
}
export { CORS as OAUTH_CORS };
