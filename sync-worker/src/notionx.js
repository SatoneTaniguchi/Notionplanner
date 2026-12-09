// Notion の代わり（段階③・2026-12-09）
//
// アプリは Notion とのやりとりを1か所（NotionTODO1.html の notionApiCall）でしている。
// Notion をやめるとき、その行き先をここに切り替える。ここは Notion API と同じ形で受け答えするので、アプリのほかの部分はそのまま動く。
//
//  ・プロジェクト／ごほうび／コインの獲得履歴 の各データベースは、Notion から写したページ（npages）と項目の定義（ndbs）を持つ。
//  ・タスクのデータベース（ndbs.ignored=1）は持たない（タスクは同期サーバーの items g='t' にある）。
//    タスクのページを作る呼び出しには仮の ID を返すだけ、問い合わせには空を返す。
//  ・Notion の「双方向リレーション」の代わりに、タスクがプロジェクトにつながったら、プロジェクト側のリレーションにもそのタスクを足す（逆も）。
//  ・関数（formula）や集計（rollup）は Notion から写した時点の値のまま（ここでは計算しない）。
//
// 元の Notion のデータは消さずに残してある（いつでも戻せるよう、アプリの「Notionに戻す」でまた Notion を使える）。

const nd = id => String(id || '').replace(/-/g, '').toLowerCase();
const dashed = h => { h = nd(h); return h.length === 32 ? `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` : h; };
const nowIso = () => new Date().toISOString();
const parse = v => { try { return v == null ? null : JSON.parse(v); } catch (e) { return null; } };
function newId() { const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80; return dashed([...b].map(x => x.toString(16).padStart(2, '0')).join('')); }
const err = (status, message) => ({ status, data: { object: 'error', status, code: status === 404 ? 'object_not_found' : 'validation_error', message } });

async function getDb(env, db) { const r = await env.DB.prepare('SELECT id, data, ignored FROM ndbs WHERE id = ?1').bind(nd(db)).first(); return r ? { id: r.id, data: parse(r.data) || {}, ignored: !!r.ignored } : null; }
async function getPage(env, id) { const r = await env.DB.prepare('SELECT id, db, archived, created, edited, props FROM npages WHERE id = ?1').bind(nd(id)).first(); return r ? rowToPage(r) : null; }
function rowToPage(r) {
  return { object: 'page', id: dashed(r.id), created_time: r.created, last_edited_time: r.edited, archived: !!r.archived, in_trash: !!r.archived,
    parent: { type: 'database_id', database_id: dashed(r.db) }, properties: parse(r.props) || {}, url: '' };
}
async function putPage(env, p, db) {
  await env.DB.prepare(`INSERT INTO npages (id, db, archived, created, edited, props) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
    ON CONFLICT(id) DO UPDATE SET db = excluded.db, archived = excluded.archived, edited = excluded.edited, props = excluded.props`)
    .bind(nd(p.id), nd(db), p.archived ? 1 : 0, p.created_time || nowIso(), p.last_edited_time || nowIso(), JSON.stringify(p.properties || {})).run();
}

// ---------- 書き込みの値 → 読み出しの形 ----------
const rt = arr => (Array.isArray(arr) ? arr : []).map(x => {
  const c = (x && x.text && x.text.content != null) ? String(x.text.content) : (x && x.plain_text != null ? String(x.plain_text) : '');
  return { type: 'text', text: { content: c, link: null }, annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default' }, plain_text: c, href: null };
});
function guessType(v) {
  if (!v || typeof v !== 'object') return null;
  const keys = ['title', 'rich_text', 'date', 'select', 'status', 'multi_select', 'checkbox', 'number', 'url', 'email', 'phone_number', 'relation', 'people', 'files'];
  return keys.find(k => k in v) || null;
}
function normProp(name, v, schema) {
  const def = schema && schema.properties && schema.properties[name];
  const type = (def && def.type) || guessType(v);
  if (!type) return null;
  const opt = (o) => {
    if (!o) return null;
    const list = def && def[type] && def[type].options || [];
    const hit = list.find(x => x.name === o.name);
    return hit ? { id: hit.id, name: hit.name, color: hit.color } : { name: o.name, color: 'default' };
  };
  const val = v[type];
  const out = { id: def && def.id || name, type };
  switch (type) {
    case 'title': case 'rich_text': out[type] = rt(val); break;
    case 'date': out.date = val ? { start: val.start || null, end: val.end || null, time_zone: val.time_zone || null } : null; break;
    case 'select': case 'status': out[type] = opt(val); break;
    case 'multi_select': out.multi_select = (val || []).map(opt).filter(Boolean); break;
    case 'relation': out.relation = (val || []).map(r => ({ id: dashed(r.id) })); out.has_more = false; break;
    default: out[type] = val === undefined ? null : val;
  }
  return out;
}

// ---------- 問い合わせ（filter / sorts） ----------
function propText(p) {
  if (!p) return '';
  if (p.type === 'title' || p.type === 'rich_text') return (p[p.type] || []).map(x => x.plain_text || '').join('');
  if (p.type === 'select' || p.type === 'status') return p[p.type] ? p[p.type].name : '';
  if (p.type === 'formula') { const f = p.formula || {}; return f.string != null ? f.string : (f.number != null ? String(f.number) : ''); }
  if (p.type === 'url' || p.type === 'email' || p.type === 'phone_number') return p[p.type] || '';
  return '';
}
function propDate(p) {
  if (!p) return null;
  if (p.type === 'date') return p.date && p.date.start || null;
  if (p.type === 'formula') return p.formula && p.formula.date && p.formula.date.start || null;
  if (p.type === 'rollup') return p.rollup && p.rollup.date && p.rollup.date.start || null;
  return null;
}
function propNum(p) {
  if (!p) return null;
  if (p.type === 'number') return p.number;
  if (p.type === 'formula') return p.formula && p.formula.number;
  if (p.type === 'rollup') return p.rollup && p.rollup.number;
  return null;
}
const dkey = s => String(s || '').slice(0, 10);
function cmpDate(val, op, arg) {
  if (op === 'is_empty') return !val; if (op === 'is_not_empty') return !!val;
  if (!val) return false;
  const a = dkey(val), b = dkey(arg);
  if (op === 'equals') return a === b;
  if (op === 'on_or_after') return a >= b;
  if (op === 'on_or_before') return a <= b;
  if (op === 'after') return a > b;
  if (op === 'before') return a < b;
  return true;
}
function matchCond(page, f) {
  if (f.and) return f.and.every(x => matchCond(page, x));
  if (f.or) return f.or.some(x => matchCond(page, x));
  if (f.timestamp) {
    const c = f[f.timestamp] || {}; const v = f.timestamp === 'created_time' ? page.created_time : page.last_edited_time;
    const op = Object.keys(c)[0]; return cmpDate(v, op, c[op]);
  }
  const p = page.properties[f.property];
  const kind = Object.keys(f).find(k => k !== 'property' && k !== 'type');
  const c = f[kind] || {}; const op = Object.keys(c)[0]; const arg = c[op];
  if (kind === 'date') return cmpDate(propDate(p), op, arg);
  if (kind === 'checkbox') { const v = !!(p && p.checkbox); return op === 'equals' ? v === !!arg : v !== !!arg; }
  if (kind === 'number') {
    const v = propNum(p);
    if (op === 'is_empty') return v == null; if (op === 'is_not_empty') return v != null; if (v == null) return false;
    return op === 'equals' ? v === arg : op === 'does_not_equal' ? v !== arg : op === 'greater_than' ? v > arg : op === 'less_than' ? v < arg :
      op === 'greater_than_or_equal_to' ? v >= arg : op === 'less_than_or_equal_to' ? v <= arg : true;
  }
  if (kind === 'relation' || kind === 'multi_select' || kind === 'people') {
    const arr = (p && (p.relation || p.multi_select || p.people)) || [];
    if (op === 'is_empty') return !arr.length; if (op === 'is_not_empty') return !!arr.length;
    const has = arr.some(x => nd(x.id) === nd(arg) || x.name === arg);
    return op === 'contains' ? has : op === 'does_not_contain' ? !has : true;
  }
  // テキスト系（title / rich_text / select / status / formula / url …）
  const v = propText(p);
  if (op === 'equals') return v === String(arg);
  if (op === 'does_not_equal') return v !== String(arg);
  if (op === 'contains') return v.indexOf(String(arg)) >= 0;
  if (op === 'does_not_contain') return v.indexOf(String(arg)) < 0;
  if (op === 'starts_with') return v.startsWith(String(arg));
  if (op === 'ends_with') return v.endsWith(String(arg));
  if (op === 'is_empty') return !v; if (op === 'is_not_empty') return !!v;
  return true;
}
function sortPages(pages, sorts) {
  if (!Array.isArray(sorts) || !sorts.length) { pages.sort((a, b) => String(b.created_time).localeCompare(String(a.created_time))); return pages; }
  const keyOf = (p, s) => s.timestamp ? (s.timestamp === 'created_time' ? p.created_time : p.last_edited_time)
    : (propDate(p.properties[s.property]) || (propNum(p.properties[s.property]) != null ? String(propNum(p.properties[s.property])).padStart(20, '0') : propText(p.properties[s.property])) || '');
  pages.sort((a, b) => { for (const s of sorts) { const x = String(keyOf(a, s)), y = String(keyOf(b, s)); if (x !== y) return (x < y ? -1 : 1) * (s.direction === 'descending' ? -1 : 1); } return 0; });
  return pages;
}

// ---------- 双方向リレーションの代わり ----------
//  page（タスクなど）が target（プロジェクトなど・ここに保存されているもの）を指したら、target 側の「page の DB を指すリレーション」にも page を足す
async function linkBack(env, pageId, pageDb, rels, add) {
  for (const tid of rels) {
    const t = await getPage(env, tid); if (!t) continue;
    const tdb = await getDb(env, nd(t.parent.database_id)); const sch = (tdb && tdb.data && tdb.data.properties) || {};
    let name = Object.keys(sch).find(k => sch[k].type === 'relation' && sch[k].relation && nd(sch[k].relation.database_id) === nd(pageDb));
    if (!name) continue;
    const cur = (t.properties[name] && t.properties[name].relation) || [];
    const has = cur.some(r => nd(r.id) === nd(pageId));
    if (add && !has) cur.push({ id: dashed(pageId) });
    if (!add && has) cur.splice(cur.findIndex(r => nd(r.id) === nd(pageId)), 1);
    if (add !== has) {
      t.properties[name] = { id: sch[name].id || name, type: 'relation', relation: cur, has_more: false };
      t.last_edited_time = nowIso(); await putPage(env, t, t.parent.database_id);
    }
  }
}
// 消されたページ（id）を指しているリレーションを、ここに保存されているページ全部から外す
async function unlinkEverywhere(env, id) {
  const rows = (await env.DB.prepare('SELECT id, db, archived, created, edited, props FROM npages WHERE props LIKE ?1').bind('%' + dashed(id) + '%').all()).results || [];
  for (const r of rows) {
    const p = rowToPage(r); let ch = false;
    Object.keys(p.properties).forEach(k => { const v = p.properties[k]; if (v && v.type === 'relation') { const n = (v.relation || []).filter(x => nd(x.id) !== nd(id)); if (n.length !== v.relation.length) { v.relation = n; ch = true; } } });
    if (ch) { p.last_edited_time = nowIso(); await putPage(env, p, nd(r.db)); }
  }
}
const relIds = props => { const out = []; Object.keys(props || {}).forEach(k => { const v = props[k]; if (v && Array.isArray(v.relation)) v.relation.forEach(r => out.push(r.id)); }); return out; };

// ---------- 入口：Notion API と同じ形 ----------
export async function notionx(env, path, method, body) {
  method = String(method || 'GET').toUpperCase(); body = body || {};
  let m;
  if ((m = path.match(/^\/databases\/([^/]+)\/query$/)) && method === 'POST') {
    const db = await getDb(env, m[1]);
    if (!db || db.ignored) return { status: 200, data: { object: 'list', results: [], has_more: false, next_cursor: null } };
    const size0 = Math.min(Math.max(Number(body.page_size) || 100, 1), 100), off0 = Number(body.start_cursor || 0) || 0;
    // 絞り込みなし・並びが作成/更新日時だけのときは、データベースに並べさせて必要な分だけ読む（件数が多くても軽いように）
    const ts = Array.isArray(body.sorts) && body.sorts.length ? body.sorts : [{ timestamp: 'created_time', direction: 'descending' }];
    if (!body.filter && ts.length === 1 && ts[0].timestamp) {
      const col = ts[0].timestamp === 'last_edited_time' ? 'edited' : 'created', dir = ts[0].direction === 'ascending' ? 'ASC' : 'DESC';
      const rs = (await env.DB.prepare(`SELECT id, db, archived, created, edited, props FROM npages WHERE db = ?1 AND archived = 0 ORDER BY ${col} ${dir}, id LIMIT ?2 OFFSET ?3`).bind(nd(m[1]), size0 + 1, off0).all()).results || [];
      const more = rs.length > size0;
      return { status: 200, data: { object: 'list', results: rs.slice(0, size0).map(rowToPage), has_more: more, next_cursor: more ? String(off0 + size0) : null } };
    }
    // 「この文字と一致」の条件（and だけのとき）は、先にデータベース側で文字を含む行だけに絞る（コインの記録の照合など、件数が多いもの向け）
    const likes = [];
    const conds = body.filter ? (body.filter.and || (body.filter.or ? null : [body.filter])) : null;
    (conds || []).forEach(c => { const k = c && (c.rich_text || c.title); if (k && typeof k.equals === 'string' && k.equals) likes.push('%' + JSON.stringify(k.equals).slice(1, -1) + '%'); });
    let sql = 'SELECT id, db, archived, created, edited, props FROM npages WHERE db = ?1 AND archived = 0'; const args = [nd(m[1])];
    likes.slice(0, 3).forEach((l, i) => { sql += ` AND props LIKE ?${i + 2}`; args.push(l); });
    const rows = (await env.DB.prepare(sql).bind(...args).all()).results || [];
    let pages = rows.map(rowToPage);
    if (body.filter) pages = pages.filter(p => matchCond(p, body.filter));
    sortPages(pages, body.sorts);
    const size = Math.min(Math.max(Number(body.page_size) || 100, 1), 100), off = Number(body.start_cursor || 0) || 0;
    const slice = pages.slice(off, off + size), more = off + size < pages.length;
    return { status: 200, data: { object: 'list', results: slice, has_more: more, next_cursor: more ? String(off + size) : null } };
  }
  if ((m = path.match(/^\/databases\/([^/]+)$/)) && method === 'GET') {
    const db = await getDb(env, m[1]); if (!db || !db.data) return err(404, 'Could not find database');
    return { status: 200, data: db.data };
  }
  if (path === '/pages' && method === 'POST') {
    const dbid = body.parent && (body.parent.database_id || body.parent.data_source_id);
    const db = await getDb(env, dbid);
    const id = newId(), t = nowIso();
    const props = {}; Object.keys(body.properties || {}).forEach(k => { const v = normProp(k, body.properties[k], db && db.data); if (v) props[k] = v; });
    const page = { object: 'page', id, created_time: t, last_edited_time: t, archived: false, in_trash: false, parent: { type: 'database_id', database_id: dashed(dbid) }, properties: props, url: '' };
    if (db && !db.ignored) await putPage(env, page, dbid);
    await linkBack(env, id, dbid, relIds(props), true);
    return { status: 200, data: page };
  }
  if ((m = path.match(/^\/pages\/([^/]+)$/))) {
    const p = await getPage(env, m[1]);
    if (method === 'GET') return p ? { status: 200, data: p } : err(404, 'Could not find page with ID: ' + m[1]);
    if (method === 'PATCH') {
      if (!p) {
        // ここに保存していないページ（タスク）：消されたらリレーションから外す、リレーションが付いたら相手側に足す
        if (body.archived === true || body.in_trash === true) await unlinkEverywhere(env, m[1]);
        const rels = []; Object.keys(body.properties || {}).forEach(k => { const v = body.properties[k]; if (v && Array.isArray(v.relation)) v.relation.forEach(r => rels.push(r.id)); });
        if (rels.length) {
          const tdb = await env.DB.prepare('SELECT id FROM ndbs WHERE ignored = 1 LIMIT 1').first();   // タスクのデータベース
          if (tdb) await linkBack(env, m[1], tdb.id, rels, true);
        }
        return { status: 200, data: { object: 'page', id: dashed(m[1]), archived: !!body.archived, properties: {} } };
      }
      const db = await getDb(env, nd(p.parent.database_id));
      Object.keys(body.properties || {}).forEach(k => { const v = normProp(k, body.properties[k], db && db.data); if (v) p.properties[k] = v; });
      if (typeof body.archived === 'boolean') p.archived = body.archived;
      if (typeof body.in_trash === 'boolean') p.archived = body.in_trash;
      p.in_trash = p.archived; p.last_edited_time = nowIso();
      await putPage(env, p, nd(p.parent.database_id));
      if (p.archived) await unlinkEverywhere(env, p.id);
      return { status: 200, data: p };
    }
  }
  return err(400, 'この操作には対応していません: ' + method + ' ' + path);
}

// ---------- Notion からの移し替え（アプリが Notion から読んだものを受け取る） ----------
export async function notionxImport(env, body) {
  const stmts = [];
  (body.dbs || []).forEach(d => {
    stmts.push(env.DB.prepare('INSERT INTO ndbs (id, data, ignored) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET data = excluded.data, ignored = excluded.ignored')
      .bind(nd(d.id), JSON.stringify(d.data || {}), d.ignored ? 1 : 0));
  });
  (body.pages || []).forEach(p => {
    const db = p.parent && (p.parent.database_id || p.parent.data_source_id);
    if (!p.id || !db) return;
    stmts.push(env.DB.prepare(`INSERT INTO npages (id, db, archived, created, edited, props) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
      ON CONFLICT(id) DO UPDATE SET db = excluded.db, archived = excluded.archived, created = excluded.created, edited = excluded.edited, props = excluded.props`)
      .bind(nd(p.id), nd(db), (p.archived || p.in_trash) ? 1 : 0, p.created_time || nowIso(), p.last_edited_time || nowIso(), JSON.stringify(p.properties || {})));
  });
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return { ok: true, dbs: (body.dbs || []).length, pages: (body.pages || []).length };
}
export async function notionxStatus(env) {
  const r = (await env.DB.prepare('SELECT db, COUNT(*) AS n FROM npages WHERE archived = 0 GROUP BY db').all()).results || [];
  const d = (await env.DB.prepare('SELECT id, ignored FROM ndbs').all()).results || [];
  return { dbs: d.map(x => ({ id: x.id, ignored: !!x.ignored, pages: (r.find(y => y.db === x.id) || {}).n || 0 })) };
}
